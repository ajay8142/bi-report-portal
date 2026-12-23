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
const trace = require('./traceService');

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
  const seen = []; // for the debug trace only
  const note = (name, info, source) => seen.push({
    table: name,
    source,
    columns: info.cols.size,
    resolvedAs: !info.canonical ? 'not found — no columns resolved, so it is never filtered'
      : info.canonical === name ? 'table / view in the connected schema'
        : `synonym of ${info.canonical}`,
  });
  for (const name of names) {
    const hit = catalogCache.get(name);
    if (hit && Date.now() - hit.at < CATALOG_TTL_MS) { out[name] = hit; note(name, hit, 'catalog cache (valid for 10 min)'); continue; }
    const info = await lookupTable(name);
    const entry = { ...info, at: Date.now() };
    catalogCache.set(name, entry);
    out[name] = entry;
    note(name, entry, 'Oracle data dictionary (USER_TAB_COLUMNS / USER_SYNONYMS / ALL_TAB_COLUMNS)');
  }
  trace.step('restriction', 'Resolved table metadata (which columns each table has)', { tables: seen });
  return out;
}

// ---------- 4. filters ----------
function bindName(dimensionId, column) {
  return `restrict_${(dimensionId + '_' + column).replace(/[^A-Za-z0-9_]/g, '_')}`;
}

// Just the IN/NOT IN fragment (chunked for ORA-01795's 1000-item limit),
// shared by buildCondition (one dimension, one column) and
// buildRoleScopedCondition (one role's branch/account-class pair, see below).
function buildInFragment(qualifier, column, mode, values, bind) {
  const binds = {};
  if (mode === 'whitelist' && !values.length) return { text: '1 = 0', binds };
  const op = mode === 'blocklist' ? 'NOT IN' : 'IN';
  const sorted = values.map(String).sort();
  const chunks = [];
  for (let i = 0; i < sorted.length; i += 999) chunks.push(sorted.slice(i, i + 999)); // ORA-01795
  let text;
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
  return { text, binds };
}

// Same condition text as sql_restrict.apply_restrictions_to_sql.
function buildCondition(qualifier, column, { dim, mode, values, nullPasses }) {
  const bind = bindName(dim.dimension_id, column);
  let { text, binds } = buildInFragment(qualifier, column, mode, values, bind);
  if (nullPasses) text = `(${text} OR ${qualifier}.${column} IS NULL)`;
  return { text, binds };
}

// Account Class's role-scoped condition: ((branch IN (role1 branches) AND
// account_class IN (role1 classes)) OR (branch IN (role2 branches) AND
// account_class IN (role2 classes)) OR ...). branchQualifier/branchColumn and
// acctQualifier/acctColumn can be different tables (a joined query where
// branch comes off one table and account class off another) — see where this
// is called in injectRestrictions for how the branch side is chosen.
function buildRoleScopedCondition(dimensionId, branchQualifier, branchColumn, acctQualifier, acctColumn, roles) {
  if (!roles.length) return { text: '1 = 0', binds: {} };
  const binds = {};
  const orParts = roles.map((role, i) => {
    const branchBind = bindName(dimensionId, `${branchColumn}_br${i}`);
    const acctBind = bindName(dimensionId, `${acctColumn}_ac${i}`);
    const branchFrag = buildInFragment(branchQualifier, branchColumn, 'whitelist', role.branches, branchBind);
    const acctFrag = buildInFragment(acctQualifier, acctColumn, 'whitelist', role.accountClasses, acctBind);
    Object.assign(binds, branchFrag.binds, acctFrag.binds);
    return `(${branchFrag.text} AND ${acctFrag.text})`;
  });
  const text = orParts.length === 1 ? orParts[0] : `(${orParts.join(' OR ')})`;
  return { text, binds };
}

