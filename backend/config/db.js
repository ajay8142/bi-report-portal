// backend/config/db.js
const oracledb = require('oracledb');
const trace = require('../services/traceService');

// Uncomment for thick mode (required if not using thin mode):
// oracledb.initOracleClient({ libDir: 'C:/oracle/instantclient_21_x' }); // Windows
// oracledb.initOracleClient({ libDir: '/opt/oracle/instantclient_21_x' }); // Linux

// Without this, a LOB column (e.g. REPORT_PARAM.LOGO, a CLOB holding the
// bank logo as base64 text) comes back as an unresolved Lob stream object,
// not a plain string/buffer — and that object holds an internal reference
// back to its own connection, which is circular and throws
// "Converting circular structure to JSON" the moment anything (axios
// serializing a request body, JSON.stringify, etc.) tries to serialize a
// row containing one. Confirmed live via services/restrictionEngine.js's
// local query execution. Auto-resolving both here, globally, means every
// query through this pool's connections gets plain, JSON-safe values.
oracledb.fetchAsString = [oracledb.CLOB];
oracledb.fetchAsBuffer = [oracledb.BLOB];

let pool;

async function initialize() {
  pool = await oracledb.createPool({
    user:          process.env.DB_USER,
    password:      process.env.DB_PASSWORD,
    connectString: process.env.DB_CONNECT_STRING,
    poolMin:       2,
    poolMax:       10,
    poolIncrement: 1,
  });
  console.log('✅ Oracle DB connection pool created');
  await ensureSchema();
}

// Columns the debug-trace feature needs. Added on startup if they are not there
// yet, so a fresh database needs no manual script. Safe to run on every boot:
// each column is only added when it is missing.
//   USERS.DEBUG_ENABLED       1 = every report this user runs is traced (set by an admin)
//   AUDIT_LOGS.TRACE_REPORT   the finished trace (UTF-8 JSON) of that run
//   REPORT_ASSIGNMENTS.MASKING_FLAG  'Y' = sensitive columns are masked in this
//                                    user's runs of this report (see maskingEngine)
const REQUIRED_COLUMNS = [
  { table: 'USERS',      column: 'DEBUG_ENABLED', ddl: 'ALTER TABLE USERS ADD (DEBUG_ENABLED NUMBER(1) DEFAULT 0 NOT NULL)' },
  { table: 'AUDIT_LOGS', column: 'TRACE_REPORT',  ddl: 'ALTER TABLE AUDIT_LOGS ADD (TRACE_REPORT BLOB)' },
  { table: 'REPORT_ASSIGNMENTS', column: 'MASKING_FLAG', ddl: "ALTER TABLE REPORT_ASSIGNMENTS ADD (MASKING_FLAG CHAR(1) DEFAULT 'N' NOT NULL)" },
  // The FLEXCUBE branch a client is currently working in — NULL until they
  // switch away from their SMTB_USER.HOME_BRANCH for the first time; see
  // clientController.js's branch endpoints.
  { table: 'USERS', column: 'CURRENT_BRANCH', ddl: 'ALTER TABLE USERS ADD (CURRENT_BRANCH VARCHAR2(20))' },
  // Which system this user's row-level restriction values are sourced from —
  // set per user at creation (see adminController.createClient) and shown on
  // their profile. Doesn't change which engine renders the report
  // (USERS.REPORT_SERVER already does that) — only where restriction
  // lookups go.
  {
    table: 'USERS', column: 'RESTRICTION_FROM',
    ddl: `ALTER TABLE USERS ADD (RESTRICTION_FROM VARCHAR2(30) DEFAULT 'Oracle Core Banking' NOT NULL
            CHECK (RESTRICTION_FROM IN ('Oracle Core Banking', 'Profinch Report Hub')))`,
  },
];

