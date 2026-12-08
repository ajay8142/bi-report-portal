// ============================================================
//  traceService.js
//  Per-request "debug trace" for a report run.
//
//  When an admin has turned Debug on for a user (USERS.DEBUG_ENABLED),
//  clientController.runReport creates a Trace for each report that user runs and
//  runs the whole request inside it (AsyncLocalStorage). From then on every
//  layer can add to it without any plumbing:
//
//    - installAxiosTracing() records every outbound HTTP call (BI Publisher
//      SOAP, ReportingTool REST) with its request and response,
//    - config/db.js records every Oracle query (SQL, binds, row count, time),
//    - the controller and the restriction engine add explicit steps for the
//      decisions only they know about: how parameters were resolved, what the
//      report's own SQL was, and exactly how restrictions were spliced into it.
//
//  Outside a traced request every helper is a cheap no-op, so a normal run
//  pays nothing. Data arguments may be passed as a function (a "thunk") so
//  expensive descriptions are only built when a trace is actually active.
//
//  A finished trace is serialised with toJSON() and the controller saves it on
//  the run's AUDIT_LOGS row (TRACE_REPORT), where admins view it from Report
//  Logs. Credentials are redacted and large payloads truncated before anything
//  is recorded — see sanitize().
// ============================================================

const { AsyncLocalStorage } = require('async_hooks');
const crypto = require('crypto');

// Pretty-printing is a nicety: if the package is somehow missing, traces still
// work and simply show the SQL as it was written.
let sqlFormatter = null;
try { sqlFormatter = require('sql-formatter'); } catch { /* optional */ }

const als = new AsyncLocalStorage();

// ---------- limits ----------
const MAX_STEPS     = 1500;         // per trace
const MAX_STRING    = 12000;        // any string
const MAX_SQL       = 40000;        // strings under a key that mentions "sql"
const MAX_ARRAY     = 100;
const MAX_DEPTH     = 8;
const RAW_DATA_KEEP = 1500;         // chars of a SOAP reportRawData skeleton to keep
// The focused evidence block keeps whole allowed-value lists and long bind values.
const EVIDENCE_LIMITS = { maxArray: 5000, maxString: 60000 };
const MAX_EVIDENCE_DATASETS = 60;

// ---------- sanitising: redact secrets, cap sizes ----------
// Matches key names like password, userPassword, secret, token, authorization,
// cookie, api_key — but not e.g. SOAP's byPassCache (must END in "pass").
const SENSITIVE_KEY = /(pass(word|wd)?|pwd)$|secret|token|authorization|cookie|api[-_]?key/i;
const REDACTED = '[REDACTED]';

function envSecrets() {
  return ['BIP_PASSWORD', 'REPORTING_TOOL_PASSWORD', 'DB_PASSWORD', 'JWT_SECRET']
    .map((k) => process.env[k])
    .filter((v) => typeof v === 'string' && v.length >= 6);
}

function truncate(str, max) {
  if (str.length <= max) return str;
  return `${str.slice(0, max)}\n… [truncated: showing ${max} of ${str.length} characters]`;
}

// ---------- SQL layout ----------
// Reports are written by many hands: one-liners, tab-indented, shouty, ragged.
// A trace lays every query out the same way (one clause per line, one column or
// table per line, AND/OR leading each condition, nested queries indented) so the
// restriction that was spliced in is easy to see.
const SQL_FORMAT = {
  language: 'plsql',
  keywordCase: 'upper',
  tabWidth: 2,
  linesBetweenQueries: 1,
  expressionWidth: 72,
  logicalOperatorNewline: 'before',
  paramTypes: { named: [':'] },
};
const MAX_FORMAT_SQL = 60000;
const squash = (s) => s.replace(/\s+/g, '').toLowerCase();
const isSpace = (ch) => /\s/.test(ch);

// Formatting may change only whitespace and keyword case. If the formatter ever
// does anything else (or can't parse the text) the SQL is returned untouched.
function formatSql(sql) {
  if (!sqlFormatter || typeof sql !== 'string' || !sql.trim() || sql.length > MAX_FORMAT_SQL) return sql;
  try {
    const out = sqlFormatter.format(sql, SQL_FORMAT).trim();
    return squash(out) === squash(sql) ? out : sql;
  } catch { return sql; }
}

