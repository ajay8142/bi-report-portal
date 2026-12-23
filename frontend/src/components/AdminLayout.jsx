import { useLanguage } from '../context/LanguageContext';
import { ReportEngineProvider, useReportEngine } from '../context/ReportEngineContext';
import { Outlet, useLocation } from 'react-router-dom';
import toast from 'react-hot-toast';
import Topbar from './Topbar';
import Sidebar from './Sidebar';

const navItems = [
  { to: '/admin/dashboard',    icon: 'dashboard', key: 'nav_dashboard'    },
  { to: '/admin/view-reports', icon: 'folder',  key: 'nav_view_reports'   },
  { to: '/admin/clients',      icon: 'users',   key: 'nav_users'          },
  { to: '/admin/assign',       icon: 'assign',  key: 'nav_assign_reports' },
  { to: '/admin/masking',      icon: 'shield',  key: 'nav_masking'        },
  // 'User & Role Management' (UserRoleManagement.jsx, still routed at
  // /admin/user-role-management in App.jsx) is hidden from the nav for now —
  // its two tabs (User Maintenance / Role Maintenance) have no real content
  // yet. Not deleted, just not linked here.
  { to: '/admin/logs',         icon: 'history', key: 'nav_report_logs'    },
];

// Reached rarely, unlike the task pages above — pinned to the sidebar's
// bottom instead (see Sidebar.jsx).
const secondaryNavItems = [
  { to: '/admin/settings', icon: 'settings', key: 'nav_settings' },
  { to: '/admin/help',     icon: 'help',     key: 'nav_help'     },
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
  const { pathname } = useLocation();

  const handleEditionChange = async (e) => {
    try {
      await setEngine(e.target.value);
    } catch {
      toast.error(t('toast_switch_edition_failed'));
    }
  };

  return (
    <div style={s.shell}>
      <Sidebar items={navItems} secondaryItems={secondaryNavItems} />
      <div style={s.rightCol}>
        <Topbar profilePath="/admin/profile" homePath="/admin/dashboard">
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
          {/* Keyed by route so each page fades in when you navigate to it */}
          <div key={pathname} className="page-enter">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────
const s = {
  shell:    { display:'flex', minHeight:'100vh', fontFamily:'Inter,sans-serif' },
  rightCol: { flex:1, minWidth:0, display:'flex', flexDirection:'column' },
  main:     { flex:1, background:'var(--page-bg)', overflowY:'auto' },
};
