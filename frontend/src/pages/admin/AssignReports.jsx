import { useState, useEffect } from 'react';
import api from '../../api/axiosInstance';
import toast from 'react-hot-toast';
import { useReportEngine } from '../../context/ReportEngineContext';
import { useLanguage } from '../../context/LanguageContext';
import Icon from '../../components/ui/Icon';
import IconLabel from '../../components/ui/IconLabel';
import EmptyState from '../../components/ui/EmptyState';
import { TableSkeleton } from '../../components/ui/Skeleton';

export default function AssignReports() {
  const { engine } = useReportEngine();
  const { t } = useLanguage();
  const [clients,      setClients]      = useState([]);
  const [selectedClient, setSelectedClient] = useState(null);
  const [modules,      setModules]      = useState([]);
  const [activeModule, setActiveModule] = useState(null);
  const [reports,      setReports]      = useState([]);
  const [assignments,  setAssignments]  = useState({});
  const [loading,      setLoading]      = useState(false);
  const [loadingClients, setLoadingClients] = useState(true);

  useEffect(() => {
    if (!engine) return;
    // A previously selected client may belong to the edition we just switched
    // away from — drop the drill-down state and go back to the client list.
    Promise.resolve()
      .then(() => { setSelectedClient(null); setActiveModule(null); setReports([]); setLoadingClients(true); })
      .then(() => api.get('/admin/clients'))
      .then(r => setClients(r.data.data))
      .catch(() => toast.error(t('toast_load_clients_failed')))
      .finally(() => setLoadingClients(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only re-run on edition switch
  }, [engine]);

  const selectClient = async (client) => {
    setSelectedClient(client);
    setActiveModule(null);
    setReports([]);
    setLoading(true);
    try {
      const [modRes, assignRes] = await Promise.all([
        api.get('/admin/modules'),
        api.get(`/admin/assignments/${client.USER_ID}`),
      ]);
      setModules(modRes.data.data);
      // Build assignment map: reportPath -> { isEnabled, printFlag, generateFlag, maskingFlag }
      const map = {};
      assignRes.data.data.forEach(a => {
        map[a.REPORT_PATH] = {
          isEnabled:    a.IS_ENABLED === 1,
          printFlag:    a.PRINT_FLAG === 'Y',
          generateFlag: a.GENERATE_FLAG === 'Y',
          maskingFlag:  a.MASKING_FLAG === 'Y',
        };
      });
      setAssignments(map);
    } catch { toast.error(t('toast_load_data_failed')); }
    finally  { setLoading(false); }
  };

  const loadReports = async (mod) => {
    setActiveModule(mod);
    setLoading(true);
    try {
      const res = await api.get('/admin/modules/reports', { params: { path: mod.absolutePath } });
      setReports(res.data.data);
    } catch { toast.error(t('toast_load_reports_failed')); }
    finally  { setLoading(false); }
  };

  const toggle = async (report, enabled) => {
    try {
      await api.post('/admin/assignments', {
        clientId:   selectedClient.USER_ID,
        moduleName: activeModule.displayName,
        modulePath: activeModule.absolutePath,
        reportName: report.displayName,
        reportPath: report.absolutePath,
        isEnabled:  enabled,
      });
      setAssignments(prev => ({
        ...prev,
        [report.absolutePath]: {
          ...prev[report.absolutePath],
          isEnabled: enabled,
          // Masking is deliberately kept: switching a report off and on must not unmask it.
          ...(enabled ? {} : { printFlag: false, generateFlag: false }),
        },
      }));
      toast.success(enabled ? t('toast_report_enabled') : t('toast_report_disabled'));
    } catch (err) { toast.error(err.response?.data?.message || t('toast_toggle_failed')); }
  };

  const setFlag = (report, flag, value) => api.put('/admin/assignments/flag', {
    clientId:   selectedClient.USER_ID,
    moduleName: activeModule.displayName,
    modulePath: activeModule.absolutePath,
    reportName: report.displayName,
    reportPath: report.absolutePath,
    flag,
    value,
  });

  const toggleMasking = async (report, value) => {
    try {
      await setFlag(report, 'MASKING', value);
      setAssignments(prev => ({ ...prev, [report.absolutePath]: { ...prev[report.absolutePath], maskingFlag: value } }));
      toast.success(value ? t('toast_masking_enabled') : t('toast_masking_disabled'));
    } catch (err) { toast.error(err.response?.data?.message || t('toast_toggle_failed')); }
  };

  // The UI only ever offers one combined "Generate" switch (Print and Generate
  // used to be independent toggles) — it drives both underlying DB columns
  // together so PRINT_FLAG and GENERATE_FLAG never drift apart, without
  // touching the columns themselves or the /assignments/flag endpoint.
  const toggleGenerate = async (report, value) => {
    try {
      await Promise.all([setFlag(report, 'GENERATE', value), setFlag(report, 'PRINT', value)]);
      setAssignments(prev => ({ ...prev, [report.absolutePath]: { ...prev[report.absolutePath], generateFlag: value, printFlag: value } }));
      toast.success(value ? t('toast_generate_enabled') : t('toast_generate_disabled'));
    } catch (err) { toast.error(err.response?.data?.message || t('toast_toggle_failed')); }
  };

  const disableAll = async () => {
    if (!window.confirm(t('confirm_disable_all'))) return;
    try {
      await api.put(`/admin/assignments/${selectedClient.USER_ID}/disable-all`);
      setAssignments(prev => Object.fromEntries(Object.entries(prev).map(([k, v]) => [k, { ...v, isEnabled: false, printFlag: false, generateFlag: false }])));
      toast.success(t('toast_all_reports_disabled'));
    } catch { toast.error(t('toast_failed_generic')); }
  };

  return (
    <div style={s.page}>
      <h2 style={s.heading}>{t('heading_assign_reports')}</h2>

      {/* Step 1: Select Client */}
      {!selectedClient ? (
        <>
          <p style={s.sub}>{t('sub_select_user_assignments')}</p>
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
                  <th style={{ ...s.th }}>{t('col_name')}</th>
                </tr>
              </thead>
              <tbody>
                {clients.map((c, i) => (
                  <tr
                    key={c.USER_ID}
                    style={{ ...(i % 2 === 0 ? s.rowEven : s.rowOdd), cursor:'pointer' }}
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
          {/* Header with client info + back + disable all */}
          <div style={s.clientHeader}>
            <button style={s.backBtn} onClick={() => { setSelectedClient(null); setActiveModule(null); setReports([]); }}><Icon name="back" /> {t('back')}</button>
            <div style={s.clientInfo}>
              <strong>{selectedClient.NAME}</strong>
            </div>
            <button style={s.disableAllBtn} onClick={disableAll}><Icon name="block" /> {t('disable_all_reports')}</button>
          </div>

          {/* Breadcrumb */}
          <div style={s.breadcrumb}>
            <span style={activeModule ? s.crumbLink : s.crumbCurrent} onClick={() => { setActiveModule(null); setReports([]); }}>
              <IconLabel icon="folder" tone="brand">{t('modules')}</IconLabel>
            </span>
            {activeModule && (
              <>
                <Icon name="chevron" style={s.sep} />
                <span style={s.crumbCurrent}><IconLabel icon="folderOpen" tone="brand">{activeModule.displayName}</IconLabel></span>
              </>
            )}
          </div>

          {loading && (
            <TableSkeleton
              headers={activeModule
                ? [t('col_sno'), t('col_report_name'), t('col_generate'), t('col_masking'), t('col_assigned')]
                : [t('col_sno'), t('col_module_name')]}
            />
          )}

          {/* Modules */}
          {!activeModule && !loading && (modules.length === 0 ? (
            <EmptyState icon="folderEmpty" title={t('empty_no_modules')} />
          ) : (
            <div className="table-scroll" style={s.tableWrap}>
              <table className="data-table" style={s.table}>
                <thead>
                  <tr>
                    <th style={{ ...s.th, ...s.thNum }}>{t('col_sno')}</th>
                    <th style={{ ...s.th }}>{t('col_module_name')}</th>
                  </tr>
                </thead>
                <tbody>
                  {modules.map((mod, i) => (
                    <tr
                      key={mod.absolutePath}
                      style={{ ...(i % 2 === 0 ? s.rowEven : s.rowOdd), cursor:'pointer' }}
                      onClick={() => loadReports(mod)}
                      onMouseEnter={e => e.currentTarget.style.background = 'var(--row-hover)'}
                      onMouseLeave={e => e.currentTarget.style.background = i % 2 === 0 ? 'var(--surface)' : 'var(--surface-alt)'}
                    >
                      <td style={{ ...s.td, ...s.tdNum }}>{i + 1}</td>
                      <td style={s.td}><IconLabel icon="folderOpen" tone="brand">{mod.displayName}</IconLabel></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}

          {/* Reports with toggles */}
          {activeModule && !loading && (reports.length === 0 ? (
            <EmptyState icon="folderEmpty" title={t('empty_no_reports_in_module')} />
          ) : (
            <div className="table-scroll" style={s.tableWrap}>
              <table className="data-table" style={s.table}>
                <thead>
                  <tr>
                    <th style={{ ...s.th, ...s.thNum }}>{t('col_sno')}</th>
                    <th style={{ ...s.th }}>{t('col_report_name')}</th>
                    <th style={{ ...s.th, textAlign:'center' }}>{t('col_generate')}</th>
                    <th style={{ ...s.th, textAlign:'center' }} title={t('masking_toggle_hint')}>{t('col_masking')}</th>
                    <th style={{ ...s.th}}>{t('col_assigned')}</th>
                  </tr>
                </thead>
                <tbody>
                  {reports.map((r, i) => {
                        const entry        = assignments[r.absolutePath] || {};
                        const enabled      = !!entry.isEnabled;
                        // Print used to be a second, independent toggle — it's now driven
                        // together with Generate (toggleGenerate), so either flag reflects
                        // the combined switch; printFlag is read only as a safety net for
                        // rows set up before this change, where only one may be 'Y'.
                        const generateFlag = !!(entry.generateFlag || entry.printFlag);
                        const maskingFlag  = !!entry.maskingFlag;
                        return (
                          <tr key={r.absolutePath} style={i % 2 === 0 ? s.rowEven : s.rowOdd}>
                            <td style={{ ...s.td, ...s.tdNum }}>{i + 1}</td>
                            <td style={s.td}><IconLabel icon="report">{r.displayName}</IconLabel></td>
                            <td style={{ ...s.td, textAlign:'center' }}>
                              <label style={{ ...s.toggleWrap, opacity: enabled ? 1 : 0.5, cursor: enabled ? 'pointer' : 'not-allowed' }}>
                                <input type="checkbox" style={{ display:'none' }} checked={generateFlag} disabled={!enabled}
                                  onChange={e => toggleGenerate(r, e.target.checked)} />
                                <span style={{ ...s.toggleTrack, background: generateFlag ? 'var(--brand)' : 'var(--border-strong)' }}>
                                  <span style={{ ...s.toggleThumb, left: generateFlag ? '20px' : '2px' }} />
                                </span>
                              </label>
                            </td>
                            <td style={{ ...s.td, textAlign:'center' }}>
                              <label style={{ ...s.toggleWrap, opacity: enabled ? 1 : 0.5, cursor: enabled ? 'pointer' : 'not-allowed' }}
                                title={t('masking_toggle_hint')}>
                                <input type="checkbox" style={{ display:'none' }} checked={maskingFlag} disabled={!enabled}
                                  aria-label={`${t('col_masking')} — ${r.displayName}`}
                                  onChange={e => toggleMasking(r, e.target.checked)} />
                                <span style={{ ...s.toggleTrack, background: maskingFlag ? 'var(--brand-purple)' : 'var(--border-strong)' }}>
                                  <span style={{ ...s.toggleThumb, left: maskingFlag ? '20px' : '2px' }} />
                                </span>
                              </label>
                            </td>
                            <td style={{ ...s.td, textAlign:'center' }}>
                              <label style={s.toggleWrap}>
                                <input type="checkbox" style={{ display:'none' }} checked={enabled}
                                  onChange={e => toggle(r, e.target.checked)} />
                                <span style={{ ...s.toggleTrack, background: enabled ? 'var(--brand)' : 'var(--border-strong)' }}>
                                  <span style={{ ...s.toggleThumb, left: enabled ? '20px' : '2px' }} />
                                </span>
                              </label>
                            </td>
                          </tr>
                        );
                      })}
                </tbody>
              </table>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

const s = {
  page:         { padding:'32px' },
  heading:      { fontSize:'22px', fontWeight:700, color:'var(--heading)', marginBottom:'8px' },
  sub:          { color:'var(--text-3)', marginBottom:'20px' },
  clientHeader: { display:'flex', alignItems:'center', gap:'16px', marginBottom:'16px', flexWrap:'wrap' },
  backBtn:      { display:'inline-flex', alignItems:'center', gap:'6px', padding:'8px 16px', background:'var(--surface-muted)', color:'var(--text-body)', border:'none', borderRadius:'8px', cursor:'pointer', fontWeight:600 },
  clientInfo:   { flex:1, color:'var(--text-body)', fontSize:'14px' },
  disableAllBtn:{ display:'inline-flex', alignItems:'center', gap:'6px', padding:'8px 16px', background:'var(--tone-danger-bg)', color:'var(--tone-danger-fg)', border:'none', borderRadius:'8px', cursor:'pointer', fontWeight:600 },
  breadcrumb:   { display:'flex', alignItems:'center', flexWrap:'wrap', gap:'2px', marginBottom:'16px', fontSize:'14px' },
  crumbLink:    { cursor:'pointer', color:'var(--link)', fontWeight:600 },
  crumbCurrent: { color:'var(--text-body)', fontWeight:600 },
  sep:          { margin:'0 4px', color:'var(--text-sep)' },
  // maxHeight + the table-scroll class (overflow-y: auto, ui.css) make the list
  // itself scroll in its own box — with the table's own sticky header pinned
  // at its top — instead of scrolling the whole page, so the title/search
  // area above it never moves.
  tableWrap:    { overflowX:'auto', maxHeight: 'calc(100vh - 280px)' },
  table:        { width:'100%', borderCollapse:'collapse', background:'var(--surface)', borderRadius:'10px', boxShadow:'0 2px 10px rgba(0,0,0,0.08)' },
  th:           { padding:'12px 16px', background:'var(--table-head-bg)', color:'var(--table-head-text)', textAlign:'left', fontSize:'13px', fontWeight:600 },
  thNum:        { width:'70px', textAlign:'center' },
  td:           { padding:'12px 16px', fontSize:'13px', color:'var(--text-body)', verticalAlign:'middle', textAlign:'left' },
  tdNum:        { width:'70px', textAlign:'center', color:'var(--text-faint)', fontWeight:600 },
  rowEven:      { background:'var(--surface)' },
  rowOdd:       { background:'var(--surface-alt)' },
  toggleWrap:   { cursor:'pointer', display:'inline-block' },
  toggleTrack:  { display:'inline-block', width:'44px', height:'24px', borderRadius:'12px', position:'relative', transition:'background 0.2s' },
  toggleThumb:  { position:'absolute', top:'2px', width:'20px', height:'20px', borderRadius:'50%', background:'#fff', boxShadow:'0 1px 4px rgba(0,0,0,0.2)', transition:'left 0.2s' },
};
