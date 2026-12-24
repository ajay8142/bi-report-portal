import { useLanguage } from '../../context/LanguageContext';
import WelcomeHero from '../../components/ui/WelcomeHero';
import UserRestrictions from '../admin/UserRestrictions';

export default function Home() {
  const { t } = useLanguage();

  return (
    <div style={s.page}>
      <WelcomeHero subtitle={t('home_subtitle')} />

      <div style={s.panel}>
        {/* Branch Code and Product Code only — see clientController.getRestrictions,
            which deliberately leaves Account Class out of this display. */}
        <UserRestrictions endpoint="/client/restrictions" defaultOpen />
      </div>
    </div>
  );
}

const s = {
  page:  { padding: '32px' },
  panel: { background: 'var(--surface)', borderRadius: '12px', boxShadow: '0 2px 12px rgba(0,0,0,0.07)', padding: '8px 20px' },
};
