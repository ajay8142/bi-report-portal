// ============================================================
//  reportingToolService.js
//  Drop-in replacement for bipSoapService.js — same exported function
//  signatures (getModules, getReportsByModule, getFolderContents,
//  resolveReportObjectPath, getReportParameters, runReport,
//  getReportDefinition, FORMAT_MIME, FORMAT_EXT, SUPPORTED_FORMATS), but
//  backed by the ReportingTool project's /api/bip-compat/* REST API instead
//  of real BI Publisher SOAP. Selected at runtime via the admin top-bar
//  "BIP Free" option — see config/reportEngine.js — no other file needs to
//  change.
//
//  Uses ONE shared service-account login (REPORTING_TOOL_USERNAME/PASSWORD),
//  exactly mirroring how bipSoapService.js already uses one shared
//  BIP_USERNAME/BIP_PASSWORD for every request — ReportingTool's own
//  Restriction Mode (set to "External") is what makes per-user restriction
//  enforcement unnecessary on this side; this app already does its own
//  FCUBS-based filtering (applyCoreBankingFilter in clientController.js)
//  before ever getting here.
// ============================================================

const axios = require('axios');
const fs = require('fs');
const path = require('path');

const BASE_URL   = process.env.REPORTING_TOOL_BASE_URL || 'http://10.20.5.18';
const RT_USER     = process.env.REPORTING_TOOL_USERNAME;
const RT_PASSWORD = process.env.REPORTING_TOOL_PASSWORD;

let cachedToken = null;

async function login() {
  const res = await axios.post(`${BASE_URL}/api/bip-compat/auth/login`, {
    email: RT_USER,
    password: RT_PASSWORD,
  });
  cachedToken = res.data.token;
  return cachedToken;
}

// flexcubeUserId: the REAL end-user's FCUBS login (USERS.USER_NAME on this
// app's own side), forwarded on top of the one shared service-account
// Authorization token so ReportingTool can resolve THAT person's FLEXCUBE
// restrictions instead of this shared account's own — see
// ReportingTool's auth.py:get_bip_compat_restrictions. Omitted entirely
// when not supplied (e.g. a caller that genuinely has no end-user context),
// in which case ReportingTool falls back to the shared account's own
// restrictions exactly as before this change.
async function authedRequest(config, allowRetry = true, flexcubeUserId = null) {
  if (!cachedToken) await login();
  try {
    return await axios({
      ...config,
      baseURL: BASE_URL,
      headers: {
        ...(config.headers || {}),
        Authorization: `Bearer ${cachedToken}`,
        ...(flexcubeUserId ? { 'X-Flexcube-User-Id': flexcubeUserId } : {}),
      },
    });
  } catch (err) {
    if (err.response && err.response.status === 401 && allowRetry) {
      await login();
      return authedRequest(config, false, flexcubeUserId);
    }
    throw err;
  }
}

// ============================================================
//  1.  getFolderContents / getModules / getReportsByModule
// ============================================================

async function getFolderContents(folderAbsolutePath, flexcubeUserId = null) {
  const path = folderAbsolutePath && folderAbsolutePath !== '/' ? folderAbsolutePath : null;
  const res = path
    ? await authedRequest({ method: 'get', url: '/api/bip-compat/client/modules/reports', params: { path } }, true, flexcubeUserId)
    : await authedRequest({ method: 'get', url: '/api/bip-compat/client/modules' }, true, flexcubeUserId);
  return res.data.data; // already [{displayName, absolutePath, type, description}]
}

// rootPath is ignored: it's the BIP-specific "/Generic Reports" default that
// callers always pass, which has no meaning for ReportingTool's catalog.
// ReportingTool's own top-level listing is one level higher than the actual
// modules: root -> "Shared" (absolutePath "/Shared") -> Modules (e.g. CASA)
// -> Report Folder -> report object. So this fetches the root, finds the
// "Shared" node, and returns ITS children as the modules — not the root's
// own children (which would just be the single "Shared" entry itself).
async function getModules(_rootPath, flexcubeUserId = null) {
  const rootItems = await getFolderContents(null, flexcubeUserId);
  const sharedFolder = rootItems.find(
    (item) => item.type === 'folder' && /^shared/i.test(item.displayName || '')
  );
  const items = sharedFolder ? await getFolderContents(sharedFolder.absolutePath, flexcubeUserId) : rootItems;
  return items.filter((item) => item.type === 'folder');
}

