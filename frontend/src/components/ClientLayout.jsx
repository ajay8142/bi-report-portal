import { useEffect, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useLanguage } from '../context/LanguageContext';
import { BranchProvider, useBranch } from '../context/BranchContext';
import Icon from './ui/Icon';
import Topbar from './Topbar';
import Sidebar from './Sidebar';

const navItems = [
  { to: '/client/home',     icon: 'dashboard',  key: 'nav_dashboard'      },
  { to: '/client/generate', icon: 'report',     key: 'nav_generate_report' },
  { to: '/client/history',  icon: 'historyAlt', key: 'nav_report_history'  },
];

// Same style as the admin side, even with only Settings/Help in it for now —
// see AdminLayout.jsx.
const secondaryNavItems = [
  { to: '/client/settings', icon: 'settings', key: 'nav_settings' },
  { to: '/client/help',     icon: 'help',     key: 'nav_help'     },
];

// "Branch: <code>" pill in the topbar. Clicking it opens a small menu —
// "Select Branch" (reveals a dropdown + OK to pick any allowed branch) and
// "Home Branch" (switches straight back to SMTB_USER.HOME_BRANCH). Either
// path only switches on confirmation, then shows a toast confirming it
// ("Your current branch is now <code>").
function BranchSwitcher() {
  const { t } = useLanguage();
  const { homeBranch, currentBranch, branches, switchBranch } = useBranch() || {};
  const [open, setOpen] = useState(false);
  const [view, setView] = useState('menu'); // 'menu' | 'select'
  const [pending, setPending] = useState('');
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onKeyDown = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!currentBranch) return null;

  const openMenu = () => { setView('menu'); setOpen(true); };

  const goToSelect = () => { setPending(currentBranch); setView('select'); };

  const applyBranch = async (branch) => {
    if (branch === currentBranch) { setOpen(false); return; }
    try {
      await switchBranch(branch);
      toast.success(t('toast_branch_switched', { branch }));
    } catch {
      toast.error(t('toast_branch_switch_failed'));
    }
    setOpen(false);
  };

  return (
    <div className="topbar-user" ref={ref}>
      <button
        type="button"
        className="topbar-link topbar-user-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openMenu())}
      >
        <Icon name="branch" /> {t('home_branch_label')}: {currentBranch}
      </button>

      {open && (
        <div className="topbar-menu pop-in" role="menu">
          {view === 'menu' && (
            <>
              <button type="button" className="topbar-menu-item" role="menuitem" onClick={goToSelect}>
                {t('home_select_branch')}
              </button>
              <button type="button" className="topbar-menu-item" role="menuitem" onClick={() => applyBranch(homeBranch)}>
                {t('home_home_branch')}
              </button>
            </>
          )}

          {view === 'select' && (
            <div className="topbar-branch-select-row">
              <select
                className="topbar-select"
                value={pending}
                onChange={e => setPending(e.target.value)}
                aria-label={t('home_branch_label')}
              >
                {(branches || []).map(b => <option key={b} value={b}>{b}</option>)}
              </select>
              <button type="button" className="topbar-menu-ok-btn" onClick={() => applyBranch(pending)}>
                {t('btn_ok')}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ClientLayoutContent() {
  const { pathname } = useLocation();

  return (
    <div style={s.shell}>
      <Sidebar items={navItems} secondaryItems={secondaryNavItems} />
      <div style={s.rightCol}>
        <Topbar profilePath="/client/profile">
          <BranchSwitcher />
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

export default function ClientLayout() {
  return (
    <BranchProvider>
      <ClientLayoutContent />
    </BranchProvider>
  );
}

const s = {
  shell:    { display:'flex', minHeight:'100vh', fontFamily:'Inter,sans-serif' },
  rightCol: { flex:1, minWidth:0, display:'flex', flexDirection:'column' },
  main:     { flex:1, background:'var(--page-bg)', overflowY:'auto' },
};
