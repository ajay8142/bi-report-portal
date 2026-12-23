// Small, hand-drawn illustrations for otherwise-blank spots (the dashboard's
// widget row, the Settings/Help placeholder pages). Plain inline SVG, not a
// fetched/hot-linked image: it's bundled with the app (so it always renders,
// even on a network that blocks external image CDNs — a real concern for a
// bank back-office tool) and its colours come from the same theme.css tokens
// as everything else, so it re-skins automatically for a different bank
// instead of shipping its own fixed palette.
//
//   <ReportsIllustration />
//   <ComingSoonIllustration />

export function ReportsIllustration({ size = 160 }) {
  return (
    <svg viewBox="0 0 200 160" width={size} height={size * 0.8} role="img" aria-hidden="true">
      <circle cx="100" cy="82" r="70" fill="var(--brand-soft)" />
      <g transform="rotate(-6 100 80)">
        <rect x="55" y="26" width="90" height="112" rx="10" fill="var(--surface)" stroke="var(--border)" strokeWidth="2" />
        <rect x="70" y="44" width="60" height="7" rx="3.5" fill="var(--brand)" opacity="0.55" />
        <rect x="70" y="62" width="48" height="6" rx="3" fill="var(--border-strong)" />
        <rect x="70" y="76" width="56" height="6" rx="3" fill="var(--border-strong)" />
        <rect x="70" y="90" width="38" height="6" rx="3" fill="var(--border-strong)" />
      </g>
      <circle cx="140" cy="118" r="30" fill="var(--brand)" />
      <rect x="126" y="118" width="8" height="16" rx="2" fill="var(--on-brand)" />
      <rect x="138" y="110" width="8" height="24" rx="2" fill="var(--on-brand)" />
      <rect x="150" y="104" width="8" height="30" rx="2" fill="var(--on-brand)" />
      <circle cx="42" cy="36" r="5" fill="var(--brand)" opacity="0.6" />
    </svg>
  );
}

export function ComingSoonIllustration({ size = 160 }) {
  return (
    <svg viewBox="0 0 200 160" width={size} height={size * 0.8} role="img" aria-hidden="true">
      <circle cx="100" cy="82" r="70" fill="var(--brand-soft)" />
      <circle cx="100" cy="84" r="40" fill="var(--surface)" stroke="var(--border-strong)" strokeWidth="3" />
      <line x1="100" y1="84" x2="100" y2="58" stroke="var(--heading)" strokeWidth="4" strokeLinecap="round" />
      <line x1="100" y1="84" x2="118" y2="96" stroke="var(--brand)" strokeWidth="4" strokeLinecap="round" />
      <circle cx="100" cy="84" r="4.5" fill="var(--heading)" />
      <path d="M150 38 l4 10 l10 4 l-10 4 l-4 10 l-4 -10 l-10 -4 l10 -4 Z" fill="var(--brand)" />
      <circle cx="40" cy="122" r="5" fill="var(--brand)" opacity="0.6" />
    </svg>
  );
}
