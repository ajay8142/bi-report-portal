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

// ------------------------------------------------------------------
// Account Class: PKG_USER_REPORT_RESTRICTION.GET_ALLOWED_ACCOUNT_CLASSES now
// returns a CLOB of JSON instead of a SQL collection, one entry per role the
// user holds, each with the branches that role covers and the account
// classes allowed in them, e.g.:
//   [{"role_id":"ALLROLES","branches":["000","001"],"account_classes":["CACCA","SAVIN"]}]
// restrictionEngine.js needs this role/branch/account-class shape (not just a
// flat list) to build its ((branch IN (...) AND account_class IN (...)) OR ...)
// condition per role, pairing the account-class column's own table/alias with
// a branch column found anywhere in the same query (same table if one is
// there, any other joined table otherwise — see restrictionEngine.js). The
// package is called only once per login — not once per report run or per
// parameter-fetch — and the parsed result kept here, in process memory only
// (never written to the DB), until the user's next login re-primes it (see
// primeAccountClassCache, called from authController.login /
// mfaController.verify / mfaController.enable). A cache miss (server
// restart, or a report run before this user's next login after this cache
// was added) is not an error: resolveAccountClassCache fetches and caches on
// demand, so correctness never depends on priming having happened — it's
// purely an optimization to avoid calling the package on every report run.
const accountClassCache = new Map(); // USER_NAME (upper) -> { roles, values: Set, cachedAt }

// Finds the Account Class dimension's configured function without hardcoding
// its name here — keeps this file in sync with restrictionDimensions.seed.json
// even if the function or dimension is ever renamed.
async function findAccountClassFunction() {
  const dims = await reportingToolService.getRestrictionConfig();
  const dim = dims.find((d) => (d.value_source_config || {}).mode === 'function_json');
  return dim?.value_source_config?.function || null;
}

// Calls the package (CLOB return, not a collection — SELECT ... FROM DUAL,
// not TABLE()) and parses its JSON into { roles, values }. Returns null if
// the function legitimately returned nothing for this user (same convention
// as the rest of this file: unresolvable -> skip/unrestricted, not deny-all).
// A non-null CLOB that fails to parse as the expected shape is a real error —
// thrown, not swallowed, so a package regression is visible instead of
// silently leaving every report unrestricted for Account Class.
async function fetchAccountClassRoles(fn, flexcubeUserId) {
  const r = await db.execute(`SELECT ${fn}(:userName) AS VAL FROM DUAL`, { userName: flexcubeUserId });
  const clob = r.rows[0]?.VAL;
  if (clob == null || !String(clob).trim()) return null;

  let parsed;
  try {
    parsed = JSON.parse(clob);
  } catch (err) {
    throw new Error(`${fn} returned a CLOB that is not valid JSON: ${err.message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`${fn} returned JSON that is not an array of role entries`);
  }

  const roles = [];
  const values = new Set();
  for (const entry of parsed) {
    const roleId = String(entry?.role_id ?? '').trim();
    const branches = [...new Set((entry?.branches || []).map((b) => String(b).trim()).filter(Boolean))];
    const accountClasses = [...new Set((entry?.account_classes || []).map((a) => String(a).trim()).filter(Boolean))];
    roles.push({ roleId, branches, accountClasses });
    for (const ac of accountClasses) values.add(ac);
  }
  return { roles, values };
}

async function resolveAccountClassCache(fn, flexcubeUserId, { forceRefresh = false } = {}) {
  const key = String(flexcubeUserId).trim().toUpperCase();
  if (!forceRefresh) {
    const hit = accountClassCache.get(key);
    if (hit) return hit;
  }
  const fetched = await fetchAccountClassRoles(fn, flexcubeUserId);
  if (!fetched) return null; // not cached — see fetchAccountClassRoles's skip convention above
  const entry = { ...fetched, cachedAt: Date.now() };
  accountClassCache.set(key, entry);
  return entry;
}

// Called once a session actually starts (a normal login, or MFA verify/enable
// completing one) — NOT on token refresh, which reuses the existing session.
// Best-effort: a priming failure never blocks login, since resolveRestrictions
// / getAccountClassAllowedSet fetch live on a cache miss anyway.
async function primeAccountClassCache(flexcubeUserId) {
  const fn = await findAccountClassFunction();
  if (!fn || !flexcubeUserId) return;
  await resolveAccountClassCache(fn, flexcubeUserId, { forceRefresh: true });
}

// The flat union of account classes across every role this user holds — for
// the parameter-LOV filtering case (clientController.applyCoreBankingFilter),
// where showing every class the user could see in any role/branch is correct
// since a report parameter's dropdown can't know in advance which branch will
// be selected. Row-level restriction at run time still enforces the real
// per-role/branch scoping — see restrictionEngine.js.
async function getAccountClassAllowedSet(flexcubeUserId) {
  const fn = await findAccountClassFunction();
  if (!fn) return new Set();
  const cached = await resolveAccountClassCache(fn, flexcubeUserId);
  return cached ? cached.values : new Set();
}
// ------------------------------------------------------------------

// `currBranch` is the caller's resolved current branch (USERS.CURRENT_BRANCH,
// falling back to SMTB_USER.HOME_BRANCH — see clientController.resolveCurrentBranch).
// Only used by a dimension whose value_source_config sets needs_current_branch —
// none currently does (Account Class used to, until its package function
// reverted to a user-id-only signature); every dimension today ignores it.
// `only`, when given, resolves just these dimension names (case-insensitive) —
// used by the client's own restrictions display (clientController.getRestrictions)
// to resolve only the dimensions shown there (Branch Code, Product Code,
// Account Class), without also resolving dimensions that aren't displayed.
// Account Class resolution here is cheap even outside `only` runs since it
// goes through the per-login cache (see accountClassCache above), not a fresh
// package call. Report runs call this with no `only`, resolving (and so
// restricting) every configured dimension as before.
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

    if (cfg.mode === 'function_json') {
      const fn = cfg.function;
      if (!fn) throw new Error(`Dimension '${dim.name}' has mode='function_json' but no function configured.`);
      const cached = await resolveAccountClassCache(fn, flexcubeUserId);
      if (!cached) {
        notes.push({
          dimension: dim.name,
          at: new Date(dimStartedMs).toISOString(),
          durationMs: Date.now() - dimStartedMs,
          outcome: `Skipped — ${fn} returned no data for this user, so this dimension is unrestricted for them`,
        });
        continue;
      }
      result[dim.dimension_id] = { mode: 'whitelist', values: cached.values, roles: cached.roles };
      notes.push({
        dimension: dim.name,
        at: new Date(dimStartedMs).toISOString(),
        durationMs: Date.now() - dimStartedMs,
        outcome: 'Resolved — the report may only show rows matching one of this user\'s role/branch/account-class combinations',
        source: `${fn}(user) [cached per login]`,
        allowedValueCount: cached.values.size,
        allowedValues: [...cached.values].sort(),
        roles: cached.roles,
      });
      continue;
    }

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

module.exports = { resolveRestrictions, primeAccountClassCache, getAccountClassAllowedSet };
