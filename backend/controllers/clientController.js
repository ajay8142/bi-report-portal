const oracledb    = require('oracledb');
const db          = require('../config/db');
const reportEngine = require('../config/reportEngine');
const bipDataModelService = require('../services/bipDataModelService');
const reportingToolService = require('../services/reportingToolService');
const restrictionEngine = require('../services/restrictionEngine');
const restrictionValues = require('../services/restrictionValues');
const maskingEngine = require('../services/maskingEngine');
const trace = require('../services/traceService');
const { RETENTION_DAYS, WITHIN_RETENTION } = require('../services/logRetention');

// Client requests must run against the engine tied to *that user's*
// REPORT_SERVER (BIP Server / Profinch Report Server), not whichever
// edition the admin currently has the top-bar dropdown set to — that
// dropdown only scopes the admin's own Users / Assign Reports / Report
// Logs views (see adminController.js / reportEngine.js).
async function getUserReportServer(userId) {
  const result = await db.execute(`SELECT REPORT_SERVER FROM USERS WHERE USER_ID = :userId`, { userId });
  return result.rows[0]?.REPORT_SERVER;
}

async function getBipForUser(userId) {
  const reportServer = await getUserReportServer(userId);
  return reportEngine.getServiceForServer(reportServer);
}

// Reshapes this app's own [{name, dataType, values: [...]}] param array
// (finalParams — the report's real submitted parameters, e.g.
// PM_BRANCH_CODE) into a flat {name: value} dict for the restricted-rows
// call — mirrors ReportingTool's own _flatten_bip_params
// (bip_compat_routes.py), which already does exactly this for its own
// bip-compat parameter/run endpoints; multi-value parameters join as a
// comma-separated string, matching execute_real_db_query's existing
// comma-joined-value bind-exploding logic on the Python side (unchanged).
function flattenBipParams(paramsList) {
  const flat = {};
  for (const p of paramsList || []) {
    const values = p?.values || [];
    if (!values.length) continue;
    flat[p.name] = values.length === 1 ? values[0] : values.map(String).join(',');
  }
  return flat;
}

// "All" in a BIP parameter dropdown is sent as "*". BI Publisher's own data
// engine replaces it before running the query — with every value of the
// parameter's LOV (allValue="lov") or with NULL (allValue="null",
// useNullForAll). The restricted path runs the SQL itself, so it must do the
// same replacement; binding a literal '*' gave `col IN ('*')` → 0 rows
// (confirmed live: Account Balance List, Account Type = All → empty PDF).
// Uses the engine's own getReportParameters, so the expansion matches it
// exactly, including LOVs that depend on other parameters (passed in as
// context). Engine-agnostic: both runReportImpl branches (real BIP and
// ReportingTool) call it, since both run the SQL here and neither understands
// a literal '*' bind.
//
// `narrowDefs` (optional) post-processes the fetched definitions before "All"
// is expanded. The run path passes the same core-banking filter the dropdown
// was built with, so "All" means exactly the values the user could pick —
// and still works for a restricted parameter whose LOV the engine returns
// empty, where the dropdown is built from the user's allowed values instead.
// Row-level restriction in restrictionEngine is enforced regardless.
async function resolveAllValueParams(bip, oraclePath, finalParams, flatParams, flexcubeUserId, narrowDefs = null) {
  const isAll = (p) => (p?.values || []).some(v => String(v).trim() === '*');
  const allParams = (finalParams || []).filter(isAll);
  if (!allParams.length) return;
  const context = (finalParams || []).filter(p => !isAll(p));
  let defs = await bip.getReportParameters(oraclePath, context, flexcubeUserId);
  if (narrowDefs) defs = await narrowDefs(defs);
  for (const p of allParams) {
    const def = defs.find(d => (d.name || '').toUpperCase() === (p.name || '').toUpperCase());
    if (!def) {
      throw new Error(`Parameter ${p.name} was sent as "All" but BI Publisher returned no definition for it — refusing to guess its values.`);
    }
    if (def.useNullForAll) {
      flatParams[p.name] = null;
    } else {
      const vals = (def.values || []).map(String).filter(v => v !== '' && v !== '*');
      if (!vals.length) {
        throw new Error(`Parameter ${p.name} was sent as "All" but its value list is empty — refusing to guess its values.`);
      }
      flatParams[p.name] = vals.length === 1 ? vals[0] : vals.join(',');
    }
  }
}

// Parameters the server always sets itself, replacing whatever the browser sent.
// PM_ROLE_ID is deliberately not here: no role is assigned or sent (see runReportImpl).
const SERVER_SET_PARAMS = ['REPORT_LANGUAGE', 'PM_USER_ID'];

// ReportingTool parameters marked "Hidden — set by Report Hub" are never shown
// to the user, so whatever the browser sent for them is replaced here: the
// server-set values above (REPORT_LANGUAGE, PM_USER_ID) are kept, every other
// hidden parameter runs with the Default Value from its data model.
// Returns the new parameter list plus what was applied, for the trace.
function applyHiddenParams(finalParams, defs) {
  const applied = [];
  let out = [...(finalParams || [])];
  for (const def of defs || []) {
    if (!def.hidden || !def.name) continue;
    const upper = def.name.toUpperCase();
    if (SERVER_SET_PARAMS.includes(upper)) continue;
    const dflt = def.defaultValue;
    const values = dflt === undefined || dflt === null || dflt === ''
      ? []
      : (def.multiValuesAllowed ? String(dflt).split(',').filter(Boolean) : [dflt]);
    out = out.filter((p) => (p.name || '').toUpperCase() !== upper);
    out.push({ name: def.name, dataType: def.dataType || 'string', values });
    applied.push({ name: def.name, values });
  }
  return { finalParams: out, applied };
}

