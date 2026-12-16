// ============================================================
//  maskingEngine.js
//  Data masking ("visual restriction"): sensitive columns such as a customer
//  or account number are shown masked (e.g. XXXXXXXX12) to users whose report
//  assignment has Masking ON (REPORT_ASSIGNMENTS.MASKING_FLAG = 'Y').
//  Row restriction (restrictionEngine) decides WHICH rows a user sees;
//  masking decides how sensitive values LOOK.
//
//  Rules: one shared list (MASKING_RULES), one row per BUSINESS NAME (e.g.
//  "Account Number", "Email Address" — see config/maskingDimensions.seed.json,
//  the same name -> column-names dictionary pattern as
//  config/restrictionDimensions.seed.json, just without that file's
//  package/priority/mode fields), each with its own mask type. An admin picks
//  the business name, never a raw column name, so a column of a report's
//  result is masked when
//   * its output name is ANY of that business name's known column-name
//     synonyms (a.cust_no, x AS cust_no, SELECT *), or
//   * its value IS one of those columns under another name: A.CUST_AC_NO AS
//     Account_Number, TRIM/TO_CHAR/NVL/... of it, a CASE/DECODE result, an
//     operand of ||, or an inline view's / CTE's column that is (recursively).
//  A column only used as a KEY is not masked — scalar sub-query lookups,
//  other functions' arguments (fn_get_accrued_interest(.., A.CUST_AC_NO)),
//  CASE/DECODE conditions, COUNT/SUM: their output is a different datum.
//
//  How: the SQL the restriction engine produced is WRAPPED, never edited —
//
//    SELECT q."A", <mask(q."CUST_NO")> AS "CUST_NO", ...
//    FROM (SELECT q0.*, ROWNUM AS PF_MASK_RN$ FROM (
//    <restricted sql>
//    ) q0) q
//    ORDER BY q.PF_MASK_RN$
//
//  so the report's own DISTINCT / UNION / GROUP BY / ORDER BY still work on
//  the REAL values (masking inside the query would dedup and sort on masked
//  text — and BI Publisher output groups consecutive rows). ROWNUM is
//  assigned in the report's ORDER BY order (Oracle's documented top-N
//  behaviour) and the outer ORDER BY keeps exactly that order. The output
//  names come from Oracle itself (db.describe — parse only, nothing runs), so
//  row keys, i.e. BI Publisher XML element names / ReportingTool fields,
//  never change.
//
//  After the query a row pass masks every column a rule names (plus the
//  lineage-found names). It is idempotent, so values the SQL already masked
//  pass through unchanged; whenever wrapping is not possible it is the
//  fallback, so nothing that matches a rule is ever shown in full.
// ============================================================

const db = require('../config/db');
const trace = require('./traceService');
const { sqlText } = require('./restrictionEngine');

const { maskSql, depthMap, matchingParen, matchesAtDepth, firstAtDepth, NB, IDENT, NOT_AN_ALIAS } = sqlText;

const MASK_TYPES = ['SHOW_LAST', 'SHOW_FIRST', 'SHOW_FIRST_LAST', 'MASK_ALL'];
const MAX_VISIBLE = 50;
const RN = 'PF_MASK_RN$';

// Own regex objects (the /g ones carry lastIndex state).
const rx = (src) => new RegExp(src, 'gi');
const RE_FROM = rx(`${NB}FROM\\b`);
const RE_SET_OP = rx(`${NB}(?:UNION(?:\\s+ALL)?|INTERSECT|MINUS|EXCEPT)\\b`);
const RE_CLAUSE_END = new RegExp(sqlText.RE_CLAUSE_END.source, 'gi');
const RE_JOIN = new RegExp(sqlText.RE_JOIN.source, 'gi');
const RE_ON_USING = new RegExp(sqlText.RE_ON_USING.source, 'gi');
const RE_CASE_WORDS = rx(`${NB}(?:CASE|WHEN|THEN|ELSE|END)(?![\\w$#])`);
const RE_AS = rx(`${NB}AS(?![\\w$#])`);
const RE_FROM_KW = rx(`${NB}FROM(?![\\w$#])`);

// ---------- 1. rules ----------

// The masking dictionary: business name -> its known column-name synonyms
// (config/maskingDimensions.seed.json — same name -> column_names[] shape as
// restrictionDimensions.seed.json, loaded the same way: read once, cached in
// memory for the process lifetime). An admin's masking rule names one of
// these business names; this is what resolves it to actual column names.
const path = require('path');
const fs = require('fs');
const DICTIONARY_PATH = path.join(__dirname, '..', 'config', 'maskingDimensions.seed.json');
let _dictionary = null;
function loadDictionary() {
  if (_dictionary) return _dictionary;
  try {
    const parsed = JSON.parse(fs.readFileSync(DICTIONARY_PATH, 'utf8'));
    _dictionary = Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error('🚨 Could not load masking dictionary (maskingDimensions.seed.json):', err.message);
    _dictionary = [];
  }
  return _dictionary;
}
let _dictionaryByName = null;
function dictionaryByName() {
  if (_dictionaryByName) return _dictionaryByName;
  _dictionaryByName = new Map();
  for (const d of loadDictionary()) if (d && d.name) _dictionaryByName.set(String(d.name).trim().toUpperCase(), d);
  return _dictionaryByName;
}
// The business names an admin can pick from, for the "Add masked column" form.
function getBusinessNames() {
  return loadDictionary().map((d) => ({ name: d.name, columnCount: (d.column_names || []).length }));
}

