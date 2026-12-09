import Icon from './Icon';
import './ui.css';

// Text with an icon in front of it: breadcrumb steps and the name cells of the
// module / report / user tables.
//
//   <IconLabel icon="folder" tone="brand">{mod.displayName}</IconLabel>
export default function IconLabel({ icon, tone = 'muted', children }) {
  return (
    <span className={`icon-label icon-label--${tone}`}>
      <Icon name={icon} />
      {children}
    </span>
  );
}
