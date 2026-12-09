// ============================================================
//  tracePdf.js
//  Renders a debug trace (traceService.Trace#toJSON) as a PDF with PDFKit.
//
//  Deliberately focused. The PDF holds only what is needed to see how a report
//  was restricted, each part with its timestamp and execution time:
//    1. the parameter values sent (browser -> value the query was bound with)
//    2. the allowed (restricted) values resolved for the user, per dimension
//    3. per query: the original SQL, the restricted SQL, how the restriction
//       was applied, and the binds used
//  It is built from trace.evidence (traceService.Trace#evidence). The full
//  step-by-step timeline (every API call and database query) is not in the
//  PDF; the in-app trace viewer still shows it.
//
//  Code (SQL text) is set in a fixed-width font on a shaded block that is
//  wrapped by hand, so page breaks are predictable and the text the restriction
//  engine spliced into a query can be highlighted in colour.
//
//  PDFKit's built-in fonts only cover Latin-1, so anything beyond that is
//  written as a \uXXXX escape rather than silently turning into garbage.
// ============================================================

const PDFDocument = require('pdfkit');

const PAGE = { w: 595.28, h: 841.89 };
const M = 40;                       // left/right/top margin
const BOTTOM = PAGE.h - 52;         // lowest y a content line may reach
const CW = PAGE.w - M * 2;          // content width

const C = {
  ink: '#1f2933', muted: '#6b7785', faint: '#9aa5b1', line: '#d9dee5', band: '#f1f4f8',
  navy: '#1E3A5F', code: '#f5f7fa', codeInk: '#24292f',
  green: '#157a36', greenBg: '#cdeed6', red: '#c62828', redBg: '#fdecea', amber: '#9a6700', amberBg: '#fff4d6',
};

const RESTRICTION_COLOR = '#2e7d32';

