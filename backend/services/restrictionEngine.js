// ============================================================
//  restrictionEngine.js
//  Local port of ReportingTool's sql_restrict.py — injects a row-level
//  restriction filter into a real report's dataset SQL and executes it
//  directly against this project's own FLEXCUBE connection (config/db.js),
//  instead of sending the SQL to ReportingTool for every report run.
//
//  SCOPE: this version does NOT use a SQL parser. node-sql-parser has no
//  Oracle dialect — it rejects Oracle's `(+)` outer joins outright and, under
//  its closest ('postgresql') fallback, double-quotes and lowercases
//  identifiers on a re-render. So the SQL is analysed by a small scope-aware
//  scanner over a literal/comment-MASKED copy of the ORIGINAL text, and the
//  extra condition is spliced into that original text — the SELECT/FROM text
//  is never regenerated.
//
//  The scanner finds every ROW-PRODUCING select: the top-level query, each
//  branch of a UNION / INTERSECT / MINUS, every inline view in a FROM clause
//  (nested to any depth) and every WITH-clause body — and injects the
//  restriction into each one's own WHERE. Scalar subqueries in a SELECT list
//  or WHERE are deliberately left alone: they contribute values, not rows.
//  Old-style comma joins (incl. `(+)`) and ANSI JOIN ... ON both work.
//
//  Fails CLOSED: anything the scanner cannot analyse with confidence
//  (unbalanced parens, `&NAME` lexical substitution, an unrecognised FROM item
//  or statement shape) throws — the report is never run unrestricted.
// ============================================================

const db = require('../config/db');


// --- literal/comment masking, so keyword/paren scanning never matches
// inside a string literal or comment (mirrors sql_guard.mask_literals'
// purpose on the Python side) ---
function maskLiterals(sql) {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      out += ' ';
      i++;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") { out += '  '; i += 2; continue; }
        if (sql[i] === "'") { out += ' '; i++; break; }
        out += ' '; i++;
      }
      continue;
    }
    if (ch === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') { out += ' '; i++; }
      continue;
    }
    if (ch === '/' && sql[i + 1] === '*') {
      out += '  '; i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) { out += ' '; i++; }
      if (i < sql.length) { out += '  '; i += 2; }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

// Paren depth at every character index, over the masked text — lets us
// find the outermost (depth 0) WHERE and the outermost insertion point,
// ignoring anything inside a scalar subquery or function call.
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

// --- scope-aware SELECT-block scanner ---------------------------------------
// Every helper works on the MASKED text (literals/comments blanked, same
// length as the original, so indices map 1:1 onto the original SQL) plus its
// paren-depth map. "Top level of a range" = characters sitting at the range's
// own base depth, i.e. not inside a nested ( ... ).
const SET_OP_RE     = /\b(?:UNION\s+ALL|UNION|INTERSECT|MINUS|EXCEPT)\b/ig;
const CLAUSE_END_RE = /\b(?:WHERE|GROUP\s+BY|HAVING|ORDER\s+BY|CONNECT\s+BY|START\s+WITH|MODEL|FETCH\s+(?:FIRST|NEXT)|OFFSET|FOR\s+UPDATE)\b/ig;
const JOIN_RE       = /\b(?:(?:INNER|LEFT|RIGHT|FULL|CROSS|NATURAL|OUTER)\s+)*JOIN\b/ig;
const IDENT         = '(?:"[^"]+"|[A-Za-z_][\\w$#]*)';
const TABLE_ITEM_RE = new RegExp(`^(${IDENT}(?:\\s*\\.\\s*${IDENT})*)(?:\\s*@\\s*[\\w$#.]+)?\\s*(?:AS\\s+)?(${IDENT})?$`, 'i');

function topLevelMatches(masked, depths, re, start, end, base) {
  const r = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  r.lastIndex = start;
  const out = [];
  let m;
  while ((m = r.exec(masked)) && m.index < end) {
    if (depths[m.index] === base) out.push({ index: m.index, text: m[0] });
    if (m[0].length === 0) r.lastIndex++;
  }
  return out;
}

// Index of the ')' closing the '(' at `open` (whose own depth is `base`).
function matchingClose(masked, depths, open, base) {
  for (let i = open + 1; i < masked.length; i++) {
    if (masked[i] === ')' && depths[i] === base) return i;
  }
  return -1;
}