// Same, for SQL held as [{text, inserted?}] pieces: lays the whole statement out
// and carries the "inserted" marking across, character for character. The
// formatter only moves whitespace, so the n-th visible character after
// formatting is the n-th visible character before it.
function formatSegments(segments) {
  if (!Array.isArray(segments) || !segments.length) return segments;
  const raw = segments.map((s) => s.text).join('');
  const formatted = formatSql(raw);
  if (formatted === raw) return segments;

  const marks = [];
  for (const seg of segments) for (let i = 0; i < seg.text.length; i++) if (!isSpace(seg.text[i])) marks.push(!!seg.inserted);
  const own = new Array(formatted.length).fill(null);
  let seen = 0;
  for (let i = 0; i < formatted.length; i++) if (!isSpace(formatted[i])) own[i] = marks[seen++];
  if (seen !== marks.length) return segments; // not the same text after all

  // Whitespace counts as inserted only when it sits between two inserted characters.
  const nextVisible = new Array(formatted.length).fill(null);
  for (let i = formatted.length - 1, next = null; i >= 0; i--) { if (own[i] !== null) next = own[i]; nextVisible[i] = next; }
  const out = [];
  for (let i = 0, prev = null; i < formatted.length; i++) {
    if (own[i] !== null) prev = own[i];
    const inserted = own[i] !== null ? own[i] : prev === true && nextVisible[i] === true;
    const last = out[out.length - 1];
    if (last && !!last.inserted === inserted) last.text += formatted[i];
    else out.push(inserted ? { text: formatted[i], inserted: true } : { text: formatted[i] });
  }
  return out;
}

const unescapeXml = (x) => x.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const escapeXml = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Keeps an XML document's structure but hides every text value: <A>secret</A> -> <A>…</A>
function maskXmlText(xml) {
  return String(xml).replace(/>([^<]+)</g, (m, text) => (text.trim() ? '>…<' : m));
}

// Report rows are customer data: a trace records how many there were, never what they said.
const rowsOmitted = (n) => `[${n} rows — row contents are never recorded]`;

// Applies every text-level rule to one string.
function scrubString(input, max = MAX_STRING) {
  let s = input;
  // SOAP credentials: <v2:password>…</v2:password>
  s = s.replace(/(<(?:\w+:)?(?:password|pwd)>)[^<]*(<\/(?:\w+:)?(?:password|pwd)>)/gi, `$1${REDACTED}$2`);
  // Any secret that lives in our own environment, wherever it shows up.
  for (const secret of envSecrets()) {
    if (s.includes(secret)) s = s.split(secret).join(REDACTED);
  }
  // Report bytes / zipped catalog objects: long base64 element bodies.
  s = s.replace(/>([A-Za-z0-9+/=\r\n]{300,})</g, (_, b64) => `>[base64 data omitted: ${b64.length} characters]<`);
  // The restricted dataset XML handed to BI Publisher holds report ROWS. Its
  // structure helps debugging; its values are not ours to record.
  s = s.replace(/(<(?:\w+:)?reportRawData>)([\s\S]*?)(<\/(?:\w+:)?reportRawData>)/g, (_, open, body, close) => {
    const skeleton = escapeXml(maskXmlText(unescapeXml(body)).slice(0, RAW_DATA_KEEP));
    return `${open}${skeleton}\n… [dataset XML: ${body.length} characters in total; values hidden — row contents are never recorded]${close}`;
  });
  return truncate(s, max);
}

// `limits` ({maxArray, maxString}) lets the focused "evidence" block keep whole
// value lists, which the generic step data caps at MAX_ARRAY items.
function sanitize(value, key = '', depth = 0, seen = new WeakSet(), limits = null) {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'boolean' || t === 'number') return value;
  if (t === 'bigint') return value.toString();
  if (t === 'function' || t === 'symbol') return undefined;
  if (t === 'string') {
    const isSql = /sql/i.test(key) || key === 'text';
    return scrubString(key === 'sql' ? formatSql(value) : value, isSql ? MAX_SQL : (limits?.maxString || MAX_STRING));
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? String(value) : value.toISOString();
  if (Buffer.isBuffer(value)) return `[binary data: ${value.length} bytes]`;
  if (value instanceof Error) return { name: value.name, message: scrubString(String(value.message)), code: value.code };
  if (depth >= MAX_DEPTH) return '[…nested too deeply]';
  if (seen.has(value)) return '[circular]';
  seen.add(value);

  if (value instanceof Set) value = [...value];
  if (Array.isArray(value)) {
    if (/^rows$/i.test(key)) return rowsOmitted(value.length);
    const maxArray = limits?.maxArray || MAX_ARRAY;
    const out = value.slice(0, maxArray).map((v) => sanitize(v, key, depth + 1, seen, limits));
    if (value.length > maxArray) out.push(`… ${value.length - maxArray} more items`);
    return out;
  }
  if (typeof value.toJSON === 'function' && !(value instanceof Map)) {
    try { return sanitize(value.toJSON(), key, depth, seen, limits); } catch { /* fall through */ }
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (k.startsWith('__')) continue; // internal bookkeeping (e.g. axios config.__traceHandle)
    out[k] = SENSITIVE_KEY.test(k) && v != null && typeof v !== 'object' ? REDACTED : sanitize(v, k, depth + 1, seen, limits);
  }
  return out;
}