// Real BI Publisher's catalog is flat under a module (Module -> Report, no
// subfolder browsing in between) — bi-report-portal's own frontend assumes
// exactly that shape and has no UI for drilling into a subfolder it's shown
// as if it were a report. ReportingTool's catalog can nest folders
// arbitrarily deep (e.g. "My Folder" -> "OBTR" -> reports), so this
// recursively walks every subfolder under moduleAbsolutePath and flattens
// all reports found anywhere in that subtree into one list, matching the
// flat shape the reference project's UI expects — no changes needed on
// bi-report-portal's side for this.
async function getReportsByModule(moduleAbsolutePath, flexcubeUserId = null) {
  const items = await getFolderContents(moduleAbsolutePath, flexcubeUserId);
  const reports = items.filter((i) => i.type === 'report');
  const subfolders = items.filter((i) => i.type === 'folder');
  for (const folder of subfolders) {
    const nested = await getReportsByModule(folder.absolutePath, flexcubeUserId);
    reports.push(...nested);
  }
  return reports;
}

// ReportingTool's catalog paths (REPORT_PATH in REPORT_ASSIGNMENTS) are
// already the exact object to run — unlike real BIP there's no separate
// .xdo file living underneath a same-named folder to resolve.
async function resolveReportObjectPath(reportFolderPath, _flexcubeUserId = null) {
  return reportFolderPath;
}

// ============================================================
//  2.  getReportParameters
// ============================================================

async function getReportParameters(reportAbsolutePath, currentParams = [], flexcubeUserId = null) {
  const res = currentParams.length
    ? await authedRequest({
        method: 'post',
        url: '/api/bip-compat/client/reports/parameters',
        data: { path: reportAbsolutePath, currentParams },
      }, true, flexcubeUserId)
    : await authedRequest({
        method: 'get',
        url: '/api/bip-compat/client/reports/parameters',
        params: { path: reportAbsolutePath },
      }, true, flexcubeUserId);
  return res.data.data;
}

// ============================================================
//  3.  runReport
// ============================================================