function skipWs(masked, pos, end) {
  while (pos < end && /\s/.test(masked[pos])) pos++;
  return pos;
}

function parenBalance(masked) {
  let d = 0;
  for (let i = 0; i < masked.length; i++) {
    if (masked[i] === '(') d++;
    else if (masked[i] === ')') d--;
  }
  return d;
}

// Walks one query expression range, splitting it on top-level set operators.
function collectRange(ctx, start, end, base) {
  const ops = topLevelMatches(ctx.masked, ctx.depths, SET_OP_RE, start, end, base);
  let bs = start;
  for (const op of ops) {
    collectBranch(ctx, bs, op.index, base);
    bs = op.index + op.text.length;
  }
  collectBranch(ctx, bs, end, base);
}

// One branch: `SELECT ...`, `WITH ... SELECT ...`, or a parenthesised query.
function collectBranch(ctx, bs, be, base) {
  const { masked, depths } = ctx;
  const s = skipWs(masked, bs, be);
  if (s >= be) return;

  if (masked[s] === '(') {
    const q = matchingClose(masked, depths, s, base);
    if (q < 0 || masked.slice(q + 1, be).trim() !== '') {
      throw new Error('unsupported parenthesised query shape');
    }
    return collectRange(ctx, s + 1, q, base + 1);
  }

  const head = masked.slice(s, Math.min(be, s + 8));

  if (/^WITH\b/i.test(head)) {
    let pos = s + 4;
    for (;;) {
      pos = skipWs(masked, pos, be);
      const idm = new RegExp('^' + IDENT, 'i').exec(masked.slice(pos, be));
      if (!idm || /^(?:FUNCTION|PROCEDURE)$/i.test(idm[0])) throw new Error('unsupported WITH clause');
      pos = skipWs(masked, pos + idm[0].length, be);
      if (masked[pos] === '(') {            // optional CTE column list
        const q = matchingClose(masked, depths, pos, base);
        if (q < 0) throw new Error('unbalanced WITH column list');
        pos = skipWs(masked, q + 1, be);
      }
      if (!/^AS\b/i.test(masked.slice(pos, pos + 3))) throw new Error('unsupported WITH clause (expected AS)');
      pos = skipWs(masked, pos + 2, be);
      if (masked[pos] !== '(') throw new Error('unsupported WITH clause (expected body)');
      const q = matchingClose(masked, depths, pos, base);
      if (q < 0) throw new Error('unbalanced WITH body');
      collectRange(ctx, pos + 1, q, base + 1);
      pos = skipWs(masked, q + 1, be);
      if (masked[pos] === ',') { pos++; continue; }
      break;
    }
    return collectBranch(ctx, pos, be, base);
  }

  if (!/^SELECT\b/i.test(head)) throw new Error('unsupported statement (not a SELECT)');

  const fromHit = topLevelMatches(masked, depths, /\bFROM\b/ig, s, be, base)[0];
  if (!fromHit) return;                      // no FROM -> no base tables to restrict
  const fromStart = fromHit.index + 4;
  const ends = topLevelMatches(masked, depths, CLAUSE_END_RE, fromStart, be, base);
  const fromEnd = ends.length ? ends[0].index : be;
  const tables = parseFromClause(ctx, fromStart, fromEnd, base);

  // Trim trailing whitespace / ';' using the ORIGINAL text, not the masked one:
  // masking blanks string literals to spaces, so trimming the masked text would
  // eat a trailing literal (`... AUTH_STAT = 'A'`) and the splice would land in
  // the middle of the last condition.
  let trimmedEnd = be;
  while (trimmedEnd > s && /[\s;]/.test(ctx.sql[trimmedEnd - 1])) trimmedEnd--;

  const whereHit = ends.find((e) => /^WHERE$/i.test(e.text));
  let insertAt;
  if (whereHit) {
    const next = ends.find((e) => e.index > whereHit.index);
    insertAt = next ? next.index : trimmedEnd;
  } else {
    insertAt = ends.length ? ends[0].index : trimmedEnd;
  }
  ctx.blocks.push({
    tables, hasWhere: !!whereHit, insertAt,
    // Where the existing predicate starts, so it can be wrapped in ( ... ) before
    // our `AND (restriction)` is appended — `a = 1 OR b = 2 AND restriction`
    // would otherwise bind the restriction to the last OR branch only.
    whereBodyAt: whereHit ? whereHit.index + whereHit.text.length : -1,
  });
}