// Flattens the run's parameters into the {name: value} binds the SQL is run
// with, expands every "All" (resolveAllValueParams), and records the result in
// the debug trace — both as a timeline step and as the parameter evidence the
// trace PDF lists (what the browser sent vs. what the query was bound with).
//
// Returns { flatParams, sqlBinds }. flatParams still carries "All" as '*': that
// is what a report layout is rendered with, same as the BIP path hands BIP the
// original '*'. sqlBinds is the same set with every "All" expanded — what the
// SQL is bound with, since a literal '*' bind matched nothing (empty report).
async function prepareSqlBinds({ bip, oraclePath, finalParams, submitted, userName, narrowDefs, receivedAtMs }) {
  const flatParams = flattenBipParams(finalParams);
  const sqlBinds = { ...flatParams };
  const resolveStartedMs = Date.now();
  await resolveAllValueParams(bip, oraclePath, finalParams, sqlBinds, userName, narrowDefs);
  const resolveMs = Date.now() - resolveStartedMs;

  const expandedFromAll = Object.keys(sqlBinds).filter((k) => flatParams[k] !== sqlBinds[k]);
  trace.step('params', 'Bind values passed to the SQL (report parameters, flattened)', () => ({
    note: 'Multi-value parameters are joined with commas; an "All" selection (*) is expanded to the full list of values, or NULL',
    binds: sqlBinds,
    expandedFromAll,
  }));
  trace.evidence('parameters', () => {
    const sentBy = new Map((submitted || []).map((p) => [String(p?.name || '').toUpperCase(), p]));
    return {
      at: new Date(receivedAtMs).toISOString(),
      resolveMs, // time spent expanding "All" selections (an engine round trip), 0 if none
      items: (finalParams || []).map((p) => {
        const key = String(p.name || '').toUpperCase();
        const browser = sentBy.get(key);
        const used = sqlBinds[p.name];
        return {
          name: p.name,
          sentByBrowser: browser ? (browser.values || []) : null, // null: the browser did not send it (server added it)
          finalValues: p.values || [],
          setByServer: SERVER_SET_PARAMS.includes(key),
          expandedFromAll: expandedFromAll.includes(p.name),
          usedInQuery: used,
          usedInQueryCount: typeof used === 'string' ? used.split(',').length : (used == null ? 0 : 1),
        };
      }),
    };
  });
  return { flatParams, sqlBinds };
}

// Extracts the client's IP, unwrapping the IPv6-mapped IPv4 prefix (::ffff:) Node adds
// when a client connects over IPv4.
function getClientIp(req) {
  const ip = req.ip || req.socket?.remoteAddress || '';
  return ip.replace(/^::ffff:/, '');
}

const IP_RE = /^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-fA-F:]+$/;

// req.ip resolves to a loopback/private address (::1, 127.0.0.1) when the server is behind
// NAT or accessed via localhost, so prefer the public IP the frontend looked up client-side.
function resolveClientIp(req, reportedIp) {
  if (reportedIp && IP_RE.test(reportedIp)) return reportedIp;
  const fallback = getClientIp(req);
  console.warn(`IP lookup: frontend reported no usable IP (got "${reportedIp}"), using server-side fallback "${fallback}"`);
  return fallback;
}

// Report parameters that must be restricted to the values a user is
// authorized for in the core banking (FCUBS) tables, keyed by USER_NAME.
// BRANCH is resolved via the FCUBS restriction package (role-aware); the rest
// read straight off the SMTB access tables.
const CORE_BANKING_FILTERS = [
  { test: label => label.includes('BRANCH'), fn: 'PKG_USER_REPORT_RESTRICTION.GET_ALLOWED_BRANCHES' },
  // PRODUCT_CODE is also scoped by the report's PM_MODULE parameter.
  { test: label => label.includes('PRODUCT'), fn: 'PKG_USER_REPORT_RESTRICTION.GET_ALLOWED_PRODUCT_CODE', needsModule: true },
  // Matches the account-class CODE parameter only. "Account Class Type"
  // (PM_AC_CLASS_TYPE — U/Y/S/N = Current/Deposit/Savings/Nostro) is a
  // category OF account classes, not a class code: intersecting its values with
  // the allowed class codes (CACCR, SAVST, ...) is always empty, which wiped the
  // dropdown and made the frontend fall back to a free-text box
  // (GenerateReport.jsx only renders a menu when lovLabels is non-empty).
  // Row-level class restriction is still enforced in SQL at run time by
  // restrictionEngine (ACCOUNT_CLASS dimension), independent of this filter.
  // GET_ALLOWED_ACCOUNT_CLASSES now also takes the user's current branch
  // (P_CURR_BRANCH) — needsBranch resolves and binds it, same as needsModule
  // does for PM_MODULE above.
  { test: label => label.includes('ACCOUNT') && label.includes('CLASS') && !label.includes('TYPE'), fn: 'PKG_USER_REPORT_RESTRICTION.GET_ALLOWED_ACCOUNT_CLASSES', needsBranch: true },
  // No GL entry: the GL restriction was removed (PKG_USER_REPORT_RESTRICTION has no
  // GET_ALLOWED_GLS any more), so a GL CODE parameter is not narrowed at all.
];

