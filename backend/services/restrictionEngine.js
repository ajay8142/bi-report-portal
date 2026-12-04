// ============================================================
//  restrictionEngine.js
//  The portal's own row-level restriction engine: injects the user's
//  Branch / Account Class / GL / Product (/ Currency) filters into a real
//  report's dataset SQL and executes it against this project's own FLEXCUBE
//  connection (config/db.js) — no report SQL is sent to ReportingTool.
//
//  It MUST give the same result as ReportingTool's sql_restrict.py (+ its
//  catalog/synonym helpers in report_execution.py), which is where every
//  restriction rule was built and tested. Same dimension config
//  (restrictionDimensions.seed.json), same matching rules, same filter text,
//  injected into the same places:
//
//   * EVERY query block is restricted — the main SELECT, sub-queries
//     (IN / EXISTS / scalar), inline views in FROM, each branch of a
//     UNION / INTERSECT / MINUS, and CTE bodies — each on its OWN tables.
//     (sql_restrict.py does this via sqlglot's traverse_scope.)
//   * An existing WHERE is wrapped in brackets before the filter is ANDed
//     on, so `a OR b` can never bypass it: WHERE (a OR b) AND (filter).
//   * Tables are looked up like report_execution.list_columns_for_table /
//     resolve_synonym_target: own tables/views first, then same-schema or
//     cross-schema SYNONYMS followed to their real table (FLEXCUBE's
//     STTMS_* layer). The synonym's target name is what master/exempt
//     table rules (master_tables) are matched against.
//   * Matching per dimension: master/exempt tables -> only their identity
//     column (or none); otherwise every name-listed column, or just the
//     first by column_priority when single_column_per_table; secondary
//     tables (customer master for Branch) only when no other table in the
//     statement carries that dimension; Product/GL: NULL passes.
//   * CTE names, DUAL, DB-link tables and table functions are not tables.
//
//  Like the previous version it never regenerates the SQL text (no Oracle
//  dialect exists for JS SQL parsers, and a regenerate round trip mangles
//  Oracle identifiers): it masks comments/literals, maps bracket depth,
//  finds each block's FROM / WHERE at that block's own depth, and splices
//  the filter text into the ORIGINAL SQL. Oracle-only syntax such as `(+)`
//  joins, CONNECT BY, analytic functions and quoted identifiers therefore
//  passes through untouched.
//
//  Fails CLOSED: a FROM item it cannot read, or a restriction config with
//  nothing to resolve, throws — never a silent unrestricted run.
//
//  Any change here must be re-verified against sql_restrict.py with the
//  side-by-side comparison (same report SQL + same user -> same rows, and
//  the same filters per query across the whole report catalog).
// ============================================================

const db = require('../config/db');