// Splits a FROM clause on top-level commas and JOIN keywords. Returns this
// select's own base tables; inline views are collected as their own blocks.
function parseFromClause(ctx, fs, fe, base) {
  const { masked, depths } = ctx;
  const seps = [
    ...topLevelMatches(masked, depths, /,/g, fs, fe, base).map((m) => ({ index: m.index, len: 1 })),
    ...topLevelMatches(masked, depths, JOIN_RE, fs, fe, base).map((m) => ({ index: m.index, len: m.text.length })),
  ].sort((a, b) => a.index - b.index);

  const segments = [];
  let a = fs;
  for (const sp of seps) { segments.push([a, sp.index]); a = sp.index + sp.len; }
  segments.push([a, fe]);

  const tables = [];
  for (const [segStart, segEnd] of segments) {
    const cut = topLevelMatches(masked, depths, /\b(?:ON|USING)\b/ig, segStart, segEnd, base)[0];
    const e = cut ? cut.index : segEnd;
    const p = skipWs(masked, segStart, e);
    const text = masked.slice(p, e).trim();
    if (!text) continue;

    if (masked[p] === '(') {
      const q = matchingClose(masked, depths, p, base);
      if (q < 0) throw new Error('unbalanced FROM item');
      const inner = skipWs(masked, p + 1, q);
      if (/^(?:SELECT|WITH)\b/i.test(masked.slice(inner, inner + 6)) || masked[inner] === '(') {
        collectRange(ctx, p + 1, q, base + 1);                      // inline view
      } else {
        tables.push(...parseFromClause(ctx, p + 1, q, base + 1));  // parenthesised join
      }
      continue;
    }

    const m = TABLE_ITEM_RE.exec(text);
    if (m) {
      const unq = (x) => x.replace(/^"|"$/g, '').toUpperCase();
      const table = unq(m[1].split('.').pop().trim());
      tables.push({ table, alias: m[2] ? unq(m[2]) : table });
    } else if (!text.includes('(')) {
      throw new Error(`unrecognised FROM item "${text.slice(0, 60)}"`);
    }
    // else: a table function / TABLE(...) / XMLTABLE(...) — not a base table, nothing to restrict
  }
  return tables;
}


function bindName(dimensionId, column) {
  return `restrict_${(dimensionId + '_' + column).replace(/[^A-Za-z0-9_]/g, '_')}`;
}

// --- table/column matching, mirroring sql_restrict.py's _load_dimensions +
// the matching loop in apply_restrictions_to_sql ---

async function fetchRealColumns(tableNames) {
  if (!tableNames.length) return {};
  const placeholders = tableNames.map((_, i) => `:t${i}`).join(',');
  const binds = {};
  tableNames.forEach((t, i) => { binds[`t${i}`] = t.toUpperCase(); });
  const result = await db.execute(
    `SELECT TABLE_NAME, COLUMN_NAME FROM USER_TAB_COLUMNS WHERE TABLE_NAME IN (${placeholders})`, // noqa: identifiers only
    binds
  );
  const byTable = {};
  for (const row of result.rows) {
    const t = row.TABLE_NAME.toUpperCase();
    (byTable[t] = byTable[t] || []).push(row.COLUMN_NAME.toUpperCase());
  }
  return byTable;
}

