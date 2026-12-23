import { useState } from 'react';
import { NavLink } from 'react-router-dom';
import { useLanguage } from '../context/LanguageContext';
import Icon from './ui/Icon';
import './Sidebar.css';

const STORAGE_KEY = 'sidebarCollapsed';

function readCollapsed() {
  try { return localStorage.getItem(STORAGE_KEY) === '1'; } catch { return false; }
}

// The portal's page navigation (Home, Reports, Users, ...). The navbar above
// it (Topbar.jsx) only holds account-level controls — edition, branch, user
// menu — so this is the one place "which page am I on" lives, and the only
// place that needs to grow as more pages are added.
//
// `secondaryItems` (Settings, Help) render pinned to the bottom, past a
// divider: reached rarely, so they shouldn't compete with the primary list
// above as it grows.
export default function Sidebar({ items, secondaryItems }) {
  const { t } = useLanguage();
  const [collapsed, setCollapsed] = useState(readCollapsed);

  const toggle = () => setCollapsed(v => {
    const next = !v;
    try { localStorage.setItem(STORAGE_KEY, next ? '1' : '0'); } catch { /* private mode: still applies for this session */ }
    return next;
  });

  const renderItem = (n) => (
    <NavLink key={n.to} to={n.to} className="sidebar-link" title={collapsed ? t(n.key) : undefined}>
      <Icon name={n.icon} />
      {!collapsed && <span className="sidebar-link-label">{t(n.key)}</span>}
    </NavLink>
  );

  return (
    <aside className={`sidebar${collapsed ? ' sidebar--collapsed' : ''}`}>
      <button
        type="button"
        className="sidebar-toggle"
        onClick={toggle}
        aria-label={t(collapsed ? 'sidebar_expand' : 'sidebar_collapse')}
      >
        <Icon name={collapsed ? 'menu' : 'menuOpen'} />
      </button>

      <nav className="sidebar-nav">{items.map(renderItem)}</nav>

      {secondaryItems?.length > 0 && (
        <nav className="sidebar-nav sidebar-nav--secondary">{secondaryItems.map(renderItem)}</nav>
      )}
    </aside>
  );
}
