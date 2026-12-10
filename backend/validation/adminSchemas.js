// backend/validation/adminSchemas.js
const Joi = require('joi');
const { idParam, email, passwordComplexity } = require('./common');

// Must match the ENGINES keys in config/reportEngine.js.
const ENGINE_NAMES = ['bip', 'reportingtool'];

// Must match the codes in frontend/src/constants/languages.js.
const REPORT_LANGUAGES = ['EN', 'FR', 'AR', 'RU', 'VI', 'AM', 'TH', 'KM'];
const reportLanguage = Joi.string().trim().uppercase().valid(...REPORT_LANGUAGES);

// Data masking (maskingEngine.js / admin Masking page). Must match
// maskingEngine.MASK_TYPES and the MASKING_RULES table (config/db.js).
const MASK_TYPES = ['SHOW_LAST', 'SHOW_FIRST', 'SHOW_FIRST_LAST', 'MASK_ALL'];
const visibleChars = Joi.number().integer().min(1).max(50);
const maskingRuleBody = Joi.object({
  columnName: Joi.string().trim().uppercase().max(128).pattern(/^[A-Z][A-Z0-9_$#]*$/).required()
    .messages({ 'string.pattern.base': 'Column name: a plain column name (letters, digits, _ $ #), e.g. CUST_NO' }),
  maskType: Joi.string().trim().uppercase().valid(...MASK_TYPES).required(),
  showFirst: Joi.when('maskType', { is: Joi.valid('SHOW_FIRST', 'SHOW_FIRST_LAST'), then: visibleChars.required(), otherwise: Joi.any().strip() }),
  showLast: Joi.when('maskType', { is: Joi.valid('SHOW_LAST', 'SHOW_FIRST_LAST'), then: visibleChars.required(), otherwise: Joi.any().strip() }),
  // one printable ASCII character that is not a quote (fits MASK_CHAR VARCHAR2(1) in any character set)
  maskChar: Joi.string().pattern(/^[!#-&(-~]$/).default('X')
    .messages({ 'string.pattern.base': 'Mask character: one character such as X, * or #' }),
  isActive: Joi.boolean().default(true),
});
const maskingRuleId = Joi.string().pattern(/^[0-9a-fA-F]{32}$/).required();

const assignmentFields = {
  clientId: Joi.number().integer().positive().required(),
  // Empty strings are the normal case here (see toggleAssignment/setAssignmentFlag
  // in adminController.js) — these are display metadata, not identifiers.
  moduleName: Joi.string().trim().allow('').default(''),
  modulePath: Joi.string().trim().allow('').default(''),
  reportName: Joi.string().trim().allow('').default(''),
  reportPath: Joi.string().trim().min(1).required(),
};

module.exports = {
  setReportEngine: {
    body: Joi.object({
      engine: Joi.string().valid(...ENGINE_NAMES).required(),
    }),
  },

  getModules: {
    query: Joi.object({
      path: Joi.string().trim().min(1).optional(),
    }),
  },

  getReports: {
    query: Joi.object({
      // Guards the same "path=undefined" frontend-bug symptom the original
      // handler checked for explicitly.
      path: Joi.string().trim().min(1).invalid('undefined').required(),
    }),
  },

  createClient: {
    body: Joi.object({
      name: Joi.string().trim().min(1).required(),
      user_name: Joi.string().trim().min(1).required(),
      email,
      password: passwordComplexity,
      report_language: reportLanguage.default('EN'),
    }),
  },

  updateClient: {
    params: Joi.object({ id: idParam }),
    body: Joi.object({
      name: Joi.string().trim().min(1),
      user_name: Joi.string().trim().min(1),
      is_active: Joi.number().valid(0, 1), // frontend sends 0/1, not true/false — see Clients.jsx
      report_language: reportLanguage,
      debug_enabled: Joi.number().valid(0, 1), // 1 = trace every report this user runs
    }).min(1), // at least one field to update
  },

  // :id (a client's own USER_ID) — used by updateClient/deleteClient.
  idParams: {
    params: Joi.object({ id: idParam }),
  },

  // :clientId — used by getAssignments/getClientHistory/disableAllAssignments.
  clientIdParams: {
    params: Joi.object({ clientId: idParam }),
  },

  // :logId — an AUDIT_LOGS.LOG_ID, used by getTrace/downloadTracePdf.
  logIdParams: {
    params: Joi.object({ logId: idParam }),
  },

  toggleAssignment: {
    body: Joi.object({
      ...assignmentFields,
      isEnabled: Joi.boolean().default(false),
    }),
  },

  setAssignmentFlag: {
    body: Joi.object({
      ...assignmentFields,
      flag: Joi.string().valid('PRINT', 'GENERATE', 'MASKING').required(),
      value: Joi.boolean().required(),
    }),
  },

  createMaskingRule: {
    body: maskingRuleBody,
  },

  updateMaskingRule: {
    params: Joi.object({ id: maskingRuleId }),
    body: maskingRuleBody,
  },

  maskingRuleIdParams: {
    params: Joi.object({ id: maskingRuleId }),
  },

  // ?q= -- part of a column name, for the Masking page's column picker.
  maskingColumns: {
    query: Joi.object({
      q: Joi.string().trim().uppercase().max(60).pattern(/^[A-Z0-9_$#]*$/).allow('').default(''),
    }),
  },

  accessMutation: {
    body: Joi.object({
      userId: Joi.number().integer().positive().required(),
      code: Joi.string().trim().min(1).required(),
    }),
  },

  accessDeletion: {
    params: Joi.object({
      userId: idParam,
      // Still URL-encoded here (decodeURIComponent happens in the controller) —
      // just needs to be a non-empty string at this layer.
      code: Joi.string().min(1).required(),
    }),
  },
};
