import { useState } from 'react';
import { useLanguage } from '../../context/LanguageContext';

const TABS = [
  { key: 'user', labelKey: 'tab_user_maintenance' },
  { key: 'role', labelKey: 'tab_role_maintenance' },
];

export default function UserRoleManagement() {
  const { t } = useLanguage();
  const [activeTab, setActiveTab] = useState('user');

  return (
    <div style={s.page}>
      <h2 style={s.heading}>{t('heading_user_role_management')}</h2>

      <div style={s.tabBar}>
        {TABS.map(tab => (
          <button
            key={tab.key}
            type="button"
            style={{ ...s.tabBtn, ...(activeTab === tab.key ? s.tabBtnActive : null) }}
            onClick={() => setActiveTab(tab.key)}
          >
            {t(tab.labelKey)}
          </button>
        ))}
      </div>

      <div style={s.tabPanel}>
        {t(TABS.find(tab => tab.key === activeTab).labelKey)}
      </div>
    </div>
  );
}

const s = {
  page:         { padding:'32px' },
  heading:      { fontSize:'22px', fontWeight:700, color:'var(--heading)', margin:'0 0 24px' },
  tabBar:       { display:'flex', gap:'8px', borderBottom:'1px solid var(--border)', marginBottom:'24px' },
  tabBtn:       { padding:'10px 20px', background:'none', border:'none', borderBottom:'2px solid transparent', cursor:'pointer', fontSize:'14px', fontWeight:600, color:'var(--text-muted)' },
  tabBtnActive: { color:'var(--brand)', borderBottomColor:'var(--brand)' },
  tabPanel:     { background:'var(--surface)', borderRadius:'10px', padding:'32px', boxShadow:'0 2px 10px rgba(0,0,0,0.08)', fontSize:'15px', fontWeight:600, color:'var(--heading)' },
};