// The restriction functions (PKG_USER_REPORT_RESTRICTION) take the user and, for
// products, the module — no role.
async function applyCoreBankingFilter(userId, params) {
  try {
    const userResult = await db.execute(`SELECT USER_NAME FROM USERS WHERE USER_ID = :userId`, { userId });
    const userName = userResult.rows[0]?.USER_NAME;
    if (!userName) return params;

    const moduleParam = params.find(p => (p.name || '').toUpperCase() === 'PM_MODULE');
    const moduleValue = moduleParam?.values?.[0] ?? moduleParam?.defaultValue ?? null;

    // Resolved lazily — only the Account Class filter (needsBranch) needs it.
    let currBranch;
    const resolveBranch = async () => {
      if (currBranch === undefined) currBranch = await resolveCurrentBranch(userId, userName);
      return currBranch;
    };

    const allowedCache = {};
    const result = [];

    for (const param of params) {
      const label   = (param.label || param.name || '').toUpperCase();
      const matcher = CORE_BANKING_FILTERS.find(m => m.test(label));
      if (!matcher) { result.push(param); continue; }

      const branchForFilter = matcher.needsBranch ? await resolveBranch() : null;
      const cacheKey = (matcher.fn || matcher.table)
        + (matcher.needsModule ? `:${moduleValue || ''}` : '')
        + (matcher.needsBranch ? `:${branchForFilter || ''}` : '');
      if (!allowedCache[cacheKey]) {
        const bindParams = { userName };
        let fnArgs = ':userName';
        if (matcher.needsBranch) {
          bindParams.currBranch = branchForFilter;
          fnArgs += ', :currBranch';
        }
        if (matcher.needsModule) {
          bindParams.pmModule = moduleValue;
          fnArgs += ', :pmModule';
        }
        const rows = matcher.fn
          ? await db.execute(
              `SELECT COLUMN_VALUE AS VAL FROM TABLE(${matcher.fn}(${fnArgs}))`,
              bindParams
            )
          : await db.execute(
              `SELECT DISTINCT ${matcher.column} AS VAL FROM ${matcher.table} WHERE USER_ID = :userName ${matcher.where}`,
              { userName }
            );
        allowedCache[cacheKey] = new Set(rows.rows.map(r => String(r.VAL).toUpperCase()));
      }

      const allowedSet = allowedCache[cacheKey];
      if (!allowedSet.size) { result.push(param); continue; }

      const lovValues = param.values    || [];
      const lovLabels = param.lovLabels || [];

      // A restricted param (e.g. a branch) may not come from BIP as an LOV at all —
      // in that case build the dropdown entirely from the restriction package's allowed values.
      const kept = lovValues.length
        ? lovValues
            .map((v, i) => ({ v, label: lovLabels[i] ?? v }))
            .filter(({ v }) => allowedSet.has(String(v).toUpperCase()))
        : [...allowedSet].sort().map(v => ({ v, label: v }));

      result.push({
        ...param,
        UIType: kept.length ? 'menu' : param.UIType,
        values: kept.map(x => x.v),
        lovLabels: kept.map(x => x.label),
      });
    }
    return result;
  } catch (err) {
    console.error('Core banking access filter error:', err.message);
    return params;
  }
}

// --- Resolve a report's .xdo object path ---
// REPORT_PATH is stored as the catalog folder, e.g. "/Generic Reports/CASA/Dormant Accounts".
// Ask BIP what the actual report object inside that folder is instead of guessing the file name.
async function resolveOraclePath(bip, basePath, flexcubeUserId = null) {
  if (basePath.endsWith('.xdo')) return basePath;
  return bip.resolveReportObjectPath(basePath, flexcubeUserId);
}

// Finds the Data Model (.xdm) sibling of a resolved .xdo report object, the
// same way resolveOraclePath finds the .xdo itself — a real report's folder
// always has both (confirmed catalog-wide: a 637-report survey found 100%
// coverage, 0 exceptions). Used to make restriction automatic for every real
// report instead of needing each one hand-added to a config file — see
// bipDataModelService.js/reportingToolService.js, already dataset/shape-
// agnostic from the multi-dataset + nested-group work. Returns null if
// genuinely absent (shouldn't happen) — the caller must then fail closed,
// never silently run the report unrestricted.
async function resolveDataModelPath(bip, oraclePath, flexcubeUserId = null) {
  const folder = oraclePath.slice(0, oraclePath.lastIndexOf('/'));
  const items = await bip.getFolderContents(folder, flexcubeUserId);
  const match = items.find(i => i.absolutePath.toLowerCase().endsWith('.xdm'));
  return match ? match.absolutePath : null;
}

// The real FCUBS/FLEXCUBE login for this app user (USERS.USER_NAME — see
// adminController.createClient's validation against SMTB_USER) — forwarded
// to ReportingTool's "BIP Free" engine so it can resolve THIS person's own
// FLEXCUBE restrictions instead of the shared service account's (see
// reportingToolService.js's authedRequest). Harmless/ignored when the
// active engine is real BIP, which has its own separate restriction
// mechanism baked into report parameters (PM_USER_ID below).
async function getFlexcubeUserId(userId) {
  const result = await db.execute(`SELECT USER_NAME FROM USERS WHERE USER_ID = :userId`, { userId });
  return result.rows[0]?.USER_NAME || null;
}

exports.getProfile = async (req, res) => {
  const result = await db.execute(
    `SELECT USER_ID, NAME, EMAIL, ROLE, CREATED_AT, REPORT_LANGUAGE FROM USERS WHERE USER_ID = :id`,
    { id: req.user.userId }
  );
  if (!result.rows.length)
    return res.status(404).json({ success: false, message: 'User not found' });
  const row = result.rows[0];
  res.json({ success: true, data: { ...row, language: (row.REPORT_LANGUAGE || 'EN').toLowerCase() } });
};

exports.getModules = async (req, res) => {
  const userId = req.user.userId;
  const dbResult = await db.execute(
    `SELECT DISTINCT MODULE_PATH, MODULE_NAME FROM REPORT_ASSIGNMENTS
     WHERE USER_ID = :userId AND IS_ENABLED = 1`,
    { userId }
  );
  const assignedPaths = new Set(dbResult.rows.map(r => r.MODULE_PATH));
  if (!assignedPaths.size) return res.json({ success: true, data: [] });
  const bip = await getBipForUser(userId);
  const flexcubeUserId = await getFlexcubeUserId(userId);
  const allModules = await bip.getModules('/Generic Reports', flexcubeUserId);
  res.json({ success: true, data: allModules.filter(m => assignedPaths.has(m.absolutePath)) });
};

