import { useLanguage } from '../../context/LanguageContext';
import Icon from './Icon';
import './ui.css';

// A small pill for a status or a kind of value. The colour comes from a tone
// (see the --tone-* tokens in theme.css, which adapt to light/dark):
//
//   <StatusChip tone="success" dot>Active</StatusChip>
//   <StatusChip tone="danger" icon="warning">Generate failed</StatusChip>
//
// `dot` puts a coloured dot before the text (good for on/off states);
// `icon` puts an icon there instead.
export default function StatusChip({ tone = 'neutral', icon, dot = false, children }) {
  return (
    <span className={`chip chip--${tone}`}>
      {dot && <span className="chip__dot" aria-hidden="true" />}
      {icon && <Icon name={icon} />}
      {children}
    </span>
  );
}

// What a row in Report Logs / Report History did. GENERATE / PRINT are normal
// runs, told apart by their icon rather than a colour — only a run that
// failed while Debug was on (logged as GENERATE_FAILED / PRINT_FAILED, so its
// trace can still be opened) is worth flagging in red.
export function ActionChip({ action }) {
  const { t } = useLanguage();
  if (action === 'GENERATE_FAILED') return <StatusChip tone="danger" icon="warning">{t('action_generate_failed')}</StatusChip>;
  if (action === 'PRINT_FAILED')    return <StatusChip tone="danger" icon="warning">{t('action_print_failed')}</StatusChip>;
  if (action === 'GENERATE')        return <StatusChip tone="neutral" icon="view">{t('word_generate')}</StatusChip>;
  return <StatusChip tone="neutral" icon="print">{t('word_print')}</StatusChip>;
}

// The output format of a run (PDF, XLSX, ...). Same neutral chip for every
// format — the format isn't a status, so it doesn't need its own colour.
export function FormatChip({ format }) {
  return <StatusChip tone="neutral">{(format || '—').toUpperCase()}</StatusChip>;
}