const FORMAT_MIME = {
  pdf:  'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls:  'application/vnd.ms-excel',
  html: 'text/html',
  csv:  'text/csv',
  rtf:  'application/rtf',
  xml:  'application/xml',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const FORMAT_EXT = {
  pdf: '.pdf', xlsx: '.xlsx', xls: '.xls', html: '.html',
  csv: '.csv', rtf: '.rtf', xml: '.xml', pptx: '.pptx',
};

async function runReport({
  reportAbsolutePath,
  format     = 'pdf',
  params     = [],
  templateId = '',
  locale     = 'en-US',
  timezone   = 'GMT',
  action,
  flexcubeUserId = null,
  reportRawData = null, // unused here — this engine already restricts via ReportingTool's own Restriction Mode ("External"); kept only for call-shape parity with bipSoapService.js (see its own comment on this param)
}) {
  const normalizedFormat = format.toLowerCase();
  const res = await authedRequest({
    method: 'post',
    url: '/api/bip-compat/client/reports/run',
    data: { reportPath: reportAbsolutePath, format: normalizedFormat, params, templateId, locale, timezone, action },
    responseType: 'arraybuffer',
  }, true, flexcubeUserId);
  const buffer      = Buffer.from(res.data);
  const contentType = res.headers['content-type'] || FORMAT_MIME[normalizedFormat] || 'application/octet-stream';
  return { buffer, contentType, fileId: '', locale, ext: FORMAT_EXT[normalizedFormat] || '' };
}

// ============================================================
//  3b. getRestrictedDatasets — the real-BI-Publisher restriction
//      integration (see bipDataModelService.js + clientController.js's
//      allow-list). Not part of bipSoapService.js's interface — real BI
//      Publisher has no equivalent of this call; it's only ever reached for
//      reports on the curated allow-list, which only ever run through
//      bipSoapService.js's own runReport (now passed reportRawData), never
//      through this module's own runReport above.
//
//      datasets: [{name, sql}, ...] (from bipDataModelService.extractDatasets)
//      params: {name: value} flattened from the report-run request's own
//      submitted parameters (e.g. {PM_BRANCH_CODE: '001'}) — bound into
//      each dataset's SQL alongside whatever restriction filter gets
//      appended, exactly as a native, unrestricted run would bind them.
//      Returns {datasetName: rows[], ...}, same keys as `datasets`.
// ============================================================

async function getRestrictedDatasets(datasets, params, flexcubeUserId) {
  const res = await authedRequest({
    method: 'post',
    url: '/api/bip-compat/client/reports/restricted-rows',
    data: { datasets, params },
  }, true, flexcubeUserId);
  return res.data.data;
}

// ============================================================
//  3c. getRawDefinition / renderReport — lets clientController.js restrict a
//  native ReportingTool report ITSELF (restrictionEngine.js, same local
//  engine the "bip" path uses) instead of trusting ReportingTool's own
//  execute+restrict+render done in one step via runReport() above. Mirrors
//  the real-BIP reportRawData pattern: fetch the raw (unrestricted) query
//  text, execute+restrict each query locally, then ask ReportingTool only
//  to RENDER the already-restricted rows against this report's own layout.
// ============================================================

async function getRawDefinition(reportAbsolutePath, flexcubeUserId = null) {
  const res = await authedRequest({
    method: 'get',
    url: '/api/bip-compat/client/reports/raw-definition',
    params: { path: reportAbsolutePath },
  }, true, flexcubeUserId);
  return res.data.data; // {queries: [{id, sql, sourceType}]}
}

async function renderReport({ reportAbsolutePath, format = 'pdf', params = {}, templateId = '', datasets, flexcubeUserId = null }) {
  const normalizedFormat = format.toLowerCase();
  const res = await authedRequest({
    method: 'post',
    url: '/api/bip-compat/client/reports/render',
    data: { reportPath: reportAbsolutePath, format: normalizedFormat, params, templateId, datasets },
    responseType: 'arraybuffer',
  }, true, flexcubeUserId);
  const buffer      = Buffer.from(res.data);
  const contentType = res.headers['content-type'] || FORMAT_MIME[normalizedFormat] || 'application/octet-stream';
  return { buffer, contentType, fileId: '', locale: 'en-US', ext: FORMAT_EXT[normalizedFormat] || '' };
}

// ============================================================
//  3b-2. getRestrictionConfig — dimension config only (column_names,
//  master_tables, value_source_config, INCLUDING is_system=1 dimensions
//  like branch/account class/GL/product, which /admin/dimensions
//  deliberately hides from the Admin Panel). Lets services/restrictionEngine.js
//  resolve values and inject SQL filters locally, instead of sending a real
//  report's SQL to ReportingTool on every single run.
//
//  Primary source is the bundled seed file (config/restrictionDimensions.seed.json
//  — a point-in-time export of ReportingTool's own restriction_dimensions
//  table, read-only, never written back to) so this project carries its own
//  copy of the restriction dictionary and can resolve/apply restrictions
//  correctly even when ReportingTool isn't reachable at all (e.g. a
//  standalone package handed to someone else to test). Falls back to
//  ReportingTool's live /client/restriction-config endpoint only if that
//  file is missing, with a short TTL cache, for normal day-to-day dev where
//  ReportingTool is the live source of truth and the dictionary might
//  genuinely change.
// ============================================================

const SEED_FILE_PATH = path.join(__dirname, '..', 'config', 'restrictionDimensions.seed.json');
const RESTRICTION_CONFIG_TTL_MS = 5 * 60 * 1000; // 5 minutes
let restrictionConfigCache = null; // { data, cachedAt } | { promise }
let seedFileData = null; // loaded once, lazily

async function getRestrictionConfig() {
  if (seedFileData === null) {
    try {
      seedFileData = JSON.parse(fs.readFileSync(SEED_FILE_PATH, 'utf8'));
      console.log(`Restriction dictionary loaded from bundled seed file (${seedFileData.length} dimensions) — not calling ReportingTool for this.`);
    } catch (err) {
      seedFileData = false; // tried once, no usable file — don't keep re-reading disk
    }
  }
  if (seedFileData) return seedFileData;

  if (restrictionConfigCache?.promise) return restrictionConfigCache.promise;
  if (restrictionConfigCache?.data && Date.now() - restrictionConfigCache.cachedAt < RESTRICTION_CONFIG_TTL_MS) {
    return restrictionConfigCache.data;
  }
  const promise = (async () => {
    const res = await authedRequest({ method: 'get', url: '/api/bip-compat/client/restriction-config' });
    return res.data.data;
  })();
  restrictionConfigCache = { promise };
  try {
    const data = await promise;
    restrictionConfigCache = { data, cachedAt: Date.now() };
    return data;
  } catch (err) {
    restrictionConfigCache = null; // don't cache a failure — next call retries
    throw err;
  }
}

// ============================================================
//  4.  getReportDefinition — not called by clientController.js today;
//      kept only for interface parity with bipSoapService.js.
// ============================================================

async function getReportDefinition(_reportAbsolutePath, _flexcubeUserId = null) {
  throw new Error('getReportDefinition is not implemented against ReportingTool');
}

module.exports = {
  getModules, getReportsByModule, getFolderContents, resolveReportObjectPath,
  getReportParameters, runReport, getReportDefinition, getRestrictedDatasets,
  getRestrictionConfig, getRawDefinition, renderReport,
  FORMAT_MIME, FORMAT_EXT, SUPPORTED_FORMATS: Object.keys(FORMAT_MIME),
};
