import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import api from '../../api/axiosInstance';
import { downloadTracePdf, saveBlob, fallbackTraceName } from '../../utils/trace';
import Icon from '../../components/ui/Icon';
import { PanelSkeleton } from '../../components/ui/Skeleton';
import './TraceViewer.css';

// The debug trace of one report run: every API call and database query it made,
// how the report's own SQL was fetched and how the restriction engine rewrote it.
// Opens in its own tab from the Generate Report page. The page is deliberately
// English-only (like the PDF): it shows technical data — SQL, XML, header names.

const CATEGORIES = [
  { key: 'request',     label: 'Request',     color: '#455a64' },
  { key: 'engine',      label: 'Engine',      color: '#5e35b1' },
  { key: 'params',      label: 'Parameters',  color: '#00838f' },
  { key: 'api',         label: 'API',         color: '#1565c0' },
  { key: 'db',          label: 'Database',    color: '#d9680a' },
  { key: 'restriction', label: 'Restriction', color: '#2e7d32' },
  { key: 'masking',     label: 'Masking',     color: '#ad1457' },
  { key: 'result',      label: 'Result',      color: '#6d4c41' },
  { key: 'error',       label: 'Error',       color: '#c62828' },
];
const CATEGORY_BY_KEY = Object.fromEntries(CATEGORIES.map((c) => [c.key, c]));
const catOf = (key) => CATEGORY_BY_KEY[key] || { key, label: String(key || 'Step'), color: '#607d8b' };

const KEY_WORDS = { sql: 'SQL', url: 'URL', id: 'ID', ip: 'IP', xml: 'XML', ms: 'ms', db: 'DB', api: 'API', http: 'HTTP' };

