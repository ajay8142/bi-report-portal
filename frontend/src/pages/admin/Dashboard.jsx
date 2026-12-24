import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api/axiosInstance';
import toast from 'react-hot-toast';
import { useReportEngine } from '../../context/ReportEngineContext';
import { useLanguage } from '../../context/LanguageContext';
import Icon from '../../components/ui/Icon';
import ActivityFeed from '../../components/ui/ActivityFeed';
import WelcomeHero from '../../components/ui/WelcomeHero';
import { CardSkeleton } from '../../components/ui/Skeleton';

export default function Dashboard() {
  const { engine } = useReportEngine();
  const { t } = useLanguage();
  const [data, setData] = useState({ totalClients: 0, totalReports: 0 });
  const [recent, setRecent] = useState([]);
  const [recentCount, setRecentCount] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!engine) return;
    Promise.resolve()
      .then(() => setLoading(true))
      .then(() => Promise.all([api.get('/admin/dashboard'), api.get('/admin/dashboard/activity')]))
      .then(([dash, act]) => {
        setData(dash.data.data);
        setRecent(act.data.data.recent);
        // Last-7-days report runs — same window the activity feed/trend query
        // covers (see adminController.getDashboardActivity).
        setRecentCount(act.data.data.trend.reduce((sum, d) => sum + d.count, 0));
      })
      .catch(() => toast.error(t('toast_dashboard_failed')))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only re-run on edition switch
  }, [engine]);

  const stats = [
    { key: 'reports',  icon: 'report',  value: data.totalReports, label: t('card_total_reports') },
    { key: 'clients',  icon: 'users',   value: data.totalClients, label: t('card_total_clients') },
    { key: 'activity', icon: 'history', value: recentCount,       label: t('dashboard_activity_title') },
  ];

  return (
    <div style={s.page}>
      <WelcomeHero subtitle={t('dashboard_subtitle')} />

      {loading ? <CardSkeleton count={3} /> : (
        <div style={s.feed}>
          <div style={s.statsRow}>
            {stats.map(st => (
              <div key={st.key} style={s.statCard}>
                <div style={s.statIcon}><Icon name={st.icon} size={20} /></div>
                <div>
                  <div style={s.statValue}>{st.value}</div>
                  <div style={s.statLabel}>{st.label}</div>
                </div>
              </div>
            ))}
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

  feed:           { display: 'flex', flexDirection: 'column', gap: '20px' },
  statsRow:       { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: '16px' },
  statCard:       { display: 'flex', alignItems: 'center', gap: '14px', background: 'var(--surface)', border: '1px solid var(--border-soft)', borderRadius: '10px', padding: '18px 20px' },
  statIcon:       { display: 'inline-grid', placeItems: 'center', width: '40px', height: '40px', borderRadius: '8px', background: 'var(--brand-soft)', color: 'var(--link)', flexShrink: 0 },
  statValue:      { fontSize: '22px', fontWeight: 800, color: 'var(--heading)', lineHeight: 1.1 },
  statLabel:      { fontSize: '12px', color: 'var(--text-3)' },

  widget:         { background: 'var(--surface)', border: '1px solid var(--border-soft)', borderRadius: '10px', padding: '20px 22px' },
  widgetHead:     { fontSize: '13px', fontWeight: 600, color: 'var(--text-3)', margin: '0 0 14px' },
  cardHeadRow:    { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' },
  viewAll:        { fontSize: '12px', fontWeight: 600, color: 'var(--link)', textDecoration: 'none' },
};
