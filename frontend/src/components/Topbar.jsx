import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, useMatch } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { useTheme } from '../context/ThemeContext';
import profinchLogo from '../assets/profinchlogo.png';
import Icon from './ui/Icon';
import './Topbar.css';

const THEME_OPTIONS = [
  { value: 'light', icon: 'light', key: 'theme_light' },
  { value: 'dark',  icon: 'dark',  key: 'theme_dark'  },
];

// The user's name in the navbar, with a dropdown: Profile · Appearance · Logout.
// It opens on hover or on click (a click while hovering pins it open, a second
// click closes it) and closes on outside click or Escape.
function UserMenu({ profilePath }) {
  const { user, logout } = useAuth();
  const { t } = useLanguage();
  const { theme, setTheme } = useTheme();
  const onProfilePage = !!useMatch(profilePath);

  const [pinned, setPinned] = useState(false);       // opened by a click
  const [hovered, setHovered] = useState(false);     // opened by hover
  const [showThemes, setShowThemes] = useState(false); // Appearance row expanded
  const ref = useRef(null);
  const open = pinned || hovered;

  const close = useCallback(() => {
    setPinned(false);
    setHovered(false);
    setShowThemes(false);
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (e) => { if (ref.current && !ref.current.contains(e.target)) close(); };
    const onKeyDown = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, close]);

  const onMouseLeave = () => {
    setHovered(false);
    if (!pinned) setShowThemes(false);
  };

  return (
    <div
      className="topbar-user"
      ref={ref}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={onMouseLeave}
    >
      <button
        type="button"
        className={`topbar-link topbar-user-trigger${onProfilePage ? ' active' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (pinned ? close() : setPinned(true))}
      >
        <Icon name="account" />
        <span className="topbar-user-name">{user?.name}</span>
        <span className="topbar-caret" aria-hidden="true" />
      </button>

      {open && (
        <div className="topbar-menu pop-in" role="menu">
          <NavLink to={profilePath} className="topbar-menu-item" role="menuitem" onClick={close}>
            <Icon name="person" /> {t('menu_profile')}
          </NavLink>

          <button
            type="button"
            className="topbar-menu-item"
            role="menuitem"
            aria-expanded={showThemes}
            onClick={() => setShowThemes(v => !v)}
          >
            <Icon name="palette" /> {t('theme_appearance')}
            <span className="topbar-menu-value">{t(`theme_${theme}`)}</span>
            <span className={`topbar-menu-chevron${showThemes ? ' is-open' : ''}`} aria-hidden="true" />
          </button>

          {showThemes && (
            <div className="topbar-menu-sub reveal" role="group" aria-label={t('theme_appearance')}>
              {THEME_OPTIONS.map(opt => {
                const active = theme === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    className={`topbar-menu-item${active ? ' is-selected' : ''}`}
                    role="menuitemradio"
                    aria-checked={active}
                    onClick={() => setTheme(opt.value)}
                  >
                    <Icon name={opt.icon} /> {t(opt.key)}
                    {active && <Icon name="check" className="topbar-menu-check" />}
                  </button>
                );
              })}
            </div>
          )}

          <div className="topbar-menu-sep" role="separator" />

          <button
            type="button"
            className="topbar-menu-item topbar-menu-logout"
            role="menuitem"
            onClick={() => { close(); logout(); }}
          >
            <Icon name="logout" /> {t('logout')}
          </button>
        </div>
      )}
    </div>
  );
}

// The navbar shared by the admin and user layouts, so both always look the same
// in either theme. `children` renders at the right, before the user menu
// (the admin layout puts its report-edition switch there).
export default function Topbar({ navItems, profilePath, homePath, children }) {
  const { t } = useLanguage();

  return (
    <header className="topbar">
      <img src={profinchLogo} alt="Profinch" className="topbar-logo" />
      <NavLink to={homePath} className="topbar-brand">{t('app_name')}</NavLink>

      <nav className="topbar-nav">
        {navItems.map(n => (
          <NavLink key={n.to} to={n.to} className="topbar-link">
            <Icon name={n.icon} /> {t(n.key)}
          </NavLink>
        ))}
      </nav>

      <div className="topbar-right">
        {children}
        <UserMenu profilePath={profilePath} />
      </div>
    </header>
  );
}