// Which (table, column) each dimension filters, over every real table the
// statement uses — sql_restrict.apply_restrictions_to_sql's matching loop.
function planDimensions(usedTables, catalog, dimensionConfigs, restrictions, notes = null) {
  const plan = [];
  for (const dim of dimensionConfigs) {
    const restriction = restrictions[dim.dimension_id];
    if (!restriction) { // nothing resolved -> unrestricted for this dimension
      notes?.push({ dimension: dim.name, applied: false, reason: 'No restriction was resolved for this user, so this dimension is unrestricted' });
      continue;
    }
    const values = [...(restriction.values || [])];
    const mode = restriction.mode || 'blocklist';
    if (mode === 'blocklist' && !values.length) {
      notes?.push({ dimension: dim.name, applied: false, reason: 'Blocklist mode with no blocked values, so nothing to filter' });
      continue;
    }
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
    if (entries.length) plan.push({ dim, mode, values, nullPasses: !!vcfg.null_passes, entries, roles: restriction.roles || null });
    notes?.push(entries.length
      ? {
        dimension: dim.name,
        applied: true,
        mode,
        allowedValueCount: values.length,
        nullPasses: !!vcfg.null_passes,
        filters: entries.map((e) => ({ table: e.table, column: e.column, ...(e.canonical ? { synonymOf: e.canonical } : {}) })),
      }
      : {
        dimension: dim.name,
        applied: false,
        reason: `No table used by this query has any of the ${cols.length} column names configured for this dimension`,
      });
  }
  return plan;
}

// Splits the final SQL into [{text, inserted?}] pieces so a debug trace can show
// exactly which text was spliced in. Mirrors how the inserts are applied below
// (descending position, so two inserts at the same position end up in reverse
// order). Returns null if the pieces don't add up to the real result.
function highlightSegments(original, inserts, finalSql) {
  const ordered = inserts.map((ins, k) => ({ ...ins, k })).sort((a, b) => a.pos - b.pos || b.k - a.k);
  const segments = [];
  let cursor = 0;
  for (const ins of ordered) {
    if (ins.pos > cursor) segments.push({ text: original.slice(cursor, ins.pos) });
    segments.push({ text: ins.text, inserted: true });
    cursor = ins.pos;
  }
  if (cursor < original.length) segments.push({ text: original.slice(cursor) });
  return segments.map((s) => s.text).join('') === finalSql ? segments : null;
}

