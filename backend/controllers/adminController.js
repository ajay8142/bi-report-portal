// ============================================================
// backend/controllers/adminController.js
// ============================================================
const crypto   = require('crypto');
const bcrypt   = require('bcryptjs');
const oracledb = require('oracledb');
const db       = require('../config/db');
const reportEngine = require('../config/reportEngine');
const maskingEngine = require('../services/maskingEngine');
const mfaService = require('../services/mfaService');
const tokenService = require('../services/tokenService');
const { RETENTION_DAYS, WITHIN_RETENTION } = require('../services/logRetention');

// Forwards every call to whichever engine (bipSoapService / reportingToolService)
// is currently selected, so a runtime engine switch takes effect on the next
// request without needing this module to be re-required.
const bip = new Proxy({}, { get: (_, prop) => reportEngine.getService()[prop] });

// USERS.RESTRICTION_FROM — which system a user's row-level restriction values
// are sourced from (chosen on the Users form). Independent of REPORT_SERVER
// (which engine renders the report).
const { RESTRICTION_FROM_VALUES } = require('../validation/common');

// ── Report Engine (BIP Enterprise / BIP Free) ─────────────────────────────────

exports.getReportEngine = (req, res) => {
  res.json({ success: true, data: { engine: reportEngine.getEngine() } });
};

