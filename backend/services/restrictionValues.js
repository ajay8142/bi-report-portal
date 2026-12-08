// ============================================================
//  restrictionValues.js
//  Local port of ReportingTool's CoreBankingRestrictionProvider.resolve()
//  (backend/restriction_providers.py) — resolves a real FLEXCUBE user's
//  allowed values per restriction dimension, directly against the same
//  FCUBSDB schema this project already connects to (config/db.js), instead
//  of asking ReportingTool to do it on every report run.
//
//  Deliberately fixes a bug confirmed live in ReportingTool's own copy: its
//  role lookup is `... FETCH FIRST 1 ROW ONLY` with no ORDER BY, so a user
//  with more than one FLEXCUBE role (confirmed on VAISHALI106: ADMIN/
//  AM-BATCH/AM-PROD-VW, each granting a DIFFERENT branch) gets whichever
//  role Oracle happens to return first, and that one role is used for every
//  dimension — silently zeroing data the user is actually allowed to see.
//  Here, every dimension's FLEXCUBE function is called once per role the
//  user holds, and the results are UNIONed.
// ============================================================

const db = require('../config/db');
const reportingToolService = require('./reportingToolService');
const trace = require('./traceService');

async function resolveRestrictions(flexcubeUserId) {
  const startedMs = Date.now(); // trace evidence: when value resolution began / how long it took
  const dimensions = await reportingToolService.getRestrictionConfig();
  const configured = dimensions.filter((d) => d.value_source_type === 'core_banking_query');
  if (!configured.length) return {};

  const needsRole = configured.some((d) => d.value_source_config?.needs_role);
  let userRoles = [];
  if (needsRole) {
    const roleResult = await db.execute(
      'SELECT DISTINCT ROLE_ID FROM SMTB_USER_ROLE WHERE USER_ID = :userName',
      { userName: flexcubeUserId }
    );
    userRoles = roleResult.rows.map((r) => r.ROLE_ID).filter(Boolean);
  }
  const rolesToTry = userRoles.length ? userRoles : [null];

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

      for (const role of rolesToTry) {
        const sql = modulesLiteral
          ? `SELECT COLUMN_VALUE AS VAL FROM TABLE(${fn}(:userName, :userRole, ${modulesLiteral}))`
          : `SELECT COLUMN_VALUE AS VAL FROM TABLE(${fn}(:userName, :userRole))`;
        const r = await db.execute(sql, { userName: flexcubeUserId, userRole: role });
        for (const row of r.rows) {
          if (row.VAL != null) values.add(String(row.VAL).trim());
        }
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
        ? `${cfg.function}(user, role) — called once per role (${rolesToTry.map((r) => r ?? 'none').join(', ')}) and the results combined`
        : `SELECT DISTINCT ${cfg.column} FROM ${cfg.table} WHERE USER_ID = user ${cfg.where || ''}`.trim(),
      allowedValueCount: values.size,
      allowedValues: [...values].sort(),
    });
  }
  trace.step('restriction', 'Resolved the user\'s allowed values for each restriction dimension', () => ({
    flexcubeUser: flexcubeUserId,
    rolesFound: userRoles,
    dimensions: notes,
  }));
  trace.evidence('restrictedValues', () => ({
    at: new Date(startedMs).toISOString(),
    durationMs: Date.now() - startedMs,
    flexcubeUser: flexcubeUserId,
    roles: userRoles,
    dimensions: notes,
  }));
  return result;
}

module.exports = { resolveRestrictions };