// SOAP responses arrive as one long line of XML — indent it so it can be read.
// Text that already has line breaks is left alone.
function prettyXml(xml) {
  if (xml.split('\n').length > 3) return xml;
  let depth = 0;
  return xml.replace(/>\s*</g, '>\n<').split('\n').map((ln) => {
    if (/^<\//.test(ln)) depth = Math.max(0, depth - 1);
    const out = `${'  '.repeat(depth)}${ln}`;
    if (/^<[^!?/]/.test(ln) && !/\/>$/.test(ln) && !/<\/[^>]+>$/.test(ln)) depth++;
    return out;
  }).join('\n');
}

// HTTP bodies arrive as strings (SOAP XML, stringified JSON), parsed objects or
// Buffers. JSON text is parsed so the key-based redaction can reach inside it.
function sanitizeBody(body, contentType = '') {
  if (body === undefined || body === null || body === '') return body;
  const ct = String(contentType).toLowerCase();
  if (Buffer.isBuffer(body) || body instanceof ArrayBuffer) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
    if (/json|xml|text|html/.test(ct) && buf.length <= MAX_STRING * 2) return sanitizeBody(buf.toString('utf8'), ct);
    return `[binary data: ${buf.length} bytes${ct ? `, ${ct.split(';')[0]}` : ''}]`;
  }
  if (typeof body === 'string') {
    const trimmed = body.trimStart();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try { return sanitize(JSON.parse(body)); } catch { /* not JSON — treat as text */ }
    }
    const text = scrubString(body);
    return trimmed.startsWith('<') ? prettyXml(text) : text;
  }
  return sanitize(body);
}

function sanitizeHeaders(headers) {
  if (!headers) return {};
  const plain = typeof headers.toJSON === 'function' ? headers.toJSON() : headers;
  const out = {};
  for (const [k, v] of Object.entries(plain)) {
    if (v === undefined || v === null || typeof v === 'function') continue;
    out[k] = SENSITIVE_KEY.test(k) ? REDACTED : sanitize(v, k);
  }
  return out;
}

function sizeOf(body) {
  if (body === undefined || body === null) return 0;
  if (Buffer.isBuffer(body)) return body.length;
  if (body instanceof ArrayBuffer) return body.byteLength;
  if (typeof body === 'string') return Buffer.byteLength(body);
  try { return Buffer.byteLength(JSON.stringify(body)); } catch { return undefined; }
}

// ---------- the Trace ----------
const NOOP_HANDLE = Object.freeze({
  end() {}, fail() {}, setTitle() {}, active: false,
});

class Trace {
  constructor(meta) {
    this.id = crypto.randomUUID();
    this.userId = meta.userId;
    this.meta = sanitize(meta.info || {});
    this.startedAtMs = Date.now();
    this.endedAtMs = null;
    this.status = 'running';
    this.httpStatus = null;
    this.steps = [];
    this.droppedSteps = 0;
    this.error = null;
    this._seq = 0;
    // The focused record the trace PDF is built from (see evidence()).
    this.evidenceData = { parameters: null, restrictedValues: null, datasets: [] };
  }

  _build(category, title, data, level) {
    if (this.steps.length >= MAX_STEPS) { this.droppedSteps++; return null; }
    const now = Date.now();
    const step = {
      seq: ++this._seq,
      category,
      title: scrubString(String(title), 300),
      level: level || 'info',
      at: new Date(now).toISOString(),
      offsetMs: now - this.startedAtMs,
      durationMs: null,
      data: sanitize(typeof data === 'function' ? data() : data) || {},
    };
    this.steps.push(step);
    return step;
  }

  // A point-in-time event.
  step(category, title, data, opts = {}) {
    this._build(category, title, data, opts.level);
  }

