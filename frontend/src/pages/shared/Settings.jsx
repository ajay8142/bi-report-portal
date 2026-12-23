import { useLanguage } from '../../context/LanguageContext';
import EmptyState from '../../components/ui/EmptyState';
import { ComingSoonIllustration } from '../../components/ui/Illustration';

// Shared by the admin and user layouts, same as Profile.jsx — no settings
// of its own yet, just holding the sidebar slot for when there are some.
export default function Settings() {
  const { t } = useLanguage();
  return (
    <div style={{ padding: '32px' }}>
      <h2 style={{ fontSize: '22px', fontWeight: 700, color: 'var(--heading)', marginBottom: '24px' }}>
        {t('nav_settings')}
      </h2>
      <EmptyState illustration={<ComingSoonIllustration />} title={t('coming_soon_title')} hint={t('coming_soon_settings_hint')} />
    </div>
  );
}
