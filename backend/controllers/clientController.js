const db          = require('../config/db');
const reportEngine = require('../config/reportEngine');
const bipDataModelService = require('../services/bipDataModelService');
const reportingToolService = require('../services/reportingToolService');
const restrictionEngine = require('../services/restrictionEngine');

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
// Uses BIP's own getReportParameters, so the expansion matches BIP exactly,
// including LOVs that depend on other parameters (passed in as context).
async function resolveAllValueParams(bip, oraclePath, finalParams, flatParams, flexcubeUserId) {
  const isAll = (p) => (p?.values || []).some(v => String(v).trim() === '*');
  const allParams = (finalParams || []).filter(isAll);
  if (!allParams.length) return;
  const context = (finalParams || []).filter(p => !isAll(p));
  const defs = await bip.getReportParameters(oraclePath, context, flexcubeUserId);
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
  { test: label => label.includes('ACCOUNT') && label.includes('CLASS') && !label.includes('TYPE'), fn: 'PKG_USER_REPORT_RESTRICTION.GET_ALLOWED_ACCOUNT_CLASSES' },
  { test: label => label.includes('GL') && label.includes('CODE'), fn: 'PKG_USER_REPORT_RESTRICTION.GET_ALLOWED_GLS' },
];

async function applyCoreBankingFilter(userId, userRole, params) {
  try {
    const userResult = await db.execute(`SELECT USER_NAME FROM USERS WHERE USER_ID = :userId`, { userId });
    const userName = userResult.rows[0]?.USER_NAME;
    if (!userName) return params;

    const moduleParam = params.find(p => (p.name || '').toUpperCase() === 'PM_MODULE');
    const moduleValue = moduleParam?.values?.[0] ?? moduleParam?.defaultValue ?? null;

    const allowedCache = {};
    const result = [];

    for (const param of params) {
      const label   = (param.label || param.name || '').toUpperCase();
      const matcher = CORE_BANKING_FILTERS.find(m => m.test(label));
      if (!matcher) { result.push(param); continue; }

      const cacheKey = (matcher.fn || matcher.table) + (matcher.needsModule ? `:${moduleValue || ''}` : '');
      if (!allowedCache[cacheKey]) {
        const bindParams = { userName, userRole: userRole || null };
        let fnArgs = ':userName, :userRole';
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

      // GL_CODE (and any other restricted param) may not come from BIP as an LOV at all —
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
// mechanism baked into report parameters (PM_USER_ID/PM_ROLE_ID below).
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
    `SELECT ASSIGNMENT_ID, USER_ROLE FROM REPORT_ASSIGNMENTS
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
    const filtered = await applyCoreBankingFilter(userId, check.rows[0].USER_ROLE, params);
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
    `SELECT ASSIGNMENT_ID, USER_ROLE FROM REPORT_ASSIGNMENTS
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
    const filtered = await applyCoreBankingFilter(userId, check.rows[0].USER_ROLE, params);
    res.json({ success: true, data: filtered });
  } catch (err) {
    console.error("🚨 Parameter Refresh Error:", err.message);
    res.status(500).json({ success: false, message: 'Failed to refresh parameters' });
  }
};

exports.runReport = async (req, res) => {
  const { reportPath, format, params, templateId, timezone, action, clientIp } = req.body;
  const userId = req.user.userId;

  if (!reportPath || !format)
    return res.status(400).json({ success: false, message: 'reportPath and format are required' });

  const bip = await getBipForUser(userId);

  if (!bip.SUPPORTED_FORMATS.includes(format.toLowerCase()))
    return res.status(400).json({ success: false, message: `Allowed formats: ${bip.SUPPORTED_FORMATS.join(', ')}` });

  // 1. Check DB using the exact path
  const check = await db.execute(
    `SELECT ASSIGNMENT_ID, USER_ROLE FROM REPORT_ASSIGNMENTS
     WHERE USER_ID = :userId AND REPORT_PATH = :reportPath AND IS_ENABLED = 1`,
    { userId, reportPath }
  );

  if (!check.rows.length)
    return res.status(403).json({ success: false, message: 'Access denied to this report' });

  const userRole = check.rows[0].USER_ROLE;

  try {
    const userResult = await db.execute(`SELECT USER_NAME, REPORT_LANGUAGE FROM USERS WHERE USER_ID = :userId`, { userId });
    const userName = userResult.rows[0]?.USER_NAME;

    // Restrictions are resolved for THIS user's FLEXCUBE login, on BOTH
    // engines (real BIP via restricted-rows, and the ReportingTool engine via
    // X-Flexcube-User-Id). Without one, ReportingTool only sees the shared
    // admin service account — which is exempt from all restrictions — so the
    // user would get every row. Refuse instead.
    if (!userName || !String(userName).trim()) {
      throw new Error(`User ${userId} has no FLEXCUBE user name (USERS.USER_NAME) — refusing to run ${reportPath} without restrictions.`);
    }

    // 2. Resolve the actual .xdo report object for the Oracle SOAP Service
    const oraclePath = await resolveOraclePath(bip, reportPath, userName);
    // Reports render in the language assigned to the user (USERS.REPORT_LANGUAGE), passed
    // in as a report parameter rather than an engine-level locale setting — resolved
    // server-side rather than trusting anything the client sent, so a tampered request
    // can't generate a report in a language the user isn't assigned.
    const reportLanguage = (userResult.rows[0]?.REPORT_LANGUAGE || 'EN').toUpperCase();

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
    if (userRole) {
      const roleIdx = finalParams.findIndex(p => (p.name || '').toUpperCase() === 'PM_ROLE_ID');
      const pmRoleIdParam = { name: 'PM_ROLE_ID', dataType: 'string', values: [userRole] };
      finalParams = roleIdx >= 0
        ? finalParams.map((p, i) => i === roleIdx ? { ...p, values: [userRole] } : p)
        : [...finalParams, pmRoleIdParam];
    }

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

    // Automatic restriction for EVERY report now, resolved and applied
    // entirely locally (restrictionValues.js/restrictionEngine.js — a port
    // of ReportingTool's restriction_providers.py/sql_restrict.py), for
    // whichever provider actually serves this report — real BI Publisher or
    // ReportingTool's own native engine. Neither branch sends this report's
    // SQL to ReportingTool for execution/restriction any more; ReportingTool
    // is asked only to download the raw (unrestricted) definition it already
    // owns, and, for its own native reports, to render the already-
    // restricted rows we hand back — mirroring the real-BIP reportRawData
    // trick exactly. Fails CLOSED throughout: no try/catch swallows an error
    // in this chain, so any failure (no .xdm sibling found, an unsupported
    // dataset/query shape, an Oracle execution error) propagates as a real
    // error — never a silent fall-through to an unrestricted run.
    let result;
    if (typeof bip.downloadObject === 'function') {
      // Real BI Publisher path.
      const dataModelPath = await resolveDataModelPath(bip, oraclePath, userName);
      if (!dataModelPath) {
        throw new Error(`No Data Model (.xdm) found alongside report ${oraclePath} — refusing to run it unrestricted.`);
      }
      const datasets = await bipDataModelService.extractDatasets(dataModelPath);
      const flatParams = flattenBipParams(finalParams);
      await resolveAllValueParams(bip, oraclePath, finalParams, flatParams, userName);
      // See restrictionEngine.js's own header comment for the one known
      // scope gap (CTE/subquery-nested restriction targets aren't injected,
      // only the outermost SELECT's WHERE is; and Oracle lexical-
      // substitution SQL like `&PM_WHERE_CLAUSE` fails to parse and is
      // refused rather than run unrestricted).
      const rowsByDataset = await restrictionEngine.getRestrictedDatasets(datasets, flatParams, userName);
      const datasetRows = datasets.map(ds => ({ name: ds.name, rows: rowsByDataset[ds.name] || [], groupNode: ds.groupNode }));
      const reportRawData = bipDataModelService.buildDataDsXml(datasetRows);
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
      const flatParams = flattenBipParams(finalParams);
      const rawDef = await reportingToolService.getRawDefinition(oraclePath, userName);
      const nonSqlQueries = (rawDef.queries || []).filter((q) => q.sourceType && q.sourceType !== 'sql');
      if (nonSqlQueries.length) {
        throw new Error(
          `Report has ${nonSqlQueries.length} stored-procedure-backed group(s) (${nonSqlQueries.map((q) => q.id).join(', ')}) — `
          + 'the local restriction engine only supports plain-SQL groups; refusing to run it unrestricted.'
        );
      }
      const sqlQueries = (rawDef.queries || []).filter((q) => q.sql && q.sql.trim());
      const rowsByQuery = await restrictionEngine.getRestrictedDatasets(
        sqlQueries.map((q) => ({ name: q.id, sql: q.sql })), flatParams, userName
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

    const reportName = reportPath.split('/').pop(); // Use the clean path name for the report name
    const auditAction = action === 'preview' ? 'GENERATE' : 'PRINT';
    await db.execute(
      `INSERT INTO AUDIT_LOGS (USER_ID, REPORT_NAME, ACTION, FORMAT, IP_ADDRESS)
       VALUES (:userId, :reportName, :action, :format, :ipAddress)`,
      { userId, reportName, action: auditAction, format: format.toUpperCase(), ipAddress: resolveClientIp(req, clientIp) }
    );

    const disposition = action === 'preview' ? 'inline' : 'attachment';
    const filename = oraclePath.split('/').pop().replace('.xdo', '') + result.ext;
    
    res.set('Content-Type', result.contentType);
    res.set('Content-Disposition', `${disposition}; filename="${filename}"`);
    res.set('Content-Length', result.buffer.length);
    res.send(result.buffer);
  } catch (err) {
    const upstreamDetail = err.response?.data
      ? (Buffer.isBuffer(err.response.data) ? err.response.data.toString('utf8') : JSON.stringify(err.response.data))
      : null;
    console.error("🚨 Run Report Error:", err.message, upstreamDetail ? `— upstream: ${upstreamDetail}` : '');
    res.status(500).json({ success: false, message: 'Failed to run report' });
  }
};

exports.getHistory = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const userId = req.user.userId;
    const result = await db.execute(
      `SELECT LOG_ID, REPORT_NAME, ACTION, FORMAT, IP_ADDRESS, CREATED_AT
       FROM AUDIT_LOGS
       WHERE USER_ID = :userId
       ORDER BY CREATED_AT DESC
       FETCH FIRST 200 ROWS ONLY`,
      { userId }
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