  // A step with a duration: call end()/fail() when the work finishes.
  begin(category, title, data) {
    const step = this._build(category, title, data, 'info');
    if (!step) return NOOP_HANDLE;
    const startedAt = Date.now();
    let done = false;
    const finish = (extra, level, newTitle) => {
      if (done) return;
      done = true;
      step.durationMs = Date.now() - startedAt;
      if (extra) Object.assign(step.data, sanitize(typeof extra === 'function' ? extra() : extra));
      if (level) step.level = level;
      if (newTitle) step.title = scrubString(String(newTitle), 300);
    };
    return {
      active: true,
      end: (extra, opts = {}) => finish(extra, opts.level, opts.title),
      fail: (err, extra, opts = {}) => {
        const info = {
          error: {
            name: err?.name,
            code: err?.code,
            message: scrubString(String(err?.message || err)),
          },
        };
        finish(() => ({ ...info, ...(typeof extra === 'function' ? extra() : extra) }), 'error', opts.title);
      },
      setTitle: (newTitle) => { step.title = scrubString(String(newTitle), 300); },
    };
  }

  // Records the facts the trace PDF is built from, apart from the step timeline
  // (which keeps every API call and query for the in-app viewer):
  //   'parameters'       the values the browser sent and what the query was bound with
  //   'restrictedValues' the allowed values resolved per restriction dimension
  //   'dataset'          one report query: original SQL, restricted SQL, how the
  //                      restriction was applied, binds, timings (one per dataset)
  // Callers supply their own timestamp (`at`) and timings (`*Ms`) because they
  // measure the work; anything missing is stamped with the time of recording.
  // Whole value lists are kept (up to EVIDENCE_LIMITS), unlike step data.
  evidence(kind, data) {
    const value = sanitize(typeof data === 'function' ? data() : data, '', 0, new WeakSet(), EVIDENCE_LIMITS) || {};
    if (!value.at) value.at = new Date().toISOString();
    if (kind === 'dataset') {
      if (this.evidenceData.datasets.length < MAX_EVIDENCE_DATASETS) this.evidenceData.datasets.push(value);
    } else if (kind === 'parameters' || kind === 'restrictedValues') {
      this.evidenceData[kind] = value;
    }
  }

  // Adds facts learned mid-run (e.g. the resolved FLEXCUBE user) to the header.
  annotate(extra) {
    this.meta = { ...this.meta, ...sanitize(extra) };
  }

  // Records the error that ended the run (kept separately so the viewer can
  // lead with it) and adds it to the timeline.
  fail(err, context) {
    const upstream = err?.response?.data;
    this.error = sanitize({
      message: err?.message || String(err),
      code: err?.code,
      upstreamStatus: err?.response?.status,
      upstream: upstream === undefined ? undefined : sanitizeBody(upstream, err?.response?.headers?.['content-type']),
      stack: typeof err?.stack === 'string' ? err.stack.split('\n').slice(0, 8).join('\n') : undefined,
    });
    this.step('error', context || 'Report run failed', { ...this.error }, { level: 'error' });
  }

  finish(httpStatus) {
    if (this.endedAtMs) return;
    this.endedAtMs = Date.now();
    this.httpStatus = httpStatus ?? null;
    this.status = this.error || (httpStatus && httpStatus >= 400) ? 'failed' : 'success';
    for (const s of this.steps) {
      if (s.durationMs === null && s.category === 'api') s.level = s.level === 'error' ? 'error' : 'warn';
    }
  }

  summary() {
    const count = (pred) => this.steps.filter(pred).length;
    const apiSteps = this.steps.filter((s) => s.category === 'api');
    return {
      steps: this.steps.length + this.droppedSteps,
      apiCalls: apiSteps.length,
      apiFailures: apiSteps.filter((s) => s.level === 'error').length,
      dbQueries: count((s) => s.category === 'db'),
      sqlRewrites: count((s) => s.category === 'restriction' && s.data?.sqlRewrite),
      restrictionsInjected: this.steps
        .filter((s) => s.category === 'restriction' && s.data?.sqlRewrite)
        .reduce((n, s) => n + (Array.isArray(s.data.appliedFilters) ? s.data.appliedFilters.length : 0), 0),
      errors: count((s) => s.level === 'error'),
    };
  }

  toJSON() {
    const end = this.endedAtMs || Date.now();
    return {
      id: this.id,
      status: this.status,
      httpStatus: this.httpStatus,
      startedAt: new Date(this.startedAtMs).toISOString(),
      endedAt: this.endedAtMs ? new Date(this.endedAtMs).toISOString() : null,
      durationMs: end - this.startedAtMs,
      ...this.meta,
      summary: this.summary(),
      error: this.error,
      droppedSteps: this.droppedSteps,
      evidence: this.evidenceData,
      steps: this.steps,
    };
  }
}

