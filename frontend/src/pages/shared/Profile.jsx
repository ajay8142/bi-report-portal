import { useState, useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { LANGUAGES } from '../../constants/languages';
import api from '../../api/axiosInstance';
import toast from 'react-hot-toast';
import Icon from '../../components/ui/Icon';
import StatusChip from '../../components/ui/StatusChip';
import { PanelSkeleton, Skeleton } from '../../components/ui/Skeleton';

// Shared by the admin (/admin/profile) and user (/client/profile) layouts.
// The light/dark Appearance setting lives in the navbar's user menu (Topbar.jsx);
// logging out lives there too, so it isn't repeated here.
const TABS = ['profile', 'preferences', 'password'];

// USERS.RESTRICTION_FROM — translated label for each stored value (see
// pages/admin/Clients.jsx, which sets this on user creation).
const RESTRICTION_FROM_LABEL_KEYS = {
  'Oracle Core Banking': 'restriction_from_oracle_core_banking',
  'Profinch Report Hub': 'restriction_from_profinch_report_hub',
};

export default function Profile() {
  const { user, updateUser } = useAuth();
  const { t } = useLanguage();
  const [profile, setProfile] = useState(null);
  const [tab, setTab] = useState('profile');

  const [editingName, setEditingName] = useState(false);
  const [nameInput, setNameInput] = useState('');
  const [savingName, setSavingName] = useState(false);

  const [langValue, setLangValue] = useState('en');
  const [savingLang, setSavingLang] = useState(false);

  const { register, handleSubmit, reset, formState: { errors } } = useForm();

  useEffect(() => {
    api.get('/auth/profile')
      .then(r => {
        setProfile(r.data.data);
        setLangValue(r.data.data.language);
        // Keeps the portal's UI/report language in sync if an admin changed it
        // for this user since they last logged in.
        updateUser({ language: r.data.data.language });
      })
      .catch(() => toast.error(t('toast_load_profile_failed')));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount
  }, []);

  const startEditName = () => {
    setNameInput(profile.NAME || '');
    setEditingName(true);
  };

  const onSaveName = async () => {
    const name = nameInput.trim();
    if (!name) return toast.error(t('validation_required'));
    setSavingName(true);
    try {
      await api.put('/auth/profile', { name });
      setProfile(p => ({ ...p, NAME: name }));
      updateUser({ name });
      toast.success(t('toast_saved_success'));
      setEditingName(false);
    } catch (err) {
      toast.error(err.response?.data?.message || t('toast_save_failed'));
    } finally {
      setSavingName(false);
    }
  };

  const onSaveLanguage = async () => {
    setSavingLang(true);
    try {
      await api.put('/auth/language', { language: langValue });
      setProfile(p => ({ ...p, language: langValue }));
      updateUser({ language: langValue });
      toast.success(t('toast_saved_success'));
    } catch (err) {
      toast.error(err.response?.data?.message || t('toast_save_failed'));
    } finally {
      setSavingLang(false);
    }
  };

  const onChangePwd = async (data) => {
    if (data.newPassword !== data.confirmPassword)
      return toast.error(t('toast_passwords_mismatch'));
    try {
      await api.put('/auth/change-password', {
        currentPassword: data.currentPassword,
        newPassword: data.newPassword,
      });
      toast.success(t('toast_password_updated_success'));
      reset();
    } catch (err) {
      toast.error(err.response?.data?.message || t('toast_password_update_failed'));
    }
  };

  if (!profile) {
    return (
      <div style={s.page}>
        <Skeleton width={160} height={24} radius="8px" style={{ marginBottom: 24 }} />
        <div style={s.loadingCard}>
          <div style={s.avatarWrap}><Skeleton width={80} height={80} radius="50%" style={{ display: 'inline-block' }} /></div>
          <PanelSkeleton fields={4} />
        </div>
      </div>
    );
  }

  // "VY" from "Vaishali Yadav" — first letter of up to the first two words.
  const initials = (profile.NAME || user?.name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  // Month-name date (not the browser's raw numeric locale format), so it reads
  // the same, unambiguously, in every country this runs in.
  const memberSince = new Date(profile.CREATED_AT).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

  return (
    <div style={s.page}>
      <h2 style={s.heading}>{t('heading_my_profile')}</h2>
      <p style={s.subheading}>{t('profile_subheading')}</p>

      {/* One card for the whole panel — the tab list and the active tab's
          content are columns inside it, not two separately-floating boxes,
          so they always share the same height. */}
      <div style={s.card}>
        <nav style={s.sidenav}>
          {TABS.map(key => (
            <button
              key={key}
              type="button"
              style={{ ...s.navItem, ...(tab === key ? s.navItemActive : null) }}
              onClick={() => setTab(key)}
            >
              <Icon name={key === 'profile' ? 'account' : key === 'preferences' ? 'tune' : 'lock'} />
              {key === 'profile' ? t('menu_profile') : key === 'preferences' ? t('profile_nav_preferences') : t('change_password')}
            </button>
          ))}
        </nav>

        <div key={tab} className="reveal" style={s.content}>
          {tab === 'profile' && (
            <>
              <div style={s.profileHeader}>
                <div style={s.avatar}>{initials}</div>
                <div style={s.profileHeaderText}>
                  {editingName ? (
                    <div style={s.editNameRow}>
                      <input
                        style={s.nameInput}
                        value={nameInput}
                        onChange={e => setNameInput(e.target.value)}
                        autoFocus
                      />
                      <button style={s.saveBtn} onClick={onSaveName} disabled={savingName}>{t('btn_save')}</button>
                      <button style={s.cancelBtn} onClick={() => setEditingName(false)}>{t('cancel')}</button>
                    </div>
                  ) : (
                    <>
                      <div style={s.displayName}>{profile.NAME}</div>
                      <div style={s.emailText}>{profile.EMAIL}</div>
                    </>
                  )}
                </div>
                {!editingName && (
                  <button style={s.editBtn} onClick={startEditName}>
                    <Icon name="account" /> {t('btn_edit_profile')}
                  </button>
                )}
              </div>

              <div style={s.infoGrid}>
                <div style={s.infoItem}>
                  <span style={s.infoLabel}>{t('label_user_id')}</span>
                  <span style={s.infoVal}>{profile.USER_NAME}</span>
                </div>
                <div style={s.infoItem}>
                  <span style={s.infoLabel}>{t('role')}</span>
                  <span><StatusChip tone="neutral">{profile.ROLE === 'CLIENT' ? 'USER' : profile.ROLE}</StatusChip></span>
                </div>
                {profile.ROLE === 'CLIENT' && (
                  <div style={s.infoItem}>
                    <span style={s.infoLabel}>{t('restriction_from')}</span>
                    <span style={s.infoVal}>
                      {RESTRICTION_FROM_LABEL_KEYS[profile.RESTRICTION_FROM] ? t(RESTRICTION_FROM_LABEL_KEYS[profile.RESTRICTION_FROM]) : profile.RESTRICTION_FROM}
                    </span>
                  </div>
                )}
                <div style={s.infoItem}>
                  <span style={s.infoLabel}>{t('member_since')}</span>
                  <span style={s.infoVal}>{memberSince}</span>
                </div>
              </div>
            </>
          )}

          {tab === 'preferences' && (
            <>
              <h3 style={s.formTitle}>{t('profile_nav_preferences')}</h3>
              <div style={s.formRow}>
                <div style={s.field}>
                  <label style={s.label}>{t('col_report_language')}</label>
                  <select style={s.input} value={langValue} onChange={e => setLangValue(e.target.value)}>
                    {LANGUAGES.map(l => <option key={l.code} value={l.code}>{t(`lang_name_${l.code}`)}</option>)}
                  </select>
                </div>
              </div>
              <button style={s.submitBtn} onClick={onSaveLanguage} disabled={savingLang}>{t('btn_save')}</button>
            </>
          )}

          {tab === 'password' && (
            <>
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
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const s = {
  page:      { padding:'32px', maxWidth:'920px', margin:'0 auto' },
  heading:   { fontSize:'22px', fontWeight:700, color:'var(--heading)' },
  subheading:{ margin:'4px 0 24px', color:'var(--text-muted)', fontSize:'14px' },
  // One card, two columns (the tab list, then whichever tab is active) —
  // `alignItems: stretch` (flex's default) makes both always share the same
  // height, instead of floating as two separately-shadowed boxes.
  card:      { display:'flex', flexWrap:'wrap', background:'var(--surface)', borderRadius:'12px', boxShadow:'0 2px 12px rgba(0,0,0,0.08)', overflow:'hidden' },
  sidenav:   { display:'flex', flexDirection:'column', gap:'4px', width:'200px', flexShrink:0, padding:'16px 8px', borderInlineEnd:'1px solid var(--border-soft)' },
  navItem:   { display:'flex', alignItems:'center', gap:'10px', width:'100%', padding:'10px 14px', border:'none', borderRadius:'8px', background:'transparent', color:'var(--text-body)', fontSize:'14px', fontWeight:500, cursor:'pointer', textAlign:'start' },
  navItemActive: { background:'var(--brand-soft)', color:'var(--link)', fontWeight:600 },
  content:   { flex:'1', minWidth:'300px', padding:'28px' },
  loadingCard: { background:'var(--surface)', borderRadius:'12px', padding:'28px', boxShadow:'0 2px 12px rgba(0,0,0,0.08)' },
  avatarWrap:  { textAlign:'center', marginBottom:'24px' },
  profileHeader: { display:'flex', alignItems:'center', gap:'16px', flexWrap:'wrap', paddingBottom:'20px', marginBottom:'20px', borderBottom:'1px solid var(--border-soft)' },
  avatar:    { width:'64px', height:'64px', borderRadius:'50%', background:'var(--brand)', color:'var(--on-brand)', display:'inline-flex', alignItems:'center', justifyContent:'center', fontSize:'22px', fontWeight:700, flexShrink:0 },
  profileHeaderText: { flex:'1', minWidth:'160px' },
  displayName: { fontSize:'18px', fontWeight:700, color:'var(--heading)' },
  emailText:   { fontSize:'13px', color:'var(--text-muted)', marginTop:'2px' },
  editNameRow: { display:'flex', alignItems:'center', gap:'8px', flexWrap:'wrap' },
  nameInput:   { padding:'8px 10px', border:'1px solid var(--border)', borderRadius:'6px', fontSize:'14px', minWidth:'180px' },
  saveBtn:     { padding:'8px 16px', background:'var(--brand)', color:'var(--on-brand)', border:'none', borderRadius:'6px', cursor:'pointer', fontWeight:600, fontSize:'13px' },
  cancelBtn:   { padding:'8px 16px', background:'var(--surface-muted)', color:'var(--text-body)', border:'none', borderRadius:'6px', cursor:'pointer', fontWeight:600, fontSize:'13px' },
  editBtn:     { display:'inline-flex', alignItems:'center', gap:'6px', padding:'8px 16px', background:'var(--surface-muted)', color:'var(--text-body)', border:'none', borderRadius:'8px', cursor:'pointer', fontWeight:600, fontSize:'13px', flexShrink:0 },
  infoGrid:  { display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(160px, 1fr))', gap:'20px' },
  infoItem:  { display:'flex', flexDirection:'column', gap:'4px' },
  infoLabel: { fontSize:'12px', color:'var(--text-muted)', fontWeight:600, textTransform:'uppercase', letterSpacing:'0.5px' },
  infoVal:   { fontSize:'15px', color:'var(--heading)', fontWeight:500 },
  formTitle: { margin:'0 0 20px', fontSize:'16px', fontWeight:700, color:'var(--heading)' },
  formRow:   { display:'flex', gap:'16px', flexWrap:'wrap', marginBottom:'16px' },
  field:     { flex:'1', minWidth:'200px' },
  label:     { display:'block', marginBottom:'6px', fontSize:'13px', fontWeight:600, color:'var(--text-body)' },
  input:     { width:'100%', padding:'10px 12px', border:'1px solid var(--border)', borderRadius:'8px', fontSize:'14px', boxSizing:'border-box' },
  err:       { color:'var(--tone-danger-fg)', fontSize:'12px', marginTop:'4px', display:'block' },
  submitBtn: { padding:'10px 24px', background:'var(--brand)', color:'var(--on-brand)', border:'none', borderRadius:'8px', cursor:'pointer', fontWeight:600 },
};