// One rule as the engine uses it: { id, businessName, columns, type, first, last, char }.
// `columns` is every known column-name synonym for that business name (from
// the dictionary above) — a report's output column is masked when its name is
// any of them, not just one exact column. Anything malformed fails CLOSED
// (hides more, never less); a business name with no dictionary entry (e.g. a
// renamed/removed one) resolves to no columns, so the rule matches nothing.
function normalizeRule(r) {
  const pick = (...keys) => { for (const k of keys) if (r[k] !== undefined && r[k] !== null) return r[k]; return undefined; };
  const businessName = String(pick('COLUMN_NAME', 'businessName', 'business_name') || '').trim();
  const dict = dictionaryByName().get(businessName.toUpperCase());
  const columns = dict ? [...new Set((dict.column_names || []).map((c) => String(c).trim().toUpperCase()).filter(Boolean))] : [];
  let type = String(pick('MASK_TYPE', 'type', 'maskType') || '').trim().toUpperCase();
  const count = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? Math.min(n, MAX_VISIBLE) : 0; };
  let first = count(pick('SHOW_FIRST', 'first', 'showFirst'));
  let last = count(pick('SHOW_LAST', 'last', 'showLast'));
  if (!MASK_TYPES.includes(type)) type = 'MASK_ALL';
  if (type === 'SHOW_FIRST_LAST' && !(first && last)) type = first ? 'SHOW_FIRST' : last ? 'SHOW_LAST' : 'MASK_ALL';
  if (type === 'SHOW_LAST' && !last) type = 'MASK_ALL';
  if (type === 'SHOW_FIRST' && !first) type = 'MASK_ALL';
  if (type === 'SHOW_LAST' || type === 'MASK_ALL') first = 0;
  if (type === 'SHOW_FIRST' || type === 'MASK_ALL') last = 0;
  let char = Array.from(String(pick('MASK_CHAR', 'char', 'maskChar') ?? 'X'))[0] || 'X';
  if (/\s/.test(char)) char = 'X';
  return { id: pick('RULE_ID', 'id', 'ruleId') ?? null, businessName, columns, type, first, last, char };
}

function describeRule(rule) {
  const how = {
    SHOW_LAST: `show last ${rule.last}`,
    SHOW_FIRST: `show first ${rule.first}`,
    SHOW_FIRST_LAST: `show first ${rule.first} + last ${rule.last}`,
    MASK_ALL: 'mask all',
  }[rule.type] || 'mask all';
  return `${how} (mask character ${rule.char})`;
}

// The active rules, read fresh on every run (an admin's change applies to the next run).
async function loadActiveRules() {
  const r = await db.execute(
    `SELECT RULE_ID, COLUMN_NAME, MASK_TYPE, SHOW_FIRST, SHOW_LAST, MASK_CHAR
       FROM MASKING_RULES WHERE IS_ACTIVE = 1 ORDER BY COLUMN_NAME`
  );
  return r.rows.map(normalizeRule).filter((x) => x.businessName && x.columns.length);
}

// Every column-name synonym of every rule, pointing back at its rule — the
// same rule is reachable under any of its business name's column names.
function ruleIndex(rules) {
  const byName = new Map();
  for (const r of rules || []) {
    if (!r || !r.columns) continue;
    for (const col of r.columns) if (col && !byName.has(col)) byName.set(col, r);
  }
  return byName;
}

// The rule for one result column name. node-oracledb names the 2nd, 3rd...
// column of a repeated name NAME_1, NAME_2 (in rows and in describe), so
// CUSTOMER_NO_1 next to CUSTOMER_NO is the same column again.
function ruleForName(index, name, allNames) {
  const upper = String(name).toUpperCase();
  if (index.has(upper)) return index.get(upper);
  const dup = /^(.+)_\d+$/.exec(upper);
  return dup && index.has(dup[1]) && allNames.has(dup[1]) ? index.get(dup[1]) : null;
}

// Of several rules that could apply to one value, the one that reveals least.
function strictest(rules) {
  return [...rules].sort((a, b) => (a.first + a.last) - (b.first + b.last) || a.businessName.localeCompare(b.businessName))[0];
}

// ---------- 2. the mask itself: Oracle expression + its exact JS mirror ----------

const sqlLiteral = (s) => `'${String(s).replace(/'/g, "''")}'`;

