import { useLanguage } from '../../context/LanguageContext';
import { useAuth } from '../../context/AuthContext';
import Icon from './Icon';
import { BankIllustration } from './Illustration';

// The welcome banner shared by the admin Dashboard and the client Home page,
// so both landing pages read as one product: gradient card, name, a
// page-specific subtitle, the building watermark, and today's date pinned to
// the bottom-right corner.
export default function WelcomeHero({ subtitle }) {
  const { t } = useLanguage();
  const { user } = useAuth();

  // Browser's own locale/clock — reads the viewer's own device date, not the
  // server's or any one fixed country's.
  const today = new Date().toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

  return (
    <div style={s.hero}>
      <div style={s.heroWelcome}>{t('dashboard_welcome')}</div>
      <div style={s.heroName}>{user?.name}</div>
      <div style={s.heroSubtitle}>{subtitle}</div>

      {/* Logo top-right, date pinned to the card's bottom-right corner —
          positioned independently so neither depends on the card's height. */}
      <div style={s.heroArt}><BankIllustration size={140} /></div>
      <div style={s.heroDate}><Icon name="calendar" size={13} /> {today}</div>
    </div>
  );
}

const s = {
  hero:         { position: 'relative', overflow: 'hidden', borderRadius: '14px', padding: '24px 32px', marginBottom: '24px', background: 'linear-gradient(135deg, var(--brand-soft) 0%, var(--surface) 75%)', border: '1px solid var(--border-soft)' },
  heroWelcome:  { position: 'relative', fontSize: '14px', fontWeight: 600, color: 'var(--text-3)' },
  heroName:     { position: 'relative', fontSize: '26px', fontWeight: 800, color: 'var(--heading)', margin: '2px 0 8px' },
  heroSubtitle: { position: 'relative', fontSize: '14px', color: 'var(--text-3)', maxWidth: '420px' },
  heroArt:      { position: 'absolute', insetInlineEnd: '28px', top: '6px', pointerEvents: 'none' },
  heroDate:     { position: 'absolute', insetInlineEnd: '20px', bottom: '14px', display: 'flex', alignItems: 'center', gap: '6px', padding: '6px 12px', background: 'var(--surface)', borderRadius: '999px', fontSize: '12px', fontWeight: 600, color: 'var(--text-3)', boxShadow: '0 2px 8px rgba(0,0,0,0.06)' },
};
