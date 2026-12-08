// Helpers for the report "debug trace" feature, used by Report Logs (which lists
// the runs that have a trace) and the trace viewer page.
//
// A trace is recorded when an admin has switched Debug on for a user, and is
// stored with that run's audit-log entry. It is therefore addressed by the log
// entry's id (LOG_ID), and only admins can read it.

// Offers a Blob to the user as a file download.
export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// "attachment; filename=\"trace_x.pdf\"" -> trace_x.pdf
export function filenameFromDisposition(header, fallback) {
  const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header || '');
  if (!m) return fallback;
  try { return decodeURIComponent(m[1]); } catch { return m[1]; }
}

export function fallbackTraceName(reportName, ext) {
  const safe = String(reportName || 'report').replace(/[^\w.-]+/g, '_').slice(0, 60);
  return `trace_${safe}.${ext}`;
}

// Downloads a log entry's trace as a PDF through the authenticated API client.
export async function downloadTracePdf(api, logId, reportName) {
  const res = await api.get(`/admin/traces/${encodeURIComponent(logId)}/pdf`, { responseType: 'blob' });
  saveBlob(res.data, filenameFromDisposition(res.headers['content-disposition'], fallbackTraceName(reportName, 'pdf')));
}

// Opens the trace viewer in a new tab. Call it straight from a click handler so
// pop-up blockers allow it.
export function openTraceViewer(logId) {
  window.open(`/admin/trace/${encodeURIComponent(logId)}`, '_blank', 'noopener');
}