// A new, empty trace for one report run.
function create(meta) {
  return new Trace(meta);
}

// ---------- ambient helpers (no-ops when no trace is active) ----------
const current = () => als.getStore() || null;
const active = () => !!als.getStore();
const run = (trace, fn) => als.run(trace, fn);
const step = (category, title, data, opts) => { const t = current(); if (t) t.step(category, title, data, opts); };
const begin = (category, title, data) => { const t = current(); return t ? t.begin(category, title, data) : NOOP_HANDLE; };
const annotate = (extra) => { const t = current(); if (t) t.annotate(extra); };
const evidence = (kind, data) => { const t = current(); if (t) t.evidence(kind, data); };
const fail = (err, context) => { const t = current(); if (t) t.fail(err, context); };

// ---------- axios: record every outbound HTTP call ----------
function soapOperation(data) {
  if (typeof data !== 'string') return null;
  const m = /<(?:\w+:)?Body>\s*<(?:\w+:)?(\w+)/i.exec(data);
  return m ? m[1] : null;
}

function describeRequest(axios, config) {
  let url;
  try { url = axios.getUri(config); } catch { url = `${config.baseURL || ''}${config.url || ''}`; }
  const headers = sanitizeHeaders(config.headers);
  return {
    method: String(config.method || 'get').toUpperCase(),
    url,
    headers,
    body: sanitizeBody(config.data, headers['Content-Type'] || headers['content-type']),
    bodyBytes: sizeOf(config.data),
    timeoutMs: config.timeout || undefined,
  };
}

// ReportingTool's restricted-rows answer is {data: {datasetName: [row, row, …]}}.
function maskRowMap(body) {
  const data = body && typeof body === 'object' ? body.data : null;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return body;
  const masked = {};
  for (const [name, rows] of Object.entries(data)) masked[name] = Array.isArray(rows) ? rowsOmitted(rows.length) : rows;
  return { ...body, data: masked };
}

function describeResponse(res) {
  const ct = res.headers?.['content-type'];
  const body = sanitizeBody(res.data, ct);
  return {
    status: res.status,
    statusText: res.statusText,
    headers: sanitizeHeaders(res.headers),
    body: /restricted-rows/.test(res.config?.url || '') ? maskRowMap(body) : body,
    bodyBytes: sizeOf(res.data),
  };
}

function installAxiosTracing(axios) {
  if (axios.__reportTraceInstalled) return;
  axios.__reportTraceInstalled = true;

  axios.interceptors.request.use((config) => {
    const t = current();
    if (t) {
      const method = String(config.method || 'get').toUpperCase();
      let path = config.url || '';
      try { path = new URL(axios.getUri(config)).pathname; } catch { /* keep raw */ }
      config.__traceHandle = t.begin('api', `${method} ${path}`, { request: { method } });
    }
    return config;
  });

  const finishCall = (config, response, err) => {
    const handle = config?.__traceHandle;
    if (!handle) return;
    // By now axios has serialised the body and added its own headers, so this is
    // what actually went over the wire.
    const request = describeRequest(axios, config);
    const op = soapOperation(typeof config.data === 'string' ? config.data : '');
    const base = { request, ...(op ? { soapOperation: op } : {}) };
    let path = request.url;
    try { path = new URL(request.url).pathname; } catch { /* keep */ }
    const label = `${request.method} ${path}${op ? ` · ${op}` : ''}`;
    if (err) {
      handle.fail(err, () => ({ ...base, ...(response ? { response: describeResponse(response) } : {}) }),
        { title: `${label} → ${response ? response.status : (err.code || 'no response')}` });
    } else {
      handle.end(() => ({ ...base, response: describeResponse(response) }),
        { level: response.status >= 400 ? 'error' : 'info', title: `${label} → ${response.status}` });
    }
  };

  axios.interceptors.response.use(
    (res) => { finishCall(res.config, res, null); return res; },
    (err) => { finishCall(err.config, err.response, err); return Promise.reject(err); }
  );
}

module.exports = {
  create,
  // ambient
  run, current, active, step, begin, annotate, fail, evidence,
  // axios
  installAxiosTracing,
  // exported for tests / reuse
  sanitize, sanitizeBody, scrubString, maskXmlText, formatSql, formatSegments,
};