exports.getReports = async (req, res) => {
  const { path } = req.query;
  const userId   = req.user.userId;
  if (!path) return res.status(400).json({ success: false, message: 'path is required' });

  const dbResult = await db.execute(
    `SELECT REPORT_PATH, PRINT_FLAG, GENERATE_FLAG FROM REPORT_ASSIGNMENTS
     WHERE USER_ID = :userId AND MODULE_PATH = :modulePath AND IS_ENABLED = 1`,
    { userId, modulePath: path }
  );
  const assignedMap = new Map(dbResult.rows.map(r => [
    r.REPORT_PATH,
    { printFlag: r.PRINT_FLAG === 'Y', generateFlag: r.GENERATE_FLAG === 'Y' },
  ]));
  if (!assignedMap.size) return res.json({ success: true, data: [] });
  const bip = await getBipForUser(userId);
  const flexcubeUserId = await getFlexcubeUserId(userId);
  const allReports = await bip.getReportsByModule(path, flexcubeUserId);
  const data = allReports
    .filter(r => assignedMap.has(r.absolutePath))
    .map(r => ({ ...r, ...assignedMap.get(r.absolutePath) }));
  res.json({ success: true, data });
};

exports.getParameters = async (req, res) => {
  const rawPath = req.query.path || req.query.reportPath;
  const userId = req.user.userId;

  if (!rawPath) return res.status(400).json({ success: false, message: 'report path is required' });

  const check = await db.execute(
    `SELECT ASSIGNMENT_ID FROM REPORT_ASSIGNMENTS
     WHERE USER_ID = :userId AND REPORT_PATH = :reportPath AND IS_ENABLED = 1`,
    { userId, reportPath: rawPath }
  );

  if (!check.rows.length)
    return res.status(403).json({ success: false, message: 'Access denied to this report' });

  try {
    const bip = await getBipForUser(userId);
    const flexcubeUserId = await getFlexcubeUserId(userId);
    const oraclePath = await resolveOraclePath(bip, rawPath, flexcubeUserId);
    const params   = await bip.getReportParameters(oraclePath, [], flexcubeUserId);
    const filtered = await applyCoreBankingFilter(userId, params);
    res.json({ success: true, data: filtered });
  } catch (err) {
    console.error("🚨 Parameter Fetch Error:", err.message);
    res.status(500).json({ success: false, message: 'Failed to fetch parameters' });
  }
};

// POST /reports/parameters — same as GET but also passes current param values
// so BIP can return refreshed LOV options for dependent parameters
exports.refreshParameters = async (req, res) => {
  const { path: rawPath, currentParams = [] } = req.body;
  const userId = req.user.userId;

  if (!rawPath) return res.status(400).json({ success: false, message: 'path is required' });

  const check = await db.execute(
    `SELECT ASSIGNMENT_ID FROM REPORT_ASSIGNMENTS
     WHERE USER_ID = :userId AND REPORT_PATH = :reportPath AND IS_ENABLED = 1`,
    { userId, reportPath: rawPath }
  );

  if (!check.rows.length)
    return res.status(403).json({ success: false, message: 'Access denied to this report' });

  try {
    const bip = await getBipForUser(userId);
    const flexcubeUserId = await getFlexcubeUserId(userId);
    const oraclePath = await resolveOraclePath(bip, rawPath, flexcubeUserId);
    const params   = await bip.getReportParameters(oraclePath, currentParams, flexcubeUserId);
    const filtered = await applyCoreBankingFilter(userId, params);
    res.json({ success: true, data: filtered });
  } catch (err) {
    console.error("🚨 Parameter Refresh Error:", err.message);
    res.status(500).json({ success: false, message: 'Failed to refresh parameters' });
  }
};