// Tables created on startup when missing (same idea as REQUIRED_COLUMNS).
//   MASKING_RULES  the shared list of masked columns, one row per column name,
//                  each with its own mask type (maintained on the admin Masking page)
const REQUIRED_TABLES = [
  {
    table: 'MASKING_RULES',
    ddl: `CREATE TABLE MASKING_RULES (
  RULE_ID     VARCHAR2(32)  PRIMARY KEY,
  COLUMN_NAME VARCHAR2(128) NOT NULL UNIQUE,
  MASK_TYPE   VARCHAR2(20)  NOT NULL,
  SHOW_FIRST  NUMBER(3)     DEFAULT 0 NOT NULL,
  SHOW_LAST   NUMBER(3)     DEFAULT 0 NOT NULL,
  MASK_CHAR   VARCHAR2(1)   DEFAULT 'X' NOT NULL,
  IS_ACTIVE   NUMBER(1)     DEFAULT 1 NOT NULL,
  CREATED_AT  TIMESTAMP     DEFAULT SYSTIMESTAMP,
  UPDATED_AT  TIMESTAMP     DEFAULT SYSTIMESTAMP
)`,
  },
];

async function ensureSchema() {
  for (const { table, column, ddl } of REQUIRED_COLUMNS) {
    const found = await execute(
      `SELECT COUNT(*) AS N FROM USER_TAB_COLUMNS WHERE TABLE_NAME = :tableName AND COLUMN_NAME = :columnName`,
      { tableName: table, columnName: column }
    );
    if (found.rows[0].N > 0) continue;
    try {
      await execute(ddl);
      console.log(`🛠  Added ${table}.${column}`);
    } catch (err) {
      throw new Error(`${table}.${column} is missing and could not be added automatically (${err.message}). Run once as the schema owner: ${ddl}`);
    }
  }
  for (const { table, ddl } of REQUIRED_TABLES) {
    const found = await execute(`SELECT COUNT(*) AS N FROM USER_TABLES WHERE TABLE_NAME = :tableName`, { tableName: table });
    if (found.rows[0].N > 0) continue;
    try {
      await execute(ddl);
      console.log(`🛠  Created table ${table}`);
    } catch (err) {
      throw new Error(`Table ${table} is missing and could not be created automatically (${err.message}). Run once as the schema owner: ${ddl}`);
    }
  }
}

async function close() {
  await pool.close(10);
}

// One-line label for the trace timeline: the statement with whitespace collapsed.
function sqlLabel(sql) {
  const flat = String(sql).replace(/\s+/g, ' ').trim();
  return flat.length > 110 ? `${flat.slice(0, 110)}…` : flat;
}

async function execute(sql, binds = [], opts = {}) {
  const options = { outFormat: oracledb.OUT_FORMAT_OBJECT, autoCommit: true, ...opts };
  // When the request is being debug-traced, record the query. Row *contents* are
  // deliberately not kept — only how many rows and which columns came back.
  const traced = trace.begin('db', sqlLabel(sql), () => ({ sql, binds }));
  const connection = await pool.getConnection();
  try {
    const result = await connection.execute(sql, binds, options);
    traced.end(() => ({
      rowCount: Array.isArray(result?.rows) ? result.rows.length : undefined,
      rowsAffected: result?.rowsAffected,
      columns: result?.metaData?.map((c) => c.name),
    }));
    return result;
  } catch (err) {
    traced.fail(err);
    throw err;
  } finally {
    await connection.close();
  }
}

// The output columns a query WOULD return — exact names (the row keys
// execute() gives back), order and types — without running it: Oracle only
// parses the statement (node-oracledb getStatementInfo, Thin mode included).
// Bind placeholders need no values. Used by maskingEngine.
async function describe(sql) {
  const traced = trace.begin('db', `Describe (parse only): ${sqlLabel(sql)}`, () => ({ sql }));
  const connection = await pool.getConnection();
  try {
    const info = await connection.getStatementInfo(sql);
    const columns = (info.metaData || []).map((c) => ({ name: c.name, dbTypeName: c.dbTypeName }));
    traced.end(() => ({ columns: columns.map((c) => `${c.name} ${c.dbTypeName || ''}`.trim()) }));
    return columns;
  } catch (err) {
    traced.fail(err);
    throw err;
  } finally {
    await connection.close();
  }
}

module.exports = { initialize, close, execute, describe };
