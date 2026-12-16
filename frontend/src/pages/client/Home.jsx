import { useLanguage } from '../../context/LanguageContext';
import { useBranch } from '../../context/BranchContext';
import UserRestrictions from '../admin/UserRestrictions';

export default function Home() {
  const { t } = useLanguage();
  const { homeBranch, currentBranch, roles, loaded } = useBranch() || {};

  return (
    <div style={s.page}>
      <h2 style={s.heading}>{t('heading_home')}</h2>

      {loaded && (
        <div style={s.grid}>
          <div style={s.card}>
            <div style={s.cardLabel}>{t('home_current_branch')}</div>
            <div style={s.cardValue}>{currentBranch || '—'}</div>
          </div>
          <div style={s.card}>
            <div style={s.cardLabel}>{t('home_home_branch')}</div>
            <div style={s.cardValue}>{homeBranch || '—'}</div>
          </div>
          <div style={s.card}>
            <div style={s.cardLabel}>{t('home_roles_title')}</div>
            <div style={s.rolesWrap}>
              {roles?.length
                ? roles.map(r => <span key={r} style={s.roleChip}>{r}</span>)
                : <span style={s.cardValue}>—</span>}
            </div>
          </div>
        </div>
      )}

      {loaded && (
        <div style={s.panel}>
          {/* Account Class depends on the current branch (P_CURR_BRANCH) — keying
              by currentBranch remounts this on every switch, so it re-calls
              /client/restrictions (and so the restriction packages) instead of
              showing the previous branch's allowed values. */}
          <UserRestrictions key={currentBranch} endpoint="/client/restrictions" defaultOpen />
        </div>
      )}
    </div>
  );
}

const s = {
  page:      { padding: '32px' },
  heading:   { margin: '0 0 20px', fontSize: '22px', fontWeight: 700, color: 'var(--heading)' },
  grid:      { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px', marginBottom: '24px' },
  card:      { background: 'var(--surface)', borderRadius: '12px', boxShadow: '0 2px 12px rgba(0,0,0,0.07)', padding: '18px 20px' },
  cardLabel: { fontSize: '12px', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.03em', marginBottom: '8px' },
  cardValue: { fontSize: '20px', fontWeight: 700, color: 'var(--heading)' },
  rolesWrap: { display: 'flex', flexWrap: 'wrap', gap: '6px' },
  roleChip:  { padding: '4px 10px', borderRadius: '999px', background: 'var(--brand-soft)', color: 'var(--brand-strong)', fontSize: '12px', fontWeight: 600 },
  panel:     { background: 'var(--surface)', borderRadius: '12px', boxShadow: '0 2px 12px rgba(0,0,0,0.07)', padding: '8px 20px' },
};