// Returns { sql, params, applied: [{dimension, table, column}], detail }.
// `label` (the dataset name) is only used to caption debug-trace steps.
// `detail` is only built while a debug trace is active (undefined otherwise): the
// original and restricted SQL and how the restriction was applied, for the
// trace PDF (see getRestrictedDatasets).
async function injectRestrictions(sql, dimensionConfigs, restrictions, label = '') {
  const tag = label ? ` — dataset "${label}"` : '';
  const cleaned = cleanSql(sql);
  const traced = trace.active();
  // Every way a query can pass through with no filter added.
  const leaveUnrestricted = (reason, plan = null) => {
    trace.step('restriction', `SQL left unrestricted${tag}`, { reason, sql: cleaned }, { level: 'warn' });
    return {
      sql: cleaned, params: {}, applied: [],
      detail: traced ? { outcome: 'unrestricted', reason, originalSql: trace.formatSql(cleaned), plan } : undefined,
    };
  };
  if (!cleaned || !restrictions || !Object.keys(restrictions).length) {
    return leaveUnrestricted(!cleaned ? 'The query text is empty' : 'No restriction values were resolved for this user at all');
  }

  const { blocks, cteNames } = analyzeSql(cleaned);
  const used = [...new Set(blocks.flatMap((b) => b.tables.map((t) => t.name)))]
    .filter((n) => n !== 'DUAL' && !cteNames.has(n));
  trace.step('restriction', `Analysed SQL structure${tag}`, () => ({
    queryBlocks: blocks.map((b, i) => ({
      block: i + 1,
      tables: b.tables.map((t) => (t.qualifier && t.qualifier.toUpperCase() !== t.name ? `${t.name} (alias ${t.qualifier})` : t.name)),
      hasWhere: !!b.where,
      nestingDepth: b.depth,
    })),
    cteNames: [...cteNames],
    realTables: used,
  }));
  if (!used.length) {
    return leaveUnrestricted('The query reads no real tables (only DUAL / WITH-clause names), so there is nothing to filter');
  }

  const catalog = await resolveCatalog(used);
  const notes = [];
  const plan = planDimensions(used, catalog, dimensionConfigs, restrictions, notes);
  trace.step('restriction', `Restriction plan (which dimensions apply to this query)${tag}`, { dimensions: notes });
  if (!plan.length) {
    return leaveUnrestricted('No restriction dimension matched a column of any table used by this query', notes);
  }

  const inserts = [];
  const params = {};
  const applied = [];
  const blockEdits = []; // debug trace only
  let blockNo = 0;
  // The Branch dimension's own plan (if any) — used below to pair a role-scoped
  // Account Class condition with a branch column, which may sit on a different
  // table than Account Class's own column in a joined query.
  const branchPlan = plan.find((pp) => (pp.dim.name || '').trim().toUpperCase() === 'BRANCH');

  for (const block of blocks) {
    blockNo++;
    const conds = [];
    // Every branch-column occurrence in THIS block, keyed by table name (first
    // occurrence wins if a table appears twice) — real tables actually present
    // in this query, not just configured anywhere. Used to pick the branch side
    // of a role-scoped Account Class condition: prefer the same table Account
    // Class matched on, otherwise any other joined table that has a branch column.
    const branchOccurrencesByTable = new Map();
    if (branchPlan) {
      for (const bt of block.tables) {
        if (bt.name === 'DUAL' || cteNames.has(bt.name) || branchOccurrencesByTable.has(bt.name)) continue;
        const be = branchPlan.entries.find((e) => e.table === bt.name);
        if (be) branchOccurrencesByTable.set(bt.name, { qualifier: bt.qualifier, column: be.column });
      }
    }
    const anyBranchOccurrence = branchOccurrencesByTable.size ? [...branchOccurrencesByTable.values()][0] : null;

    for (const t of block.tables) {
      if (t.name === 'DUAL' || cteNames.has(t.name)) continue;
      for (const p of plan) {
        for (const e of p.entries) {
          if (e.table !== t.name) continue;
          let text, binds, branchColumnUsed;
          if (p.roles && p.roles.length) {
            const branchSide = branchOccurrencesByTable.get(t.name) || anyBranchOccurrence;
            if (branchSide) {
              ({ text, binds } = buildRoleScopedCondition(p.dim.dimension_id, branchSide.qualifier, branchSide.column, t.qualifier, e.column, p.roles));
              branchColumnUsed = branchSide.column;
            } else {
              // No branch column anywhere in this query — nothing to correlate
              // against, so fall back to the flat union of allowed classes
              // across every role (same as before this feature existed).
              ({ text, binds } = buildCondition(t.qualifier, e.column, p));
            }
          } else {
            ({ text, binds } = buildCondition(t.qualifier, e.column, p));
          }
          conds.push(text);
          Object.assign(params, binds);
          applied.push({ dimension: p.dim.name, table: e.table, column: e.column, ...(branchColumnUsed ? { correlatedWithBranchColumn: branchColumnUsed } : {}) });
        }
      }
    }
    if (!conds.length) {
      blockEdits.push({ block: blockNo, action: 'left as is — none of its tables is subject to a restriction' });
      continue;
    }
    const condText = conds.join(' AND ');
    if (block.where) {
      inserts.push({ pos: block.where.start, text: ' (' });
      inserts.push({ pos: block.where.end, text: `\n) AND (${condText}) ` });
    } else {
      inserts.push({ pos: block.fromEnd, text: `\nWHERE ${condText} ` });
    }
    blockEdits.push({
      block: blockNo,
      action: block.where
        ? 'wrapped the existing WHERE in brackets, then ANDed the restriction filters after it'
        : 'had no WHERE, so one was added with the restriction filters',
      filters: conds,
    });
  }
  let out = cleaned;
  inserts.sort((a, b) => b.pos - a.pos);
  for (const ins of inserts) out = out.slice(0, ins.pos) + ins.text + out.slice(ins.pos);

  // The query before and after, laid out readably. `segments` is the restricted
  // SQL as pieces; `inserted` pieces are what the engine added. Laid out once and
  // shared by the timeline step and the trace PDF's evidence.
  const rewrite = traced ? {
    insertedCount: inserts.length,
    originalSql: trace.formatSql(cleaned),
    segments: trace.formatSegments(highlightSegments(cleaned, inserts, out) || [{ text: out }]),
  } : null;
  trace.step('restriction', `SQL rewritten with restrictions${tag}`, () => ({
    summary: `${applied.length} restriction filter(s) added across ${blockEdits.filter((b) => b.filters).length} query block(s)`,
    appliedFilters: applied,
    blocks: blockEdits,
    // Restriction filters are bound, not inlined: these are the bind variable values.
    restrictionBinds: params,
    sqlRewrite: rewrite,
  }));
  return {
    sql: out, params, applied,
    detail: traced ? {
      outcome: 'restricted',
      originalSql: rewrite.originalSql,
      segments: rewrite.segments,
      insertedCount: rewrite.insertedCount,
      plan: notes,                 // per dimension: applied to which table.column, or why not
      blocks: blockEdits,          // per query block: what was done to its WHERE
      appliedFilters: applied,
      // The values themselves are in the "restricted values" evidence; here only how many each bind carries.
      restrictionBinds: Object.entries(params).map(([name, v]) => ({ name, valueCount: String(v).split(',').length })),
    } : undefined,
  };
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

// The bind variable names a statement uses, in order of first appearance.
function bindNamesOf(sql) {
  const masked = maskSql(sql); // never treat ':x' inside a literal/comment as a bind
  const names = [];
  const re = /:([A-Za-z][A-Za-z0-9_]*)/g;
  let m;
  while ((m = re.exec(masked))) if (!names.includes(m[1])) names.push(m[1]);
  return names;
}

function explodeAndBind(sql, params) {
  const bindNames = bindNamesOf(sql);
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

async function executeRestricted(sql, params, label = '') {
  const { sql: finalSql, binds } = explodeAndBind(sql, params);
  trace.step('restriction', `Prepared SQL for execution${label ? ` — dataset "${label}"` : ''}`, () => ({
    bindVariables: Object.keys(binds),
    bindExpansion: finalSql !== sql
      ? 'Comma-separated multi-value binds were expanded into one bind variable per value (e.g. :x → :x_0, :x_1)'
      : 'No expansion needed — every bind carries a single value',
  }));
  const startedMs = Date.now();
  const result = await db.execute(finalSql, binds);
  return { rows: result.rows.map(sanitizeRow), executeMs: Date.now() - startedMs };
}

// The report parameters one dataset's own SQL binds, with the value each got —
// what the trace PDF lists next to that query. Restriction binds (added later)
// are not in the original SQL, so they never appear here.
function parameterBindsOf(originalSql, params) {
  const lower = {};
  for (const [k, v] of Object.entries(params || {})) lower[k.toLowerCase()] = v;
  const out = {};
  for (const name of bindNamesOf(originalSql)) {
    const v = lower[name.toLowerCase()];
    out[name] = v === undefined || v === null ? null : (Array.isArray(v) ? v.join(',') : v);
  }
  return out;
}

// ---------- 6. entry point ----------
// Same call shape as reportingToolService.getRestrictedDatasets(datasets, params, flexcubeUserId).
// `masking` ({ rules } from maskingEngine.loadActiveRules) is given when the
// user's assignment has Masking ON: each restricted query is then wrapped so
// its sensitive columns come back masked, and the rows get a final masking
// pass (see maskingEngine.js). Without it the path is exactly the unmasked one.
// `currBranch` is the user's resolved current branch (clientController.resolveCurrentBranch)
// — passed through to restrictionValues.resolveRestrictions for the Account
// Class dimension, whose FLEXCUBE function now requires it (P_CURR_BRANCH).
async function getRestrictedDatasets(datasets, params, flexcubeUserId, { masking = null, currBranch = null } = {}) {
  const reportingToolService = require('./reportingToolService');
  const restrictionValues = require('./restrictionValues');
  const maskingEngine = masking ? require('./maskingEngine') : null;

  const dimensionConfigs = await reportingToolService.getRestrictionConfig();
  trace.step('restriction', 'Loaded restriction dimension configuration', () => ({
    dimensions: (dimensionConfigs || []).map((d) => ({
      id: d.dimension_id,
      name: d.name,
      matchesColumnNames: (d.column_names || []).length,
      valueSource: d.value_source_type || 'none (not resolved from FLEXCUBE)',
      mode: d.value_source_config?.mode,
      function: d.value_source_config?.function,
      table: d.value_source_config?.table,
    })),
  }));
  // Readiness — the same refusal ReportingTool's restricted-rows makes: with
  // no dimension configured to resolve values, every report would run
  // unfiltered. Refuse instead.
  if (!(dimensionConfigs || []).some((d) => d.value_source_type === 'core_banking_query' && (d.column_names || []).length)) {
    throw new Error('Row-level restriction is not configured (no dimension resolves its values from FLEXCUBE) — refusing to run reports unfiltered.');
  }
  const restrictions = await restrictionValues.resolveRestrictions(flexcubeUserId, currBranch);
  const configuredDims = dimensionConfigs.filter((d) => (d.column_names || []).length);
  if (masking) {
    trace.step('masking', `Masking is ON for this run — ${masking.rules.length} active rule(s)`, () => ({
      rules: masking.rules.map((r) => ({ column: r.column, how: maskingEngine.describeRule(r) })),
    }));
  }

  const result = {};
  for (const ds of datasets) {
    const handle = trace.begin('restriction', `Dataset "${ds.name}": restrict and run`, () => ({
      dataset: ds.name,
      bindParameters: params,
    }));
    // Timestamps / timings for the trace PDF's per-query section.
    const startedMs = Date.now();
    let detail;
    let restrictMs = null;
    let executeMs = null;
    let maskDetail = null; // only when masking is on
    const record = (extra) => trace.evidence('dataset', () => ({
      name: ds.name,
      at: new Date(startedMs).toISOString(),
      restrictMs,
      executeMs,
      totalMs: Date.now() - startedMs,
      parameterBinds: parameterBindsOf(ds.sql, params),
      originalSql: detail?.originalSql ?? trace.formatSql(cleanSql(ds.sql)), // the failure case may not have `detail`
      ...detail,
      ...(maskDetail ? { masking: maskDetail } : {}),
      ...extra,
    }));
    try {
      const injected = await injectRestrictions(ds.sql, configuredDims, restrictions, ds.name);
      detail = injected.detail;
      restrictMs = Date.now() - startedMs;
      let runSql = injected.sql;
      let masked = null;
      if (masking) {
        const maskStartedMs = Date.now();
        masked = await maskingEngine.maskSelectList(injected.sql, masking.rules, ds.name);
        runSql = masked.sql;
        maskDetail = {
          outcome: masked.outcome,
          reason: masked.reason || null,
          columns: masked.columns,
          maskedSql: masked.outerSql || null, // the outer SELECT only; the restricted query is printed separately
          maskMs: Date.now() - maskStartedMs,
        };
      }
      const executed = await executeRestricted(runSql, { ...params, ...injected.params }, ds.name);
      executeMs = executed.executeMs;
      if (masking) {
        // Last line of defence: every column a rule names (or the SQL step
        // traced back to one) is masked in the rows too. Idempotent, so the
        // values the SQL already masked come out unchanged.
        maskDetail.rowPassColumns = maskingEngine.maskRows(executed.rows, masking.rules, masked.rowPass);
      }
      result[ds.name] = executed.rows;
      handle.end({ rowCount: executed.rows.length });
      record({ rowCount: executed.rows.length });
    } catch (err) {
      handle.fail(err);
      record({ error: String(err?.message || err) });
      throw err;
    }
  }
  return result;
}

// The SQL-reading helpers, shared with maskingEngine.js (read-only use).
const sqlText = {
  maskSql, depthMap, matchingParen, matchesAtDepth, firstAtDepth,
  NB, IDENT, NOT_AN_ALIAS, RE_CLAUSE_END, RE_JOIN, RE_ON_USING,
};

module.exports = { getRestrictedDatasets, injectRestrictions, explodeAndBind, bindNamesOf, analyzeSql, maskSql, cleanSql, sqlText };