// The report run itself. exports.runReport (below) wraps it so a run is
// debug-traced when an admin has turned Debug on for the user; every trace.*
// call in here is a no-op otherwise.
async function runReportImpl(req, res) {
  const { reportPath, format, params, templateId, timezone, action, clientIp } = req.body;
  const userId = req.user.userId;
  const receivedAtMs = Date.now(); // when the browser's request arrived (trace evidence)

  trace.step('request', 'Report run requested by the browser', () => ({
    reportPath, format, action, templateId, timezone,
    clientIpReportedByBrowser: clientIp,
    submittedParameters: params,
  }));

  if (!reportPath || !format)
    return res.status(400).json({ success: false, message: 'reportPath and format are required' });

  const bip = await getBipForUser(userId);
  const engineName = typeof bip.downloadObject === 'function'
    ? 'BI Publisher (SOAP) — "BIP Server"'
    : 'ReportingTool (REST) — "Profinch Report Server"';
  trace.annotate({ engine: engineName });
  trace.step('engine', 'Chose the report engine from the user\'s REPORT_SERVER', {
    engine: engineName,
    note: 'Always the engine tied to this user, not the one an admin currently has selected in the navbar',
  });

  if (!bip.SUPPORTED_FORMATS.includes(format.toLowerCase()))
    return res.status(400).json({ success: false, message: `Allowed formats: ${bip.SUPPORTED_FORMATS.join(', ')}` });

  // 1. Check DB using the exact path
  const check = await db.execute(
    `SELECT ASSIGNMENT_ID, MASKING_FLAG FROM REPORT_ASSIGNMENTS
     WHERE USER_ID = :userId AND REPORT_PATH = :reportPath AND IS_ENABLED = 1`,
    { userId, reportPath }
  );

  if (!check.rows.length)
    return res.status(403).json({ success: false, message: 'Access denied to this report' });

  const maskingOn = check.rows[0].MASKING_FLAG === 'Y';
  trace.step('engine', 'Access check passed — this report is assigned and enabled for the user', { masking: maskingOn ? 'ON' : 'OFF' });

  try {
    const userResult = await db.execute(`SELECT USER_NAME, REPORT_LANGUAGE FROM USERS WHERE USER_ID = :userId`, { userId });
    const userName = userResult.rows[0]?.USER_NAME;

    // Data masking for this user + report (the admin's Masking toggle on the
    // assignment). Fails CLOSED: with masking on and no readable rules the
    // run stops rather than showing unmasked values.
    let masking = null;
    if (maskingOn) {
      let rules;
      try {
        rules = await maskingEngine.loadActiveRules();
      } catch (err) {
        throw new Error(`Masking is ON for this report but the masking rules could not be loaded (${err.message}) — refusing to show unmasked data.`);
      }
      masking = { rules };
    } else {
      trace.step('masking', 'Masking is OFF for this user + report assignment — values are shown in full', {});
    }

    // Restrictions are resolved for THIS user's FLEXCUBE login, on BOTH
    // engines (real BIP via restricted-rows, and the ReportingTool engine via
    // X-Flexcube-User-Id). Without one, ReportingTool only sees the shared
    // admin service account — which is exempt from all restrictions — so the
    // user would get every row. Refuse instead.
    if (!userName || !String(userName).trim()) {
      throw new Error(`User ${userId} has no FLEXCUBE user name (USERS.USER_NAME) — refusing to run ${reportPath} without restrictions.`);
    }
    // The Account Class dimension's restriction function now requires the
    // user's current branch (P_CURR_BRANCH) — resolved here so it's available
    // to restrictionEngine.getRestrictedDatasets on both engine paths below.
    const currBranch = await resolveCurrentBranch(userId, userName);

    // 2. Resolve the actual .xdo report object for the Oracle SOAP Service
    const oraclePath = await resolveOraclePath(bip, reportPath, userName);
    // Reports render in the language assigned to the user (USERS.REPORT_LANGUAGE), passed
    // in as a report parameter rather than an engine-level locale setting — resolved
    // server-side rather than trusting anything the client sent, so a tampered request
    // can't generate a report in a language the user isn't assigned.
    const reportLanguage = (userResult.rows[0]?.REPORT_LANGUAGE || 'EN').toUpperCase();
    trace.annotate({ flexcubeUser: userName, reportLanguage });
    trace.step('params', 'Resolved who the report runs as', {
      flexcubeUser: userName,
      reportLanguage,
      note: 'Taken from the database, never from the request, so they cannot be tampered with from the browser',
      requestedReportPath: reportPath,
      resolvedReportObject: oraclePath,
    });

    let finalParams = params || [];
    {
      const langIdx = finalParams.findIndex(p => (p.name || '').toUpperCase() === 'REPORT_LANGUAGE');
      const languageParam = { name: 'REPORT_LANGUAGE', dataType: 'string', values: [reportLanguage] };
      finalParams = langIdx >= 0
        ? finalParams.map((p, i) => i === langIdx ? { ...p, values: [reportLanguage] } : p)
        : [...finalParams, languageParam];
    }
    if (userName) {
      const idx = finalParams.findIndex(p => (p.name || '').toUpperCase() === 'PM_USER_ID');
      const pmUserIdParam = { name: 'PM_USER_ID', dataType: 'string', values: [userName] };
      finalParams = idx >= 0
        ? finalParams.map((p, i) => i === idx ? { ...p, values: [userName] } : p)
        : [...finalParams, pmUserIdParam];
    }
    // No role is assigned to a report and none is sent: PM_ROLE_ID is dropped even if
    // the browser supplied one, so a role can never be chosen from the client side.
    // A report whose SQL references :PM_ROLE_ID is bound to NULL (restrictionEngine.explodeAndBind).
    finalParams = finalParams.filter(p => (p.name || '').toUpperCase() !== 'PM_ROLE_ID');
    trace.step('params', 'Final report parameters (after server-side overrides)', () => ({
      note: 'REPORT_LANGUAGE and PM_USER_ID are always set by the server, replacing anything the browser sent. PM_ROLE_ID is never sent: no role is assigned to a report.',
      parameters: finalParams.map((p) => ({
        name: p.name,
        values: p.values,
        setByServer: SERVER_SET_PARAMS.includes((p.name || '').toUpperCase()),
      })),
    }));

    // Arabic reports don't use the report's default template directly — BIP holds a
    // separate "<defaultTemplateId>_AR" template for them, so look up the default
    // template name and switch to its Arabic counterpart before running the report.
    let finalTemplateId = templateId || '';
    if (reportLanguage === 'AR') {
      try {
        const def = await bip.getReportDefinition(oraclePath, userName);
        if (def?.defaultTemplateId) {
          finalTemplateId = `${def.defaultTemplateId}_AR`;
        }
      } catch (err) {
        console.error('🚨 Arabic Template Resolve Error:', err.message);
      }
    }
    trace.step('engine', 'Chose the report template', {
      requestedTemplate: templateId || '(none — the report\'s default)',
      finalTemplate: finalTemplateId || '(the report\'s default)',
      reason: reportLanguage === 'AR' ? 'Arabic users get the report\'s "<default template>_AR" layout' : 'Report language is not Arabic, so the default layout is used',
    });

    // Automatic restriction for EVERY report, resolved and applied by this
    // portal itself (restrictionValues.js + restrictionEngine.js), for
    // whichever provider actually serves this report — real BI Publisher or
    // ReportingTool's own native engine. ReportingTool is asked only for the
    // raw (unrestricted) definition it owns and, for its native reports, to
    // render the already-restricted rows we hand back — mirroring the
    // real-BIP reportRawData pattern. The engine applies the same rules as
    // ReportingTool's sql_restrict.py (see restrictionEngine.js header).
    // Fails CLOSED throughout: no try/catch swallows an error in this chain,
    // so any failure (no .xdm sibling found, SQL the engine can't safely
    // restrict, an Oracle error) propagates as a real error — never a silent
    // fall-through to an unrestricted run.
    // "All" expands to the same values the user's dropdown offered (see
    // resolveAllValueParams).
    const narrowToAllowed = (defs) => applyCoreBankingFilter(userId, defs);

    let result;
    if (typeof bip.downloadObject === 'function') {
      // Real BI Publisher path.
      const dataModelPath = await resolveDataModelPath(bip, oraclePath, userName);
      if (!dataModelPath) {
        throw new Error(`No Data Model (.xdm) found alongside report ${oraclePath} — refusing to run it unrestricted.`);
      }
      trace.step('engine', 'Real BI Publisher path: the report\'s own SQL is fetched, restricted and run by this portal', {
        reportObject: oraclePath,
        dataModel: dataModelPath,
        how: 'The report\'s Data Model (.xdm) is downloaded from the BI Publisher catalog, its dataset SQL is extracted, restricted and executed '
          + 'against FLEXCUBE here, and BI Publisher then only renders the layout over the rows we hand it (reportRawData).',
      });
      const datasets = await bipDataModelService.extractDatasets(dataModelPath);
      trace.step('restriction', 'Extracted the report\'s dataset SQL from its Data Model', () => ({
        dataModel: dataModelPath,
        datasetCount: datasets.length,
        datasets: datasets.map((d) => ({
          name: d.name,
          sql: d.sql,
          outputGroup: d.groupNode ? d.groupNode.name : '(none — rows are emitted as flat ROWSET/ROW)',
        })),
      }));
      const { sqlBinds } = await prepareSqlBinds({
        bip, oraclePath, finalParams, submitted: params, userName, narrowDefs: narrowToAllowed, receivedAtMs,
      });
      const rowsByDataset = await restrictionEngine.getRestrictedDatasets(datasets, sqlBinds, userName, { masking, currBranch });
      const datasetRows = datasets.map(ds => ({ name: ds.name, rows: rowsByDataset[ds.name] || [], groupNode: ds.groupNode }));
      const reportRawData = bipDataModelService.buildDataDsXml(datasetRows);
      trace.step('restriction', 'Rebuilt the restricted rows as BI Publisher dataset XML (reportRawData)', () => ({
        rowsPerDataset: Object.fromEntries(datasetRows.map((d) => [d.name, d.rows.length])),
        xmlCharacters: reportRawData.length,
        structure: trace.maskXmlText(reportRawData).slice(0, 1500), // element names only; row values are never recorded
      }));
      result = await bip.runReport({
        reportAbsolutePath: oraclePath,
        format, params: finalParams,
        templateId: finalTemplateId,
        timezone: timezone || 'Asia/Calcutta',
        action,
        flexcubeUserId: userName,
        reportRawData,
      });
    } else {
      // ReportingTool-native ("reportingtool"/"BIP Free" engine) path.
      // ReportingTool executes nothing of its own here — it only hands over
      // this report's real, unrestricted query text (raw-definition), then
      // later renders the rows we already restricted (render).
      trace.step('engine', 'ReportingTool path: the report\'s own SQL is fetched, restricted and run by this portal', {
        reportObject: oraclePath,
        how: 'ReportingTool only hands over the report\'s raw (unrestricted) query text and later renders the rows this portal restricted and fetched.',
      });
      {
        const defs = await bip.getReportParameters(oraclePath, [], userName);
        const hidden = applyHiddenParams(finalParams, defs);
        finalParams = hidden.finalParams;
        if (hidden.applied.length) {
          trace.step('params', 'Hidden parameters set by Report Hub', {
            note: 'Marked "Hidden — set by Report Hub" in ReportingTool: not shown to the user; any value the browser sent is replaced with the Default Value from the data model',
            parameters: hidden.applied,
          });
        }
      }
      const { flatParams, sqlBinds } = await prepareSqlBinds({
        bip, oraclePath, finalParams, submitted: params, userName, narrowDefs: narrowToAllowed, receivedAtMs,
      });
      const rawDef = await reportingToolService.getRawDefinition(oraclePath, userName);
      trace.step('restriction', 'Fetched the report\'s raw (unrestricted) queries from ReportingTool', () => ({
        queryCount: (rawDef.queries || []).length,
        queries: (rawDef.queries || []).map((q) => ({ name: q.id, sourceType: q.sourceType || 'sql', sql: q.sql })),
      }));
      const nonSqlQueries = (rawDef.queries || []).filter((q) => q.sourceType && q.sourceType !== 'sql');
      if (nonSqlQueries.length) {
        throw new Error(
          `Report has ${nonSqlQueries.length} stored-procedure-backed group(s) (${nonSqlQueries.map((q) => q.id).join(', ')}) — `
          + 'row-level restriction only supports plain-SQL groups; refusing to run it unrestricted.'
        );
      }
      const sqlQueries = (rawDef.queries || []).filter((q) => q.sql && q.sql.trim());
      const rowsByQuery = await restrictionEngine.getRestrictedDatasets(
        sqlQueries.map((q) => ({ name: q.id, sql: q.sql })), sqlBinds, userName, { masking, currBranch }
      );
      const datasets = sqlQueries.map((q) => ({ name: q.id, rows: rowsByQuery[q.id] || [] }));
      result = await reportingToolService.renderReport({
        reportAbsolutePath: oraclePath,
        format, params: flatParams,
        templateId: finalTemplateId,
        datasets,
        flexcubeUserId: userName,
      });
    }

    trace.step('result', 'The engine returned the finished report', {
      contentType: result.contentType,
      fileExtension: result.ext,
      sizeBytes: result.buffer.length,
    });

    const reportName = reportPath.split('/').pop(); // Use the clean path name for the report name
    const auditAction = action === 'preview' ? 'GENERATE' : 'PRINT';
    const audit = await db.execute(
      `INSERT INTO AUDIT_LOGS (USER_ID, REPORT_NAME, ACTION, FORMAT, IP_ADDRESS)
       VALUES (:userId, :reportName, :action, :format, :ipAddress)
       RETURNING LOG_ID INTO :logId`,
      {
        userId, reportName, action: auditAction, format: format.toUpperCase(), ipAddress: resolveClientIp(req, clientIp),
        logId: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER },
      }
    );
    req.auditLogId = audit.outBinds.logId[0]; // lets runReport attach the debug trace to this row

    const disposition = action === 'preview' ? 'inline' : 'attachment';
    const filename = oraclePath.split('/').pop().replace('.xdo', '') + result.ext;
    
    trace.step('result', 'Sending the report to the browser', {
      filename,
      contentDisposition: disposition,
      contentType: result.contentType,
      sizeBytes: result.buffer.length,
      auditLogged: `${auditAction} ${format.toUpperCase()}`,
    });
    res.set('Content-Type', result.contentType);
    res.set('Content-Disposition', `${disposition}; filename="${filename}"`);
    res.set('Content-Length', result.buffer.length);
    res.send(result.buffer);
  } catch (err) {
    const upstreamDetail = err.response?.data
      ? (Buffer.isBuffer(err.response.data) ? err.response.data.toString('utf8') : JSON.stringify(err.response.data))
      : null;
    console.error("🚨 Run Report Error:", err.message, upstreamDetail ? `— upstream: ${upstreamDetail}` : '');
    trace.fail(err, 'Report run failed');
    res.status(500).json({ success: false, message: 'Failed to run report' });
  }
}

