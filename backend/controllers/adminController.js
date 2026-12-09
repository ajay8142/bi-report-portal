// ============================================================
// backend/controllers/adminController.js
// ============================================================
const crypto   = require('crypto');
const bcrypt   = require('bcryptjs');
const oracledb = require('oracledb');
const db       = require('../config/db');
const reportEngine = require('../config/reportEngine');
const { RETENTION_DAYS, WITHIN_RETENTION } = require('../services/logRetention');

// Forwards every call to whichever engine (bipSoapService / reportingToolService)
// is currently selected, so a runtime engine switch takes effect on the next
// request without needing this module to be re-required.
const bip = new Proxy({}, { get: (_, prop) => reportEngine.getService()[prop] });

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
    `SELECT USER_ID, NAME, USER_NAME, EMAIL, IS_ACTIVE, CREATED_AT, REPORT_SERVER, REPORT_LANGUAGE, DEBUG_ENABLED
     FROM USERS WHERE ROLE='CLIENT' AND REPORT_SERVER=:reportServer ORDER BY CREATED_AT DESC`,
    { reportServer: reportEngine.getServerForEngine() }
  );
  res.json({ success: true, data: result.rows });
};

exports.createClient = async (req, res) => {
  const { name, user_name, email, password, report_language } = req.body;
  if (!name || !user_name || !email || !password)
    return res.status(400).json({ success: false, message: 'name, user_name, email and password are required' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return res.status(400).json({ success: false, message: 'Invalid email format' });
  if (!/^(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*]).{8,}$/.test(password))
    return res.status(400).json({ success: false, message: 'Password: min 8 chars, 1 uppercase, 1 number, 1 special char' });

  const userName = user_name.trim().toUpperCase();
  const reportLanguage = (report_language || 'EN').toUpperCase();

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
  const result = await db.execute(
    `INSERT INTO USERS (NAME,USER_NAME,EMAIL,PASSWORD_HASH,ROLE,REPORT_SERVER,REPORT_LANGUAGE)
     VALUES (:name,:userName,:email,:hash,'CLIENT',:reportServer,:reportLanguage) RETURNING USER_ID INTO :userId`,
    { name: name.trim(), userName, email: email.toLowerCase().trim(), hash, reportLanguage,
      reportServer: reportEngine.getServerForEngine(), userId: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER } }
  );
  res.status(201).json({ success: true, message: 'Client created', data: { userId: result.outBinds.userId[0] } });
};

exports.updateClient = async (req, res) => {
  const { id } = req.params;
  const { name, user_name, is_active, report_language, debug_enabled } = req.body;
  const userName = user_name ? user_name.trim().toUpperCase() : null;
  const reportLanguage = report_language ? report_language.trim().toUpperCase() : null;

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
            UPDATED_AT=SYSTIMESTAMP
     WHERE USER_ID=:id AND ROLE='CLIENT'`,
    { name: name || null, userName, isActive: is_active ?? null, reportLanguage, debugEnabled: debug_enabled ?? null, id: Number(id) }
  );
  res.json({ success: true, message: 'Client updated' });
};

exports.deleteClient = async (req, res) => {
  await db.execute(`DELETE FROM USERS WHERE USER_ID=:id AND ROLE='CLIENT'`, { id: Number(req.params.id) });
  res.json({ success: true, message: 'Client deleted' });
};

// GET /admin/clients/:id/restrictions — what the row restriction lets this user see:
// every restriction dimension with the user's allowed values, resolved exactly as a
// report run does (restrictionValues, from the user's FLEXCUBE login = USER_NAME).
// A dimension not in the result is unrestricted (no value source, or the user is
// not configured for it).
exports.getClientRestrictions = async (req, res) => {
  const reportingToolService = require('../services/reportingToolService');
  const restrictionValues = require('../services/restrictionValues');
  const u = await db.execute(`SELECT USER_NAME FROM USERS WHERE USER_ID=:id`, { id: Number(req.params.id) });
  if (!u.rows.length) return res.status(404).json({ success: false, message: 'User not found' });
  const userName = u.rows[0].USER_NAME;
  const dims = await reportingToolService.getRestrictionConfig();
  let resolved;
  try {
    resolved = await restrictionValues.resolveRestrictions(userName);
  } catch (err) {
    return res.status(502).json({ success: false, message: `Could not look up this user's restrictions: ${err.message}` });
  }
  // Shown, in this order and under these names: Branch Code, Account Class,
  // Product Code. Currency and GL Code are left out (neither has a value source).
  const SHOWN = [['BRANCH', 'Branch Code'], ['ACCOUNT CLASS', 'Account Class'], ['PRODUCT CODE', 'Product Code']];
  const dimensions = SHOWN.map(([key, label]) => {
    const d = (dims || []).find((x) => (x.name || '').trim().toUpperCase() === key);
    if (!d) return null;
    const r = resolved[d.dimension_id];
    return { id: d.dimension_id, name: label, restricted: !!r, values: r ? [...r.values].sort() : [] };
  }).filter(Boolean);
  res.json({ success: true, data: { flexcubeUser: userName, dimensions } });
};

