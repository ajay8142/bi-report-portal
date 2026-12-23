// ============================================================
//  restrictionValues.js
//  Local port of ReportingTool's CoreBankingRestrictionProvider.resolve()
//  (backend/restriction_providers.py) — resolves a real FLEXCUBE user's
//  allowed values per restriction dimension, directly against the same
//  FCUBSDB schema this project already connects to (config/db.js), instead
//  of asking ReportingTool to do it on every report run.
//
//  Restrictions no longer depend on a role: the FLEXCUBE functions in
//  PKG_USER_REPORT_RESTRICTION take only the user (and, for the product
//  dimension, the module list), so a role is neither looked up nor passed.
//  (The old role-based version called each function once per role the user
//  held and UNIONed the results.)
//
//  A dimension's value_source_config can still set needs_current_branch to
//  have its function also take the user's current branch (P_CURR_BRANCH) —
//  Account Class used this until its package function reverted to a
//  user-id-only signature; no dimension currently sets it, but the plumbing
//  (and the `currBranch` parameter below) stays in case a future one does.
// ============================================================

const db = require('../config/db');
const reportingToolService = require('./reportingToolService');
const trace = require('./traceService');

// `currBranch` is the caller's resolved current branch (USERS.CURRENT_BRANCH,
// falling back to SMTB_USER.HOME_BRANCH — see clientController.resolveCurrentBranch).
// Only used by a dimension whose value_source_config sets needs_current_branch —
// none currently does (Account Class used to, until its package function
// reverted to a user-id-only signature); every dimension today ignores it.
// `only`, when given, resolves just these dimension names (case-insensitive) —
// used by the client's own restrictions display (clientController.getRestrictions)
// to show/call only Branch Code and Product Code, without also calling the
// Account Class package function for a page that doesn't display it. Report
// runs call this with no `only`, resolving (and so restricting) every
// configured dimension as before.
async function resolveRestrictions(flexcubeUserId, currBranch = null, { only } = {}) {
  const startedMs = Date.now(); // trace evidence: when value resolution began / how long it took
  const dimensions = await reportingToolService.getRestrictionConfig();
  let configured = dimensions.filter((d) => d.value_source_type === 'core_banking_query');
  if (only) {
    const wanted = new Set(only.map((n) => n.trim().toUpperCase()));
    configured = configured.filter((d) => wanted.has((d.name || '').trim().toUpperCase()));
  }
  if (!configured.length) return {};

  const notes = []; // debug trace only
  const result = {};
  for (const dim of configured) {
    const dimStartedMs = Date.now();
    const cfg = dim.value_source_config || {};

    const presence = cfg.requires_presence_in;
    if (presence?.table && presence?.column) {
      const presenceResult = await db.execute(
        `SELECT COUNT(*) AS VAL FROM ${presence.table} WHERE ${presence.column} = :userName`, // noqa: not user input
        { userName: flexcubeUserId }
      );
      const hasRow = Number(presenceResult.rows[0]?.VAL || 0) > 0;
      if (!hasRow) { // not configured for this user at all -> unrestricted, skip entirely
        notes.push({
          dimension: dim.name,
          at: new Date(dimStartedMs).toISOString(),
          durationMs: Date.now() - dimStartedMs,
          outcome: `Skipped — the user has no row in ${presence.table}.${presence.column}, so this dimension is unrestricted for them`,
        });
        continue;
      }
    }

    const values = new Set();

    if (cfg.mode === 'function') {
      const fn = cfg.function;
      if (!fn) throw new Error(`Dimension '${dim.name}' has mode='function' but no function configured.`);

      // No resolvable current/home branch (e.g. a user with no SMTB_USER row at
      // all — seen with Profinch Report Studio / ReportingTool test accounts
      // that were never FLEXCUBE-provisioned) means this function simply can't
      // be called for them, the same situation requires_presence_in handles
      // above: skip this one dimension as unrestricted for them, rather than
      // failing every report they run regardless of whether it even uses
      // Account Class.
      if (cfg.needs_current_branch && !currBranch) {
        notes.push({
          dimension: dim.name,
          at: new Date(dimStartedMs).toISOString(),
          durationMs: Date.now() - dimStartedMs,
          outcome: `Skipped — the user has no resolvable current/home branch, which ${fn} requires, so this dimension is unrestricted for them`,
        });
        continue;
      }

      let modulesLiteral = null;
      if (cfg.modules_from) {
        const { table: mTable, column: mColumn } = cfg.modules_from;
        if (!mTable || !mColumn) {
          throw new Error(`Dimension '${dim.name}' has 'modules_from' without both 'table' and 'column'.`);
        }
        const moduleResult = await db.execute(
          `SELECT DISTINCT ${mColumn} AS VAL FROM ${mTable} WHERE ${mColumn} IS NOT NULL`
        );
        const moduleCodes = [...new Set(
          moduleResult.rows.map((r) => String(r.VAL ?? '').trim()).filter(Boolean)
        )].sort();
        if (!moduleCodes.length) {
          throw new Error(`Dimension '${dim.name}': no module codes found in ${mTable}.${mColumn} — refusing to resolve with an empty module list.`);
        }
        const bad = moduleCodes.filter((m) => !/^[A-Za-z0-9_]+$/.test(m));
        if (bad.length) {
          throw new Error(`Dimension '${dim.name}': unexpected module code(s) ${JSON.stringify(bad)} in ${mTable}.${mColumn}.`);
        }
        modulesLiteral = `'${moduleCodes.join(',')}'`; // validated [A-Za-z0-9_] above — safe to inline
      }

      const argParts = [':userName'];
      const bindParams = { userName: flexcubeUserId };
      if (cfg.needs_current_branch) {
        argParts.push(':currBranch');
        bindParams.currBranch = currBranch;
      }
      if (modulesLiteral) argParts.push(modulesLiteral);
      const sql = `SELECT COLUMN_VALUE AS VAL FROM TABLE(${fn}(${argParts.join(', ')}))`;
      const r = await db.execute(sql, bindParams);
      for (const row of r.rows) {
        if (row.VAL != null) values.add(String(row.VAL).trim());
      }
    } else if (cfg.mode === 'table') {
      const { table, column, where } = cfg;
      if (!table || !column) {
        throw new Error(`Dimension '${dim.name}' has mode='table' but 'table'/'column' aren't both configured.`);
      }
      const sql = `SELECT DISTINCT ${column} AS VAL FROM ${table} WHERE USER_ID = :userName ${where || ''}`;
      const r = await db.execute(sql, { userName: flexcubeUserId });
      for (const row of r.rows) {
        if (row.VAL != null) values.add(String(row.VAL).trim());
      }
    } else {
      throw new Error(`Dimension '${dim.name}' has an unknown or missing mode '${cfg.mode}'.`);
    }

    result[dim.dimension_id] = { mode: 'whitelist', values };
    notes.push({
      dimension: dim.name,
      at: new Date(dimStartedMs).toISOString(),
      durationMs: Date.now() - dimStartedMs,
      outcome: 'Resolved — the report may only show rows whose value is in this list',
      source: cfg.mode === 'function'
        ? `${cfg.function}(user${cfg.needs_current_branch ? ', branch' : ''}${cfg.modules_from ? ', modules' : ''})`
        : `SELECT DISTINCT ${cfg.column} FROM ${cfg.table} WHERE USER_ID = user ${cfg.where || ''}`.trim(),
      allowedValueCount: values.size,
      allowedValues: [...values].sort(),
    });
  }
  trace.step('restriction', 'Resolved the user\'s allowed values for each restriction dimension', () => ({
    flexcubeUser: flexcubeUserId,
    dimensions: notes,
  }));
  trace.evidence('restrictedValues', () => ({
    at: new Date(startedMs).toISOString(),
    durationMs: Date.now() - startedMs,
    flexcubeUser: flexcubeUserId,
    dimensions: notes,
  }));
  return result;
}

module.exports = { resolveRestrictions };