// Whether an admin has switched Debug on for this user (USERS.DEBUG_ENABLED).
// Read from the database on every run, never from the request, so the browser
// cannot turn tracing on or off for itself and a change takes effect at once.
async function isDebugEnabled(userId) {
  const result = await db.execute(`SELECT DEBUG_ENABLED FROM USERS WHERE USER_ID = :userId`, { userId });
  return Number(result.rows[0]?.DEBUG_ENABLED) === 1;
}

// Saves a finished trace in AUDIT_LOGS.TRACE_REPORT (a BLOB holding the trace as
// UTF-8 JSON). A run that produced a report already has its audit row; a run
// that failed has none, so it gets one of its own (…_FAILED) — a failed run is
// the one worth inspecting. Never throws: losing a trace must not break the run.
async function saveTrace(req, t) {
  const blob = { val: Buffer.from(JSON.stringify(t.toJSON()), 'utf8'), type: oracledb.BUFFER };
  try {
    if (req.auditLogId) {
      await db.execute(`UPDATE AUDIT_LOGS SET TRACE_REPORT = :trace WHERE LOG_ID = :logId`, { trace: blob, logId: req.auditLogId });
      return;
    }
    const { reportPath, format, action, clientIp } = req.body || {};
    const fmt = String(format || '').toUpperCase();
    await db.execute(
      `INSERT INTO AUDIT_LOGS (USER_ID, REPORT_NAME, ACTION, FORMAT, IP_ADDRESS, TRACE_REPORT)
       VALUES (:userId, :reportName, :action, :format, :ipAddress, :trace)`,
      {
        userId: req.user.userId,
        reportName: String(reportPath || '').split('/').filter(Boolean).pop() || 'unknown',
        action: `${action === 'preview' ? 'GENERATE' : 'PRINT'}_FAILED`,
        // AUDIT_LOGS.FORMAT only accepts the formats the portal can produce.
        format: ['PDF', 'XLSX', 'CSV', 'XML', 'RTF', 'HTML'].includes(fmt) ? fmt : null,
        ipAddress: resolveClientIp(req, clientIp),
        trace: blob,
      }
    );
  } catch (err) {
    console.error('🚨 Could not store the debug trace:', err.message);
  }
}

