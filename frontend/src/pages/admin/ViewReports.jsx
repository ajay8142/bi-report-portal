import { useState, useEffect } from 'react';
import api from '../../api/axiosInstance';
import toast from 'react-hot-toast';
import { useReportEngine } from '../../context/ReportEngineContext';
import { useLanguage } from '../../context/LanguageContext';

export default function ViewReports() {
  const { engine } = useReportEngine();
  const { t } = useLanguage();
  const [modules,      setModules]      = useState([]);
  const [reports,      setReports]      = useState([]);
  const [activeModule, setActiveModule] = useState(null);
  const [loading,      setLoading]      = useState(true);
  const [loadError,    setLoadError]    = useState(null); // null | 'modules' | 'reports'

  const loadModules = () => {
    setActiveModule(null); setReports([]); setLoading(true); setLoadError(null);
    api.get('/admin/modules')
      .then(res => setModules(res.data.data))
      .catch(() => { toast.error(t('toast_load_modules_failed')); setLoadError('modules'); })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (!engine) return;
    loadModules();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only re-run on edition switch
  }, [engine]);

  const loadReports = async (mod) => {
    setLoading(true);
    setActiveModule(mod);
    setLoadError(null);
    try {
      const res = await api.get('/admin/modules/reports', { params: { path: mod.absolutePath } });
      setReports(res.data.data);
    } catch {
      toast.error(t('toast_load_reports_failed'));
      setLoadError('reports');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={s.page}>
      <div style={s.header}>
        <h2 style={s.heading}>{t('heading_view_reports')}</h2>
      </div>

      {/* Breadcrumb */}
      {activeModule && (
        <div style={s.breadcrumb}>
          <span style={s.crumbLink} onClick={() => { setActiveModule(null); setReports([]); }}>
            📁 {t('all_modules')}
          </span>
          <span style={s.sep}> › </span>
          <span style={s.crumbCurrent}>📂 {activeModule.displayName}</span>
        </div>
      )}

      {loading && <p style={s.loading}>{t('loading')}</p>}

      {!loading && loadError && (
        <div style={s.emptyState}>
          <div style={{ fontSize:'48px' }}>⚠️</div>
          <p>{t('error_bip_slow_retry')}</p>
          <button
            style={s.retryBtn}
            onClick={() => loadError === 'reports' ? loadReports(activeModule) : loadModules()}
          >
            {t('btn_retry')}
          </button>
        </div>
      )}

      {/* Modules list */}
      {!activeModule && !loading && modules.length > 0 && (
        <div style={s.tableWrap}>
          <table style={s.table}>
            <thead>
              <tr>
                <th style={{ ...s.th, ...s.thNum }}>{t('col_sno')}</th>
                <th style={s.th}>{t('col_module_name')}</th>
              </tr>
            </thead>
            <tbody>
              {modules.map((mod, i) => (
                <tr
                  key={mod.absolutePath}
                  style={{ ...(i % 2 === 0 ? s.rowEven : s.rowOdd), cursor: 'pointer' }}
                  onClick={() => loadReports(mod)}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--row-hover)'}
                  onMouseLeave={e => e.currentTarget.style.background = i % 2 === 0 ? 'var(--surface)' : 'var(--surface-alt)'}
                >
                  <td style={{ ...s.td, ...s.tdNum }}>{i + 1}</td>
                  <td style={s.td}>📂 {mod.displayName}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Reports list */}
      {activeModule && !loading && !loadError && (
        <div style={s.tableWrap}>
          <table style={s.table}>
            <thead>
              <tr>
                <th style={{ ...s.th, ...s.thNum }}>{t('col_sno')}</th>
                <th style={s.th}>{t('col_report_name')}</th>
              </tr>
            </thead>
            <tbody>
              {reports.length === 0 ? (
                <tr><td colSpan={2} style={s.empty}>{t('empty_no_reports_found_in_module')}</td></tr>
              ) : reports.map((r, i) => (
                <tr key={r.absolutePath} style={i % 2 === 0 ? s.rowEven : s.rowOdd}>
                  <td style={{ ...s.td, ...s.tdNum }}>{i + 1}</td>
                  <td style={s.td}>📄 {r.displayName}</td>
                </tr>
              ))}
            
            </tbody>
          </table>
        </div>
      )}

      {!loading && !loadError && !activeModule && modules.length === 0 && (
        <div style={s.emptyState}>
          <div style={{ fontSize:'48px' }}>📊</div>
          <p>{t('no_modules_found_period')}</p>
        </div>
      )}
    </div>
  );
}

const s = {
  page:         { padding:'32px' },
  header:       { display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:'24px' },
  heading:      { fontSize:'22px', fontWeight:700, color:'var(--heading)', margin:0 },
  breadcrumb:   { marginBottom:'20px', fontSize:'14px', color:'var(--text-2)' },
  crumbLink:    { cursor:'pointer', color:'var(--link)', fontWeight:600 },
  sep:          { margin:'0 6px', color:'var(--text-sep)' },
  crumbCurrent: { color:'var(--text-body)', fontWeight:600 },
  loading:      { color:'var(--text-muted)', padding:'20px 0' },
  retryBtn:     { marginTop:'12px', padding:'8px 20px', background:'#1976d2', color:'#fff', border:'none', borderRadius:'6px', cursor:'pointer', fontSize:'13px', fontWeight:600 },
  grid:         { display:'grid', gridTemplateColumns:'repeat(auto-fill,minmax(200px,1fr))', gap:'16px' },
  card:         { background:'var(--surface)', borderRadius:'10px', padding:'20px', boxShadow:'0 2px 10px rgba(0,0,0,0.08)', cursor:'pointer', textAlign:'center', transition:'transform 0.15s', border:'1px solid var(--border-soft)' },
  cardIcon:     { fontSize:'32px', marginBottom:'8px' },
  cardName:     { fontWeight:700, fontSize:'14px', color:'var(--heading)', marginBottom:'4px' },
  cardPath:     { fontSize:'11px', color:'var(--text-faint)' },
  tableWrap:    { overflowX:'auto' },
  table:        { width:'100%', borderCollapse:'collapse', background:'var(--surface)', borderRadius:'10px', overflow:'hidden', boxShadow:'0 2px 10px rgba(0,0,0,0.08)' },
  th:           { padding:'12px 16px', background:'#1976d2', color:'#fff', textAlign:'left', fontSize:'13px', fontWeight:600 },
  thNum:        { width:'60px', textAlign:'center' },
  td:           { padding:'12px 16px', fontSize:'13px', color:'var(--text-body)', verticalAlign:'middle', textAlign:'left' },
  tdNum:        { width:'60px', textAlign:'center', color:'var(--text-faint)', fontWeight:600 },
  tdPath:       { color:'var(--text-muted)', fontSize:'12px' },
  rowEven:      { background:'var(--surface)' },
  rowOdd:       { background:'var(--surface-alt)' },
  empty:        { padding:'24px', textAlign:'center', color:'var(--text-faint)' },
  emptyState:   { textAlign:'center', padding:'60px 0', color:'var(--text-faint)' },
};
