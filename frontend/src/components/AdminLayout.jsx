import { useLanguage } from '../context/LanguageContext';
import { ReportEngineProvider, useReportEngine } from '../context/ReportEngineContext';
import { Outlet } from 'react-router-dom';
import toast from 'react-hot-toast';
import Topbar from './Topbar';

const navItems = [
  { to: '/admin/dashboard',    icon: '📊', key: 'nav_dashboard'      },
  { to: '/admin/view-reports', icon: '📁', key: 'nav_view_reports'   },
  { to: '/admin/clients',      icon: '👥', key: 'nav_users'          },
  { to: '/admin/assign',       icon: '🔗', key: 'nav_assign_reports' },
  { to: '/admin/logs',         icon: '🕒', key: 'nav_report_logs'    },
];

// value = the REPORT_ENGINE this app's backend understands (see
// backend/config/reportEngine.js) — "bip" runs everything off real BI
// Publisher, "reportingtool" runs off the customized files under CHANGED FILES.
const EDITIONS = [
  { value: 'bip',           key: 'edition_bip_enterprise' },
  { value: 'reportingtool', key: 'edition_bip_free'        },
];

// ─── Admin Layout ─────────────────────────────────────────────────────────────
export default function AdminLayout() {
  return (
    <ReportEngineProvider>
      <AdminLayoutContent />
    </ReportEngineProvider>
  );
}

function AdminLayoutContent() {
  const { t } = useLanguage();
  const { engine, setEngine } = useReportEngine();

  const handleEditionChange = async (e) => {
    try {
      await setEngine(e.target.value);
    } catch {
      toast.error(t('toast_switch_edition_failed'));
    }
  };

  return (
    <div style={s.shell}>
      <Topbar navItems={navItems} profilePath="/admin/profile">
        <select
          className="topbar-select"
          value={engine || ''}
          onChange={handleEditionChange}
          title="Report Edition"
        >
          {EDITIONS.map(ed => (
            <option key={ed.value} value={ed.value}>{t(ed.key)}</option>
          ))}
        </select>
      </Topbar>

      <main style={s.main}>
        <Outlet />
      </main>
    </div>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────
const s = {
  shell: { display:'flex', flexDirection:'column', minHeight:'100vh', fontFamily:'Inter,sans-serif' },
  main:  { flex:1, background:'var(--page-bg)', overflowY:'auto' },
};