// Builds the per-dimension restriction conditions for ONE select's base tables
// (mirrors sql_restrict.py's matching loop).
function buildBlockConditions(fromTables, dimensionConfigs, restrictions, realColumnsByTable) {
  const conditions = []; // [{conditionText, binds}]
  for (const dim of dimensionConfigs) {
    const restriction = restrictions[dim.dimension_id];
    if (!restriction) continue; // nothing resolved -> unrestricted for this dimension
    const values = [...(restriction.values || [])];
    const mode = restriction.mode || 'blocklist';
    if (mode === 'blocklist' && !values.length) continue;

    const cols = (dim.column_names || []).map((c) => c.toUpperCase());
    const masterTables = dim.master_tables || {};
    const vcfg = dim.value_source_config || {};
    const nullPasses = !!vcfg.null_passes;
    const singleColumn = !!vcfg.single_column_per_table;
    const priority = (vcfg.column_priority || []).map((c) => c.toUpperCase());
    const secondaryTables = new Set((vcfg.secondary_tables || []).map((t) => t.toUpperCase()));

    const matchesPerAlias = []; // [{alias, column}]
    for (const { table, alias } of fromTables) {
      const tableCols = new Set(realColumnsByTable[table] || []);
      let matches;
      if (Object.prototype.hasOwnProperty.call(masterTables, table)) {
        const masterCol = (masterTables[table] || '').toUpperCase();
        matches = masterCol && tableCols.has(masterCol) ? [masterCol] : [];
      } else {
        matches = cols.filter((c) => tableCols.has(c));
        if (singleColumn && matches.length > 1) {
          const preferred = priority.filter((c) => matches.includes(c));
          matches = [preferred.length ? preferred[0] : matches[0]];
        }
      }
      for (const col of matches) matchesPerAlias.push({ alias, table, column: col });
    }

    let entries = matchesPerAlias;
    if (secondaryTables.size && entries.length) {
      const primary = entries.filter((e) => !secondaryTables.has(e.table));
      if (primary.length) entries = primary;
    }

    for (const { alias, column } of entries) {
      const bind = bindName(dim.dimension_id, column);
      let conditionText;
      const binds = {};
      if (mode === 'whitelist' && !values.length) {
        conditionText = '1 = 0';
      } else {
        const op = mode === 'blocklist' ? 'NOT IN' : 'IN';
        const sorted = values.map(String).sort();
        const chunkSize = 999;
        const chunks = [];
        for (let i = 0; i < sorted.length; i += chunkSize) chunks.push(sorted.slice(i, i + chunkSize));
        if (chunks.length <= 1) {
          conditionText = `${alias}.${column} ${op} (:${bind})`;
          binds[bind] = sorted.join(',');
        } else {
          const joiner = mode === 'blocklist' ? ' AND ' : ' OR ';
          const parts = chunks.map((chunk, idx) => {
            const chunkBind = `${bind}_${idx}`;
            binds[chunkBind] = chunk.join(',');
            return `${alias}.${column} ${op} (:${chunkBind})`;
          });
          conditionText = '(' + parts.join(joiner) + ')';
        }
      }
      if (nullPasses) conditionText = `(${conditionText} OR ${alias}.${column} IS NULL)`;
      conditions.push({ conditionText, binds });
    }
  }
  return conditions;
}

async function injectRestrictions(sql, dimensionConfigs, restrictions) {
  const refuse = (why) => new Error(`Could not analyse report SQL to apply restrictions (${why}): refusing to run it unrestricted.`);
  const masked = maskLiterals(sql);
  if (/&\s*[A-Za-z_]/.test(masked)) throw refuse('Oracle lexical substitution such as &PM_WHERE_CLAUSE is not supported');
  if (parenBalance(masked) !== 0) throw refuse('unbalanced parentheses');

  const ctx = { sql, masked, depths: depthMap(masked), blocks: [] };
  try {
    collectRange(ctx, 0, masked.length, 0);
  } catch (err) {
    throw refuse(err.message);
  }
  if (!ctx.blocks.length) return { sql, params: {} };

  const realColumnsByTable = await fetchRealColumns(
    [...new Set(ctx.blocks.flatMap((b) => b.tables.map((t) => t.table)))]
  );

  const edits = []; // [{at, text}] — one per select that received a condition
  const params = {};
  for (const block of ctx.blocks) {
    const conditions = buildBlockConditions(block.tables, dimensionConfigs, restrictions, realColumnsByTable);
    if (!conditions.length) continue;
    const extraText = conditions.map((c) => c.conditionText).join(' AND ');
    Object.assign(params, ...conditions.map((c) => c.binds));
    // Leading newline so the splice can never land inside a trailing -- comment.
    if (block.hasWhere) {
      edits.push({ at: block.whereBodyAt, text: ' (' });
      edits.push({ at: block.insertAt, text: `\n) AND (${extraText}) \n` });
    } else {
      edits.push({ at: block.insertAt, text: `\n WHERE (${extraText}) \n` });
    }
  }
  if (!edits.length) return { sql, params: {} };

  // Right-to-left so earlier indices stay valid (stable sort keeps the order of
  // equal positions).
  edits.sort((x, y) => y.at - x.at);
  let newSql = sql;
  for (const { at, text } of edits) newSql = newSql.slice(0, at) + text + newSql.slice(at);
  return { sql: newSql, params };
}


