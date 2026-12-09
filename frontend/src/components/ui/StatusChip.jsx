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
// runs; a run that failed while Debug was on is logged as GENERATE_FAILED /
// PRINT_FAILED so its trace can still be opened.
export function ActionChip({ action }) {
  const { t } = useLanguage();
  if (action === 'GENERATE_FAILED') return <StatusChip tone="danger" icon="warning">{t('action_generate_failed')}</StatusChip>;
  if (action === 'PRINT_FAILED')    return <StatusChip tone="danger" icon="warning">{t('action_print_failed')}</StatusChip>;
  if (action === 'GENERATE')        return <StatusChip tone="success" icon="view">{t('word_generate')}</StatusChip>;
  return <StatusChip tone="info" icon="print">{t('word_print')}</StatusChip>;
}

const FORMAT_TONES = {
  pdf: 'danger', xlsx: 'success', xls: 'success', csv: 'info', html: 'warning', rtf: 'purple', xml: 'teal',
};

// The output format of a run (PDF, XLSX, ...), coloured by family.
export function FormatChip({ format }) {
  return <StatusChip tone={FORMAT_TONES[(format || '').toLowerCase()] || 'neutral'}>{(format || '—').toUpperCase()}</StatusChip>;
}
