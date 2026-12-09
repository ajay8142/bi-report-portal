import { useLanguage } from '../../context/LanguageContext';
import './ui.css';

// Loading placeholders: shimmering grey shapes in the layout of what is about
// to appear, so the page doesn't jump (or flash "empty") when data arrives.

// One shimmering bar/block. width/height accept any CSS length.
export function Skeleton({ width = '100%', height = 14, radius, style }) {
  return <span className="sk" style={{ width, height, borderRadius: radius, ...style }} aria-hidden="true" />;
}

const BAR_WIDTHS = ['62%', '48%', '74%', '55%', '68%', '41%'];

// A table with the real header row and `rows` placeholder rows. `headers` are the
// column titles; when `narrowFirst` is set the first column is the narrow,
// centred "S No." column the portal's tables start with.
export function TableSkeleton({ headers = [], rows = 5, narrowFirst = true }) {
  const { t } = useLanguage();
  return (
    <div className="sk-table-wrap" role="status" aria-busy="true">
      <span className="sr-only">{t('loading')}</span>
      <table className="sk-table" aria-hidden="true">
        <thead>
          <tr>
            {headers.map((h, c) => (
              <th key={c} className={narrowFirst && c === 0 ? 'sk-num' : undefined}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }, (_, r) => (
            <tr key={r}>
              {headers.map((_h, c) => (
                <td key={c} className={narrowFirst && c === 0 ? 'sk-num' : undefined}>
                  {narrowFirst && c === 0
                    ? <Skeleton width={16} style={{ margin: '0 auto' }} />
                    : <Skeleton width={BAR_WIDTHS[(r * 2 + c) % BAR_WIDTHS.length]} />}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// A grid of stat-card placeholders (the Dashboard tiles).
export function CardSkeleton({ count = 2 }) {
  const { t } = useLanguage();
  return (
    <div className="sk-cards" role="status" aria-busy="true">
      <span className="sr-only">{t('loading')}</span>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="sk-card" aria-hidden="true">
          <Skeleton width={44} height={44} radius="50%" />
          <Skeleton width={72} height={34} radius="8px" style={{ marginTop: 14 }} />
          <Skeleton width="55%" height={12} style={{ marginTop: 12 }} />
        </div>
      ))}
    </div>
  );
}

// A form-like panel: a few label + field pairs (report parameters, profile).
export function PanelSkeleton({ fields = 4 }) {
  const { t } = useLanguage();
  return (
    <div className="sk-panel" role="status" aria-busy="true">
      <span className="sr-only">{t('loading')}</span>
      <div className="sk-fields" aria-hidden="true">
        {Array.from({ length: fields }, (_, i) => (
          <div key={i}>
            <Skeleton width="38%" height={11} />
            <Skeleton height={38} radius="8px" style={{ marginTop: 8 }} />
          </div>
        ))}
      </div>
    </div>
  );
}
