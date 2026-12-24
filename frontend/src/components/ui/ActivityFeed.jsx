import { ActionChip, FormatChip } from './StatusChip';
import EmptyState from './EmptyState';

// Intl.RelativeTimeFormat reads the browser's own locale (same reasoning as
// the dashboard greeting/date: whatever the viewer's device is set to), so
// "2 minutes ago" / "il y a 2 minutes" / etc. comes for free with no
// per-language strings to maintain here.
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

function relativeTime(dateStr) {
  const diffMs = new Date(dateStr).getTime() - Date.now();
  const diffMin = Math.round(diffMs / 60000);
  if (Math.abs(diffMin) < 60) return rtf.format(diffMin, 'minute');
  const diffHr = Math.round(diffMin / 60);
  if (Math.abs(diffHr) < 24) return rtf.format(diffHr, 'hour');
  return rtf.format(Math.round(diffHr / 24), 'day');
}

// Cross-client report-run feed (see GET /admin/dashboard/activity) — items
// are the same shape AUDIT_LOGS/getClientHistory already return, plus
// CLIENT_NAME from the join, so ActionChip/FormatChip can be reused as-is
// from the Report Logs page instead of re-styling this list from scratch.
export default function ActivityFeed({ items, emptyHint }) {
  if (!items.length) return <EmptyState icon="history" title={emptyHint} bare />;

  return (
    <ul style={s.list}>
      {items.map(item => (
        <li key={item.LOG_ID} style={s.row}>
          <div style={s.main}>
            <span style={s.reportName}>{item.REPORT_NAME}</span>
            <span style={s.client}>{item.CLIENT_NAME}</span>
          </div>
          <div style={s.chips}>
            <ActionChip action={item.ACTION} />
            <FormatChip format={item.FORMAT} />
          </div>
          <span style={s.time}>{relativeTime(item.CREATED_AT)}</span>
        </li>
      ))}
    </ul>
  );
}

const s = {
  list:       { listStyle:'none', margin:0, padding:0 },
  row:        { display:'flex', alignItems:'center', gap:'12px', padding:'10px 0', borderBottom:'1px solid var(--border-soft)' },
  main:       { flex:1, minWidth:0, display:'flex', flexDirection:'column' },
  reportName: { fontSize:'13px', fontWeight:600, color:'var(--heading)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' },
  client:     { fontSize:'12px', color:'var(--text-3)' },
  chips:      { display:'flex', gap:'6px', flexShrink:0 },
  time:       { fontSize:'12px', color:'var(--text-3)', flexShrink:0, minWidth:'70px', textAlign:'right' },
};
