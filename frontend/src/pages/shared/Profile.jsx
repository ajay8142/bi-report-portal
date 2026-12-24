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
import MfaEnrollment from '../../components/MfaEnrollment';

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

  // MFA section state: 'enable' | 'change-device' | 'disable' | null.
  const [mfaAction, setMfaAction] = useState(null);
  const [deviceStep, setDeviceStep] = useState('start'); // start -> scan -> backup-codes
  const [devicePassword, setDevicePassword] = useState('');
  const [deviceCurrentCode, setDeviceCurrentCode] = useState('');
  const [deviceQr, setDeviceQr] = useState('');
  const [deviceManualKey, setDeviceManualKey] = useState('');
  const [deviceNewCode, setDeviceNewCode] = useState('');
  const [deviceBackupCodes, setDeviceBackupCodes] = useState([]);
  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [mfaBusy, setMfaBusy] = useState(false);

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

  const closeMfaAction = () => {
    setMfaAction(null);
    setDeviceStep('start');
    setDevicePassword(''); setDeviceCurrentCode(''); setDeviceQr(''); setDeviceManualKey('');
    setDeviceNewCode(''); setDeviceBackupCodes([]);
    setDisablePassword(''); setDisableCode('');
  };

  const onMfaEnabled = () => {
    setProfile((p) => ({ ...p, MFA_ENABLED: 1 }));
    toast.success(t('toast_mfa_enabled'));
    closeMfaAction();
  };

  const startDeviceChange = async (e) => {
    e.preventDefault();
    setMfaBusy(true);
    try {
      const res = await api.post('/mfa/change-device/start', { password: devicePassword, code: deviceCurrentCode });
      setDeviceQr(res.data.data.qrCode);
      setDeviceManualKey(res.data.data.manualKey);
      setDeviceStep('scan');
    } catch (err) {
      toast.error(err.response?.data?.message || t('toast_mfa_device_change_failed'));
    } finally {
      setMfaBusy(false);
    }
  };

  const confirmDeviceChange = async (e) => {
    e.preventDefault();
    setMfaBusy(true);
    try {
      const res = await api.post('/mfa/change-device/confirm', { code: deviceNewCode });
      setDeviceBackupCodes(res.data.data.backupCodes);
      setDeviceStep('backup-codes');
      toast.success(t('toast_mfa_device_changed'));
    } catch (err) {
      toast.error(err.response?.data?.message || t('toast_mfa_device_change_failed'));
    } finally {
      setMfaBusy(false);
    }
  };

  const onDisableMfa = async (e) => {
    e.preventDefault();
    setMfaBusy(true);
    try {
      await api.post('/mfa/disable', { password: disablePassword, code: disableCode });
      setProfile((p) => ({ ...p, MFA_ENABLED: 0 }));
      toast.success(t('toast_mfa_disabled'));
      closeMfaAction();
    } catch (err) {
      toast.error(err.response?.data?.message || t('toast_mfa_disable_failed'));
    } finally {
      setMfaBusy(false);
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

      <div style={s.formCard}>
        <h3 style={s.formTitle}>{t('mfa_section_title')}</h3>
        <div style={s.mfaStatusRow}>
          <StatusChip tone={profile.MFA_ENABLED ? 'success' : 'neutral'}>
            {profile.MFA_ENABLED ? t('mfa_status_enabled') : t('mfa_status_disabled')}
          </StatusChip>
          {!!profile.MFA_REQUIRED && <span style={s.mfaRequiredNote}>{t('mfa_status_required')}</span>}
        </div>

        {!mfaAction && (
          <div style={s.actions}>
            {!profile.MFA_ENABLED && <button style={s.pwdBtn} onClick={() => setMfaAction('enable')}>{t('mfa_enable_button')}</button>}
            {!!profile.MFA_ENABLED && <button style={s.pwdBtn} onClick={() => setMfaAction('change-device')}>{t('mfa_change_device_button')}</button>}
            {!!profile.MFA_ENABLED && !profile.MFA_REQUIRED && (
              <button style={s.logoutBtn} onClick={() => setMfaAction('disable')}>{t('mfa_disable_button')}</button>
            )}
            {!!profile.MFA_ENABLED && !!profile.MFA_REQUIRED && <span style={s.infoLabel}>{t('mfa_disable_blocked')}</span>}
          </div>
        )}

        {mfaAction === 'enable' && (
          <div className="reveal" style={{ marginTop: '20px' }}>
            <MfaEnrollment onComplete={onMfaEnabled} onCancel={closeMfaAction} />
          </div>
        )}

        {mfaAction === 'change-device' && (
          <div className="reveal" style={{ marginTop: '20px' }}>
            {deviceStep === 'start' && (
              <form onSubmit={startDeviceChange}>
                <div style={s.formRow}>
                  <div style={s.field}>
                    <label style={s.label}>{t('mfa_current_password_label')}</label>
                    <input style={s.input} type="password" value={devicePassword} onChange={(e) => setDevicePassword(e.target.value)} required />
                  </div>
                  <div style={s.field}>
                    <label style={s.label}>{t('mfa_current_code_label')}</label>
                    <input style={s.input} type="text" value={deviceCurrentCode} onChange={(e) => setDeviceCurrentCode(e.target.value)} required />
                  </div>
                </div>
                <div style={s.actions}>
                  <button type="button" style={s.pwdBtn} onClick={closeMfaAction}>{t('mfa_cancel_button')}</button>
                  <button type="submit" style={s.submitBtn} disabled={mfaBusy}>{t('mfa_confirm_button')}</button>
                </div>
              </form>
            )}
            {deviceStep === 'scan' && (
              <form onSubmit={confirmDeviceChange}>
                <p style={s.infoLabel}>{t('mfa_setup_scan_sub')}</p>
                {deviceQr && <img src={deviceQr} alt="MFA QR code" style={s.qr} />}
                <p style={s.infoLabel}>{t('mfa_setup_manual_key_label')}</p>
                <code style={s.manualKey}>{deviceManualKey}</code>
                <div style={s.field}>
                  <label style={s.label}>{t('mfa_setup_enter_code_label')}</label>
                  <input style={s.input} type="text" value={deviceNewCode} onChange={(e) => setDeviceNewCode(e.target.value)} required />
                </div>
                <div style={s.actions}>
                  <button type="button" style={s.pwdBtn} onClick={closeMfaAction}>{t('mfa_cancel_button')}</button>
                  <button type="submit" style={s.submitBtn} disabled={mfaBusy}>{t('mfa_confirm_button')}</button>
                </div>
              </form>
            )}
            {deviceStep === 'backup-codes' && (
              <div>
                <p style={s.infoLabel}>{t('mfa_backup_codes_sub')}</p>
                <div style={s.codesBox}>
                  {deviceBackupCodes.map((c) => <div key={c} style={s.codeItem}>{c}</div>)}
                </div>
                <button type="button" style={s.submitBtn} onClick={closeMfaAction}>{t('close')}</button>
              </div>
            )}
          </div>
        )}

        {mfaAction === 'disable' && (
          <form className="reveal" style={{ marginTop: '20px' }} onSubmit={onDisableMfa}>
            <div style={s.formRow}>
              <div style={s.field}>
                <label style={s.label}>{t('mfa_current_password_label')}</label>
                <input style={s.input} type="password" value={disablePassword} onChange={(e) => setDisablePassword(e.target.value)} required />
              </div>
              <div style={s.field}>
                <label style={s.label}>{t('mfa_current_code_label')}</label>
                <input style={s.input} type="text" value={disableCode} onChange={(e) => setDisableCode(e.target.value)} required />
              </div>
            </div>
            <div style={s.actions}>
              <button type="button" style={s.pwdBtn} onClick={closeMfaAction}>{t('mfa_cancel_button')}</button>
              <button type="submit" style={s.logoutBtn} disabled={mfaBusy}>{t('mfa_disable_button')}</button>
            </div>
          </form>
        )}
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
  // The MFA section sits below the tabbed card as its own panel, matching
  // loadingCard's surface/radius/shadow rather than living inside a tab.
  formCard:  { background:'var(--surface)', borderRadius:'12px', padding:'28px', marginTop:'24px', boxShadow:'0 2px 12px rgba(0,0,0,0.08)' },
  actions:   { display:'flex', gap:'10px', flexWrap:'wrap' },
  pwdBtn:    { padding:'10px 20px', background:'var(--surface-muted)', color:'var(--text-body)', border:'none', borderRadius:'8px', cursor:'pointer', fontWeight:600, fontSize:'13px' },
  logoutBtn: { padding:'10px 20px', background:'var(--tone-danger-bg)', color:'var(--tone-danger-fg)', border:'none', borderRadius:'8px', cursor:'pointer', fontWeight:600, fontSize:'13px' },
  mfaStatusRow: { display:'flex', alignItems:'center', gap:'12px', marginBottom:'16px' },
  mfaRequiredNote: { fontSize:'13px', color:'var(--text-muted)' },
  qr: { display:'block', width:'160px', height:'160px', margin:'8px 0' },
  manualKey: { display:'block', padding:'8px', background:'var(--bg)', borderRadius:'6px', letterSpacing:'1px', wordBreak:'break-all', marginBottom:'12px' },
  codesBox: { display:'grid', gridTemplateColumns:'1fr 1fr', gap:'6px', background:'var(--bg)', borderRadius:'8px', padding:'12px', marginBottom:'12px' },
  codeItem: { fontFamily:'monospace', fontSize:'13px', textAlign:'center' },
};
