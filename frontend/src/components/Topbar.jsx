import { NavLink } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import profinchLogo from '../assets/profinchlogo.png';
import './Topbar.css';

// The navbar shared by the admin and user layouts, so both always look the same
// in either theme. `children` renders at the right, before the profile link
// (the admin layout puts its report-edition switch there).
export default function Topbar({ navItems, profilePath, children }) {
  const { user, logout } = useAuth();
  const { t } = useLanguage();

  return (
    <header className="topbar">
      <img src={profinchLogo} alt="Profinch" className="topbar-logo" />
      <span className="topbar-brand">{t('app_name')}</span>

      <nav className="topbar-nav">
        {navItems.map(n => (
          <NavLink key={n.to} to={n.to} className="topbar-link">
            <span>{n.icon}</span> {t(n.key)}
          </NavLink>
        ))}
      </nav>

      <div className="topbar-right">
        {children}
        <NavLink to={profilePath} className="topbar-link topbar-profile" title={t('heading_my_profile')}>
          👤 {user?.name}
        </NavLink>
        <button className="topbar-logout" onClick={logout}>{t('logout')}</button>
      </div>
    </header>
  );
}