// `expr` is any Oracle expression; v = TRIM(TO_CHAR(expr)) as in the user's sample:
//   CASE WHEN a.cust_no IS NULL THEN NULL
//        WHEN LENGTH(TRIM(TO_CHAR(a.cust_no))) <= 2 THEN LPAD('X', LENGTH(TRIM(TO_CHAR(a.cust_no))), 'X')
//        ELSE LPAD('X', LENGTH(TRIM(TO_CHAR(a.cust_no))) - 2, 'X') || SUBSTR(TRIM(TO_CHAR(a.cust_no)), -2)
//   END
// A value no longer than the visible part is masked completely.
function maskExpression(expr, rule) {
  const v = `TRIM(TO_CHAR(${expr}))`;
  const len = `LENGTH(${v})`;
  const c = sqlLiteral(rule.char);
  const all = `LPAD(${c}, ${len}, ${c})`;
  const head = `CASE WHEN ${expr} IS NULL THEN NULL`;
  switch (rule.type) {
    case 'SHOW_LAST':
      return `${head}\n            WHEN ${len} <= ${rule.last} THEN ${all}\n            ELSE LPAD(${c}, ${len} - ${rule.last}, ${c}) || SUBSTR(${v}, -${rule.last})\n       END`;
    case 'SHOW_FIRST':
      return `${head}\n            WHEN ${len} <= ${rule.first} THEN ${all}\n            ELSE SUBSTR(${v}, 1, ${rule.first}) || LPAD(${c}, ${len} - ${rule.first}, ${c})\n       END`;
    case 'SHOW_FIRST_LAST': {
      const keep = rule.first + rule.last;
      return `${head}\n            WHEN ${len} <= ${keep} THEN ${all}\n            ELSE SUBSTR(${v}, 1, ${rule.first}) || LPAD(${c}, ${len} - ${keep}, ${c}) || SUBSTR(${v}, -${rule.last})\n       END`;
    }
    default:
      return `${head}\n            ELSE ${all}\n       END`;
  }
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

// What TRIM(TO_CHAR(value)) gives in Oracle for a value node-oracledb returned:
// numbers without a leading zero (0.5 -> .5), dates as the default DD-MON-RR,
// TRIM strips spaces only, and '' is NULL.
function oracleText(value) {
  if (value === null || value === undefined) return null;
  let s;
  if (typeof value === 'number') {
    s = Number.isFinite(value) ? String(value).replace(/^(-?)0\./, '$1.') : String(value);
  } else if (value instanceof Date) {
    s = `${String(value.getDate()).padStart(2, '0')}-${MONTHS[value.getMonth()]}-${String(value.getFullYear() % 100).padStart(2, '0')}`;
  } else if (Buffer.isBuffer(value)) {
    s = value.toString('base64');
  } else {
    s = String(value);
  }
  s = s.replace(/^ +| +$/g, '');
  return s === '' ? null : s;
}

// JS mirror of maskExpression — same result as Oracle for the same value.
// Idempotent: masking an already-masked value returns it unchanged.
function maskValue(value, rule) {
  const v = oracleText(value);
  if (v === null) return value === undefined ? undefined : null;
  const ch = Array.from(v);
  const n = ch.length;
  const fill = (k) => rule.char.repeat(k);
  switch (rule.type) {
    case 'SHOW_LAST':
      return n <= rule.last ? fill(n) : fill(n - rule.last) + ch.slice(n - rule.last).join('');
    case 'SHOW_FIRST':
      return n <= rule.first ? fill(n) : ch.slice(0, rule.first).join('') + fill(n - rule.first);
    case 'SHOW_FIRST_LAST': {
      const keep = rule.first + rule.last;
      return n <= keep ? fill(n) : ch.slice(0, rule.first).join('') + fill(n - keep) + ch.slice(n - rule.last).join('');
    }
    default:
      return fill(n);
  }
}

// ---------- 3. SQL reading: which output columns carry a rule's column ----------
// Works on restrictionEngine's masked text (comments / literals blanked,
// same length as the SQL) with its bracket-depth map, like the restriction
// engine itself. Every function here is synchronous.

const isWs = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v';

function makeCtx(sql) {
  const masked = maskSql(sql);
  return { sql, masked, depths: depthMap(masked), cache: new Map(), steps: 0 };
}

function trimRange(ctx, a, b) {
  while (a < b && isWs(ctx.masked[a])) a++;
  while (b > a && isWs(ctx.masked[b - 1])) b--;
  return [a, b];
}

function tick(ctx) {
  if (++ctx.steps > 20000) throw new Error('query too complex to trace column lineage');
}

const startsWord = (ctx, p, word) => new RegExp(`^${word}(?![\\w$#])`, 'i').test(ctx.masked.slice(p, p + word.length + 1));

// Comma-separated parts of [a, b) at depth d, trimmed, empty ones dropped.
function splitTopLevel(ctx, a, b, d) {
  const out = [];
  let s = a;
  for (let i = a; i < b; i++) {
    if (ctx.masked[i] === ',' && ctx.depths[i] === d) { out.push(trimRange(ctx, s, i)); s = i + 1; }
  }
  out.push(trimRange(ctx, s, b));
  return out.filter(([x, y]) => y > x);
}

// Identifier starting at p (after whitespace): { name (Oracle's: unquoted -> upper), start, end }.
function identAt(ctx, p, limit) {
  while (p < limit && isWs(ctx.masked[p])) p++;
  if (ctx.masked[p] === '"') {
    const close = ctx.masked.indexOf('"', p + 1);
    if (close < 0 || close >= limit) return null;
    return { name: ctx.sql.slice(p + 1, close), start: p, end: close + 1, quoted: true };
  }
  const m = /^[A-Za-z_][A-Za-z0-9_$#]*/.exec(ctx.masked.slice(p, Math.min(limit, p + 200)));
  if (!m) return null;
  return { name: ctx.sql.slice(p, p + m[0].length).toUpperCase(), start: p, end: p + m[0].length, quoted: false };
}

const sameName = (a, b) => !!a && !!b && a.toUpperCase() === b.toUpperCase();

function lookupCte(env, name) {
  for (let e = env; e; e = e.parent) {
    for (const [k, v] of e.ctes) if (sameName(k, name)) return v;
  }
  return null;
}

// A whole query in [a, b): optional WITH list, then SELECT blocks joined by
// set operators, any of them parenthesised. -> { branches: [block], env }
function parseQuery(ctx, a, b, parentEnv) {
  tick(ctx);
  const key = `${a}:${b}`;
  const cached = ctx.cache.get(key);
  if (cached) return cached;
  [a, b] = trimRange(ctx, a, b);
  const { masked, depths } = ctx;
  const d = depths[a];
  const env = { ctes: new Map(), parent: parentEnv || null };
  if (startsWord(ctx, a, 'WITH')) {
    let p = a + 4;
    for (;;) {
      while (p < b && isWs(masked[p])) p++;
      if (startsWord(ctx, p, 'FUNCTION') || startsWord(ctx, p, 'PROCEDURE')) throw new Error('WITH FUNCTION/PROCEDURE is not followed');
      const id = identAt(ctx, p, b);
      if (!id) throw new Error('unreadable WITH clause');
      p = id.end;
      while (p < b && isWs(masked[p])) p++;
      let columns = null;
      if (masked[p] === '(') {
        const close = matchingParen(masked, depths, p);
        if (close < 0) throw new Error('unbalanced WITH column list');
        columns = splitTopLevel(ctx, p + 1, close, depths[p] + 1).map(([x]) => (identAt(ctx, x, close) || {}).name || null);
        p = close + 1;
        while (p < b && isWs(masked[p])) p++;
      }
      if (!startsWord(ctx, p, 'AS')) throw new Error('unreadable WITH clause');
      p += 2;
      while (p < b && isWs(masked[p])) p++;
      if (masked[p] !== '(') throw new Error('unreadable WITH clause');
      const close = matchingParen(masked, depths, p);
      if (close < 0) throw new Error('unbalanced WITH body');
      env.ctes.set(id.name, { kind: 'cte', name: id.name, start: p + 1, end: close, columns, env });
      p = close + 1;
      while (p < b && isWs(masked[p])) p++;
      // SEARCH ... SET ... / CYCLE ... SET ... of a recursive WITH: skip to the next definition or the query
      if (startsWord(ctx, p, 'SEARCH') || startsWord(ctx, p, 'CYCLE')) {
        let q = p;
        while (q < b && !(depths[q] === d && (masked[q] === ',' || startsWord(ctx, q, 'SELECT') || masked[q] === '('))) q++;
        p = q;
      }
      if (masked[p] === ',') { p++; continue; }
      break;
    }
    a = p;
  }
  const branches = [];
  const ops = matchesAtDepth(RE_SET_OP, masked, depths, a, b, d);
  let s = a;
  const ranges = [];
  for (const op of ops) { ranges.push([s, op.index]); s = op.index + op.length; }
  ranges.push([s, b]);
  for (let [x, y] of ranges) {
    [x, y] = trimRange(ctx, x, y);
    if (masked[x] === '(') {
      const close = matchingParen(masked, depths, x);
      if (close < 0) throw new Error('unbalanced brackets');
      branches.push(...parseQuery(ctx, x + 1, close, env).branches);
      continue;
    }
    if (!startsWord(ctx, x, 'SELECT')) throw new Error(`not a SELECT: "${ctx.sql.slice(x, x + 30)}"`);
    branches.push(parseBlock(ctx, x, y, env));
  }
  const out = { branches, env };
  ctx.cache.set(key, out);
  return out;
}

// One SELECT block in [x, y): { items, from, env, depth }
function parseBlock(ctx, x, y, env) {
  const { masked, depths } = ctx;
  const d = depths[x];
  const from = firstAtDepth(RE_FROM, masked, depths, x + 6, y, d);
  const listEnd = from ? from.index : y;
  let ls = x + 6;
  while (ls < listEnd && isWs(masked[ls])) ls++;
  for (const kw of ['DISTINCT', 'UNIQUE', 'ALL']) {
    if (startsWord(ctx, ls, kw)) { ls += kw.length; break; }
  }
  const items = splitTopLevel(ctx, ls, listEnd, d).map(([s, e]) => parseItem(ctx, s, e));
  let entries = [];
  if (from) {
    const body = from.index + from.length;
    const clause = firstAtDepth(RE_CLAUSE_END, masked, depths, body, y, d);
    entries = parseFromEntries(ctx, body, clause ? clause.index : y, d, env);
  }
  return { items, from: entries, env, depth: d };
}

// Keywords that end an expression and are never an alias.
const NOT_ITEM_ALIAS = new Set(['END', 'NULL', 'DAY', 'MONTH', 'YEAR', 'HOUR', 'MINUTE', 'SECOND', 'TRUE', 'FALSE']);
const PREFIX_OPERATORS = new Set(['PRIOR', 'CONNECT_BY_ROOT', 'DISTINCT', 'NOT']);

// One select item: { start, end, exprStart, exprEnd, alias, outputName, star, text }
function parseItem(ctx, s, e) {
  const { masked, sql } = ctx;
  const text = sql.slice(s, e);
  const item = { start: s, end: e, exprStart: s, exprEnd: e, alias: null, outputName: null, star: null, text };
  const m = masked.slice(s, e);
  if (m.trim() === '*') { item.star = { qualifier: null }; return item; }
  const st = new RegExp(`^(${IDENT}(?:\\s*\\.\\s*${IDENT})*)\\s*\\.\\s*\\*$`).exec(sql.slice(s, e).trim());
  if (st) {
    const parts = st[1].split('.').map((p) => p.trim());
    const q = parts[parts.length - 1];
    item.star = { qualifier: q.startsWith('"') ? q.slice(1, -1) : q.toUpperCase() };
    return item;
  }
  // trailing alias: "<expr> [AS] alias"
  let aliasStart = -1;
  let aliasName = null;
  if (masked[e - 1] === '"') {
    const open = masked.lastIndexOf('"', e - 2);
    if (open > s) { aliasStart = open; aliasName = sql.slice(open + 1, e - 1); }
  } else {
    const t = /[A-Za-z_][A-Za-z0-9_$#]*$/.exec(m);
    if (t && t.index > 0) {
      const word = t[0].toUpperCase();
      // a letter right before it would make it part of a longer token; a '.' makes it a qualified column
      if (!NOT_ITEM_ALIAS.has(word) && isWs(masked[s + t.index - 1])) { aliasStart = s + t.index; aliasName = word; }
    }
  }
  if (aliasStart > s) {
    let [ea, eb] = trimRange(ctx, s, aliasStart);
    let explicitAs = false;
    if (eb - ea > 2 && /(?:^|[^A-Za-z0-9_$#])AS$/i.test(masked.slice(Math.max(ea, eb - 3), eb))) { eb -= 2; explicitAs = true; [ea, eb] = trimRange(ctx, ea, eb); }
    const before = masked.slice(ea, eb);
    const lastChar = before[before.length - 1];
    const prefixOnly = PREFIX_OPERATORS.has(before.trim().toUpperCase());
    if (eb > ea && !prefixOnly && (explicitAs || /[A-Za-z0-9_$#)'"]/.test(lastChar))) {
      item.exprStart = ea;
      item.exprEnd = eb;
      item.alias = aliasName;
    }
  }
  item.outputName = item.alias || columnRefName(ctx, item.exprStart, item.exprEnd);
  return item;
}

const PSEUDO = new Set(['NULL', 'SYSDATE', 'SYSTIMESTAMP', 'CURRENT_DATE', 'CURRENT_TIMESTAMP', 'LOCALTIMESTAMP', 'USER', 'UID',
  'ROWNUM', 'ROWID', 'LEVEL', 'TRUE', 'FALSE', 'DBTIMEZONE', 'SESSIONTIMEZONE', 'CONNECT_BY_ISLEAF', 'CONNECT_BY_ISCYCLE']);

// "[schema.][table.]column" in [a, b) -> { qualifier, column } (Oracle names), else null.
function columnRef(ctx, a, b) {
  [a, b] = trimRange(ctx, a, b);
  const re = new RegExp(`^${IDENT}(?:\\s*\\.\\s*${IDENT}){0,3}$`);
  if (!re.test(ctx.masked.slice(a, b)) || !re.test(ctx.sql.slice(a, b))) return null;
  const parts = [];
  const partRe = new RegExp(IDENT, 'g');
  let m;
  const src = ctx.sql.slice(a, b);
  while ((m = partRe.exec(src))) parts.push(m[0].startsWith('"') ? m[0].slice(1, -1) : m[0].toUpperCase());
  const column = parts[parts.length - 1];
  const qualifier = parts.length > 1 ? parts[parts.length - 2] : null;
  if (!qualifier && PSEUDO.has(column)) return null;
  if (/^(NEXTVAL|CURRVAL)$/.test(column)) return null;
  return { qualifier, column };
}

function columnRefName(ctx, a, b) {
  const r = columnRef(ctx, a, b);
  return r ? r.column : null;
}

// FROM entries of one block: tables, CTE references and inline views (with aliases).
function parseFromEntries(ctx, a, b, d, env) {
  const { sql, masked, depths } = ctx;
  const cuts = [];
  for (let i = a; i < b; i++) if (masked[i] === ',' && depths[i] === d) cuts.push({ index: i, length: 1 });
  for (const j of matchesAtDepth(RE_JOIN, masked, depths, a, b, d)) cuts.push(j);
  cuts.sort((p, q) => p.index - q.index);
  const segments = [];
  let segStart = a;
  for (const c of cuts) { segments.push([segStart, c.index]); segStart = c.index + c.length; }
  segments.push([segStart, b]);
  const entries = [];
  const aliasAfter = (p, limit) => {
    while (p < limit && isWs(masked[p])) p++;
    if (startsWord(ctx, p, 'AS')) p += 2;
    const id = identAt(ctx, p, limit);
    if (!id || (!id.quoted && NOT_AN_ALIAS.has(id.name))) return null;
    return id.name;
  };
  for (let [x, y] of segments) {
    const cond = firstAtDepth(RE_ON_USING, masked, depths, x, y, d);
    if (cond) y = cond.index;
    [x, y] = trimRange(ctx, x, y);
    if (x >= y) continue;
    let p = x;
    if (startsWord(ctx, p, 'LATERAL')) { p += 7; while (p < y && isWs(masked[p])) p++; }
    if (masked[p] === '(') {
      const close = matchingParen(masked, depths, p);
      if (close < 0) throw new Error('unbalanced FROM brackets');
      const [ia] = trimRange(ctx, p + 1, close);
      if (startsWord(ctx, ia, 'SELECT') || startsWord(ctx, ia, 'WITH') || masked[ia] === '(') {
        entries.push({ kind: 'view', alias: aliasAfter(close + 1, y), start: p + 1, end: close, env });
      } else {
        entries.push(...parseFromEntries(ctx, p + 1, close, d + 1, env)); // parenthesised join tree
      }
      continue;
    }
    if (/^(TABLE|THE|XMLTABLE|JSON_TABLE)\s*\(/i.test(masked.slice(p, y))) {
      const open = masked.indexOf('(', p);
      const close = matchingParen(masked, depths, open);
      entries.push({ kind: 'function', alias: close > 0 ? aliasAfter(close + 1, y) : null });
      continue;
    }
    const head = new RegExp(`^(${IDENT}(?:\\s*\\.\\s*${IDENT})*)(@[A-Za-z0-9_$#.]+)?`).exec(sql.slice(p, y));
    if (!head) { entries.push({ kind: 'unknown', alias: null }); continue; }
    const parts = head[1].split('.').map((t) => t.trim());
    const last = parts[parts.length - 1];
    const name = last.startsWith('"') ? last.slice(1, -1) : last.toUpperCase();
    const alias = aliasAfter(p + head[0].length, y) || name;
    const cte = !head[2] && parts.length === 1 ? lookupCte(env, name) : null;
    entries.push(cte ? { kind: 'cte', alias, name, def: cte } : { kind: 'table', alias, name });
  }
  return entries;
}

// The query an inline-view / CTE entry stands for.
function entryQuery(ctx, entry) {
  if (entry.kind === 'view') return parseQuery(ctx, entry.start, entry.end, entry.env);
  if (entry.kind === 'cte') return parseQuery(ctx, entry.def.start, entry.def.end, entry.def.env);
  return null;
}

// Per output position of a block: the select item(s) supplying it, with
// `*` / `t.*` expanded through inline views and CTEs. A `*` over a real
// table has unknown width: { unknown: true }.
function expandBlock(ctx, block, depth = 0) {
  tick(ctx);
  const out = [];
  for (const item of block.items) {
    if (!item.star) { out.push({ providers: [{ item, block }] }); continue; }
    const entries = item.star.qualifier
      ? block.from.filter((en) => sameName(en.alias, item.star.qualifier))
      : block.from;
    if (!entries.length) { out.push({ unknown: true }); continue; }
    for (const en of entries) {
      const q = depth < 12 ? entryQuery(ctx, en) : null;
      if (!q || !q.branches.length) { out.push({ unknown: true }); continue; }
      const perBranch = q.branches.map((br) => expandBlock(ctx, br, depth + 1));
      if (perBranch.some((cols) => cols.some((c) => c.unknown)) || new Set(perBranch.map((c) => c.length)).size !== 1) {
        out.push({ unknown: true });
        continue;
      }
      for (let i = 0; i < perBranch[0].length; i++) {
        out.push({ providers: perBranch.flatMap((cols) => cols[i].providers) });
      }
    }
  }
  return out;
}

// Rule columns whose value an expression [a, b) evaluates to.
function exprSources(ctx, a, b, scope, rules) {
  tick(ctx);
  [a, b] = trimRange(ctx, a, b);
  const out = new Set();
  if (a >= b) return out;
  const { masked, depths } = ctx;
  const d = depths[a];
  const addAll = (set) => { for (const v of set) out.add(v); };

  // a unary sign still shows every digit: -a.cust_no
  if ((masked[a] === '-' || masked[a] === '+') && masked[a + 1] !== masked[a]) return exprSources(ctx, a + 1, b, scope, rules);

  // a || b || c : each operand's value is in the result
  const concat = [];
  let s = a;
  for (let i = a; i < b - 1; i++) {
    if (masked[i] === '|' && masked[i + 1] === '|' && depths[i] === d) { concat.push([s, i]); s = i + 2; i++; }
  }
  if (concat.length) {
    concat.push([s, b]);
    for (const [x, y] of concat) addAll(exprSources(ctx, x, y, scope, rules));
    return out;
  }
  // arithmetic at this level: a different number, not the value
  for (let i = a + 1; i < b; i++) {
    if (depths[i] === d && '+-*/'.includes(masked[i])) {
      const prev = masked.slice(a, i).trimEnd();
      if (prev && !/[(,+\-*/]$/.test(prev) && !/(?:^|[^A-Za-z0-9_$#])(?:E)$/i.test(prev)) return out;
    }
  }
  // ( ... ): a scalar sub-query's value is its select item; else just brackets
  if (masked[a] === '(' && matchingParen(masked, depths, a) === b - 1) {
    const [ia, ib] = trimRange(ctx, a + 1, b - 1);
    if (startsWord(ctx, ia, 'SELECT') || startsWord(ctx, ia, 'WITH')) {
      const q = parseQuery(ctx, ia, ib, scope.block.env);
      for (const br of q.branches) {
        const cols = expandBlock(ctx, br);
        const first = cols[0];
        if (first && first.providers) {
          for (const pr of first.providers) addAll(itemSources(ctx, pr.item, { block: pr.block, parent: pr.block === br ? scope : null }, rules));
        }
      }
      return out;
    }
    return exprSources(ctx, ia, ib, scope, rules);
  }
  // CASE ... END: only the THEN / ELSE results
  if (startsWord(ctx, a, 'CASE') && /(?:^|[^A-Za-z0-9_$#])END$/i.test(masked.slice(Math.max(a, b - 4), b))) {
    const words = matchesAtDepth(RE_CASE_WORDS, masked, depths, a, b, d);
    let nest = 0;
    let resultStart = -1;
    for (const w of words) {
      const word = w.text.toUpperCase();
      if (word === 'CASE') { nest++; continue; }
      if (word === 'END') {
        if (nest === 1 && resultStart >= 0) { addAll(exprSources(ctx, resultStart, w.index, scope, rules)); resultStart = -1; }
        nest--;
        continue;
      }
      if (nest !== 1) continue;
      if (resultStart >= 0 && (word === 'WHEN' || word === 'ELSE')) { addAll(exprSources(ctx, resultStart, w.index, scope, rules)); resultStart = -1; }
      if (word === 'THEN' || word === 'ELSE') resultStart = w.index + w.length;
    }
    return out;
  }
  // function call spanning the whole expression (optionally with OVER / KEEP / WITHIN GROUP)
  const fn = /^([A-Za-z_][A-Za-z0-9_$#]*(?:\s*\.\s*[A-Za-z_][A-Za-z0-9_$#]*)*)\s*\(/.exec(masked.slice(a, b));
  if (fn) {
    const open = a + fn[0].length - 1;
    const close = matchingParen(masked, depths, open);
    if (close > 0 && callTailEnds(ctx, close + 1, b)) {
      const name = fn[1].replace(/\s+/g, '').toUpperCase();
      for (const [x, y] of valueArgs(ctx, name, open, close)) addAll(exprSources(ctx, x, y, scope, rules));
      return out;
    }
  }
  const ref = columnRef(ctx, a, b);
  if (ref) addAll(resolveColumn(ctx, ref.qualifier, ref.column, scope, rules));
  return out;
}

// After a call's ")": only OVER (...), KEEP (...), WITHIN GROUP (...), IGNORE/RESPECT NULLS until b.
function callTailEnds(ctx, p, b) {
  const { masked, depths } = ctx;
  for (;;) {
    while (p < b && isWs(masked[p])) p++;
    if (p >= b) return true;
    const t = /^(?:OVER|KEEP|WITHIN\s+GROUP)\s*\(/i.exec(masked.slice(p, p + 20));
    if (t) {
      const close = matchingParen(masked, depths, p + t[0].length - 1);
      if (close < 0) return false;
      p = close + 1;
      continue;
    }
    const n = /^(?:IGNORE|RESPECT)\s+NULLS\b/i.exec(masked.slice(p, p + 20));
    if (n) { p += n[0].length; continue; }
    return false;
  }
}

// Which arguments of a function carry their value into its result.
// Unknown functions (e.g. fn_get_accrued_interest(.., acct)) carry none.
const FIRST_ARG = new Set(['TRIM', 'LTRIM', 'RTRIM', 'UPPER', 'LOWER', 'INITCAP', 'TO_CHAR', 'TO_NCHAR', 'TO_NUMBER', 'TO_CLOB',
  'TO_NCLOB', 'LPAD', 'RPAD', 'REPLACE', 'MAX', 'MIN', 'ANY_VALUE', 'FIRST_VALUE', 'LAST_VALUE', 'NTH_VALUE', 'LISTAGG',
  'SYS_CONNECT_BY_PATH', 'NULLIF', 'STATS_MODE']);
const ALL_ARGS = new Set(['NVL', 'COALESCE', 'GREATEST', 'LEAST', 'CONCAT']);
function valueArgs(ctx, name, open, close) {
  const { masked, depths } = ctx;
  const d = depths[open] + 1;
  let args = splitTopLevel(ctx, open + 1, close, d);
  if (!args.length) return [];
  // MAX(DISTINCT x) / LISTAGG(DISTINCT x, ',')
  args = args.map(([x, y], i) => {
    if (i === 0) for (const kw of ['DISTINCT', 'UNIQUE', 'ALL']) if (startsWord(ctx, x, kw)) return trimRange(ctx, x + kw.length, y);
    return [x, y];
  });
  // Only Oracle's own functions are known; a package/schema function (pkg.fn) carries nothing.
  if (name.includes('.')) return [];
  const base = name;
  if (base === 'CAST') {
    const [x, y] = args[0];
    const asKw = matchesAtDepth(RE_AS, masked, depths, x, y, d).pop();
    return asKw ? [[x, asKw.index]] : [];
  }
  if (base === 'TRIM') {
    const [x, y] = args[0];
    const fromKw = firstAtDepth(RE_FROM_KW, masked, depths, x, y, d);
    return fromKw ? [[fromKw.index + fromKw.length, y]] : [args[0]];
  }
  if (base === 'NVL2') return args.slice(1, 3);
  if (base === 'DECODE') {
    const out = [];
    for (let i = 2; i < args.length; i += 2) out.push(args[i]);
    if (args.length > 3 && (args.length - 1) % 2 === 1) out.push(args[args.length - 1]);
    return out;
  }
  if (base === 'LAG' || base === 'LEAD') return [args[0], ...(args[2] ? [args[2]] : [])];
  if (ALL_ARGS.has(base)) return args;
  if (FIRST_ARG.has(base)) return [args[0]];
  return [];
}

// The rule columns a column reference stands for: its own name, plus what
// an inline view / CTE column of that name is the value of (recursively).
function resolveColumn(ctx, qualifier, column, scope, rules) {
  tick(ctx);
  const out = new Set();
  if (rules.has(column.toUpperCase())) out.add(column.toUpperCase());
  let targets = [];
  if (qualifier) {
    for (let sc = scope; sc; sc = sc.parent) {
      const hit = sc.block.from.filter((en) => sameName(en.alias, qualifier));
      if (hit.length) { targets = hit; break; }
    }
  } else {
    targets = scope.block.from.filter((en) => en.kind === 'view' || en.kind === 'cte');
  }
  for (const en of targets) {
    if (en.kind !== 'view' && en.kind !== 'cte') continue;
    const q = entryQuery(ctx, en);
    if (!q || !q.branches.length) continue;
    // position of `column` in the view's output: its explicit column list, else the first branch's names
    let pos = -1;
    const explicit = en.kind === 'cte' ? en.def.columns : null;
    const first = expandBlock(ctx, q.branches[0]);
    if (explicit) pos = explicit.findIndex((n) => sameName(n, column));
    else if (!first.some((c) => c.unknown)) pos = first.findIndex((c) => sameName(c.providers[0].item.outputName, column));
    else {
      // a `*` over a real table in the view: the name passes through it unchanged
      pos = first.findIndex((c) => !c.unknown && sameName(c.providers[0].item.outputName, column));
      if (pos < 0) {
        for (const br of q.branches) for (const en2 of br.from) {
          if (en2.kind === 'view' || en2.kind === 'cte') {
            for (const v of resolveColumn(ctx, en2.alias, column, { block: br, parent: null }, rules)) out.add(v);
          }
        }
        continue;
      }
    }
    if (pos < 0) continue;
    for (const br of q.branches) {
      const cols = expandBlock(ctx, br);
      const c = cols[pos];
      if (!c || c.unknown) continue;
      for (const pr of c.providers) for (const v of itemSources(ctx, pr.item, { block: pr.block, parent: null }, rules)) out.add(v);
    }
  }
  return out;
}

function itemSources(ctx, item, scope, rules) {
  if (item.star) return new Set();
  return exprSources(ctx, item.exprStart, item.exprEnd, scope, rules);
}

// Per output position (aligned with Oracle's described columns): the rule
// columns that position's value is, and the select item text. Positions it
// cannot line up are left out (name matching still covers them).
function lineageByPosition(sql, columnCount, rules) {
  const ctx = makeCtx(sql);
  const q = parseQuery(ctx, 0, sql.length, null);
  const byPos = Array.from({ length: columnCount }, () => ({ sources: new Set(), items: [] }));
  const unaligned = [];
  q.branches.forEach((br, bi) => {
    const cols = expandBlock(ctx, br);
    const firstUnknown = cols.findIndex((c) => c.unknown);
    const place = (c, pos) => {
      if (!c || c.unknown || pos < 0 || pos >= columnCount) return;
      for (const pr of c.providers) {
        const found = itemSources(ctx, pr.item, { block: pr.block, parent: null }, rules);
        for (const v of found) byPos[pos].sources.add(v);
        if (found.size) byPos[pos].items.push(pr.item.text.replace(/\s+/g, ' ').trim().slice(0, 200));
      }
    };
    if (firstUnknown < 0) {
      if (cols.length !== columnCount) { unaligned.push(`branch ${bi + 1}: ${cols.length} select items vs ${columnCount} columns`); return; }
      cols.forEach((c, i) => place(c, i));
      return;
    }
    const lastUnknown = cols.length - 1 - [...cols].reverse().findIndex((c) => c.unknown);
    for (let i = 0; i < firstUnknown; i++) place(cols[i], i);
    for (let i = lastUnknown + 1; i < cols.length; i++) place(cols[i], columnCount - (cols.length - i));
  });
  return { byPos, unaligned };
}

// ---------- 4. the rewrite ----------

const quoteIdent = (name) => `"${name}"`;
// Types TO_CHAR handles; anything else (LOBs, RAW, LONG, objects) is masked in the row pass only.
const SQL_MASKABLE = /^(N?VARCHAR2?|N?CHAR|NUMBER|FLOAT|BINARY_FLOAT|BINARY_DOUBLE|DATE|TIMESTAMP.*|INTEGER|DECIMAL)$/i;

// Wrap `sql` so every column that carries a rule's column comes back masked.
// -> { sql, outcome, reason?, columns: [{name, rule, how, matchedBy, items}], rowPass: [{name, column}], detail }
async function maskSelectList(sql, rules, label = '') {
  const tag = label ? ` — dataset "${label}"` : '';
  const index = ruleIndex(rules);
  const result = (extra) => ({ sql, outcome: 'unchanged', columns: [], rowPass: [], ...extra });
  if (!index.size) return result({ reason: 'no active masking rules' });

  // 1. cheap pre-check: a rule's column can only reach the output if its name occurs, or through *
  const names = [...index.keys()].map((n) => n.replace(/[$#]/g, (c) => `\\${c}`));
  const mentions = new RegExp(`(?<![A-Za-z0-9_$#])(?:${names.join('|')})(?![A-Za-z0-9_$#])`, 'i').test(sql);
  if (!mentions && !sql.includes('*')) {
    trace.step('masking', `No masked column can appear in this query${tag}`, { dataset: label });
    return result({ reason: 'no rule column occurs in the query' });
  }

  // 2. Oracle's own view of the output columns
  let cols;
  try {
    cols = await db.describe(sql);
  } catch (err) {
    trace.step('masking', `Could not describe the query — masking falls back to the row pass${tag}`, { error: String(err?.message || err) }, { level: 'warn' });
    return result({ outcome: 'row-pass', reason: `describe failed: ${String(err?.message || err)}` });
  }

  // 3. lineage (best effort: name matching alone still applies if this fails)
  let lineage = { byPos: cols.map(() => ({ sources: new Set(), items: [] })), unaligned: [] };
  let lineageError = null;
  try {
    lineage = lineageByPosition(sql, cols.length, index);
  } catch (err) {
    lineageError = String(err?.message || err);
  }

  const picks = [];
  const allNames = new Set(cols.map((c) => String(c.name).toUpperCase()));
  cols.forEach((c, i) => {
    const byName = ruleForName(index, c.name, allNames);
    const via = [...lineage.byPos[i].sources].map((n) => index.get(n)).filter(Boolean);
    const rule = byName || (via.length ? strictest(via) : null);
    if (!rule) return;
    picks.push({
      pos: i, name: c.name, type: c.dbTypeName, rule,
      matchedBy: byName ? 'output name' : `value of ${via.map((r) => r.businessName).join(', ')}`,
      items: lineage.byPos[i].items,
    });
  });
  const columns = picks.map((p) => ({ name: p.name, rule: p.rule.businessName, how: describeRule(p.rule), matchedBy: p.matchedBy, items: p.items }));
  const rowPass = picks.map((p) => ({ name: p.name, rule: p.rule }));
  const notes = { lineageError, unaligned: lineage.unaligned };
  if (!picks.length) {
    trace.step('masking', `No masked column in this query's output${tag}`, { dataset: label, outputColumns: cols.map((c) => c.name), ...notes });
    return result({ reason: 'no output column carries a rule column', notes });
  }

  // 4. cases a wrapper cannot handle -> the row pass masks these names
  const seen = new Set();
  const dupes = cols.filter((c) => (seen.has(c.name) ? true : (seen.add(c.name), false))).map((c) => c.name);
  const longs = cols.filter((c) => /^LONG/i.test(c.dbTypeName || '')).map((c) => c.name);
  const fallback = (reason) => {
    trace.step('masking', `Masking applied to the rows instead of the SQL${tag}`, { reason, maskedColumns: columns, ...notes }, { level: 'warn' });
    return { sql, outcome: 'row-pass', reason, columns, rowPass, notes };
  };
  if (dupes.length) return fallback(`the query returns duplicate column names (${[...new Set(dupes)].join(', ')})`);
  if (longs.length) return fallback(`LONG column(s) cannot pass through an inline view (${longs.join(', ')})`);

  const byPos = new Map(picks.map((p) => [p.pos, p]));
  const list = cols.map((c, i) => {
    const p = byPos.get(i);
    const ref = `q.${quoteIdent(c.name)}`;
    if (p && SQL_MASKABLE.test(p.type || '')) return `${maskExpression(ref, p.rule)} AS ${quoteIdent(c.name)}`;
    return ref;
  });
  const wrapAround = (inner) => `SELECT ${list.join(',\n       ')}\nFROM (SELECT q0.*, ROWNUM AS ${RN} FROM (\n${inner}\n) q0) q\nORDER BY q.${RN}`;
  const wrapped = wrapAround(sql);
  // the same, with the report's (restricted) query left out — what the trace PDF prints
  const outerSql = wrapAround('    … the restricted query, unchanged …');

  // 5. Oracle must accept the wrapper; otherwise the original runs and the row pass masks
  try {
    await db.describe(wrapped);
  } catch (err) {
    return fallback(`Oracle rejected the masking wrapper: ${String(err?.message || err)}`);
  }
  trace.step('masking', `SQL wrapped with masking${tag}`, () => ({
    summary: `${picks.length} of ${cols.length} output column(s) masked in the SQL; the report's own query runs unchanged inside`,
    maskedColumns: columns,
    rowPassOnly: picks.filter((p) => !SQL_MASKABLE.test(p.type || '')).map((p) => `${p.name} (${p.type})`),
    ...notes,
    sql: wrapped,
  }));
  return { sql: wrapped, outerSql, outcome: 'wrapped', columns, rowPass, notes };
}

// ---------- 5. the row pass ----------
// Masks, in place, every column a rule names plus the names maskSelectList
// found (`rowPass`). Returns the column names it touched.
function maskRows(rows, rules, rowPass = []) {
  const index = ruleIndex(rules);
  if (!index.size || !Array.isArray(rows) || !rows.length) return [];
  const extra = new Map(rowPass.map((r) => [r.name, r.rule]).filter(([, r]) => r));
  const keys = new Set();
  for (const row of rows.slice(0, 50)) for (const k of Object.keys(row)) keys.add(k);
  const allNames = new Set([...keys].map((k) => String(k).toUpperCase()));
  const targets = [...keys].map((k) => [k, extra.get(k) || ruleForName(index, k, allNames)]).filter(([, r]) => r);
  if (!targets.length) return [];
  for (const row of rows) {
    for (const [k, rule] of targets) if (Object.prototype.hasOwnProperty.call(row, k)) row[k] = maskValue(row[k], rule);
  }
  return targets.map(([k]) => k);
}

module.exports = {
  MASK_TYPES,
  getBusinessNames,
  normalizeRule,
  describeRule,
  loadActiveRules,
  maskExpression,
  maskValue,
  maskSelectList,
  maskRows,
  // exported for tests
  lineageByPosition,
  oracleText,
};
