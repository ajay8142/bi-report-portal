import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api/axiosInstance';
import toast from 'react-hot-toast';
import { useReportEngine } from '../../context/ReportEngineContext';
import { useLanguage } from '../../context/LanguageContext';
import { useAuth } from '../../context/AuthContext';
import Icon from '../../components/ui/Icon';
import ActivityFeed from '../../components/ui/ActivityFeed';
import { ReportsIllustration } from '../../components/ui/Illustration';
import { CardSkeleton } from '../../components/ui/Skeleton';

// `new Date()` in the browser always reports the viewer's own device clock —
// i.e. whatever timezone their OS is set to — never the server's or any one
// fixed country's time. A user in Hanoi and a user in Lagos each get "Good
// morning"/"afternoon"/"evening" matched to the morning/afternoon/evening
// where *they* are, automatically, with no timezone lookup or user setting
// needed: nothing server-side is involved in this at all.
function greetingKey() {
  const hour = new Date().getHours();
  if (hour < 12) return 'greeting_morning';
  if (hour < 17) return 'greeting_afternoon';
  return 'greeting_evening';
}

export default function Dashboard() {
  const { engine } = useReportEngine();
  const { t } = useLanguage();
  const { user } = useAuth();
  const [data, setData] = useState({ totalClients: 0, totalReports: 0 });
  const [recent, setRecent] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!engine) return;
    Promise.resolve()
      .then(() => setLoading(true))
      .then(() => Promise.all([api.get('/admin/dashboard'), api.get('/admin/dashboard/activity')]))
      .then(([dash, act]) => { setData(dash.data.data); setRecent(act.data.data.recent); })
      .catch(() => toast.error(t('toast_dashboard_failed')))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only re-run on edition switch
  }, [engine]);

  // Browser's own locale, same reasoning as greetingKey().
  const today = new Date().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

  return (
    <div style={s.page}>
      <div style={s.topRow}>
        <h2 style={s.heading}>{t('dashboard_heading')}</h2>
        <div style={s.greeting}>{t(greetingKey(), { name: user?.name || '' })} · {today}</div>
      </div>

      {loading ? <CardSkeleton count={3} /> : (
        <div style={s.feed}>
          <div style={s.topWidgets}>
            {/* Stats widget */}
            <div style={s.widget}>
              <h3 style={s.widgetHead}>{t('dashboard_overview_title')}</h3>
              <div style={s.statRow}>
                <div style={s.statIcon}><Icon name="report" size={20} /></div>
                <div>
                  <div style={s.statValue}>{data.totalReports}</div>
                  <div style={s.statLabel}>{t('card_total_reports')}</div>
                </div>
              </div>
              <div style={s.statDivider} />
              <div style={s.statRow}>
                <div style={s.statIcon}><Icon name="users" size={20} /></div>
                <div>
                  <div style={s.statValue}>{data.totalClients}</div>
                  <div style={s.statLabel}>{t('card_total_clients')}</div>
                </div>
              </div>
            </div>

            {/* Illustration widget — the page's own nav links already live in
                the sidebar, so this slot is just a bit of visual interest
                instead of a second, redundant copy of them. */}
            <div style={{ ...s.widget, ...s.illustrationWidget }}>
              <ReportsIllustration size={140} />
              <p style={s.illustrationCaption}>{t('dashboard_subtitle')}</p>
            </div>
          </div>

          {/* Recent Activity widget — full width */}
          <div style={s.widget}>
            <div style={s.cardHeadRow}>
              <h3 style={s.widgetHead}>{t('dashboard_activity_title')}</h3>
              <Link to="/admin/logs" style={s.viewAll}>{t('dashboard_view_all')}</Link>
            </div>
            <ActivityFeed items={recent} emptyHint={t('dashboard_activity_empty')} />
          </div>
        </div>
      )}
    </div>
  );
}

const s = {
  page:           { padding: '32px' },
  topRow:         { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '16px', flexWrap: 'wrap', marginBottom: '20px' },
  heading:        { fontSize: '22px', fontWeight: 700, margin: 0, color: 'var(--heading)' },
  greeting:       { fontSize: '13px', color: 'var(--text-3)' },

  feed:           { display: 'flex', flexDirection: 'column', gap: '20px' },
  topWidgets:     { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(260px,1fr))', gap: '20px' },
  widget:         { background: 'var(--surface)', border: '1px solid var(--border-soft)', borderRadius: '10px', padding: '20px 22px' },
  widgetHead:     { fontSize: '13px', fontWeight: 600, color: 'var(--text-3)', margin: '0 0 14px' },

  statRow:        { display: 'flex', alignItems: 'center', gap: '14px' },
  statIcon:       { display: 'inline-grid', placeItems: 'center', width: '40px', height: '40px', borderRadius: '8px', background: 'var(--brand-soft)', color: 'var(--link)', flexShrink: 0 },
  statValue:      { fontSize: '22px', fontWeight: 800, color: 'var(--heading)', lineHeight: 1.1 },
  statLabel:      { fontSize: '12px', color: 'var(--text-3)' },
  statDivider:    { height: '1px', background: 'var(--border-soft)', margin: '14px 0' },

  illustrationWidget:  { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center' },
  illustrationCaption: { fontSize: '13px', color: 'var(--text-3)', margin: '8px 0 0' },

  cardHeadRow:    { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' },
  viewAll:        { fontSize: '12px', fontWeight: 600, color: 'var(--link)', textDecoration: 'none' },
};
