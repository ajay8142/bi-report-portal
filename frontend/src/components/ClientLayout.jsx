import { Outlet } from 'react-router-dom';
import Topbar from './Topbar';

const navItems = [
  { to: '/client/generate', icon: '📄', key: 'nav_generate_report' },
  { to: '/client/history',  icon: '🕓', key: 'nav_report_history'  },
];

export default function ClientLayout() {
  return (
    <div style={s.shell}>
      <Topbar navItems={navItems} profilePath="/client/profile" />

      <main style={s.main}>
        <Outlet />
      </main>
    </div>
  );
}

const s = {
  shell: { display:'flex', flexDirection:'column', minHeight:'100vh', fontFamily:'Inter,sans-serif' },
  main:  { flex:1, background:'var(--page-bg)', overflowY:'auto' },
};