exports.setReportEngine = (req, res) => {
  const { engine } = req.body;
  try {
    reportEngine.setEngine(engine);
    res.json({ success: true, data: { engine: reportEngine.getEngine() } });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// ── Dashboard module/report totals — cached per engine ────────────────────
// Walking every module's report folder over BIP's SOAP CatalogService is one
// round trip per module, so it's slow — and the counts barely change minute
// to minute. Cache the result per engine (BIP Enterprise / BIP Free) for a
// while so re-opening the dashboard doesn't re-walk the whole catalog every
// time. Concurrent requests for the same engine while a walk is already in
// flight piggyback on that same request instead of starting another one.
const DASHBOARD_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const dashboardCache = {}; // { [engine]: { data: {totalModules,totalReports}, cachedAt } | { promise } }

async function getDashboardCounts(engine) {
  const cached = dashboardCache[engine];
  if (cached?.promise) return cached.promise;
  if (cached?.data && Date.now() - cached.cachedAt < DASHBOARD_CACHE_TTL_MS) return cached.data;

  const promise = (async () => {
    const modules = await bip.getModules('/Generic Reports');
    let totalReports = 0;
    for (const mod of modules) {
      const reps = await bip.getReportsByModule(mod.absolutePath);
      totalReports += reps.length;
    }
    return { totalModules: modules.length, totalReports };
  })();
  dashboardCache[engine] = { promise };

  try {
    const data = await promise;
    dashboardCache[engine] = { data, cachedAt: Date.now() };
    return data;
  } catch (err) {
    delete dashboardCache[engine]; // don't cache a failure — let the next request retry
    throw err;
  }
}

exports.getDashboard = async (req, res) => {
  const engine = reportEngine.getEngine();

  const clientResult = await db.execute(
    `SELECT COUNT(*) AS TOTAL_CLIENTS
    FROM USERS
    WHERE ROLE = 'CLIENT'
      AND IS_ACTIVE = 1
      AND REPORT_SERVER = :reportServer`,
    { reportServer: reportEngine.getServerForEngine() }
  );

  const { totalModules, totalReports } = await getDashboardCounts(engine);

  res.json({
    success: true,
    data: {
      totalClients: clientResult.rows[0].TOTAL_CLIENTS,
      totalModules,
      totalReports,
    },
  });
};

// GET /admin/dashboard/activity — powers the home page's trend chart and
// "Recent Activity" feed: both read AUDIT_LOGS across *all* clients of the
// current edition (unlike getClientHistory, which is scoped to one client).
// Bounded by the same retention window as every other log read (see
// logRetention.js) — there's never more than RETENTION_DAYS of history to
// show here anyway.
exports.getDashboardActivity = async (req, res) => {
  const reportServer = reportEngine.getServerForEngine();

  const recentResult = await db.execute(
    `SELECT a.LOG_ID, a.REPORT_NAME, a.ACTION, a.FORMAT, a.CREATED_AT, u.NAME AS CLIENT_NAME
     FROM AUDIT_LOGS a
     JOIN USERS u ON u.USER_ID = a.USER_ID
     WHERE a.CREATED_AT >= SYSTIMESTAMP - NUMTODSINTERVAL(:retentionDays, 'DAY')
       AND u.REPORT_SERVER = :reportServer
     ORDER BY a.CREATED_AT DESC
     FETCH FIRST 8 ROWS ONLY`,
    { retentionDays: RETENTION_DAYS, reportServer }
  );

  const trendResult = await db.execute(
    `SELECT TO_CHAR(TRUNC(a.CREATED_AT), 'YYYY-MM-DD') AS DAY, COUNT(*) AS CNT
     FROM AUDIT_LOGS a
     JOIN USERS u ON u.USER_ID = a.USER_ID
     WHERE a.CREATED_AT >= SYSTIMESTAMP - NUMTODSINTERVAL(:retentionDays, 'DAY')
       AND u.REPORT_SERVER = :reportServer
     GROUP BY TRUNC(a.CREATED_AT)
     ORDER BY TRUNC(a.CREATED_AT)`,
    { retentionDays: RETENTION_DAYS, reportServer }
  );

  res.json({
    success: true,
    data: {
      recent: recentResult.rows,
      trend: trendResult.rows.map(r => ({ day: r.DAY, count: r.CNT })),
    },
  });
};

exports.getModules = async (req, res) => {
  const modules = await bip.getModules(req.query.path || '/Generic Reports');
  res.json({ success: true, data: modules });
};

exports.getReports = async (req, res) => {
  const { path } = req.query; 
  
  if (!path || path === 'undefined') {
    return res.status(400).json({ success: false, message: 'Module path required' });
  }
  
  try {
    // Fetch mapped data directly from the service
    const reports = await bip.getReportsByModule(path);
    
    res.json({ success: true, data: reports });
  } catch (err) {
    console.error("🚨 Error fetching reports:", err.message);
    res.status(500).json({ success: false, message: 'Failed to fetch reports' });
  }
};

// Scoped to whichever edition (BIP Enterprise / BIP Free) is currently
// selected in the admin top-bar — see config/reportEngine.js. Users,
// Assign Reports and Report Logs all source their client list from this
// one endpoint, so filtering here is enough to scope all three.
exports.getClients = async (req, res) => {
  const result = await db.execute(
    `SELECT USER_ID, NAME, USER_NAME, EMAIL, IS_ACTIVE, CREATED_AT, REPORT_SERVER, REPORT_LANGUAGE, DEBUG_ENABLED, RESTRICTION_FROM, MFA_REQUIRED, MFA_ENABLED
     FROM USERS WHERE ROLE='CLIENT' AND REPORT_SERVER=:reportServer ORDER BY CREATED_AT DESC`,
    { reportServer: reportEngine.getServerForEngine() }
  );
  res.json({ success: true, data: result.rows });
};

exports.createClient = async (req, res) => {
  const { name, user_name, email, password, report_language, restriction_from } = req.body;
  if (!name || !user_name || !email || !password)
    return res.status(400).json({ success: false, message: 'name, user_name, email and password are required' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return res.status(400).json({ success: false, message: 'Invalid email format' });
  if (!/^(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*]).{8,}$/.test(password))
    return res.status(400).json({ success: false, message: 'Password: min 8 chars, 1 uppercase, 1 number, 1 special char' });
  if (restriction_from && !RESTRICTION_FROM_VALUES.includes(restriction_from))
    return res.status(400).json({ success: false, message: `restriction_from must be one of: ${RESTRICTION_FROM_VALUES.join(', ')}` });

  const userName = user_name.trim().toUpperCase();
  const reportLanguage = (report_language || 'EN').toUpperCase();
  const restrictionFrom = restriction_from || RESTRICTION_FROM_VALUES[0];

  // The username must be a real core-banking (FCUBS) user — everything this app
  // does for a client (branch/product access, report restriction filters) is
  // keyed off SMTB_USER_ROLE/SMTB tables by this same USER_ID.
  const smtbUser = await db.execute(`SELECT USER_ID FROM SMTB_USER WHERE USER_ID=:userName`, { userName });
  if (!smtbUser.rows.length)
    return res.status(400).json({ success: false, message: 'Invalid user: username not found in core banking (SMTB_USER)' });

  const dup = await db.execute(`SELECT USER_ID FROM USERS WHERE EMAIL=:email`, { email: email.toLowerCase().trim() });
  if (dup.rows.length) return res.status(409).json({ success: false, message: 'Email already exists' });

  const dupUserName = await db.execute(`SELECT USER_ID FROM USERS WHERE USER_NAME=:userName`, { userName });
  if (dupUserName.rows.length) return res.status(409).json({ success: false, message: 'Username already exists' });

  const hash   = await bcrypt.hash(password, 12);
  // MFA_REQUIRED defaults to 0 at the column level (so existing rows aren't
  // affected), but every user the app itself creates must require MFA.
  const result = await db.execute(
    `INSERT INTO USERS (NAME,USER_NAME,EMAIL,PASSWORD_HASH,ROLE,REPORT_SERVER,REPORT_LANGUAGE,RESTRICTION_FROM,MFA_REQUIRED)
     VALUES (:name,:userName,:email,:hash,'CLIENT',:reportServer,:reportLanguage,:restrictionFrom,1) RETURNING USER_ID INTO :userId`,
    { name: name.trim(), userName, email: email.toLowerCase().trim(), hash, reportLanguage, restrictionFrom,
      reportServer: reportEngine.getServerForEngine(), userId: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER } }
  );
  res.status(201).json({ success: true, message: 'Client created', data: { userId: result.outBinds.userId[0] } });
};

exports.updateClient = async (req, res) => {
  const { id } = req.params;
  const { name, user_name, is_active, report_language, debug_enabled, restriction_from } = req.body;
  const userName = user_name ? user_name.trim().toUpperCase() : null;
  const reportLanguage = report_language ? report_language.trim().toUpperCase() : null;

  if (restriction_from && !RESTRICTION_FROM_VALUES.includes(restriction_from))
    return res.status(400).json({ success: false, message: `restriction_from must be one of: ${RESTRICTION_FROM_VALUES.join(', ')}` });

  if (userName) {
    const dupUserName = await db.execute(
      `SELECT USER_ID FROM USERS WHERE USER_NAME=:userName AND USER_ID!=:id`,
      { userName, id: Number(id) }
    );
    if (dupUserName.rows.length)
      return res.status(409).json({ success: false, message: 'Username already exists' });
  }

  await db.execute(
    `UPDATE USERS SET NAME=NVL(:name,NAME), USER_NAME=NVL(:userName,USER_NAME), IS_ACTIVE=NVL(:isActive,IS_ACTIVE),
            REPORT_LANGUAGE=NVL(:reportLanguage,REPORT_LANGUAGE), DEBUG_ENABLED=NVL(:debugEnabled,DEBUG_ENABLED),
            RESTRICTION_FROM=NVL(:restrictionFrom,RESTRICTION_FROM),
            UPDATED_AT=SYSTIMESTAMP
     WHERE USER_ID=:id AND ROLE='CLIENT'`,
    { name: name || null, userName, isActive: is_active ?? null, reportLanguage, debugEnabled: debug_enabled ?? null,
      restrictionFrom: restriction_from || null, id: Number(id) }
  );
  res.json({ success: true, message: 'Client updated' });
};

exports.deleteClient = async (req, res) => {
  await db.execute(`DELETE FROM USERS WHERE USER_ID=:id AND ROLE='CLIENT'`, { id: Number(req.params.id) });
  res.json({ success: true, message: 'Client deleted' });
};

// The admin-side "Restrictions" panel (GET /admin/clients/:id/restrictions)
// was removed in favor of this: every Branch Code / Role ID combination this
// user holds (SMTB_USER_ROLE, filtered by SMTB_USER.BRANCHES_ALLOWED the same
// way clientController's own getRestrictions resolves a user's allowed
// branches). Full restriction *values* (Branch Code, Account Class, Product
// Code) are shown only on the client's own Home page
// (clientController.getRestrictions) — not duplicated here.
const USER_ROLES_SQL = `
  SELECT DISTINCT
         UR.BRANCH_CODE,
         UR.ROLE_ID
    FROM SMTB_USER_ROLE UR
    JOIN SMTB_USER      U
      ON U.USER_ID = UR.USER_ID
   WHERE UR.USER_ID = :userName
     AND (
           ( U.BRANCHES_ALLOWED = 'A'
             AND EXISTS (SELECT 1 FROM SMTB_USER_BRANCHES UB WHERE UB.USER_ID = UR.USER_ID AND UB.BRANCH = UR.BRANCH_CODE) )
        OR
           ( U.BRANCHES_ALLOWED = 'D'
             AND NOT EXISTS (SELECT 1 FROM SMTB_USER_BRANCHES UB WHERE UB.USER_ID = UR.USER_ID AND UB.BRANCH = UR.BRANCH_CODE) )
         )
   ORDER BY UR.BRANCH_CODE, UR.ROLE_ID
`;

// GET /admin/clients/:id/user-roles
exports.getUserRoles = async (req, res) => {
  const u = await db.execute(`SELECT USER_NAME FROM USERS WHERE USER_ID=:id`, { id: Number(req.params.id) });
  if (!u.rows.length) return res.status(404).json({ success: false, message: 'User not found' });
  const userName = u.rows[0].USER_NAME;
  const r = await db.execute(USER_ROLES_SQL, { userName });
  const roles = r.rows.map((row) => ({ branchCode: row.BRANCH_CODE, roleId: row.ROLE_ID }));
  res.json({ success: true, data: { flexcubeUser: userName, roles } });
};

exports.getAssignments = async (req, res) => {
  const result = await db.execute(
    `SELECT ASSIGNMENT_ID, MODULE_NAME, MODULE_PATH, REPORT_NAME, REPORT_PATH, IS_ENABLED, MASKING_FLAG
     FROM REPORT_ASSIGNMENTS WHERE USER_ID=:clientId ORDER BY MODULE_NAME, REPORT_NAME`,
    { clientId: Number(req.params.clientId) }
  );
  res.json({ success: true, data: result.rows });
};

// GET /admin/history/:clientId — a client's report generation/print log, newest first.
// HAS_TRACE says whether the run was debug-traced (a trace is stored for it); the
// trace itself is only fetched on demand, by getTrace / downloadTracePdf below.
exports.getClientHistory = async (req, res) => {
  const result = await db.execute(
    `SELECT LOG_ID, REPORT_NAME, ACTION, FORMAT, IP_ADDRESS, CREATED_AT,
            CASE WHEN DBMS_LOB.GETLENGTH(TRACE_REPORT) > 0 THEN 1 ELSE 0 END AS HAS_TRACE
     FROM AUDIT_LOGS
     WHERE USER_ID = :clientId AND ${WITHIN_RETENTION}
     ORDER BY CREATED_AT DESC
     FETCH FIRST 200 ROWS ONLY`,
    { clientId: Number(req.params.clientId), retentionDays: RETENTION_DAYS }
  );
  res.json({ success: true, data: result.rows });
};

// The debug trace stored with an audit-log entry (AUDIT_LOGS.TRACE_REPORT), as an
// object — or null if there is none / it cannot be read.
async function loadStoredTrace(logId) {
  const result = await db.execute(
    `SELECT TRACE_REPORT FROM AUDIT_LOGS WHERE LOG_ID = :logId AND ${WITHIN_RETENTION}`,
    { logId, retentionDays: RETENTION_DAYS }
  );
  const blob = result.rows[0]?.TRACE_REPORT;
  if (!Buffer.isBuffer(blob) || !blob.length) return null;
  try { return JSON.parse(blob.toString('utf8')); } catch { return null; }
}

const TRACE_NOT_FOUND = 'No debug trace is stored for this log entry. A trace is only recorded for reports run while Debug is enabled for the user.';

// GET /admin/traces/:logId — the stored trace as JSON, for the in-app viewer.
exports.getTrace = async (req, res) => {
  const data = await loadStoredTrace(req.params.logId);
  if (!data) return res.status(404).json({ success: false, message: TRACE_NOT_FOUND });
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, data });
};

