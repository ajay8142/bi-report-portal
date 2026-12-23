import Icon from './Icon';
import './ui.css';

// What to show instead of a blank table or a bare "No data" line: an icon, what is
// missing, a hint about what to do, and optionally one button to do it.
//
//   <EmptyState icon="inbox" title={t('msg_no_report_history')} hint={t('empty_hint_history')} />
//   <EmptyState icon="searchOff" title={...} action={<button className="btn btn--ghost" ...>Clear search</button>} />
//
// `bare` drops the card (use it when already inside a panel). `illustration`
// swaps the small icon circle for a bigger hand-drawn SVG (see
// Illustration.jsx) — used on pages that are otherwise genuinely blank
// (Settings, Help), where a plain icon reads as sparse.
export default function EmptyState({ icon = 'inbox', tone = 'brand', title, hint, action, bare = false, illustration }) {
  return (
    <div className={`empty${bare ? ' empty--bare' : ''}`} role="status">
      {illustration ? <div className="empty__illustration">{illustration}</div> : (
        <div className={`empty__icon empty__icon--${tone}`}>
          <Icon name={icon} size={30} />
        </div>
      )}
      <div className="empty__title">{title}</div>
      {hint && <div className="empty__hint">{hint}</div>}
      {action && <div className="empty__action">{action}</div>}
    </div>
  );
}