// camelCase / single lowercase words -> "Sentence case". Anything else (header
// names, bind variables, parameter names) is shown exactly as it is.
function humanKey(key) {
  if (!/^[a-z][A-Za-z0-9]*$/.test(key)) return key;
  const words = key.replace(/([A-Z])/g, ' $1').toLowerCase().split(' ').map((w) => KEY_WORDS[w] || w);
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const isScalar = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const looksLikeCode = (s) => s.includes('\n') || s.length > 140 || /^\s*(select|with|insert|update|delete|merge|begin|<\?xml|<[a-z])/i.test(s);
const fmtMs = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms} ms`);
const fmtDateTime = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? String(iso || '') : d.toLocaleString(); };

function guessLang(text) {
  const t = text.trimStart();
  if (t.startsWith('<')) return 'xml';
  if (t.startsWith('{') || t.startsWith('[')) return 'json';
  if (/^(select|with|insert|update|delete|merge|begin|declare)\b/i.test(t)) return 'sql';
  return 'text';
}

// ---------------------------------------------------------------- building blocks
function CopyButton({ text, label = 'Copy' }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard API needs a secure context; fall back to a hidden textarea.
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch { /* nothing more to try */ }
      ta.remove();
    }
    setDone(true);
    setTimeout(() => setDone(false), 1500);
  };
  return (
    <button type="button" className="tv-copy" onClick={copy} aria-label={`${label} to clipboard`}>
      {done ? 'Copied' : label}
    </button>
  );
}

// A code/text block. `segments` ([{text, inserted?}]) highlights inserted pieces.
function CodeBlock({ text, lang, segments, wrap }) {
  const body = segments
    ? segments.map((seg, i) => (seg.inserted ? <mark key={i} className="tv-ins">{seg.text}</mark> : <span key={i}>{seg.text}</span>))
    : text;
  return (
    <div className={`tv-code${wrap ? ' tv-code--wrap' : ''}`}>
      <div className="tv-code-bar">
        <span className="tv-code-lang">{lang || guessLang(text)}</span>
        <CopyButton text={text} />
      </div>
      <pre tabIndex={0}>{body}</pre>
    </div>
  );
}

function SqlRewrite({ rw, wrap }) {
  const restricted = rw.segments.map((s) => s.text).join('');
  const original = rw.originalSql || rw.segments.filter((s) => !s.inserted).map((s) => s.text).join('');
  return (
    <div className="tv-rewrite">
      <div>
        <div className="tv-sub">Original SQL <small>as stored in the report, laid out for reading</small></div>
        <CodeBlock text={original} lang="sql" wrap={wrap} />
      </div>
      <div>
        <div className="tv-sub">
          Restricted SQL{' '}
          <small><mark className="tv-ins">added by the restriction engine</mark> · {rw.insertedCount} insertion{rw.insertedCount === 1 ? '' : 's'}</small>
        </div>
        <CodeBlock text={restricted} lang="sql" segments={rw.segments} wrap={wrap} />
      </div>
    </div>
  );
}

function Scalar({ value }) {
  if (value === null) return <span className="tv-null">null</span>;
  if (typeof value === 'boolean') return <span className={value ? 'tv-bool-t' : 'tv-bool-f'}>{String(value)}</span>;
  if (typeof value === 'number') return <span className="tv-num">{value}</span>;
  return <span className="tv-text">{value === '' ? <em className="tv-null">(empty)</em> : value}</span>;
}

// {name: 'X', values: ['1', '2'], setByServer: true} -> a single readable line.
function compactLine(obj) {
  const parts = [];
  for (const [k, v] of Object.entries(obj)) {
    if (isScalar(v)) parts.push([k, v]);
    else if (Array.isArray(v) && v.every(isScalar) && v.join(', ').length < 80) parts.push([k, v.length ? v.join(', ') : '(none)']);
    else return null;
  }
  const flat = parts.map(([k, v]) => `${k}: ${v}`).join(' · ');
  return parts.length && flat.length <= 170 ? parts : null;
}

function Value({ k, value, depth }) {
  if (isScalar(value)) {
    if (typeof value === 'string' && looksLikeCode(value)) return <CodeBlock text={value} />;
    return <Scalar value={value} />;
  }
  if (Array.isArray(value)) {
    if (!value.length) return <span className="tv-null">(none)</span>;
    if (value.every(isScalar) && !value.some((v) => typeof v === 'string' && looksLikeCode(v))) {
      return (
        <span className="tv-chips">
          {value.map((v, i) => <span className="tv-chip" key={i}>{v === null ? 'null' : String(v)}</span>)}
        </span>
      );
    }
    return (
      <ol className="tv-list">
        {value.map((item, i) => {
          const line = item && typeof item === 'object' && !Array.isArray(item) ? compactLine(item) : null;
          return (
            <li key={i}>
              {line ? (
                <div className="tv-compact">
                  {line.map(([ik, iv]) => (
                    <span key={ik} className="tv-compact-part"><span className="tv-compact-key">{humanKey(ik)}</span> <Scalar value={iv} /></span>
                  ))}
                </div>
              ) : isScalar(item) ? <Value k={k} value={item} depth={depth + 1} /> : <DataView data={item} depth={depth + 1} />}
            </li>
          );
        })}
      </ol>
    );
  }
  // Request/response bodies that were JSON read best as JSON.
  if (k === 'body' || k === 'upstream') return <CodeBlock text={JSON.stringify(value, null, 2)} lang="json" />;
  return <DataView data={value} depth={depth + 1} />;
}

function DataView({ data, depth = 0 }) {
  if (!data || typeof data !== 'object') return null;
  const entries = Object.entries(data);
  // The query before/after goes first: it is the thing people open the trace for.
  entries.sort(([a], [b]) => (a === 'sqlRewrite' ? -1 : b === 'sqlRewrite' ? 1 : 0));
  return (
    <div className="tv-kv">
      {entries.map(([k, v]) => {
        if (k === 'sqlRewrite' && v && Array.isArray(v.segments)) {
          return <div className="tv-entry tv-entry--block" key={k}><SqlRewrite rw={v} /></div>;
        }
        const block = !isScalar(v) || (typeof v === 'string' && looksLikeCode(v));
        return (
          <div className={`tv-entry${block ? ' tv-entry--block' : ''}`} key={k}>
            <div className="tv-key">{humanKey(k)}</div>
            <div className="tv-val"><Value k={k} value={v} depth={depth} /></div>
          </div>
        );
      })}
    </div>
  );
}

function StepCard({ step, open, onToggle }) {
  const cat = catOf(step.category);
  const bad = step.level === 'error';
  const warn = step.level === 'warn';
  return (
    <section className={`tv-step${bad ? ' tv-step--bad' : warn ? ' tv-step--warn' : ''}`} id={`step-${step.seq}`} style={{ '--cat': cat.color }}>
      <button type="button" className="tv-step-head" onClick={onToggle} aria-expanded={open} aria-controls={`step-body-${step.seq}`}>
        <span className="tv-caret" aria-hidden="true">{open ? '▾' : '▸'}</span>
        <span className="tv-seq">#{step.seq}</span>
        <span className="tv-badge">{cat.label}</span>
        <span className="tv-step-title">{step.title}</span>
        <span className="tv-step-time">
          +{step.offsetMs} ms
          {step.durationMs !== null && step.durationMs !== undefined ? <> · <b>{fmtMs(step.durationMs)}</b></> : null}
        </span>
      </button>
      {open && (
        <div className="tv-step-body" id={`step-body-${step.seq}`}>
          {step.data && Object.keys(step.data).length ? <DataView data={step.data} /> : <p className="tv-muted">No further details.</p>}
        </div>
      )}
    </section>
  );
}

// Every query the restriction engine rewrote, original next to restricted.
function QueriesPanel({ rewrites, wrap, onWrap, onClose }) {
  return (
    <section className="tv-card tv-queries" id="tv-queries" aria-label="Original and restricted SQL">
      <div className="tv-queries-head">
        <h2>Original vs restricted SQL</h2>
        <label className="tv-check">
          <input type="checkbox" checked={wrap} onChange={(e) => onWrap(e.target.checked)} /> Wrap long lines
        </label>
        <button type="button" className="tv-btn tv-btn--ghost" onClick={onClose}>Close</button>
      </div>
      {rewrites.map((step) => {
        const name = /dataset "([^"]+)"/.exec(step.title)?.[1];
        return (
          <div className="tv-query" key={step.seq}>
            <div className="tv-qname">{name ? <>Dataset <b>{name}</b></> : step.title} <span className="tv-muted">· step #{step.seq}</span></div>
            <SqlRewrite rw={step.data.sqlRewrite} wrap={wrap} />
          </div>
        );
      })}
    </section>
  );
}

// ---------------------------------------------------------------- the page
const defaultOpen = (steps) => new Set(steps.filter((s) => s.level === 'error' || s.data?.sqlRewrite).map((s) => s.seq));

// Keyed by log id so a different entry always starts from a clean slate.
export default function TraceViewerPage() {
  const { logId } = useParams();
  return <TraceViewer key={logId} logId={logId} />;
}

function TraceViewer({ logId }) {
  const [trace, setTrace] = useState(null);
  const [problem, setProblem] = useState(null); // 'missing' | 'failed'
  const [active, setActive] = useState(null);   // Set of category keys, null = all
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [showQueries, setShowQueries] = useState(false);
  const [wrapLines, setWrapLines] = useState(false);

  const [attempt, setAttempt] = useState(0); // bumped by "Try again"

  useEffect(() => {
    let cancelled = false;
    api.get(`/admin/traces/${encodeURIComponent(logId)}`)
      .then((res) => {
        if (cancelled) return;
        setTrace(res.data.data);
        setOpen(defaultOpen(res.data.data.steps || []));
      })
      .catch((err) => {
        if (!cancelled) setProblem(err.response?.status === 404 || err.response?.status === 400 ? 'missing' : 'failed');
      });
    return () => { cancelled = true; };
  }, [logId, attempt]);

  const retry = () => { setProblem(null); setAttempt((n) => n + 1); };

  useEffect(() => {
    if (!trace) return undefined;
    const previous = document.title;
    document.title = `Trace · ${trace.reportName || 'report'}`;
    return () => { document.title = previous; };
  }, [trace]);

  const steps = useMemo(() => trace?.steps || [], [trace]);
  const rewrites = useMemo(() => steps.filter((s) => s.data?.sqlRewrite?.segments), [steps]);

  // Bring the panel into view when it is opened.
  useEffect(() => {
    if (showQueries) document.getElementById('tv-queries')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [showQueries]);

  // One lowercase search string per step, built once.
  const haystacks = useMemo(() => steps.map((s) => `${s.title}\n${JSON.stringify(s.data ?? '')}`.toLowerCase()), [steps]);

  const counts = useMemo(() => {
    const c = {};
    steps.forEach((s) => { c[s.category] = (c[s.category] || 0) + 1; });
    return c;
  }, [steps]);

  const q = query.trim().toLowerCase();
  const visible = useMemo(
    () => steps.filter((s, i) => (!active || active.has(s.category)) && (!q || haystacks[i].includes(q))),
    [steps, haystacks, active, q],
  );

  // While searching, open the matches so the matching text is on screen.
  const searchOpen = useMemo(() => (q.length >= 2 && visible.length <= 25 ? new Set(visible.map((s) => s.seq)) : null), [q, visible]);
  const isOpen = (seq) => open.has(seq) || (searchOpen ? searchOpen.has(seq) : false);

  const toggle = (seq) => setOpen((prev) => {
    const next = new Set(prev);
    if (isOpen(seq)) next.delete(seq); else next.add(seq);
    return next;
  });
  const toggleCategory = (key) => setActive((prev) => {
    const next = new Set(prev || []);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next.size ? next : null;
  });

  const downloadPdf = async () => {
    setBusy(true);
    try { await downloadTracePdf(api, logId, trace?.reportName); }
    catch (err) { toast.error(err.response?.status === 404 ? 'No trace is stored for this log entry.' : 'Could not download the PDF.'); }
    finally { setBusy(false); }
  };
  const downloadJson = () => {
    saveBlob(new Blob([JSON.stringify(trace, null, 2)], { type: 'application/json' }), fallbackTraceName(trace?.reportName, 'json'));
  };

  if (problem) {
    return (
      <div className="tv-page" dir="ltr" lang="en">
        <div className="tv-card tv-empty">
          <h2>{problem === 'missing' ? 'This trace is not available' : 'Could not load the trace'}</h2>
          <p>
            {problem === 'missing'
              ? 'A trace is only recorded for reports run while Debug is enabled for the user (Users → select the user → Enable Debug). This log entry has none.'
              : 'Something went wrong while loading it. Please try again.'}
          </p>
          <div className="tv-actions">
            <Link className="tv-btn" to="/admin/logs">Back to Report Logs</Link>
            {problem === 'failed' && <button type="button" className="tv-btn tv-btn--ghost" onClick={retry}>Try again</button>}
          </div>
        </div>
      </div>
    );
  }
  if (!trace) return <div className="tv-page" dir="ltr" lang="en"><PanelSkeleton fields={3} /></div>;

  const failed = trace.status === 'failed';
  const running = trace.status === 'running';
  const sm = trace.summary || {};
  const facts = [
    ['Report', trace.reportPath],
    ['Format / action', `${String(trace.format || '').toUpperCase()} · ${trace.action === 'preview' ? 'Generate (open)' : trace.action === 'download' ? 'Print (download)' : trace.action || '—'}`],
    ['Portal user', trace.portalUser],
    ['FLEXCUBE user', trace.flexcubeUser],
    ['Role / language', [trace.assignmentRole, trace.reportLanguage].filter(Boolean).join(' · ')],
    ['Engine', trace.engine],
    ['Started', fmtDateTime(trace.startedAt)],
    ['Duration', `${trace.durationMs ?? '—'} ms${trace.httpStatus ? ` · HTTP ${trace.httpStatus}` : ''}`],
  ].filter(([, v]) => v);
  const tiles = [
    [sm.steps, 'Steps'], [sm.apiCalls, 'API calls'], [sm.dbQueries, 'DB queries'],
    [sm.sqlRewrites, 'SQL rewrites'], [sm.restrictionsInjected, 'Filters added'], [sm.errors, 'Errors'],
  ];

  return (
    <div className="tv-page" dir="ltr" lang="en">
      <header className="tv-card tv-header">
        <div className="tv-title-row">
          <div>
            <h1 className="tv-title">Report debug trace</h1>
            <div className="tv-subtitle">{trace.reportName}</div>
          </div>
          <span className={`tv-status ${failed ? 'tv-status--bad' : running ? 'tv-status--run' : 'tv-status--ok'}`}>
            {failed ? 'FAILED' : running ? 'RUNNING' : 'SUCCESS'}
          </span>
        </div>

        <dl className="tv-facts">
          <div><dt>Trace ID</dt><dd><code>{trace.id}</code> <CopyButton text={trace.id} /></dd></div>
          {facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
        </dl>

        <div className="tv-tiles">
          {tiles.map(([n, label]) => (
            <div className={`tv-tile${label === 'Errors' && n ? ' tv-tile--bad' : ''}`} key={label}>
              <div className="tv-tile-n">{n ?? 0}</div>
              <div className="tv-tile-l">{label}</div>
            </div>
          ))}
        </div>

        <div className="tv-actions">
          <button type="button" className="tv-btn" onClick={downloadPdf} disabled={busy}><Icon name="download" /> Download PDF</button>
          <button type="button" className="tv-btn tv-btn--ghost" onClick={downloadJson}><Icon name="download" /> Download JSON</button>
          {rewrites.length > 0 && (
            <button type="button" className="tv-btn tv-btn--ghost" aria-expanded={showQueries} aria-controls="tv-queries" onClick={() => setShowQueries((v) => !v)}>
              ⇄ {showQueries ? 'Hide' : 'View'} original vs restricted SQL
            </button>
          )}
          <Link className="tv-btn tv-btn--ghost" to="/admin/logs">Back to Report Logs</Link>
        </div>
        <p className="tv-note">
          Passwords, tokens and authorization headers are redacted; very large payloads (report files, dataset XML, long
          row lists) are shortened. Database row contents are never recorded — only row counts.
        </p>
      </header>

      {showQueries && <QueriesPanel rewrites={rewrites} wrap={wrapLines} onWrap={setWrapLines} onClose={() => setShowQueries(false)} />}

      {trace.error && (
        <div className="tv-card tv-error" role="alert">
          <strong>The run failed:</strong> {trace.error.message}
          {trace.error.stack && (
            <details><summary>Stack trace</summary><pre>{trace.error.stack}</pre></details>
          )}
        </div>
      )}
      {trace.droppedSteps > 0 && (
        <div className="tv-card tv-warn" role="status">{trace.droppedSteps} further step(s) were not recorded (the trace hit its size limit).</div>
      )}

      <div className="tv-card tv-toolbar">
        <div className="tv-filters" role="group" aria-label="Filter steps by type">
          <button type="button" className={`tv-filter${active ? '' : ' is-on'}`} aria-pressed={!active} onClick={() => setActive(null)}>
            All <span>{steps.length}</span>
          </button>
          {CATEGORIES.filter((c) => counts[c.key]).map((c) => (
            <button
              type="button" key={c.key} aria-pressed={!!active?.has(c.key)}
              className={`tv-filter${active?.has(c.key) ? ' is-on' : ''}`} style={{ '--cat': c.color }}
              onClick={() => toggleCategory(c.key)}
            >
              {c.label} <span>{counts[c.key]}</span>
            </button>
          ))}
        </div>
        <div className="tv-search-row">
          <input
            type="search" className="tv-search" value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder="Search SQL, URLs, parameters, values…" aria-label="Search the trace"
          />
          <button type="button" className="tv-btn tv-btn--ghost" onClick={() => setOpen(new Set(visible.map((s) => s.seq)))}>Expand all</button>
          <button type="button" className="tv-btn tv-btn--ghost" onClick={() => setOpen(new Set())}>Collapse all</button>
        </div>
        <div className="tv-muted" aria-live="polite">Showing {visible.length} of {steps.length} steps</div>
      </div>

      <div className="tv-timeline">
        {visible.map((s) => <StepCard key={s.seq} step={s} open={isOpen(s.seq)} onToggle={() => toggle(s.seq)} />)}
        {!visible.length && <p className="tv-muted">No steps match.</p>}
      </div>
    </div>
  );
}