// POST /reports/run. When Debug is enabled for the user, the whole run is
// recorded as a trace (see services/traceService.js) and saved with the run's
// audit-log entry — on failures too — for an admin to open from Report Logs.
exports.runReport = async (req, res) => {
  if (!(await isDebugEnabled(req.user.userId))) return runReportImpl(req, res);

  const t = trace.create({
    userId: req.user.userId,
    info: {
      reportPath: req.body.reportPath,
      reportName: String(req.body.reportPath || '').split('/').filter(Boolean).pop(),
      format: String(req.body.format || '').toLowerCase(),
      action: req.body.action,
      portalUser: req.user.name,
    },
  });

  try {
    return await trace.run(t, () => runReportImpl(req, res));
  } catch (err) {
    t.fail(err, 'Unexpected error while running the report');
    throw err;
  } finally {
    // Outside trace.run, so saving the trace is not itself recorded in it.
    t.finish(res.statusCode);
    await saveTrace(req, t);
  }
};

exports.getHistory = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const userId = req.user.userId;
    const result = await db.execute(
      `SELECT LOG_ID, REPORT_NAME, ACTION, FORMAT, IP_ADDRESS, CREATED_AT
       FROM AUDIT_LOGS
       WHERE USER_ID = :userId AND ${WITHIN_RETENTION}
       ORDER BY CREATED_AT DESC
       FETCH FIRST 200 ROWS ONLY`,
      { userId, retentionDays: RETENTION_DAYS }
    );

    const history = result.rows.map(row => ({
      LOG_ID:      row.LOG_ID,
      REPORT_NAME: row.REPORT_NAME,
      ACTION:      row.ACTION,
      FORMAT:      row.FORMAT,
      IP_ADDRESS:  row.IP_ADDRESS,
      CREATED_AT:  row.CREATED_AT,
    }));

    res.json({ success: true, data: history });
  } catch (error) {
    console.error("🚨 History Fetch Error:", error);
    res.status(500).json({ success: false, message: 'Failed to fetch history' });
  }
};

// --- Branch selection ---
// A client works "as" one FLEXCUBE branch at a time, defaulting to their
// SMTB_USER.HOME_BRANCH until they explicitly switch (persisted in
// USERS.CURRENT_BRANCH — never cached in the JWT, which is never re-issued
// mid-session, so every read below goes straight to the database, the same
// way USERS.REPORT_LANGUAGE is never trusted from the token either).
const ALLOWED_BRANCHES_SQL = `
  SELECT DISTINCT UR.BRANCH_CODE
  FROM   SMTB_USER_ROLE UR
  JOIN   SMTB_USER U
         ON U.USER_ID = UR.USER_ID
  WHERE  UR.USER_ID = :userName
  AND (
        ( U.BRANCHES_ALLOWED = 'A'
          AND EXISTS (SELECT 1
                      FROM   SMTB_USER_BRANCHES UB
                      WHERE  UB.USER_ID = UR.USER_ID
                      AND    UB.BRANCH  = UR.BRANCH_CODE) )
     OR
        ( U.BRANCHES_ALLOWED = 'D'
          AND NOT EXISTS (SELECT 1
                          FROM   SMTB_USER_BRANCHES UB
                          WHERE  UB.USER_ID = UR.USER_ID
                          AND    UB.BRANCH  = UR.BRANCH_CODE) )
      )`;