exports.getAssignments = async (req, res) => {
  const result = await db.execute(
    `SELECT ASSIGNMENT_ID, MODULE_NAME, MODULE_PATH, REPORT_NAME, REPORT_PATH, IS_ENABLED, PRINT_FLAG, GENERATE_FLAG, MASKING_FLAG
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
           ${isEnabled ? '' : ", PRINT_FLAG='N', GENERATE_FLAG='N'"}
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

// PUT /admin/assignments/flag — toggle PRINT_FLAG, GENERATE_FLAG or MASKING_FLAG (stored
// as 'Y'/'N'), upserting the assignment row (defaulted disabled) if it doesn't exist yet.
// Disabling an assignment (toggleAssignment / disableAllAssignments) clears Print and
// Generate but deliberately leaves MASKING_FLAG alone, so switching a report off and on
// again can never quietly turn masking off.
const FLAG_COLUMNS = { PRINT: 'PRINT_FLAG', GENERATE: 'GENERATE_FLAG', MASKING: 'MASKING_FLAG' };
exports.setAssignmentFlag = async (req, res) => {
  const { clientId, moduleName, modulePath, reportName, reportPath, flag, value } = req.body;
  if (!clientId || !reportPath || !FLAG_COLUMNS[flag])
    return res.status(400).json({ success: false, message: 'clientId, reportPath and a valid flag (PRINT|GENERATE|MASKING) are required' });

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
     SET IS_ENABLED=0, PRINT_FLAG='N', GENERATE_FLAG='N', ASSIGNED_AT=SYSTIMESTAMP
     WHERE USER_ID=:clientId`,
    { clientId: Number(req.params.clientId) }
  );
  res.json({ success: true, message: 'All reports disabled' });
};

// ── Data masking rules (admin Masking page; used by services/maskingEngine.js) ──
// One row per column name, each with its own mask type. Whether a user's run of a
// report is masked is the assignment's MASKING_FLAG (setAssignmentFlag above).

const maskingRuleOut = (r) => ({
  ruleId: r.RULE_ID,
  columnName: r.COLUMN_NAME,
  maskType: r.MASK_TYPE,
  showFirst: r.SHOW_FIRST,
  showLast: r.SHOW_LAST,
  maskChar: r.MASK_CHAR,
  isActive: r.IS_ACTIVE === 1,
  updatedAt: r.UPDATED_AT,
});

const maskingRuleBinds = (b) => ({
  columnName: b.columnName,
  maskType: b.maskType,
  showFirst: b.showFirst || 0,
  showLast: b.showLast || 0,
  maskChar: b.maskChar || 'X',
  isActive: b.isActive === false ? 0 : 1,
});

const duplicateColumn = (res, columnName) =>
  res.status(409).json({ success: false, message: `A masking rule for ${columnName} already exists` });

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
    if (/ORA-00001/.test(err.message)) return duplicateColumn(res, req.body.columnName);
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
    if (/ORA-00001/.test(err.message)) return duplicateColumn(res, req.body.columnName);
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

// GET /admin/masking-rules/columns?q= — column names in this schema's tables and views
// (its own, and those behind its synonyms) containing q, with how many tables have each:
// the Masking page's column picker. A read-only dictionary query of ~1-2s on a FLEXCUBE
// schema, so answers are kept for a while.
const COLUMN_SEARCH_TTL_MS = 10 * 60 * 1000;
const columnSearchCache = new Map(); // q -> { at, data }
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
exports.getMaskingColumns = async (req, res) => {
  const q = req.query.q || '';
  if (q.length < 3) return res.json({ success: true, data: [] });
  const hit = columnSearchCache.get(q);
  if (hit && Date.now() - hit.at < COLUMN_SEARCH_TTL_MS) return res.json({ success: true, data: hit.data });
  const r = await db.execute(
    `SELECT COLUMN_NAME, COUNT(*) AS TABLE_COUNT FROM (
       SELECT COLUMN_NAME, TABLE_NAME FROM USER_TAB_COLUMNS WHERE COLUMN_NAME LIKE :pattern ESCAPE '\\'
       UNION
       SELECT c.COLUMN_NAME, c.TABLE_NAME
       FROM USER_SYNONYMS s JOIN ALL_TAB_COLUMNS c ON c.OWNER = s.TABLE_OWNER AND c.TABLE_NAME = s.TABLE_NAME
       WHERE s.DB_LINK IS NULL AND c.COLUMN_NAME LIKE :pattern ESCAPE '\\'
     )
     GROUP BY COLUMN_NAME
     ORDER BY CASE WHEN COLUMN_NAME = :exact THEN 0 WHEN COLUMN_NAME LIKE :prefix ESCAPE '\\' THEN 1 ELSE 2 END,
              TABLE_COUNT DESC, COLUMN_NAME
     FETCH FIRST 25 ROWS ONLY`,
    { pattern: `%${likeEscape(q)}%`, prefix: `${likeEscape(q)}%`, exact: q }
  );
  const data = r.rows.map((x) => ({ columnName: x.COLUMN_NAME, tableCount: x.TABLE_COUNT }));
  if (columnSearchCache.size > 300) columnSearchCache.clear();
  columnSearchCache.set(q, { at: Date.now(), data });
  res.json({ success: true, data });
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
