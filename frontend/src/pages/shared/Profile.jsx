import { useState, useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { useTheme } from '../../context/ThemeContext';
import api from '../../api/axiosInstance';
import toast from 'react-hot-toast';

// Shared by the admin (/admin/profile) and user (/client/profile) layouts.

const THEME_OPTIONS = [
  { value: 'light', icon: '☀️', key: 'theme_light' },
  { value: 'dark',  icon: '🌙', key: 'theme_dark'  },
];

// What each option looks like, drawn with fixed colours (not theme variables) so
// every tile always depicts its own theme. Values mirror theme.css.
const PREVIEW_COLORS = {
  light: { nav: '#1E3A5F', page: '#f0f2f5', surface: '#ffffff' },
  dark:  { nav: '#0F2439', page: '#0B1623', surface: '#13263B' },
};

function ThemePreview({ variant }) {
  const c = PREVIEW_COLORS[variant];
  return (
    <span style={{ ...s.preview, background: c.page }} aria-hidden="true">
      <span style={{ ...s.previewNav, background: c.nav }}>
        <span style={{ ...s.previewDash, width: '18px', background: '#FFFFFF', boxShadow: '0 3px 0 #63B3ED' }} />
        <span style={{ ...s.previewDash, background: '#A0AEC0' }} />
        <span style={{ ...s.previewDash, background: '#A0AEC0' }} />
      </span>
      <span style={{ ...s.previewCard, background: c.surface }} />
    </span>
  );
}

export default function Profile() {
  const { logout, updateUser } = useAuth();
  const { t } = useLanguage();
  const { theme, setTheme } = useTheme();
  const [profile, setProfile] = useState(null);
  const [showPwd, setShowPwd] = useState(false);
  const { register, handleSubmit, reset, formState: { errors } } = useForm();

  useEffect(() => {
    api.get('/auth/profile')
      .then(r => {
        setProfile(r.data.data);
        // Keeps the portal's UI/report language in sync if an admin changed it
        // for this user since they last logged in.
        updateUser({ language: r.data.data.language });
      })
      .catch(() => toast.error(t('toast_load_profile_failed')));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount
  }, []);

  const onChangePwd = async (data) => {
    if (data.newPassword !== data.confirmPassword)
      return toast.error(t('toast_passwords_mismatch'));
    try {
      await api.put('/auth/change-password', {
        currentPassword: data.currentPassword,
        newPassword: data.newPassword,
      });
      toast.success(t('toast_password_updated_success'));
      setShowPwd(false);
      reset();
    } catch (err) {
      toast.error(err.response?.data?.message || t('toast_password_update_failed'));
    }
  };

  if (!profile) return <div style={s.page}><p>{t('loading')}</p></div>;

  return (
    <div style={s.page}>
      <h2 style={s.heading}>{t('heading_my_profile')}</h2>

      <div style={s.card}>
        <div style={s.avatarWrap}>
          <div style={s.avatar}>{profile.NAME?.[0]?.toUpperCase()}</div>
        </div>
        <div style={s.infoGrid}>
          <div style={s.infoItem}>
            <span style={s.infoLabel}>{t('full_name')}</span>
            <span style={s.infoVal}>{profile.NAME}</span>
          </div>
          <div style={s.infoItem}>
            <span style={s.infoLabel}>{t('email')}</span>
            <span style={s.infoVal}>{profile.EMAIL}</span>
          </div>
          <div style={s.infoItem}>
            <span style={s.infoLabel}>{t('role')}</span>
            <span style={{ ...s.badge, background:'#e3f2fd', color:'#1565c0' }}>{profile.ROLE === 'CLIENT' ? 'USER' : profile.ROLE}</span>
          </div>
          <div style={s.infoItem}>
            <span style={s.infoLabel}>{t('report_language')}</span>
            <span style={s.infoVal}>{t(`lang_name_${(profile.language || 'en').toLowerCase()}`)}</span>
          </div>
          <div style={s.infoItem}>
            <span style={s.infoLabel}>{t('member_since')}</span>
            <span style={s.infoVal}>{new Date(profile.CREATED_AT).toLocaleDateString()}</span>
          </div>
        </div>
        <div style={s.actions}>
          <button style={s.pwdBtn} onClick={() => setShowPwd(!showPwd)}>
            {showPwd ? t('cancel') : `🔒 ${t('change_password')}`}
          </button>
          <button style={s.logoutBtn} onClick={logout}>{t('logout')}</button>
        </div>
      </div>

      <div style={s.formCard}>
        <h3 style={s.formTitle}>{t('theme_appearance')}</h3>
        <p style={s.themeHint}>{t('theme_appearance_desc')}</p>
        <div role="radiogroup" aria-label={t('theme_appearance')} style={s.themeRow}>
          {THEME_OPTIONS.map(opt => {
            const active = theme === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setTheme(opt.value)}
                style={{ ...s.themeOpt, ...(active ? s.themeOptActive : null) }}
              >
                <ThemePreview variant={opt.value} />
                <span style={s.themeLabel}>
                  <span>{opt.icon} {t(opt.key)}</span>
                  {active && <span style={s.themeCheck}>✓</span>}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {showPwd && (
        <div style={s.formCard}>
          <h3 style={s.formTitle}>{t('change_password')}</h3>
          <form onSubmit={handleSubmit(onChangePwd)}>
            <div style={s.formRow}>
              <div style={s.field}>
                <label style={s.label}>{t('current_password')} *</label>
                <input style={s.input} type="password" {...register('currentPassword', { required: t('validation_required') })} />
                {errors.currentPassword && <span style={s.err}>{errors.currentPassword.message}</span>}
              </div>
              <div style={s.field}>
                <label style={s.label}>{t('new_password')} *</label>
                <input style={s.input} type="password" {...register('newPassword', {
                  required: t('validation_required'),
                  pattern: { value: /^(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*]).{8,}$/, message: t('validation_password_complexity') }
                })} />
                {errors.newPassword && <span style={s.err}>{errors.newPassword.message}</span>}
              </div>
              <div style={s.field}>
                <label style={s.label}>{t('confirm_password')} *</label>
                <input style={s.input} type="password" {...register('confirmPassword', { required: t('validation_required') })} />
                {errors.confirmPassword && <span style={s.err}>{errors.confirmPassword.message}</span>}
              </div>
            </div>
            <button style={s.submitBtn} type="submit">{t('update_password')}</button>
          </form>
        </div>
      )}
    </div>
  );
}

const s = {
  page:      { padding:'32px', maxWidth:'800px', margin:'0 auto', display:'flex', flexDirection:'column', alignItems:'center' },
  heading:   { fontSize:'22px', fontWeight:700, color:'var(--heading)', marginBottom:'24px', textAlign:'center', width:'100%' },
  card:      { background:'var(--surface)', borderRadius:'12px', padding:'32px', boxShadow:'0 2px 12px rgba(0,0,0,0.08)', width:'100%' },
  avatarWrap:{ textAlign:'center', marginBottom:'24px' },
  avatar:    { width:'80px', height:'80px', borderRadius:'50%', background:'#1976d2', color:'#fff', display:'inline-flex', alignItems:'center', justifyContent:'center', fontSize:'36px', fontWeight:700 },
  infoGrid:  { display:'grid', gridTemplateColumns:'1fr 1fr', gap:'20px', marginBottom:'24px' },
  infoItem:  { display:'flex', flexDirection:'column', gap:'4px' },
  infoLabel: { fontSize:'12px', color:'var(--text-muted)', fontWeight:600, textTransform:'uppercase', letterSpacing:'0.5px' },
  infoVal:   { fontSize:'16px', color:'var(--heading)', fontWeight:500 },
  badge:     { display:'inline-block', padding:'4px 12px', borderRadius:'20px', fontSize:'13px', fontWeight:600 },
  actions:   { display:'flex', gap:'12px' },
  pwdBtn:    { padding:'10px 20px', background:'#1976d2', color:'#fff', border:'none', borderRadius:'8px', cursor:'pointer', fontWeight:600 },
  logoutBtn: { padding:'10px 20px', background:'#fce4ec', color:'#c62828', border:'none', borderRadius:'8px', cursor:'pointer', fontWeight:600 },
  formCard:  { background:'var(--surface)', borderRadius:'12px', padding:'28px', boxShadow:'0 2px 12px rgba(0,0,0,0.08)', marginTop:'24px', width:'100%' },
  formTitle: { margin:'0 0 20px', fontSize:'16px', fontWeight:700, color:'var(--heading)' },
  formRow:   { display:'flex', gap:'16px', flexWrap:'wrap', marginBottom:'16px' },
  field:     { flex:'1', minWidth:'200px' },
  label:     { display:'block', marginBottom:'6px', fontSize:'13px', fontWeight:600, color:'var(--text-body)' },
  input:     { width:'100%', padding:'10px 12px', border:'1px solid var(--border)', borderRadius:'8px', fontSize:'14px', boxSizing:'border-box' },
  err:       { color:'#e53935', fontSize:'12px', marginTop:'4px', display:'block' },
  submitBtn: { padding:'10px 24px', background:'#1976d2', color:'#fff', border:'none', borderRadius:'8px', cursor:'pointer', fontWeight:600 },

  // Appearance
  themeHint: { margin:'-8px 0 16px', fontSize:'13px', color:'var(--text-muted)' },
  themeRow:  { display:'flex', gap:'16px', flexWrap:'wrap' },
  themeOpt:  { flex:'1', minWidth:'180px', display:'flex', flexDirection:'column', gap:'10px', padding:'10px', background:'var(--surface)', border:'2px solid var(--border)', borderRadius:'12px', cursor:'pointer', color:'var(--text-body)', fontSize:'14px', fontWeight:600, textAlign:'start' },
  themeOptActive: { borderColor:'var(--link)', boxShadow:'0 0 0 3px rgba(99,179,237,0.28)' },
  themeLabel:{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:'8px', padding:'0 4px 2px' },
  themeCheck:{ color:'var(--link)', fontWeight:800 },
  preview:   { display:'block', height:'68px', borderRadius:'8px', overflow:'hidden', border:'1px solid rgba(128,128,128,0.35)' },
  previewNav:{ display:'flex', alignItems:'center', gap:'6px', height:'16px', padding:'0 8px' },
  previewDash:{ display:'block', width:'14px', height:'4px', borderRadius:'2px' },
  previewCard:{ display:'block', margin:'9px 8px 0', height:'28px', borderRadius:'4px' },
};
