import { useLanguage } from '../../context/LanguageContext';
import UserRestrictions from '../admin/UserRestrictions';

export default function Home() {
  const { t } = useLanguage();

  return (
    <div style={s.page}>
      <h2 style={s.heading}>{t('heading_home')}</h2>

      <div style={s.panel}>
        {/* Branch Code and Product Code only — see clientController.getRestrictions,
            which deliberately leaves Account Class out of this display. */}
        <UserRestrictions endpoint="/client/restrictions" defaultOpen />
      </div>
    </div>
  );
}

const s = {
  page:    { padding: '32px' },
  heading: { margin: '0 0 20px', fontSize: '22px', fontWeight: 700, color: 'var(--heading)' },
  panel:   { background: 'var(--surface)', borderRadius: '12px', boxShadow: '0 2px 12px rgba(0,0,0,0.07)', padding: '8px 20px' },
};