// --- execution, with the same comma-joined-value -> exploded :bind_0,
// :bind_1, ... rewrite report_execution.execute_real_db_query already does
// on the Python side, so multi-value report parameters (e.g.
// PM_ACCOUNT_TYPE: 'Y,S,U,N,D,C,L') bind correctly here too ---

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

// Bind placeholders are located on the literal/comment-MASKED text, never the
// raw SQL: a data model's SQL often carries a commented-out filter such as
// `-- AND a.branch_code IN(:PM_BRANCH_CODE)` (Account Balance Product Wise
// Test does), or a time-format literal like 'HH24:MI'. Oracle ignores those,
// so a bind created for them is an extra value with no placeholder and
// node-oracledb rejects the whole statement with NJS-098 ("N bind placeholders
// were used in the SQL statement but N+1 bind values were provided"). Matches
// are spliced back by position (not a global string replace) so a `:NAME`
// inside a literal/comment is never rewritten either.
function explodeAndBind(sql, params) {
  const masked = maskLiterals(sql);
  const normalized = {};
  for (const [k, v] of Object.entries(params || {})) normalized[k.toLowerCase()] = v;

  const finalBinds = {};
  const replacements = new Map(); // bind name -> text to substitute for every `:name`
  let modifiedSql = '';
  let last = 0;
  const re = /:([A-Za-z0-9_]+)/g;
  let m;
  while ((m = re.exec(masked))) {
    const bind = m[1];
    if (!replacements.has(bind)) {
      let val = normalized[bind.toLowerCase()];
      if (Array.isArray(val)) val = val.map(String).join(',');
      if (val != null && typeof val === 'string' && val.includes(',')) {
        const parts = val.split(',').map((p) => p.trim());
        replacements.set(bind, parts.map((part, idx) => {
          const name = `${bind}_${idx}`;
          finalBinds[name] = part;
          return `:${name}`;
        }).join(', '));
      } else {
        finalBinds[bind] = val === undefined ? null : coerceDateString(val);
        replacements.set(bind, `:${bind}`);
      }
    }
    modifiedSql += sql.slice(last, m.index) + replacements.get(bind);
    last = m.index + m[0].length;
  }
  modifiedSql += sql.slice(last);
  return { sql: modifiedSql, binds: finalBinds };
}

// A true BLOB column (vs. a CLOB already holding base64 text, which
// config/db.js's fetchAsString already resolves to a plain string) still
// comes back as a raw Buffer — base64-encode it here so it matches exactly
// what ReportingTool's own Python/cx_Oracle-based path already produces for
// an image field (e.g. REPORT_PARAM.LOGO), and stays JSON-safe regardless.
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

// --- top-level entry point, same call shape as
// reportingToolService.getRestrictedDatasets(datasets, params, flexcubeUserId) ---

async function getRestrictedDatasets(datasets, params, flexcubeUserId) {
  const reportingToolService = require('./reportingToolService');
  const restrictionValues = require('./restrictionValues');

  const [dimensionConfigs, restrictions] = await Promise.all([
    reportingToolService.getRestrictionConfig(),
    restrictionValues.resolveRestrictions(flexcubeUserId),
  ]);
  const configuredDims = dimensionConfigs.filter((d) => (d.column_names || []).length);

  const result = {};
  for (const ds of datasets) {
    const { sql: restrictedSql, params: restrictionParams } = await injectRestrictions(ds.sql, configuredDims, restrictions);
    const rows = await executeRestricted(restrictedSql, { ...params, ...restrictionParams });
    result[ds.name] = rows;
  }
  return result;
}

module.exports = { getRestrictedDatasets, injectRestrictions, explodeAndBind };
