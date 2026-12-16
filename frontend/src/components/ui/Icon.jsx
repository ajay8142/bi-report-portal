// The portal's icons: the same emoji it has always used, behind one name-based
// component so every place that shows an icon (navbar, breadcrumbs, chips, empty
// states, buttons) takes it from this one table.
//
//   <Icon name="folder" />          inherits the surrounding text size
//   <Icon name="warning" size={30} /> explicit px size (used in empty states, tiles)
//
// To change an icon everywhere, change it here.
const GLYPHS = {
  account:     '👤',
  add:         '+',
  assign:      '🔗',
  back:        '←',
  block:       '🚫',
  branch:      '🏦',
  bug:         '🐞',
  chart:       '📊',
  check:       '✓',
  chevron:     '›',
  dark:        '🌙',
  dashboard:   '📊',
  download:    '⬇',
  folder:      '📁',
  folderEmpty: '📂',
  folderOpen:  '📂',
  history:     '🕒',
  historyAlt:  '🕓',
  inbox:       '📭',
  light:       '☀️',
  lock:        '🔒',
  logout:      '🚪',
  palette:     '🎨',
  person:      '👤',
  personAdd:   '👤',
  personOff:   '👤',
  print:       '🖨',
  refresh:     '↻',
  report:      '📄',
  shield:      '🛡️',
  searchOff:   '🔍',
  tune:        '⚙️',
  users:       '👥',
  view:        '👁',
  warning:     '⚠️',
};

// Arrows that point "back": mirror them in right-to-left languages (see ui.css).
const MIRRORED = new Set(['back']);

export default function Icon({ name, size, className = '', style }) {
  const glyph = GLYPHS[name];
  if (!glyph) return null;
  const classes = [className, MIRRORED.has(name) ? 'icon-flip' : ''].filter(Boolean).join(' ');
  return (
    <span
      className={classes || undefined}
      aria-hidden="true"
      style={{ ...(typeof size === 'number' ? { fontSize: size } : null), flexShrink: 0, ...style }}
    >
      {glyph}
    </span>
  );
}