// GET /admin/traces/:logId/pdf — the same trace rendered as a downloadable PDF.
exports.downloadTracePdf = async (req, res) => {
  const data = await loadStoredTrace(req.params.logId);
  if (!data) return res.status(404).json({ success: false, message: TRACE_NOT_FOUND });
  const pdf = await require('../services/tracePdf').renderTracePdf(data);
  const safeName = String(data.reportName || 'report').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 60);
  const stamp = String(data.startedAt || '').replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '_');
  res.set('Cache-Control', 'no-store');
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="trace_${safeName}${stamp ? `_${stamp}` : ''}.pdf"`);
  res.set('Content-Length', pdf.length);
  res.send(pdf);
};

exports.toggleAssignment = async (req, res) => {
  const { clientId, moduleName, modulePath, reportName, reportPath, isEnabled } = req.body;
  if (!clientId || !reportPath)
    return res.status(400).json({ success: false, message: 'clientId and reportPath required' });

  const existing = await db.execute(
    `SELECT ASSIGNMENT_ID FROM REPORT_ASSIGNMENTS WHERE USER_ID=:clientId AND REPORT_PATH=:reportPath`,
    { clientId: Number(clientId), reportPath }
  );
  if (existing.rows.length) {
    await db.execute(
      `UPDATE REPORT_ASSIGNMENTS
       SET IS_ENABLED=:isEnabled, ASSIGNED_AT=SYSTIMESTAMP
       WHERE USER_ID=:clientId AND REPORT_PATH=:reportPath`,
      { isEnabled: isEnabled ? 1 : 0, clientId: Number(clientId), reportPath }
    );
  } else {
    await db.execute(
      `INSERT INTO REPORT_ASSIGNMENTS (USER_ID,MODULE_NAME,MODULE_PATH,REPORT_NAME,REPORT_PATH,IS_ENABLED)
       VALUES(:clientId,:moduleName,:modulePath,:reportName,:reportPath,:isEnabled)`,
      { clientId: Number(clientId), moduleName: moduleName||'', modulePath: modulePath||'',
        reportName: reportName||'', reportPath, isEnabled: isEnabled ? 1 : 0 }
    );
  }
  res.json({ success: true, message: `Report ${isEnabled ? 'enabled' : 'disabled'}` });
};

// PUT /admin/assignments/flag — toggle MASKING_FLAG (stored as 'Y'/'N'), upserting
// the assignment row (defaulted disabled) if it doesn't exist yet. Print/Generate
// are no longer gated by a flag: once a report is assigned, Generate (and, for
// formats with no preview, the direct download it falls back to) is always
// available — see clientController.runReportImpl / GenerateReport.jsx.
const FLAG_COLUMNS = { MASKING: 'MASKING_FLAG' };
exports.setAssignmentFlag = async (req, res) => {
  const { clientId, moduleName, modulePath, reportName, reportPath, flag, value } = req.body;
  if (!clientId || !reportPath || !FLAG_COLUMNS[flag])
    return res.status(400).json({ success: false, message: 'clientId, reportPath and a valid flag (MASKING) are required' });

  const column   = FLAG_COLUMNS[flag];
  const flagValue = value ? 'Y' : 'N';

  const existing = await db.execute(
    `SELECT ASSIGNMENT_ID FROM REPORT_ASSIGNMENTS WHERE USER_ID=:clientId AND REPORT_PATH=:reportPath`,
    { clientId: Number(clientId), reportPath }
  );
  if (existing.rows.length) {
    await db.execute(
      `UPDATE REPORT_ASSIGNMENTS SET ${column}=:flagValue WHERE USER_ID=:clientId AND REPORT_PATH=:reportPath`,
      { flagValue, clientId: Number(clientId), reportPath }
    );
  } else {
    await db.execute(
      `INSERT INTO REPORT_ASSIGNMENTS (USER_ID,MODULE_NAME,MODULE_PATH,REPORT_NAME,REPORT_PATH,IS_ENABLED,${column})
       VALUES(:clientId,:moduleName,:modulePath,:reportName,:reportPath,0,:flagValue)`,
      { clientId: Number(clientId), moduleName: moduleName || '', modulePath: modulePath || '',
        reportName: reportName || '', reportPath, flagValue }
    );
  }
  res.json({ success: true, message: `${flag} ${flagValue === 'Y' ? 'enabled' : 'disabled'}` });
};

exports.disableAllAssignments = async (req, res) => {
  await db.execute(
    `UPDATE REPORT_ASSIGNMENTS
     SET IS_ENABLED=0, ASSIGNED_AT=SYSTIMESTAMP
     WHERE USER_ID=:clientId`,
    { clientId: Number(req.params.clientId) }
  );
  res.json({ success: true, message: 'All reports disabled' });
};

// ── Data masking rules (admin Masking page; used by services/maskingEngine.js) ──
// One row per BUSINESS NAME (e.g. "Account Number", "Email Address" — see
// config/maskingDimensions.seed.json), each with its own mask type. An admin
// picks the business name from that dictionary, never a raw column name —
// maskingEngine.js resolves it to every column-name synonym the dictionary
// lists and masks any report output column matching one of them. The DB
// column is still named COLUMN_NAME (no schema change), it just now holds the
// business name string instead of a literal column name. Whether a user's run
// of a report is masked is the assignment's MASKING_FLAG (setAssignmentFlag above).

const maskingRuleOut = (r) => ({
  ruleId: r.RULE_ID,
  businessName: r.COLUMN_NAME,
  maskType: r.MASK_TYPE,
  showFirst: r.SHOW_FIRST,
  showLast: r.SHOW_LAST,
  maskChar: r.MASK_CHAR,
  isActive: r.IS_ACTIVE === 1,
  updatedAt: r.UPDATED_AT,
});

const maskingRuleBinds = (b) => ({
  columnName: b.businessName,
  maskType: b.maskType,
  showFirst: b.showFirst || 0,
  showLast: b.showLast || 0,
  maskChar: b.maskChar || 'X',
  isActive: b.isActive === false ? 0 : 1,
});

const duplicateColumn = (res, businessName) =>
  res.status(409).json({ success: false, message: `A masking rule for ${businessName} already exists` });

exports.getMaskingRules = async (req, res) => {
  const r = await db.execute(
    `SELECT RULE_ID, COLUMN_NAME, MASK_TYPE, SHOW_FIRST, SHOW_LAST, MASK_CHAR, IS_ACTIVE, UPDATED_AT
     FROM MASKING_RULES ORDER BY COLUMN_NAME`
  );
  res.json({ success: true, data: r.rows.map(maskingRuleOut) });
};

exports.createMaskingRule = async (req, res) => {
  const ruleId = crypto.randomUUID().replace(/-/g, '');
  try {
    await db.execute(
      `INSERT INTO MASKING_RULES (RULE_ID, COLUMN_NAME, MASK_TYPE, SHOW_FIRST, SHOW_LAST, MASK_CHAR, IS_ACTIVE)
       VALUES (:ruleId, :columnName, :maskType, :showFirst, :showLast, :maskChar, :isActive)`,
      { ruleId, ...maskingRuleBinds(req.body) }
    );
  } catch (err) {
    if (/ORA-00001/.test(err.message)) return duplicateColumn(res, req.body.businessName);
    throw err;
  }
  res.status(201).json({ success: true, message: 'Masking rule added', data: { ruleId } });
};

exports.updateMaskingRule = async (req, res) => {
  let r;
  try {
    r = await db.execute(
      `UPDATE MASKING_RULES
       SET COLUMN_NAME=:columnName, MASK_TYPE=:maskType, SHOW_FIRST=:showFirst, SHOW_LAST=:showLast,
           MASK_CHAR=:maskChar, IS_ACTIVE=:isActive, UPDATED_AT=SYSTIMESTAMP
       WHERE RULE_ID=:ruleId`,
      { ruleId: req.params.id, ...maskingRuleBinds(req.body) }
    );
  } catch (err) {
    if (/ORA-00001/.test(err.message)) return duplicateColumn(res, req.body.businessName);
    throw err;
  }
  if (!r.rowsAffected) return res.status(404).json({ success: false, message: 'Masking rule not found' });
  res.json({ success: true, message: 'Masking rule updated' });
};

exports.deleteMaskingRule = async (req, res) => {
  const r = await db.execute(`DELETE FROM MASKING_RULES WHERE RULE_ID=:ruleId`, { ruleId: req.params.id });
  if (!r.rowsAffected) return res.status(404).json({ success: false, message: 'Masking rule not found' });
  res.json({ success: true, message: 'Masking rule deleted' });
};

// GET /admin/masking-rules/business-names — the masking dictionary's business
// names (config/maskingDimensions.seed.json), for the "Add masked column"
// form's picker. Static for the process lifetime, no DB query needed.
exports.getMaskingBusinessNames = (req, res) => {
  res.json({ success: true, data: maskingEngine.getBusinessNames() });
};

// ── Branch Access ─────────────────────────────────────────────────────────────

exports.getBranches = async (req, res) => {
  const result = await db.execute(
    `SELECT ba.USER_ID, u.NAME AS USER_NAME, ba.BRANCH_CODE
     FROM BRANCH_ACCESS ba
     JOIN USERS u ON ba.USER_ID = u.USER_ID
     ORDER BY u.NAME, ba.BRANCH_CODE`
  );
  res.json({ success: true, data: result.rows });
};

exports.addBranch = async (req, res) => {
  const { userId, code } = req.body;
  if (!userId || !code?.trim())
    return res.status(400).json({ success: false, message: 'User ID and branch code are required' });

  const dup = await db.execute(
    `SELECT USER_ID FROM BRANCH_ACCESS
     WHERE USER_ID=:userId AND UPPER(BRANCH_CODE)=UPPER(:code)`,
    { userId: Number(userId), code: code.trim() }
  );
  if (dup.rows.length)
    return res.status(409).json({ success: false, message: 'This branch code is already assigned to the user' });

  await db.execute(
    `INSERT INTO BRANCH_ACCESS (USER_ID, BRANCH_CODE) VALUES (:userId, :code)`,
    { userId: Number(userId), code: code.trim().toUpperCase() }
  );
  res.status(201).json({ success: true, message: 'Branch access added' });
};

exports.deleteBranch = async (req, res) => {
  const { userId, code } = req.params;
  await db.execute(
    `DELETE FROM BRANCH_ACCESS
     WHERE USER_ID=:userId AND UPPER(BRANCH_CODE)=UPPER(:code)`,
    { userId: Number(userId), code: decodeURIComponent(code) }
  );
  res.json({ success: true, message: 'Branch access removed' });
};

// ── Product Access ────────────────────────────────────────────────────────────

exports.getProducts = async (req, res) => {
  const result = await db.execute(
    `SELECT pa.USER_ID, u.NAME AS USER_NAME, pa.PRODUCT_CODE
     FROM PRODUCT_ACCESS pa
     JOIN USERS u ON pa.USER_ID = u.USER_ID
     ORDER BY u.NAME, pa.PRODUCT_CODE`
  );
  res.json({ success: true, data: result.rows });
};

exports.addProduct = async (req, res) => {
  const { userId, code } = req.body;
  if (!userId || !code?.trim())
    return res.status(400).json({ success: false, message: 'User ID and product code are required' });

  const dup = await db.execute(
    `SELECT USER_ID FROM PRODUCT_ACCESS
     WHERE USER_ID=:userId AND UPPER(PRODUCT_CODE)=UPPER(:code)`,
    { userId: Number(userId), code: code.trim() }
  );
  if (dup.rows.length)
    return res.status(409).json({ success: false, message: 'This product code is already assigned to the user' });

  await db.execute(
    `INSERT INTO PRODUCT_ACCESS (USER_ID, PRODUCT_CODE) VALUES (:userId, :code)`,
    { userId: Number(userId), code: code.trim().toUpperCase() }
  );
  res.status(201).json({ success: true, message: 'Product access added' });
};

exports.deleteProduct = async (req, res) => {
  const { userId, code } = req.params;
  await db.execute(
    `DELETE FROM PRODUCT_ACCESS
     WHERE USER_ID=:userId AND UPPER(PRODUCT_CODE)=UPPER(:code)`,
    { userId: Number(userId), code: decodeURIComponent(code) }
  );
  res.json({ success: true, message: 'Product access removed' });
};

// ── MFA management ────────────────────────────────────────────────────────────
// Per-user requirement toggle, reset, and the two "require for all" bulk
// actions (adminRoutes.js enforces ROLE==='ADMIN' on all of these already).

// PUT /admin/users/:id/mfa-required  { required: boolean }
exports.setMfaRequired = async (req, res) => {
  const id = Number(req.params.id);
  const { required } = req.body;
  const r = await db.execute(`UPDATE USERS SET MFA_REQUIRED=:required WHERE USER_ID=:id`, { required: required ? 1 : 0, id });
  if (!r.rowsAffected) return res.status(404).json({ success: false, message: 'User not found' });
  await mfaService.recordAudit(id, required ? 'MFA_REQUIRED_ENABLED' : 'MFA_REQUIRED_DISABLED', req.user.userId);
  res.json({ success: true, message: `MFA ${required ? 'required' : 'no longer required'} for this user` });
};

// POST /admin/users/:id/mfa-reset — clears all MFA data/backup codes and
// revokes refresh tokens (so a stolen device/session can't keep working),
// but MFA_REQUIRED is left as-is: the user just has to set MFA up again.
exports.resetUserMfa = async (req, res) => {
  const id = Number(req.params.id);
  const found = await db.execute(`SELECT USER_ID FROM USERS WHERE USER_ID=:id`, { id });
  if (!found.rows.length) return res.status(404).json({ success: false, message: 'User not found' });

  await db.execute(
    `UPDATE USERS SET MFA_ENABLED=0, MFA_SECRET=NULL, MFA_PENDING_SECRET=NULL,
            MFA_LAST_STEP=0, MFA_FAILED_ATTEMPTS=0, MFA_LOCKED_UNTIL=NULL
     WHERE USER_ID=:id`,
    { id }
  );
  await db.execute(`DELETE FROM USER_MFA_BACKUP_CODES WHERE USER_ID=:id`, { id });
  await tokenService.revokeAllUserRefreshTokens(id);
  await mfaService.recordAudit(id, 'MFA_RESET', req.user.userId);
  res.json({ success: true, message: 'MFA has been reset for this user' });
};

// Shared by requireMfaForAllAdmins/requireMfaForAllUsers: refuses to turn on a
// blanket requirement until at least 2 active admins already have MFA
// enabled themselves — otherwise a bug or mistake here could lock every admin
// out at once with nobody able to use an admin API to undo it.
async function assertMfaQuorum(res) {
  const count = await db.execute(`SELECT COUNT(*) AS N FROM USERS WHERE ROLE='ADMIN' AND IS_ACTIVE=1 AND MFA_ENABLED=1`);
  if (count.rows[0].N < 2) {
    res.status(409).json({ success: false, message: 'At least 2 active admins must already have MFA enabled before requiring it for everyone' });
    return false;
  }
  return true;
}

async function requireMfaForRoles(req, res, roles, auditAction) {
  if (!(await assertMfaQuorum(res))) return;
  const excludeIds = Array.isArray(req.body.excludeUserIds) ? req.body.excludeUserIds.map(Number).filter(Number.isFinite) : [];
  const roleBinds = {};
  const roleList = roles.map((r, i) => { roleBinds[`role${i}`] = r; return `:role${i}`; }).join(',');
  const excludeBinds = {};
  const excludeClause = excludeIds.length
    ? ` AND USER_ID NOT IN (${excludeIds.map((v, i) => { excludeBinds[`ex${i}`] = v; return `:ex${i}`; }).join(',')})`
    : '';

  const target = await db.execute(
    `SELECT USER_ID FROM USERS WHERE ROLE IN (${roleList})${excludeClause}`,
    { ...roleBinds, ...excludeBinds }
  );
  const targetIds = target.rows.map((row) => row.USER_ID);
  if (targetIds.length) {
    await db.execute(
      `UPDATE USERS SET MFA_REQUIRED=1 WHERE ROLE IN (${roleList})${excludeClause}`,
      { ...roleBinds, ...excludeBinds }
    );
    for (const uid of targetIds) await mfaService.recordAudit(uid, auditAction, req.user.userId);
  }
  res.json({ success: true, message: `MFA required for ${targetIds.length} user(s)` });
}

// POST /admin/mfa/require-all-admins  { excludeUserIds?: number[] }
exports.requireMfaForAllAdmins = (req, res) => requireMfaForRoles(req, res, ['ADMIN'], 'MFA_REQUIRED_ALL_ADMINS');

// POST /admin/mfa/require-all-users  { excludeUserIds?: number[] }
exports.requireMfaForAllUsers = (req, res) => requireMfaForRoles(req, res, ['ADMIN', 'CLIENT'], 'MFA_REQUIRED_ALL_USERS');
