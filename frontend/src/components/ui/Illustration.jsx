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
//   <BankIllustration />
//   <OfficeBuildingIllustration />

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

// Classical-building silhouette (columns + pediment) — the dashboard welcome
// banner's decorative watermark. Low-opacity brand tint, meant to bleed off
// the banner's edge rather than sit as a standalone centred icon like the
// other two illustrations above.
export function BankIllustration({ size = 220 }) {
  return (
    <svg viewBox="0 0 260 160" width={size} height={size * (160 / 260)} role="img" aria-hidden="true">
      <g opacity="0.22" fill="var(--brand)">
        <polygon points="130,14 210,62 50,62" />
        <rect x="40" y="62" width="180" height="10" />
        <rect x="63" y="78" width="14" height="60" />
        <rect x="93" y="78" width="14" height="60" />
        <rect x="123" y="78" width="14" height="60" />
        <rect x="153" y="78" width="14" height="60" />
        <rect x="183" y="78" width="14" height="60" />
        <rect x="34" y="144" width="192" height="12" rx="2" />
      </g>
      <circle cx="130" cy="8" r="5" fill="var(--brand-strong)" opacity="0.55" />
    </svg>
  );
}

// Modern glass office tower — the login page's background scenery. Two
// stacked rects (a shorter tower behind, a taller one in front) with a
// generated window grid, so it reads as a bank/corporate HQ photo without
// actually being one (same bundled-SVG reasoning as the rest of this file).
export function OfficeBuildingIllustration({ size = 320 }) {
  const front = { x: 130, y: 40, w: 190, h: 540 };
  const back  = { x: 20,  y: 170, w: 120, h: 410 };

  const frontWindows = makeWindowGrid(front, { rows: 16, cols: 5, winW: 22, winH: 16, gapX: 8, gapY: 10, marginX: 18, marginY: 22 });
  const backWindows  = makeWindowGrid(back,  { rows: 11, cols: 3, winW: 20, winH: 14, gapX: 8, gapY: 10, marginX: 14, marginY: 20 });

  return (
    <svg viewBox="0 0 360 620" width={size} height={size * (620 / 360)} role="img" aria-hidden="true">
      <rect x={back.x} y={back.y} width={back.w} height={back.h} fill="var(--chrome-bg)" opacity="0.14" />
      {backWindows.map((w, i) => (
        <rect key={`b${i}`} x={w.x} y={w.y} width={w.w} height={w.h} fill="var(--chrome-bg)" opacity="0.28" />
      ))}

      <rect x={front.x} y={front.y} width={front.w} height={front.h} fill="var(--brand)" opacity="0.16" stroke="var(--chrome-bg)" strokeOpacity="0.35" strokeWidth="2" />
      <rect x={front.x - 6} y={front.y - 10} width={front.w + 12} height="10" fill="var(--chrome-bg)" opacity="0.3" />
      {frontWindows.map((w, i) => (
        <rect key={`f${i}`} x={w.x} y={w.y} width={w.w} height={w.h} fill="var(--brand-strong)" opacity="0.4" />
      ))}
    </svg>
  );
}

function makeWindowGrid(tower, { rows, cols, winW, winH, gapX, gapY, marginX, marginY }) {
  const startX = tower.x + marginX;
  const startY = tower.y + marginY;
  const out = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      out.push({ x: startX + c * (winW + gapX), y: startY + r * (winH + gapY), w: winW, h: winH });
    }
  }
  return out;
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