// ---------- 1. masking: comments, string literals (incl. q'[..]'), quoted identifiers ----------
// Same length as the input, so every index in the masked text is the same
// index in the original SQL. Code characters are kept; everything that is
// not code becomes blanks (quoted identifiers become underscores, so they
// still read as one identifier token).
function maskSql(sql) {
  const out = sql.split('');
  const n = sql.length;
  const blank = (a, b, ch) => { for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ch; };
  const isIdentChar = (c) => !!c && /[A-Za-z0-9_$#]/.test(c);
  let i = 0;
  while (i < n) {
    const ch = sql[i];
    const nx = sql[i + 1];
    if (ch === '-' && nx === '-') {
      let j = i; while (j < n && sql[j] !== '\n') j++;
      blank(i, j, ' '); i = j; continue;
    }
    if (ch === '/' && nx === '*') {
      let j = sql.indexOf('*/', i + 2); j = j < 0 ? n : j + 2;
      blank(i, j, ' '); i = j; continue;
    }
    if ((ch === 'q' || ch === 'Q') && nx === "'" && !isIdentChar(sql[i - 1]) && i + 2 < n) {
      const open = sql[i + 2];
      const close = { '[': ']', '{': '}', '(': ')', '<': '>' }[open] || open;
      let j = sql.indexOf(close + "'", i + 3); j = j < 0 ? n : j + 2;
      blank(i + 1, j, ' '); i = j; continue;
    }
    if (ch === "'") {
      let j = i + 1;
      while (j < n) {
        if (sql[j] === "'" && sql[j + 1] === "'") { j += 2; continue; }
        if (sql[j] === "'") { j++; break; }
        j++;
      }
      blank(i + 1, j - 1, ' '); i = j; continue;
    }
    if (ch === '"') {
      let j = sql.indexOf('"', i + 1); j = j < 0 ? n : j + 1;
      blank(i + 1, j - 1, '_'); i = j; continue;
    }
    i++;
  }
  return out.join('');
}

// Bracket depth at every character: '(' gets the depth outside it, ')' the
// depth after closing — so a matching pair shares one depth value.
function depthMap(masked) {
  const depths = new Array(masked.length);
  let depth = 0;
  for (let i = 0; i < masked.length; i++) {
    if (masked[i] === '(') { depths[i] = depth; depth++; }
    else if (masked[i] === ')') { depth--; depths[i] = depth; }
    else { depths[i] = depth; }
  }
  return depths;
}

function matchingParen(masked, depths, openIdx) {
  for (let j = openIdx + 1; j < masked.length; j++) {
    if (masked[j] === ')' && depths[j] === depths[openIdx]) return j;
  }
  return -1;
}

// Mirrors sql_guard.clean_sql: trailing "/" line and trailing semicolons.
function cleanSql(sql) {
  let text = (sql || '').trim();
  text = text.replace(/\n\s*\/\s*$/, '').trim();
  while (text.endsWith(';')) text = text.slice(0, -1).trimEnd();
  return text;
}

// ---------- 2. statement analysis ----------
const NB = '(?<![.\\w$#])'; // not preceded by an identifier char or '.' (so a.offset / x_from never match)
const IDENT = '(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$#]*)';
const RE_SELECT = new RegExp(`${NB}SELECT\\b`, 'gi');
const RE_FROM = new RegExp(`${NB}FROM\\b`, 'gi');
const RE_SET_OP = new RegExp(`${NB}(?:UNION|INTERSECT|MINUS|EXCEPT)\\b`, 'gi');
const RE_CLAUSE_END = new RegExp(
  `${NB}(?:WHERE|START\\s+WITH|CONNECT\\s+BY|GROUP\\s+BY|HAVING|ORDER\\s+(?:SIBLINGS\\s+)?BY|`
  + 'FETCH\\s+(?:FIRST|NEXT)|OFFSET\\s+:?[\\w$#]+\\s+ROWS?|FOR\\s+UPDATE|UNION|INTERSECT|MINUS|EXCEPT)\\b', 'gi'
);
const RE_JOIN = new RegExp(
  `${NB}(?:(?:NATURAL\\s+)?(?:(?:LEFT|RIGHT|FULL)(?:\\s+OUTER)?\\s+|INNER\\s+|CROSS\\s+)?JOIN|(?:CROSS|OUTER)\\s+APPLY)\\b`, 'gi'
);
const RE_ON_USING = new RegExp(`${NB}(?:ON|USING)\\b`, 'gi');
const RE_WITH = new RegExp(`${NB}WITH\\b`, 'gi');
const NOT_AN_ALIAS = new Set([
  'ON', 'USING', 'WHERE', 'START', 'CONNECT', 'GROUP', 'HAVING', 'ORDER', 'FETCH', 'OFFSET', 'FOR', 'UNION', 'INTERSECT',
  'MINUS', 'EXCEPT', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'NATURAL', 'OUTER', 'PIVOT', 'UNPIVOT',
  'PARTITION', 'SUBPARTITION', 'SAMPLE', 'VERSIONS', 'AS', 'MODEL', 'WINDOW',
]);

// All matches of a global regex inside [from, to) whose start is at `depth`.
function matchesAtDepth(re, masked, depths, from, to, depth) {
  const out = [];
  re.lastIndex = from;
  let m;
  while ((m = re.exec(masked)) && m.index < to) {
    if (depths[m.index] === depth) out.push({ index: m.index, length: m[0].length, text: m[0] });
    if (m[0].length === 0) re.lastIndex++;
  }
  return out;
}

function firstAtDepth(re, masked, depths, from, to, depth) {
  re.lastIndex = from;
  let m;
  while ((m = re.exec(masked)) && m.index < to) {
    if (depths[m.index] === depth) return { index: m.index, length: m[0].length, text: m[0] };
  }
  return null;
}

// Names defined by WITH ... AS ( ... ) — not real tables (sql_guard._cte_names).
function findCteNames(masked, depths) {
  const names = new Set();
  RE_WITH.lastIndex = 0;
  let m;
  const identAt = new RegExp(`^\\s*(${IDENT})`);
  while ((m = RE_WITH.exec(masked))) {
    let pos = m.index + m[0].length;
    for (;;) {
      const id = identAt.exec(masked.slice(pos));
      if (!id) break;
      const name = id[1].replace(/"/g, '').toUpperCase();
      let p = pos + id[0].length;
      while (p < masked.length && /\s/.test(masked[p])) p++;
      if (masked[p] === '(') { // optional column list
        const close = matchingParen(masked, depths, p);
        if (close < 0) break;
        p = close + 1;
        while (p < masked.length && /\s/.test(masked[p])) p++;
      }
      if (!/^AS\b/i.test(masked.slice(p, p + 3))) break;
      p += 2;
      while (p < masked.length && /\s/.test(masked[p])) p++;
      if (masked[p] !== '(') break;
      const close = matchingParen(masked, depths, p);
      if (close < 0) break;
      names.add(name);
      p = close + 1;
      while (p < masked.length && /\s/.test(masked[p])) p++;
      if (masked[p] !== ',') break;
      pos = p + 1;
    }
  }
  return names;
}

// Tables of one FROM clause [from, to) at bracket depth `depth`:
// [{ name: REAL_NAME_UPPER, qualifier: text to prefix columns with }]
function parseFromItems(sql, masked, depths, from, to, depth) {
  const cuts = [];
  for (let i = from; i < to; i++) if (masked[i] === ',' && depths[i] === depth) cuts.push({ index: i, length: 1 });
  for (const j of matchesAtDepth(RE_JOIN, masked, depths, from, to, depth)) cuts.push(j);
  cuts.sort((a, b) => a.index - b.index);
  const segments = [];
  let segStart = from;
  for (const c of cuts) { segments.push([segStart, c.index]); segStart = c.index + c.length; }
  segments.push([segStart, to]);

  const tables = [];
  const headRe = new RegExp(`^(${IDENT}(?:\\s*\\.\\s*${IDENT})*)(@[A-Za-z0-9_$#.]+)?`);
  const aliasRe = new RegExp(`^\\s+(?:AS\\s+)?(${IDENT})`, 'i');
  for (let [a, b] of segments) {
    const cond = firstAtDepth(RE_ON_USING, masked, depths, a, b, depth);
    if (cond) b = cond.index; // drop the join condition
    while (a < b && /\s/.test(masked[a])) a++;
    while (b > a && /\s/.test(masked[b - 1])) b--;
    if (a >= b) continue;
    const segMasked = masked.slice(a, b);
    if (masked[a] === '(') {
      const close = matchingParen(masked, depths, a);
      const inner = masked.slice(a + 1, close < 0 ? b : close).trim();
      if (/^(SELECT|WITH)\b/i.test(inner)) continue; // inline view: restricted as its own query block
      // parenthesised join tree: its tables belong to this block
      tables.push(...parseFromItems(sql, masked, depths, a + 1, close < 0 ? b : close, depth + 1));
      continue;
    }
    if (/^(TABLE|THE|XMLTABLE|JSON_TABLE|LATERAL)\s*\(/i.test(segMasked)) continue; // table function, not a table
    const head = headRe.exec(sql.slice(a, b));
    if (!head) {
      throw new Error(`Could not read FROM item "${sql.slice(a, b).trim().slice(0, 60)}" to apply restrictions — refusing to run it unrestricted.`);
    }
    if (head[2]) continue; // remote table over a DB link — not restricted (sql_guard does the same)
    const parts = head[1].split('.').map((p) => p.trim());
    const last = parts[parts.length - 1];
    const name = last.startsWith('"') ? last.slice(1, -1).toUpperCase() : last.toUpperCase();
    let qualifier = last;
    const rest = sql.slice(a + head[0].length, b);
    const al = aliasRe.exec(rest);
    if (al && !NOT_AN_ALIAS.has(al[1].replace(/"/g, '').toUpperCase())) qualifier = al[1];
    tables.push({ name, qualifier });
  }
  return tables;
}

// Every SELECT block: { depth, fromEnd, where: {start, end} | null, tables }
function analyzeSql(sql) {
  const masked = maskSql(sql);
  const depths = depthMap(masked);
  const cteNames = findCteNames(masked, depths);
  const blocks = [];
  RE_SELECT.lastIndex = 0;
  let m;
  const selects = [];
  while ((m = RE_SELECT.exec(masked))) selects.push(m.index);
  for (const s of selects) {
    const d = depths[s];
    let end = masked.length;
    for (let i = s; i < masked.length; i++) if (masked[i] === ')' && depths[i] < d) { end = i; break; }
    const setOp = firstAtDepth(RE_SET_OP, masked, depths, s + 6, end, d);
    if (setOp) end = setOp.index;
    const from = firstAtDepth(RE_FROM, masked, depths, s + 6, end, d);
    if (!from) continue;
    const fromBody = from.index + from.length;
    const clause = firstAtDepth(RE_CLAUSE_END, masked, depths, fromBody, end, d);
    const fromEnd = clause ? clause.index : end;
    let where = null;
    if (clause && /^WHERE$/i.test(clause.text)) {
      const whereBody = clause.index + clause.length;
      const next = firstAtDepth(RE_CLAUSE_END, masked, depths, whereBody, end, d);
      where = { start: whereBody, end: next ? next.index : end };
    }
    blocks.push({ depth: d, fromEnd, where, tables: parseFromItems(sql, masked, depths, fromBody, fromEnd, d) });
  }
  return { blocks, cteNames };
}

// ---------- 3. catalog: columns per table, following synonyms ----------
// Mirrors report_execution.list_columns_for_table + resolve_synonym_target.
const CATALOG_TTL_MS = 10 * 60 * 1000;
const catalogCache = new Map(); // NAME -> { cols: Set, canonical: string|null, at }
let currentUserPromise = null;

async function currentUser() {
  if (!currentUserPromise) {
    currentUserPromise = db.execute('SELECT USER AS U FROM DUAL')
      .then((r) => String(r.rows[0].U).toUpperCase())
      .catch((e) => { currentUserPromise = null; throw e; });
  }
  return currentUserPromise;
}

async function ownColumns(name) {
  const r = await db.execute('SELECT COLUMN_NAME FROM USER_TAB_COLUMNS WHERE TABLE_NAME = :t', { t: name });
  return r.rows.map((x) => String(x.COLUMN_NAME).toUpperCase());
}

async function lookupTable(name, depth = 0) {
  const own = await ownColumns(name);
  if (own.length) return { cols: new Set(own), canonical: name };
  if (depth >= 3) return { cols: new Set(), canonical: null };
  const syn = await db.execute(
    'SELECT TABLE_OWNER, TABLE_NAME, DB_LINK FROM USER_SYNONYMS WHERE SYNONYM_NAME = :t', { t: name }
  );
  const row = syn.rows[0];
  if (!row || row.DB_LINK) return { cols: new Set(), canonical: null };
  const owner = String(row.TABLE_OWNER).toUpperCase();
  const target = String(row.TABLE_NAME).toUpperCase();
  if (owner === await currentUser()) return lookupTable(target, depth + 1);
  const r = await db.execute(
    'SELECT COLUMN_NAME FROM ALL_TAB_COLUMNS WHERE OWNER = :o AND TABLE_NAME = :t', { o: owner, t: target }
  );
  return { cols: new Set(r.rows.map((x) => String(x.COLUMN_NAME).toUpperCase())), canonical: target };
}

async function resolveCatalog(names) {
  const out = {};
  for (const name of names) {
    const hit = catalogCache.get(name);
    if (hit && Date.now() - hit.at < CATALOG_TTL_MS) { out[name] = hit; continue; }
    const info = await lookupTable(name);
    const entry = { ...info, at: Date.now() };
    catalogCache.set(name, entry);
    out[name] = entry;
  }
  return out;
}

// ---------- 4. filters ----------
function bindName(dimensionId, column) {
  return `restrict_${(dimensionId + '_' + column).replace(/[^A-Za-z0-9_]/g, '_')}`;
}

// Same condition text as sql_restrict.apply_restrictions_to_sql.
function buildCondition(qualifier, column, { dim, mode, values, nullPasses }) {
  const bind = bindName(dim.dimension_id, column);
  const binds = {};
  let text;
  if (mode === 'whitelist' && !values.length) {
    text = '1 = 0';
  } else {
    const op = mode === 'blocklist' ? 'NOT IN' : 'IN';
    const sorted = values.map(String).sort();
    const chunks = [];
    for (let i = 0; i < sorted.length; i += 999) chunks.push(sorted.slice(i, i + 999)); // ORA-01795
    if (chunks.length <= 1) {
      text = `${qualifier}.${column} ${op} (:${bind})`;
      binds[bind] = sorted.join(',');
    } else {
      const joiner = mode === 'blocklist' ? ' AND ' : ' OR ';
      text = '(' + chunks.map((chunk, idx) => {
        binds[`${bind}_${idx}`] = chunk.join(',');
        return `${qualifier}.${column} ${op} (:${bind}_${idx})`;
      }).join(joiner) + ')';
    }
  }
  if (nullPasses) text = `(${text} OR ${qualifier}.${column} IS NULL)`;
  return { text, binds };
}

// Which (table, column) each dimension filters, over every real table the
// statement uses — sql_restrict.apply_restrictions_to_sql's matching loop.
function planDimensions(usedTables, catalog, dimensionConfigs, restrictions) {
  const plan = [];
  for (const dim of dimensionConfigs) {
    const restriction = restrictions[dim.dimension_id];
    if (!restriction) continue; // nothing resolved -> unrestricted for this dimension
    const values = [...(restriction.values || [])];
    const mode = restriction.mode || 'blocklist';
    if (mode === 'blocklist' && !values.length) continue;
    const cols = [...new Set((dim.column_names || []).map((c) => c.toUpperCase()))];
    const masterTables = {};
    for (const [k, v] of Object.entries(dim.master_tables || {})) masterTables[k.toUpperCase()] = (v || '').toUpperCase();
    const vcfg = dim.value_source_config || {};
    const priority = (vcfg.column_priority || []).map((c) => c.toUpperCase());
    const secondary = new Set((vcfg.secondary_tables || []).map((t) => t.toUpperCase()));

    let entries = [];
    for (const table of usedTables) {
      const info = catalog[table];
      if (!info || !info.cols.size) continue;
      const canonical = info.canonical && info.canonical !== table ? info.canonical : null;
      const lookupKey = Object.prototype.hasOwnProperty.call(masterTables, table) ? table
        : (canonical && Object.prototype.hasOwnProperty.call(masterTables, canonical) ? canonical : null);
      let matches;
      if (lookupKey !== null) {
        const masterCol = masterTables[lookupKey];
        matches = masterCol && info.cols.has(masterCol) ? [masterCol] : [];
      } else {
        matches = cols.filter((c) => info.cols.has(c));
        if (vcfg.single_column_per_table && matches.length > 1) {
          const preferred = priority.filter((c) => matches.includes(c));
          matches = [preferred.length ? preferred[0] : matches[0]];
        }
      }
      for (const column of matches) entries.push({ table, column, canonical });
    }
    if (secondary.size && entries.length) {
      const primary = entries.filter((e) => !secondary.has(e.table) && !(e.canonical && secondary.has(e.canonical)));
      if (primary.length) entries = primary;
    }
    if (entries.length) plan.push({ dim, mode, values, nullPasses: !!vcfg.null_passes, entries });
  }
  return plan;
}

// Returns { sql, params, applied: [{dimension, table, column}] }
async function injectRestrictions(sql, dimensionConfigs, restrictions) {
  const cleaned = cleanSql(sql);
  if (!cleaned || !restrictions || !Object.keys(restrictions).length) return { sql: cleaned, params: {}, applied: [] };

  const { blocks, cteNames } = analyzeSql(cleaned);
  const used = [...new Set(blocks.flatMap((b) => b.tables.map((t) => t.name)))]
    .filter((n) => n !== 'DUAL' && !cteNames.has(n));
  if (!used.length) return { sql: cleaned, params: {}, applied: [] };

  const catalog = await resolveCatalog(used);
  const plan = planDimensions(used, catalog, dimensionConfigs, restrictions);
  if (!plan.length) return { sql: cleaned, params: {}, applied: [] };

  const inserts = [];
  const params = {};
  const applied = [];
  for (const block of blocks) {
    const conds = [];
    for (const t of block.tables) {
      if (t.name === 'DUAL' || cteNames.has(t.name)) continue;
      for (const p of plan) {
        for (const e of p.entries) {
          if (e.table !== t.name) continue;
          const { text, binds } = buildCondition(t.qualifier, e.column, p);
          conds.push(text);
          Object.assign(params, binds);
          applied.push({ dimension: p.dim.name, table: e.table, column: e.column });
        }
      }
    }
    if (!conds.length) continue;
    const condText = conds.join(' AND ');
    if (block.where) {
      inserts.push({ pos: block.where.start, text: ' (' });
      inserts.push({ pos: block.where.end, text: `\n) AND (${condText}) ` });
    } else {
      inserts.push({ pos: block.fromEnd, text: `\nWHERE ${condText} ` });
    }
  }
  let out = cleaned;
  inserts.sort((a, b) => b.pos - a.pos);
  for (const ins of inserts) out = out.slice(0, ins.pos) + ins.text + out.slice(ins.pos);
  return { sql: out, params, applied };
}

// ---------- 5. execution ----------
// Same comma-joined-value -> exploded :bind_0, :bind_1, ... rewrite
// report_execution.execute_real_db_query does on the Python side, so
// multi-value report parameters (e.g. PM_ACCOUNT_TYPE: 'Y,S,U,N,D,C,L') bind
// correctly here too.

// A plain ISO date string ('2026-01-01') or datetime ('...T...Z') bound as
// VARCHAR2 needs Oracle to implicitly convert it wherever the SQL uses it as
// a real date (TO_CHAR(:bind,'DD-MM-YYYY'), a date comparison, etc.) —
// confirmed live: this exact case threw ORA-01722 "invalid number" on
// BALANCE's own Header query. ReportingTool's own execute_real_db_query
// avoids this by converting such strings to a real date value before
// binding (so node-oracledb binds it as DATE, not VARCHAR2) — same fix here.
function coerceDateString(val) {
  if (typeof val !== 'string') return val;
  if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
    const d = new Date(val + 'T00:00:00');
    return isNaN(d.getTime()) ? val : d;
  }
  if (val.includes('T') && val.endsWith('Z')) {
    const d = new Date(val.slice(0, 10) + 'T00:00:00');
    return isNaN(d.getTime()) ? val : d;
  }
  return val;
}

function explodeAndBind(sql, params) {
  const masked = maskSql(sql); // never treat ':x' inside a literal/comment as a bind
  const bindNames = [];
  const re = /:([A-Za-z][A-Za-z0-9_]*)/g;
  let m;
  while ((m = re.exec(masked))) if (!bindNames.includes(m[1])) bindNames.push(m[1]);
  const normalized = {};
  for (const [k, v] of Object.entries(params || {})) normalized[k.toLowerCase()] = v;

  let modifiedSql = sql;
  const finalBinds = {};
  for (const bind of bindNames) {
    let val = normalized[bind.toLowerCase()];
    if (Array.isArray(val)) val = val.map(String).join(',');
    if (val != null && typeof val === 'string' && val.includes(',')) {
      const parts = val.split(',').map((p) => p.trim());
      const newBinds = parts.map((part, idx) => {
        const name = `${bind}_${idx}`;
        finalBinds[name] = part;
        return `:${name}`;
      });
      modifiedSql = modifiedSql.replace(new RegExp(`:${bind}\\b`, 'g'), newBinds.join(', '));
    } else {
      finalBinds[bind] = val === undefined ? null : coerceDateString(val);
    }
  }
  return { sql: modifiedSql, binds: finalBinds };
}

// A true BLOB column (vs. a CLOB already holding base64 text, which
// config/db.js's fetchAsString already resolves to a plain string) still
// comes back as a raw Buffer — base64-encode it here so it matches exactly
// what ReportingTool's own path produces for an image field
// (e.g. REPORT_PARAM.LOGO), and stays JSON-safe regardless.
function sanitizeRow(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = Buffer.isBuffer(v) ? v.toString('base64') : v;
  }
  return out;
}

async function executeRestricted(sql, params) {
  const { sql: finalSql, binds } = explodeAndBind(sql, params);
  const result = await db.execute(finalSql, binds);
  return result.rows.map(sanitizeRow);
}

// ---------- 6. entry point ----------
// Same call shape as reportingToolService.getRestrictedDatasets(datasets, params, flexcubeUserId).
async function getRestrictedDatasets(datasets, params, flexcubeUserId) {
  const reportingToolService = require('./reportingToolService');
  const restrictionValues = require('./restrictionValues');

  const dimensionConfigs = await reportingToolService.getRestrictionConfig();
  // Readiness — the same refusal ReportingTool's restricted-rows makes: with
  // no dimension configured to resolve values, every report would run
  // unfiltered. Refuse instead.
  if (!(dimensionConfigs || []).some((d) => d.value_source_type === 'core_banking_query' && (d.column_names || []).length)) {
    throw new Error('Row-level restriction is not configured (no dimension resolves its values from FLEXCUBE) — refusing to run reports unfiltered.');
  }
  const restrictions = await restrictionValues.resolveRestrictions(flexcubeUserId);
  const configuredDims = dimensionConfigs.filter((d) => (d.column_names || []).length);

  const result = {};
  for (const ds of datasets) {
    const { sql: restrictedSql, params: restrictionParams } = await injectRestrictions(ds.sql, configuredDims, restrictions);
    result[ds.name] = await executeRestricted(restrictedSql, { ...params, ...restrictionParams });
  }
  return result;
}

module.exports = { getRestrictedDatasets, injectRestrictions, explodeAndBind, analyzeSql, maskSql, cleanSql };
