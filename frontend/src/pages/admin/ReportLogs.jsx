import { useState, useEffect } from 'react';
import api from '../../api/axiosInstance';
import toast from 'react-hot-toast';
import { useReportEngine } from '../../context/ReportEngineContext';
import { useLanguage } from '../../context/LanguageContext';
import { downloadTracePdf, openTraceViewer } from '../../utils/trace';
import Icon from '../../components/ui/Icon';
import IconLabel from '../../components/ui/IconLabel';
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

export default function ReportLogs() {
  const { engine } = useReportEngine();
  const { t } = useLanguage();
  const [clients,        setClients]        = useState([]);
  const [selectedClient, setSelectedClient]  = useState(null);
  const [rows,           setRows]            = useState([]);
  const [search,         setSearch]          = useState('');
  const [loadingClients, setLoadingClients]  = useState(true);
  const [loadingHistory, setLoadingHistory]  = useState(false);
  const [traceBusy,      setTraceBusy]       = useState(null); // LOG_ID whose trace PDF is downloading

  useEffect(() => {
    if (!engine) return;
    // A previously selected client may belong to the edition we just switched
    // away from — drop it and go back to the client list.
    Promise.resolve()
      .then(() => { setSelectedClient(null); setRows([]); setLoadingClients(true); })
      .then(() => api.get('/admin/clients'))
      .then(r => setClients(r.data.data))
      .catch(() => toast.error(t('toast_load_users_failed')))
      .finally(() => setLoadingClients(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only re-run on edition switch
  }, [engine]);

  const selectClient = async (client) => {
    setSelectedClient(client);
    setSearch('');
    setLoadingHistory(true);
    try {
      const res = await api.get(`/admin/history/${client.USER_ID}`);
      setRows(res.data.data || []);
    } catch { toast.error(t('toast_load_report_history_failed')); }
    finally  { setLoadingHistory(false); }
  };

  const downloadTrace = async (row) => {
    setTraceBusy(row.LOG_ID);
    try {
      await downloadTracePdf(api, row.LOG_ID, row.REPORT_NAME);
      toast.success(t('toast_trace_downloaded'));
    } catch (err) {
      toast.error(err.response?.status === 404 ? t('toast_trace_missing') : t('toast_trace_failed'));
    } finally { setTraceBusy(null); }
  };

  const filtered = rows.filter(row => {
    const q    = search.toLowerCase();
    const name = (row.REPORT_NAME || '').toLowerCase();
    const fmt  = (row.FORMAT || '').toLowerCase();
    return name.includes(q) || fmt.includes(q);
  });

  // The Trace column only appears when this user has runs that were debug-traced
  // (Debug enabled for them); otherwise the table is exactly as it always was.
  const hasTraces = rows.some(row => row.HAS_TRACE === 1);

  return (
    <div style={s.page}>
      <h2 style={s.heading}>{t('heading_report_logs')}</h2>

      {!selectedClient ? (
        <>
          <p style={s.sub}>{t('sub_select_user_history')}</p>
          {loadingClients ? (
            <TableSkeleton headers={[t('col_sno'), t('col_name')]} />
          ) : clients.length === 0 ? (
            <EmptyState icon="personOff" title={t('empty_no_users')} />
          ) : (
          <div className="table-scroll" style={s.tableWrap}>
            <table className="data-table" style={s.table}>
              <thead>
                <tr>
                  <th style={{ ...s.th, ...s.thNum }}>{t('col_sno')}</th>
                  <th style={s.th}>{t('col_name')}</th>
                </tr>
              </thead>
              <tbody>
                {clients.map((c, i) => (
                  <tr
                    key={c.USER_ID}
                    style={{ ...(i % 2 === 0 ? s.rowEven : s.rowOdd), cursor: 'pointer' }}
                    onClick={() => selectClient(c)}
                    onMouseEnter={e => e.currentTarget.style.background = 'var(--row-hover)'}
                    onMouseLeave={e => e.currentTarget.style.background = i % 2 === 0 ? 'var(--surface)' : 'var(--surface-alt)'}
                  >
                    <td style={{ ...s.td, ...s.tdNum }}>{i + 1}</td>
                    <td style={s.td}><IconLabel icon="person">{c.NAME}</IconLabel></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          )}
        </>
      ) : (
        <>
          <div style={s.clientHeader}>
            <button style={s.backBtn} onClick={() => { setSelectedClient(null); setRows([]); }}><Icon name="back" /> {t('back')}</button>
            <div style={s.clientInfo}>
              <strong>{selectedClient.NAME}</strong>
            </div>
          </div>

          <div style={s.toolbar}>
            <input
              style={s.search}
              placeholder={t('search_placeholder_report')}
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
            <span style={s.count}>{filtered.length} {filtered.length !== 1 ? t('record_plural') : t('record_singular')}</span>
          </div>

          {loadingHistory ? (
            <TableSkeleton headers={[t('col_sno'), t('col_report_name'), t('col_format'), t('col_action'), t('col_ip_address'), t('col_date_time')]} rows={6} />
          ) : filtered.length === 0 ? (
            search ? (
              <EmptyState
                icon="searchOff"
                title={t('msg_no_matching_records')}
                hint={t('empty_hint_try_search')}
                action={<button className="btn btn--ghost" onClick={() => setSearch('')}>{t('btn_clear_search')}</button>}
              />
            ) : (
              <EmptyState icon="history" title={t('msg_no_report_history')} />
            )
          ) : (
            <div className="table-scroll" style={s.tableWrap}>
              <table className="data-table" style={s.table}>
                <thead>
                  <tr>
                    {[t('col_sno'), t('col_report_name'), t('col_format'), t('col_action'), t('col_ip_address'), t('col_date_time'), ...(hasTraces ? [t('col_trace')] : [])].map(h => (
                      <th key={h} style={s.th}>{h}</th>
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
                      <td style={{ ...s.td, ...s.tdIp }}>{row.IP_ADDRESS || '—'}</td>
                      <td style={{ ...s.td, ...s.tdDate }}>{formatDateTime(row.CREATED_AT)}</td>
                      {hasTraces && (
                        <td style={{ ...s.td, whiteSpace: 'nowrap' }}>
                          {row.HAS_TRACE === 1 && (
                            <>
                              <button type="button" style={s.traceBtn} onClick={() => openTraceViewer(row.LOG_ID)}>
                                <Icon name="view" /> {t('trace_view')}
                              </button>
                              <button
                                type="button"
                                style={{ ...s.traceBtn, ...s.traceBtnAlt, opacity: traceBusy === row.LOG_ID ? 0.6 : 1, cursor: traceBusy === row.LOG_ID ? 'wait' : 'pointer' }}
                                onClick={() => downloadTrace(row)}
                                disabled={traceBusy === row.LOG_ID}
                              >
                                <Icon name="download" /> {t('trace_download')}
                              </button>
                            </>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

const s = {
  page:         { padding: '32px' },
  heading:      { fontSize: '22px', fontWeight: 700, color: 'var(--heading)', marginBottom: '8px' },
  sub:          { color: 'var(--text-3)', marginBottom: '20px' },
  clientHeader: { display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '16px', flexWrap: 'wrap' },
  backBtn:      { display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '8px 16px', background: 'var(--surface-muted)', color: 'var(--text-body)', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: 600 },
  clientInfo:   { flex: 1, color: 'var(--text-body)', fontSize: '14px' },
  toolbar:      { display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '16px' },
  search:       { flex: 1, maxWidth: '340px', padding: '8px 14px', border: '1px solid var(--border)', borderRadius: '8px', fontSize: '14px', outline: 'none' },
  count:        { fontSize: '13px', color: 'var(--text-muted)' },
  // maxHeight + the table-scroll class (overflow-y: auto, ui.css) make the list
  // itself scroll in its own box — with the table's own sticky header pinned
  // at its top — instead of scrolling the whole page, so the title/search
  // area above it never moves.
  tableWrap:    { overflowX: 'auto', maxHeight: 'calc(100vh - 280px)', background: 'var(--surface)', borderRadius: '10px', boxShadow: '0 2px 10px rgba(0,0,0,0.08)' },
  table:        { width: '100%', borderCollapse: 'collapse', background: 'var(--surface)', borderRadius: '10px' },
  th:           { padding: '12px 16px', background: 'var(--table-head-bg)', color: 'var(--table-head-text)', textAlign: 'left', fontSize: '13px', fontWeight: 600 },
  thNum:        { width: '70px', textAlign: 'center' },
  td:           { padding: '12px 16px', fontSize: '13px', color: 'var(--text-body)', verticalAlign: 'middle', textAlign: 'left' },
  tdNum:        { width: '70px', textAlign: 'center', color: 'var(--text-faint)', fontWeight: 600 },
  tdIp:         { whiteSpace: 'nowrap', color: 'var(--text-muted)', fontSize: '12px' },
  tdDate:       { whiteSpace: 'nowrap', color: 'var(--text-2)' },
  rowEven:      { background: 'var(--surface)' },
  rowOdd:       { background: 'var(--surface-alt)' },
  traceBtn:     { display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '5px 10px', marginInlineEnd: '6px', background: 'var(--tone-info-bg)', color: 'var(--tone-info-fg)', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: 600 },
  traceBtnAlt:  { background: 'var(--tone-success-bg)', color: 'var(--tone-success-fg)' },
};
