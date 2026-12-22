import { Outlet, useLocation } from 'react-router-dom';
import Topbar from './Topbar';

const navItems = [
  { to: '/client/generate', icon: 'report',     key: 'nav_generate_report' },
  { to: '/client/history',  icon: 'historyAlt', key: 'nav_report_history'  },
];

export default function ClientLayout() {
  const { pathname } = useLocation();

  return (
    <div style={s.shell}>
      <Topbar navItems={navItems} profilePath="/client/profile" homePath="/client/home" />

      <main style={s.main}>
        {/* Keyed by route so each page fades in when you navigate to it */}
        <div key={pathname} className="page-enter">
          <Outlet />
        </div>
      </main>
    </div>
  );
}

const s = {
  shell: { display:'flex', flexDirection:'column', minHeight:'100vh', fontFamily:'Inter,sans-serif' },
  main:  { flex:1, background:'var(--page-bg)', overflowY:'auto' },
};