async function getAllowedBranches(userName) {
  const r = await db.execute(ALLOWED_BRANCHES_SQL, { userName });
  return [...new Set(r.rows.map(row => row.BRANCH_CODE).filter(Boolean))].sort();
}

async function getHomeBranch(userName) {
  const r = await db.execute(`SELECT HOME_BRANCH FROM SMTB_USER WHERE USER_ID = :userName`, { userName });
  return r.rows[0]?.HOME_BRANCH || null;
}

// The branch PKG_USER_REPORT_RESTRICTION.GET_ALLOWED_ACCOUNT_CLASSES's new
// P_CURR_BRANCH parameter needs — USERS.CURRENT_BRANCH if the user has
// switched branches this session, else their SMTB_USER.HOME_BRANCH. Same
// fallback as exports.getBranchInfo, reused by every call site that now has
// to pass a current branch to that function (applyCoreBankingFilter,
// runReportImpl, exports.getRestrictions).
async function resolveCurrentBranch(userId, userName) {
  const [homeBranch, userRow] = await Promise.all([
    getHomeBranch(userName),
    db.execute(`SELECT CURRENT_BRANCH FROM USERS WHERE USER_ID = :userId`, { userId }),
  ]);
  return userRow.rows[0]?.CURRENT_BRANCH || homeBranch;
}

async function getRolesForBranch(userName, branch) {
  const r = await db.execute(
    `SELECT DISTINCT ROLE_ID FROM SMTB_USER_ROLE WHERE USER_ID = :userName AND BRANCH_CODE = :branch`,
    { userName, branch }
  );
  return [...new Set(r.rows.map(row => row.ROLE_ID).filter(Boolean))].sort();
}

exports.getBranchInfo = async (req, res) => {
  const userId = req.user.userId;
  try {
    const userName = await getFlexcubeUserId(userId);
    if (!userName)
      return res.status(400).json({ success: false, message: 'No FLEXCUBE user mapped to this account' });

    const [homeBranch, branches, userRow] = await Promise.all([
      getHomeBranch(userName),
      getAllowedBranches(userName),
      db.execute(`SELECT CURRENT_BRANCH FROM USERS WHERE USER_ID = :userId`, { userId }),
    ]);
    const currentBranch = userRow.rows[0]?.CURRENT_BRANCH || homeBranch;
    const roles = currentBranch ? await getRolesForBranch(userName, currentBranch) : [];
    res.json({ success: true, data: { homeBranch, currentBranch, branches, roles } });
  } catch (err) {
    console.error('🚨 Branch Info Error:', err.message);
    res.status(500).json({ success: false, message: 'Failed to load branch information' });
  }
};

exports.switchBranch = async (req, res) => {
  const userId = req.user.userId;
  const { branch } = req.body;
  try {
    const userName = await getFlexcubeUserId(userId);
    if (!userName)
      return res.status(400).json({ success: false, message: 'No FLEXCUBE user mapped to this account' });

    // Re-validated server-side — never trust that the browser only ever offered
    // branches from its own last-fetched list.
    const allowed = await getAllowedBranches(userName);
    if (!allowed.includes(branch))
      return res.status(403).json({ success: false, message: 'You are not allowed to switch to this branch' });

    await db.execute(`UPDATE USERS SET CURRENT_BRANCH = :branch WHERE USER_ID = :userId`, { branch, userId });
    const roles = await getRolesForBranch(userName, branch);
    res.json({ success: true, data: { currentBranch: branch, roles } });
  } catch (err) {
    console.error('🚨 Branch Switch Error:', err.message);
    res.status(500).json({ success: false, message: 'Failed to switch branch' });
  }
};

// The restriction dimensions (Branch Code / Account Class / Product Code)
// for the logged-in client's own FLEXCUBE login — shown on the client's own
// Home page only. Account Class now requires the user's *current* branch
// (P_CURR_BRANCH), which only exists for a logged-in client's own active
// session, so this can no longer be shown from the admin side for an
// arbitrary user (the old admin "Restrictions" panel / getClientRestrictions
// was removed for exactly that reason).
exports.getRestrictions = async (req, res) => {
  const userId = req.user.userId;
  try {
    const userName = await getFlexcubeUserId(userId);
    if (!userName)
      return res.status(400).json({ success: false, message: 'No FLEXCUBE user mapped to this account' });

    const currBranch = await resolveCurrentBranch(userId, userName);
    const dims = await reportingToolService.getRestrictionConfig();
    let resolved;
    try {
      resolved = await restrictionValues.resolveRestrictions(userName, currBranch);
    } catch (err) {
      return res.status(502).json({ success: false, message: `Could not look up your restrictions: ${err.message}` });
    }
    const SHOWN = [['BRANCH', 'Branch Code'], ['ACCOUNT CLASS', 'Account Class'], ['PRODUCT CODE', 'Product Code']];
    const dimensions = SHOWN.map(([key, label]) => {
      const d = (dims || []).find((x) => (x.name || '').trim().toUpperCase() === key);
      if (!d) return null;
      const r = resolved[d.dimension_id];
      return { id: d.dimension_id, name: label, restricted: !!r, values: r ? [...r.values].sort() : [] };
    }).filter(Boolean);
    res.json({ success: true, data: { flexcubeUser: userName, dimensions } });
  } catch (err) {
    console.error('🚨 Restrictions Fetch Error:', err.message);
    res.status(500).json({ success: false, message: 'Failed to load restrictions' });
  }
};