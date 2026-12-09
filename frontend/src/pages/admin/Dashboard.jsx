import { useEffect, useState } from 'react';
import api from '../../api/axiosInstance';
import toast from 'react-hot-toast';
import { useReportEngine } from '../../context/ReportEngineContext';
import { useLanguage } from '../../context/LanguageContext';
import Icon from '../../components/ui/Icon';
import { CardSkeleton } from '../../components/ui/Skeleton';

export default function Dashboard() {
  const { engine } = useReportEngine();
  const { t } = useLanguage();
  const [data, setData]     = useState({ totalClients:0, totalReports:0 });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!engine) return;
    Promise.resolve()
      .then(() => setLoading(true))
      .then(() => api.get('/admin/dashboard'))
      .then(r => setData(r.data.data))
      .catch(() => toast.error(t('toast_dashboard_failed')))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only re-run on edition switch
  }, [engine]);

  const cards = [
    { label: t('card_total_reports'), value: data.totalReports, edge:'var(--brand)',        text:'var(--link)',         tint:'var(--brand-soft)',      icon:'report' },
    { label: t('card_total_clients'), value: data.totalClients, edge:'var(--brand-purple)', text:'var(--brand-purple)', tint:'var(--tone-purple-bg)', icon:'users'  },
  ];

  return (
    <div style={s.page}>
      <h2 style={s.heading}>{t('dashboard_heading')}</h2>

      <div style={s.hero}>
        <div style={s.heroText}>
          <h1 style={s.heroTitle}>{t('dashboard_hero_title')}</h1>
          <p style={s.heroSubtitle}>{t('dashboard_hero_subtitle')}</p>
        </div>
      </div>

      {loading ? <CardSkeleton count={cards.length} /> : (
        <div style={s.grid}>
          {cards.map(c => (
            <div key={c.label} className="lift" style={{ ...s.card, borderTop:`4px solid ${c.edge}` }}>
              <div style={{ ...s.icon, background: c.tint, color: c.text }}><Icon name={c.icon} size={26} /></div>
              <div style={{ ...s.val, color: c.text }}>{c.value}</div>
              <div style={s.lbl}>{c.label}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const s = {
  page:          { padding:'32px' },
  heading:       { fontSize:'22px', fontWeight:700, marginBottom:'24px', color:'var(--heading)' },
  hero:          { background:'linear-gradient(135deg, var(--brand) 0%, var(--nav-bg) 100%)', borderRadius:'14px', padding:'32px', marginBottom:'28px', color:'#fff', boxShadow:'0 4px 18px rgba(0,112,184,0.25)', textAlign:'center' },
  heroText:      { maxWidth:'760px', margin:'0 auto' },
  heroTitle:     { fontSize:'26px', fontWeight:800, margin:'0 0 10px', color:'#fff' },
  heroSubtitle:  { fontSize:'15px', lineHeight:1.6, margin:0, color:'rgba(255,255,255,0.88)' },
  grid:    { display:'grid', gridTemplateColumns:'repeat(auto-fill,minmax(200px,1fr))', gap:'20px' },
  card:    { background:'var(--surface)', borderRadius:'10px', padding:'24px', boxShadow:'0 2px 12px rgba(0,0,0,0.08)', textAlign:'center' },
  icon:    { display:'inline-grid', placeItems:'center', width:'52px', height:'52px', borderRadius:'50%', marginBottom:'6px' },
  val:     { fontSize:'40px', fontWeight:800, margin:'4px 0' },
  lbl:     { color:'var(--text-3)', fontSize:'14px', fontWeight:500 },
};
