import { Outlet, useLocation } from 'react-router-dom';
import Topbar from './Topbar';
import Sidebar from './Sidebar';

const navItems = [
  { to: '/client/home',     icon: 'dashboard',  key: 'nav_dashboard'       },
  { to: '/client/generate', icon: 'report',     key: 'nav_generate_report' },
  { to: '/client/history',  icon: 'historyAlt', key: 'nav_report_history'  },
];

// Same style as the admin side, even with only Settings/Help in it for now —
// see AdminLayout.jsx.
const secondaryNavItems = [
  { to: '/client/settings', icon: 'settings', key: 'nav_settings' },
  { to: '/client/help',     icon: 'help',     key: 'nav_help'     },
];

export default function ClientLayout() {
  const { pathname } = useLocation();

  return (
    <div style={s.shell}>
      <Sidebar items={navItems} secondaryItems={secondaryNavItems} />
      <div style={s.rightCol}>
        <Topbar profilePath="/client/profile" homePath="/client/home" />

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

const s = {
  shell:    { display:'flex', minHeight:'100vh', fontFamily:'Inter,sans-serif' },
  rightCol: { flex:1, minWidth:0, display:'flex', flexDirection:'column' },
  main:     { flex:1, background:'var(--page-bg)', overflowY:'auto' },
};