// ---------- text helpers ----------
// The built-in fonts are WinAnsi (Windows-1252): Latin-1 plus these typographic
// characters. A few common symbols outside it get a plain-text stand-in.
const WIN_ANSI_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
const STAND_INS = { '→': '->', '←': '<-', '↔': '<->', '≥': '>=', '≤': '<=', '≠': '!=', '✓': 'ok', '✔': 'ok', '✗': 'x', '✘': 'x', '×': 'x' };
function safe(v) {
  return String(v ?? '')
    .replace(/\r/g, '')
    .replace(/\t/g, '  ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/[^\u0000-ÿ]/g, (ch) => {
      if (WIN_ANSI_EXTRA.includes(ch)) return ch;
      if (STAND_INS[ch]) return STAND_INS[ch];
      return `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
    });
}

function fmtMs(ms) {
  if (ms === null || ms === undefined) return '';
  if (ms >= 60000) return `${(ms / 60000).toFixed(1)} min`;
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  return `${ms} ms`;
}

// ---------- renderer ----------
function renderTracePdf(trace) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: M, left: M, right: M, bottom: 52 },
      bufferPages: true,
      info: {
        Title: `Report trace — ${trace.reportName || 'report'}`,
        Subject: `Debug trace ${trace.id}`,
        Creator: 'Profinch Report Hub',
      },
    });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    let y = M;
    const need = (h) => { if (y + h > BOTTOM) { doc.addPage(); y = M; } };

    // Truncates a single line of text to fit `width` at the current font.
    const fit = (str, width) => {
      let s = safe(str).replace(/\s+/g, ' ');
      if (doc.widthOfString(s) <= width) return s;
      while (s.length > 1 && doc.widthOfString(`${s}...`) > width) s = s.slice(0, -1);
      return `${s}...`;
    };

    const setFont = (name, size, color) => { doc.font(name).fontSize(size).fillColor(color || C.ink); };

    // One line of text at an absolute position (never wraps / never auto-paginates).
    const line = (str, x, yy, opts = {}) => {
      doc.text(safe(str), x, yy, { lineBreak: false, ...opts });
    };

    const pill = (text, x, yy, color) => {
      setFont('Helvetica-Bold', 6.5, '#ffffff');
      const w = doc.widthOfString(text) + 8;
      doc.roundedRect(x, yy, w, 11, 2).fill(color);
      doc.fillColor('#ffffff');
      line(text, x + 4, yy + 2.6);
      return w;
    };

    // ---------- code blocks ----------
    const CODE_SIZE = 7.2;
    const CODE_LH = 9.2;
    const CHAR_W = 0.6 * CODE_SIZE; // Courier is fixed-pitch

    // runs: [{ text, ins? }] -> wrapped visual lines of [{ text, ins }] runs.
    function wrapRuns(runs, cols) {
      const chars = [];
      for (const r of runs) for (const ch of safe(r.text)) chars.push({ ch, ins: !!r.ins });
      const lines = [];
      let cur = [];
      const pushWrapped = (seg) => {
        let rest = seg;
        while (rest.length > cols) {
          let cut = cols;
          for (let i = cols; i > cols * 0.55; i--) {
            if (rest[i - 1].ch === ' ' || rest[i - 1].ch === ',') { cut = i; break; }
          }
          lines.push(rest.slice(0, cut));
          rest = rest.slice(cut);
        }
        lines.push(rest);
      };
      for (const c of chars) {
        if (c.ch === '\n') { pushWrapped(cur); cur = []; } else cur.push(c);
      }
      pushWrapped(cur);
      return lines.map((chs) => {
        const out = [];
        for (const c of chs) {
          const last = out[out.length - 1];
          if (last && last.ins === c.ins) last.text += c.ch; else out.push({ text: c.ch, ins: c.ins });
        }
        return out;
      });
    }

    function codeBlock(runs, indent) {
      const x0 = M + indent;
      const width = CW - indent;
      const cols = Math.floor((width - 10) / CHAR_W);
      const lines = wrapRuns(Array.isArray(runs) ? runs : [{ text: runs }], cols);
      y += 2;
      lines.forEach((runsInLine, i) => {
        need(CODE_LH + 8); // a block may continue onto the next page; each line carries its own shading
        const padTop = i === 0 ? 3 : 0;
        const padBottom = i === lines.length - 1 ? 3 : 0;
        doc.rect(x0, y - padTop, width, CODE_LH + padTop + padBottom).fill(C.code);
        let col = 0;
        for (const run of runsInLine) {
          const w = run.text.length * CHAR_W;
          if (run.ins) doc.rect(x0 + 5 + col * CHAR_W, y - 0.5, w, CODE_LH).fill(C.greenBg);
          setFont(run.ins ? 'Courier-Bold' : 'Courier', CODE_SIZE, run.ins ? C.green : C.codeInk);
          line(run.text, x0 + 5 + col * CHAR_W, y + 1.2);
          col += run.text.length;
        }
        y += CODE_LH;
      });
      y += 6;
    }

    // ---------- label / key-value rows ----------
    const KEY_W = 118;

    function label(text, indent) {
      need(38); // a label is always followed by content: keep at least the first lines of it on the same page
      setFont('Helvetica-Bold', 7.6, C.navy);
      line(text, M + indent, y);
      y += 11;
    }

    function kv(key, value, indent) {
      const x = M + indent;
      const vx = x + KEY_W;
      const vw = CW - indent - KEY_W;
      setFont('Helvetica', 8, C.ink);
      const text = safe(value);
      const h = Math.max(10, doc.heightOfString(text, { width: vw }));
      need(h + 2);
      setFont('Helvetica-Bold', 7.6, C.muted);
      line(fit(key, KEY_W - 6), x, y + 0.4);
      setFont('Helvetica', 8, C.ink);
      doc.text(text, vx, y, { width: vw });
      y += h + 2.5;
    }

    // A wrapped paragraph, optionally with a bullet.
    function para(text, indent, { color = C.ink, bold = false, bullet = false, size = 8 } = {}) {
      const x = M + indent + (bullet ? 10 : 0);
      const w = CW - indent - (bullet ? 10 : 0);
      setFont(bold ? 'Helvetica-Bold' : 'Helvetica', size, color);
      const t = safe(text);
      const h = Math.max(10, doc.heightOfString(t, { width: w }));
      need(h + 3);
      if (bullet) { setFont('Helvetica', size, C.muted); line('•', M + indent, y); }
      setFont(bold ? 'Helvetica-Bold' : 'Helvetica', size, color);
      doc.text(t, x, y, { width: w });
      y += h + 3;
    }

    // A tinted call-out box (warnings, failures).
    function notice(title, text, fg, bg) {
      setFont('Helvetica', 8.2, fg);
      const body = safe(text);
      const h = doc.heightOfString(body, { width: CW - 20 }) + 24;
      need(h + 6);
      doc.roundedRect(M, y, CW, h, 4).fill(bg);
      setFont('Helvetica-Bold', 8.4, fg);
      line(title, M + 10, y + 6);
      setFont('Helvetica', 8.2, fg);
      doc.text(body, M + 10, y + 18, { width: CW - 20 });
      y += h + 8;
    }

    const clip = (str, max) => {
      const t = String(str ?? '');
      return t.length > max ? `${t.slice(0, max)} … (+${t.length - max} more characters)` : t;
    };
    const list = (arr) => (Array.isArray(arr) ? arr.map(String).join(', ') : String(arr ?? ''));
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

    // "2026-12-08T10:15:30.123Z" -> "2026-12-08 10:15:30.123 UTC"
    function fmtTs(iso) {
      if (!iso) return '';
      const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2}(?:\.\d+)?)Z?$/.exec(String(iso));
      return m ? `${m[1]} ${m[2]} UTC` : String(iso);
    }

    // One muted line of "label value" facts — the timestamp / execution time of a section.
    function facts(items) {
      const text = items.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => `${k}: ${v}`).join('   |   ');
      if (text) para(text, 0, { color: C.muted, size: 7.6 });
    }

    function section(number, title) {
      need(70); // never leave a heading alone at the foot of a page
      y += 6;
      setFont('Helvetica-Bold', 12, C.navy);
      line(`${number}. ${title}`, M, y);
      y += 17;
      doc.moveTo(M, y - 3).lineTo(M + CW, y - 3).lineWidth(0.6).stroke(C.line);
      y += 3;
    }

    const evidence = trace.evidence || null;

    // ================= header =================
    doc.rect(0, 0, PAGE.w, 64).fill(C.navy);
    setFont('Helvetica-Bold', 17, '#ffffff');
    line('Report trace', M, 16);
    setFont('Helvetica', 9, '#c9d6e6');
    line(fit(trace.reportName || trace.reportPath || '', CW - 90), M, 40);
    const ok = trace.status === 'success';
    const stColor = ok ? '#2e7d32' : trace.status === 'failed' ? '#c62828' : '#9a6700';
    setFont('Helvetica-Bold', 9, '#ffffff');
    const stText = (trace.status || 'unknown').toUpperCase();
    const stW = doc.widthOfString(stText) + 16;
    doc.roundedRect(PAGE.w - M - stW, 20, stW, 18, 9).fill(stColor);
    doc.fillColor('#ffffff');
    line(stText, PAGE.w - M - stW + 8, 25);
    y = 80;

    [
      ['Report', trace.reportPath],
      ['User', [trace.portalUser, trace.flexcubeUser && `FLEXCUBE: ${trace.flexcubeUser}`].filter(Boolean).join('  ·  ')],
      ['Started', fmtTs(trace.startedAt)],
      ['Total execution time', `${fmtMs(trace.durationMs)}${trace.httpStatus ? `  ·  HTTP ${trace.httpStatus}` : ''}`],
    ].filter(([, v]) => v).forEach(([k, v]) => kv(k, v, 0));
    y += 4;

    if (trace.error) notice('The run failed', trace.error.message || 'Unknown error', C.red, C.redBg);

    if (!evidence) {
      notice(
        'No details recorded',
        'This trace was recorded before parameter, restricted-value and query details were captured, so there is nothing to show here. '
        + 'Run the report again with Debug on to capture them.',
        C.amber, C.amberBg
      );
    }

    // ================= 1. parameters =================
    if (evidence) {
      const pv = evidence.parameters;
      section(1, 'Parameter values sent');
      if (!pv || !(pv.items || []).length) {
        para('No parameters were recorded for this run.', 0, { color: C.muted });
      } else {
        facts([
          ['Received at', fmtTs(pv.at)],
          ['"All" selections resolved in', pv.resolveMs ? fmtMs(pv.resolveMs) : null],
        ]);
        y += 2;
        const COLS = [
          { title: 'Parameter', w: 120 },
          { title: 'Sent by the browser', w: 130 },
          { title: 'Value used in the query', w: 190 },
          { title: 'Note', w: CW - 120 - 130 - 190 },
        ];
        const colX = [];
        COLS.reduce((acc, c) => { colX.push(acc); return acc + c.w; }, M);
        const header = () => {
          need(40);
          doc.rect(M, y, CW, 15).fill(C.navy);
          setFont('Helvetica-Bold', 7.4, '#ffffff');
          COLS.forEach((c, i) => line(c.title, colX[i] + 5, y + 4));
          y += 15;
        };
        header();
        (pv.items || []).forEach((it, idx) => {
          const sent = it.sentByBrowser === null || it.sentByBrowser === undefined
            ? '(not sent — added by the server)'
            : (it.sentByBrowser.length ? list(it.sentByBrowser) : '(empty)');
          let used;
          if (it.usedInQuery === undefined) used = '(no value)';
          else if (it.usedInQuery === null) used = it.expandedFromAll ? 'NULL' : '(no value)';
          else used = String(it.usedInQuery);
          const note = it.setByServer ? 'Set by the server'
            : it.expandedFromAll ? (it.usedInQuery === null ? 'All → NULL (no filter)' : `All → ${plural(it.usedInQueryCount || 0, 'value')}`)
            : (it.usedInQueryCount > 1 ? `${it.usedInQueryCount} values` : '');
          const cells = [it.name, clip(sent, 300), clip(used, 420), note].map(safe);
          setFont('Helvetica', 7.6, C.ink);
          const h = Math.max(...cells.map((t, i) => doc.heightOfString(t, { width: COLS[i].w - 10 }))) + 7;
          if (y + h > BOTTOM) { doc.addPage(); y = M; header(); }
          if (idx % 2 === 0) doc.rect(M, y, CW, h).fill(C.band);
          cells.forEach((t, i) => {
            setFont(i === 0 ? 'Helvetica-Bold' : 'Helvetica', 7.6, i === 3 ? C.muted : C.ink);
            doc.text(t, colX[i] + 5, y + 3.5, { width: COLS[i].w - 10 });
          });
          y += h;
        });
        y += 6;
      }

      // ================= 2. restricted values =================
      const rv = evidence.restrictedValues;
      section(2, 'Restricted values (what this user is allowed to see)');
      if (!rv) {
        para('No restriction values were resolved in this run.', 0, { color: C.muted });
      } else {
        facts([
          ['Resolved at', fmtTs(rv.at)],
          ['Execution time', fmtMs(rv.durationMs)],
          ['FLEXCUBE user', rv.flexcubeUser],
          ['Roles', (rv.roles || []).length ? list(rv.roles) : '(none)'],
        ]);
        y += 2;
        (rv.dimensions || []).forEach((d) => {
          need(60);
          doc.rect(M, y, CW, 16).fill(C.band);
          doc.rect(M, y, 3, 16).fill(RESTRICTION_COLOR);
          setFont('Helvetica-Bold', 8.6, C.ink);
          line(fit(d.dimension, CW - 150), M + 9, y + 4);
          setFont('Helvetica', 7.2, C.muted);
          const meta = [d.at && fmtTs(d.at), d.durationMs !== undefined && d.durationMs !== null ? fmtMs(d.durationMs) : null].filter(Boolean).join('  ·  ');
          line(meta, M + CW - doc.widthOfString(safe(meta)) - 6, y + 4.6);
          y += 21;
          para(d.outcome || '', 6, { color: C.ink });
          if (d.source) kv('Resolved from', d.source, 6);
          if (Array.isArray(d.allowedValues)) {
            kv('Allowed values', plural(d.allowedValueCount ?? d.allowedValues.length, 'value'), 6);
            if (d.allowedValues.length) codeBlock(list(d.allowedValues), 6);
          }
          y += 4;
        });
      }

      // ================= 3. queries =================
      const datasets = evidence.datasets || [];
      if (!datasets.length) {
        section(3, 'Queries');
        para('No query was recorded for this run.', 0, { color: C.muted });
      }
      datasets.forEach((ds, i) => {
        section(3 + i, `Query — ${ds.name}`);
        facts([
          ['Started at', fmtTs(ds.at)],
          ['Restricted query built in', ds.restrictMs !== null && ds.restrictMs !== undefined ? fmtMs(ds.restrictMs) : null],
          ['Database execution', ds.executeMs !== null && ds.executeMs !== undefined ? fmtMs(ds.executeMs) : null],
          ['Total', fmtMs(ds.totalMs)],
          ['Rows returned', ds.rowCount !== undefined ? String(ds.rowCount) : null],
        ]);
        if (ds.error) notice('This query failed', ds.error, C.red, C.redBg);
        y += 2;

        const binds = Object.entries(ds.parameterBinds || {});
        label('Parameter values this query was run with', 0);
        if (!binds.length) para('The query uses no report parameters.', 8, { color: C.muted });
        binds.forEach(([name, v]) => kv(`:${name}`, v === null ? 'NULL' : clip(v, 400), 8));
        y += 3;

        label('Original query (as stored in the report, laid out for reading)', 0);
        codeBlock(ds.originalSql || '(not available)', 8);

        if (ds.outcome === 'restricted' && Array.isArray(ds.segments)) {
          label(`Restricted query — text added by the restriction engine is highlighted in green (${plural(ds.insertedCount || 0, 'insertion')})`, 0);
          codeBlock(ds.segments.map((sg) => ({ text: sg.text, ins: !!sg.inserted })), 8);
        } else if (ds.outcome === 'unrestricted') {
          notice('Not restricted — the query ran as written', ds.reason || 'No restriction applied.', C.amber, C.amberBg);
        }

        // how the restriction was applied
        if (ds.outcome === 'restricted' || (ds.plan || []).length) {
          label('How the restriction was applied', 0);
          (ds.plan || []).forEach((n) => {
            if (n.applied) {
              const targets = (n.filters || []).map((f) => `${f.table}.${f.column}${f.synonymOf ? ` (synonym of ${f.synonymOf})` : ''}`).join(', ');
              para(`${n.dimension}: filtered on ${targets} — only ${plural(n.allowedValueCount ?? 0, 'allowed value')} (${n.mode || 'whitelist'} mode${n.nullPasses ? ', NULL passes' : ''})`, 8, { bullet: true });
            } else {
              para(`${n.dimension}: not applied — ${n.reason || ''}`, 8, { bullet: true, color: C.muted });
            }
          });
          (ds.blocks || []).forEach((b) => {
            para(`Query block ${b.block}: ${b.action}`, 8, { bullet: true });
            (b.filters || []).forEach((f) => para(f, 22, { color: C.green, size: 7.4 }));
          });
          if ((ds.restrictionBinds || []).length) {
            para(`The allowed values are passed as bind variables, not written into the SQL: ${ds.restrictionBinds.map((b) => `:${b.name} (${plural(b.valueCount, 'value')})`).join(', ')}. The values are listed in section 2.`,
              8, { color: C.muted, size: 7.6 });
          }
        }

        // data masking (only when the user's assignment has Masking ON)
        if (ds.masking) {
          const mk = ds.masking;
          const how = {
            wrapped: 'masked in the SQL — the restricted query runs unchanged inside an outer SELECT that masks these columns',
            'row-pass': 'masked in the rows after the query ran',
            unchanged: 'nothing to mask — no column of this query carries a masked column',
          }[mk.outcome] || mk.outcome;
          label(`Masking: ${how}`, 0);
          if (mk.reason && mk.outcome !== 'wrapped') para(mk.reason, 8, { color: C.muted });
          (mk.columns || []).forEach((c) => {
            const item = (c.items || [])[0];
            para(`${c.name}: ${c.how} — matched by ${c.matchedBy}${item ? ` (select item: ${clip(item, 140)})` : ''}`, 8, { bullet: true });
          });
          if ((mk.rowPassColumns || []).length) {
            para(`Final pass over the rows also applied to: ${mk.rowPassColumns.join(', ')}`, 8, { color: C.muted, size: 7.6 });
          }
          if (mk.maskedSql) {
            label('Masked query as run', 0);
            codeBlock(mk.maskedSql, 8);
          }
        }
        y += 6;
      });
    }

    // ================= footers =================
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      doc.page.margins.bottom = 0; // otherwise writing down here would add a page
      setFont('Helvetica', 7, C.faint);
      doc.text('Profinch Report Hub · report trace', M, PAGE.h - 30, { width: CW - 80, lineBreak: false });
      doc.text(`Page ${i + 1} of ${range.count}`, PAGE.w - M - 80, PAGE.h - 30, { width: 80, align: 'right', lineBreak: false });
    }

    doc.end();
  });
}

module.exports = { renderTracePdf };
