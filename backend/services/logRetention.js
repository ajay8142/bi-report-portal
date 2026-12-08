// ============================================================
//  logRetention.js
//  Report logs (AUDIT_LOGS rows) and the debug traces stored on them
//  (AUDIT_LOGS.TRACE_REPORT) are kept for a rolling week, then deleted.
//
//  Two layers, so neither depends on the other:
//    - every read path filters on RETENTION_DAYS (see WITHIN_RETENTION), so an
//      expired entry is never shown or opened, even before it is purged;
//    - startRetention() deletes expired rows at startup and then hourly, which
//      is what actually frees the space (traces are BLOBs).
//
//  AUDIT_LOG_RETENTION_DAYS overrides the default of 7.
// ============================================================

const db = require('../config/db');

const DEFAULT_DAYS = 7;
const PURGE_EVERY_MS = 60 * 60 * 1000; // hourly

const configured = Number.parseInt(process.env.AUDIT_LOG_RETENTION_DAYS, 10);
const RETENTION_DAYS = Number.isInteger(configured) && configured > 0 ? configured : DEFAULT_DAYS;

// SQL predicate for "this log entry is still inside the retention window".
// Bind :retentionDays with RETENTION_DAYS. Works whether CREATED_AT is a DATE or a TIMESTAMP.
const WITHIN_RETENTION = `CREATED_AT >= SYSTIMESTAMP - NUMTODSINTERVAL(:retentionDays, 'DAY')`;

// Deletes every log entry (and the trace stored on it) older than the window.
// Never throws: a failed purge must not take the server down, and the read
// filters above keep expired entries hidden until the next attempt.
async function purgeExpiredLogs() {
  try {
    const result = await db.execute(
      `DELETE FROM AUDIT_LOGS WHERE CREATED_AT < SYSTIMESTAMP - NUMTODSINTERVAL(:retentionDays, 'DAY')`,
      { retentionDays: RETENTION_DAYS }
    );
    if (result.rowsAffected) {
      console.log(`🧹 Report log retention: deleted ${result.rowsAffected} log entr${result.rowsAffected === 1 ? 'y' : 'ies'} older than ${RETENTION_DAYS} days`);
    }
    return result.rowsAffected || 0;
  } catch (err) {
    console.error('🚨 Report log retention purge failed:', err.message);
    return 0;
  }
}

let timer = null;

// Purges now, then every hour. The timer is unref'd so it never keeps the
// process alive on shutdown.
function startRetention() {
  if (timer) return;
  console.log(`🧹 Report logs and traces are kept for ${RETENTION_DAYS} days`);
  purgeExpiredLogs();
  timer = setInterval(purgeExpiredLogs, PURGE_EVERY_MS);
  timer.unref();
}

function stopRetention() {
  if (timer) { clearInterval(timer); timer = null; }
}

module.exports = { RETENTION_DAYS, WITHIN_RETENTION, purgeExpiredLogs, startRetention, stopRetention };
