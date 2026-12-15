import { useState, useEffect } from 'react';
import api from '../../api/axiosInstance';
import toast from 'react-hot-toast';
import { useLanguage } from '../../context/LanguageContext';
import EmptyState from '../../components/ui/EmptyState';
import { TableSkeleton } from '../../components/ui/Skeleton';
import { ActionChip, FormatChip } from '../../components/ui/StatusChip';

function formatDateTime(raw) {
  if (!raw) return '—';
  const d = new Date(raw);
  if (isNaN(d)) return raw;
  // CREATED_AT comes from an Oracle TIMESTAMP (no time zone) holding the correct
  // wall-clock time already. oracledb maps it to a JS Date using its literal
  // components as UTC, so reading it back out with timeZone: 'UTC' returns those
  // same literal numbers — anything else (e.g. the browser's local zone) would
  // re-apply a +5:30 shift on top of an already-correct value.
  return d.toLocaleString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
    timeZone: 'UTC',
  });
}

export default function ReportHistory() {
  const { t } = useLanguage();
  const [rows,    setRows]    = useState([]);
  const [loading, setLoading] = useState(true);
  const [search,  setSearch]  = useState('');

  useEffect(() => {
    api.get('/client/history')
      .then(r => setRows(r.data.data || []))
      .catch(() => toast.error(t('toast_load_report_history_failed')))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount
  }, []);

  const HEADERS = [t('col_sno'), t('col_report_name'), t('col_format'), t('col_action'), t('col_date_time')];

  const filtered = rows.filter(row => {
    const q    = search.toLowerCase();
    const name = (row.REPORT_NAME || '').toLowerCase();
    const fmt  = (row.FORMAT || '').toLowerCase();
    return name.includes(q) || fmt.includes(q);
  });

  return (
    <div style={s.page}>
      <h2 style={s.heading}>{t('heading_report_history')}</h2>
      <p style={s.sub}>{t('sub_all_reports_generated')}</p>

      <div style={s.toolbar}>
        <input
          style={s.search}
          placeholder={t('search_placeholder_report')}
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
        <span style={s.count}>{filtered.length} {filtered.length !== 1 ? t('record_plural') : t('record_singular')}</span>
      </div>

      {loading ? (
        <TableSkeleton headers={HEADERS} rows={6} />
      ) : filtered.length === 0 ? (
        search ? (
          <EmptyState
            icon="searchOff"
            title={t('msg_no_matching_records')}
            hint={t('empty_hint_try_search')}
            action={<button className="btn btn--ghost" onClick={() => setSearch('')}>{t('btn_clear_search')}</button>}
          />
        ) : (
          <EmptyState icon="history" title={t('msg_no_report_history')} hint={t('empty_hint_history')} />
        )
      ) : (
        <div className="table-scroll" style={s.tableWrap}>
          <table className="data-table" style={s.table}>
            <thead>
              <tr>
                {HEADERS.map((h, i) => (
                  <th key={h} style={i === 0 ? { ...s.th, ...s.thNum } : s.th}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((row, i) => (
                <tr key={row.LOG_ID} style={i % 2 === 0 ? s.rowEven : s.rowOdd}>
                  <td style={{ ...s.td, ...s.tdNum }}>{filtered.length - i}</td>
                  <td style={s.td}>{row.REPORT_NAME || '—'}</td>
                  <td style={s.td}><FormatChip format={row.FORMAT} /></td>
                  <td style={s.td}><ActionChip action={row.ACTION} /></td>
                  <td style={{ ...s.td, ...s.tdDate }}>{formatDateTime(row.CREATED_AT)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const s = {
  page:         { padding: '32px' },
  heading:      { fontSize: '22px', fontWeight: 700, color: 'var(--heading)', marginBottom: '4px' },
  sub:          { fontSize: '13px', color: 'var(--text-muted)', marginBottom: '20px' },
  toolbar:      { display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '16px' },
  search:       { flex: 1, maxWidth: '340px', padding: '8px 14px', border: '1px solid var(--border)', borderRadius: '8px', fontSize: '14px', outline: 'none' },
  count:        { fontSize: '13px', color: 'var(--text-muted)' },
  // maxHeight + the table-scroll class (overflow-y: auto, ui.css) make the list
  // itself scroll in its own box — with the table's own sticky header pinned
  // at its top — instead of scrolling the whole page, so the title/search
  // area above it never moves.
  tableWrap:    { background: 'var(--surface)', borderRadius: '12px', boxShadow: '0 2px 12px rgba(0,0,0,0.07)', maxHeight: 'calc(100vh - 280px)', '--table-radius': '12px' },
  table:        { width: '100%', borderCollapse: 'collapse', fontSize: '13px' },
  th:           { padding: '12px 16px', textAlign: 'left', background: 'var(--table-head-bg)', color: 'var(--table-head-text)', fontWeight: 600, fontSize: '13px' },
  thNum:        { width: '70px', textAlign: 'center' },
  td:           { padding: '11px 16px', color: 'var(--text-body)', verticalAlign: 'middle',textAlign: 'left', fontSize: '13px' },
  tdNum:        { color: 'var(--text-faint)', width: '70px', textAlign: 'center', fontWeight: 600 },
  tdDate:       { whiteSpace: 'nowrap', color: 'var(--text-2)' },
  rowEven:      { background: 'var(--surface)' },
  rowOdd:       { background: 'var(--surface-alt)' },
};
