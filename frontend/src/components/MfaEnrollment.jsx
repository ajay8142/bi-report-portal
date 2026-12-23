import { useState } from 'react';
import toast from 'react-hot-toast';
import api from '../api/axiosInstance';
import { useLanguage } from '../context/LanguageContext';

// Shared enable-MFA flow: password -> QR/manual key -> 6-digit code -> backup
// codes (shown once). Used both from Login (mfa_setup_required, an in-memory
// mfa_setup token passed as `bearerToken`) and from the Profile page's
// opt-in "Enable MFA" (no `bearerToken` — uses the normal stored session token).
// `onComplete(sessionTokens | null)` fires once the user has confirmed they
// saved their backup codes; sessionTokens is the {token, refreshToken, user}
// bundle when the server issued one (the mfa_setup-token case), else null.
export default function MfaEnrollment({ bearerToken, onComplete, onCancel }) {
  const { t } = useLanguage();
  const [step, setStep] = useState('password'); // password -> scan -> backup-codes
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [qrCode, setQrCode] = useState('');
  const [manualKey, setManualKey] = useState('');
  const [backupCodes, setBackupCodes] = useState([]);
  const [sessionTokens, setSessionTokens] = useState(null);
  const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(false);

  const authConfig = bearerToken ? { headers: { Authorization: `Bearer ${bearerToken}` } } : {};

  const startSetup = async (e) => {
    e.preventDefault();
    setLoading(true);
    try {
      const res = await api.post('/mfa/setup', { password }, authConfig);
      setQrCode(res.data.data.qrCode);
      setManualKey(res.data.data.manualKey);
      setStep('scan');
    } catch (err) {
      toast.error(err.response?.data?.message || t('toast_mfa_setup_failed'));
    } finally {
      setLoading(false);
    }
  };

  const confirmEnable = async (e) => {
    e.preventDefault();
    setLoading(true);
    try {
      const res = await api.post('/mfa/enable', { code }, authConfig);
      setBackupCodes(res.data.data.backupCodes);
      if (res.data.data.token) {
        setSessionTokens({ token: res.data.data.token, refreshToken: res.data.data.refreshToken, user: res.data.data.user });
      }
      setStep('backup-codes');
    } catch (err) {
      toast.error(err.response?.data?.message || t('toast_mfa_enable_failed'));
    } finally {
      setLoading(false);
    }
  };

  const copyBackupCodes = () => {
    navigator.clipboard.writeText(backupCodes.join('\n'));
    toast.success(t('mfa_backup_codes_copied'));
  };

  const downloadBackupCodes = () => {
    const blob = new Blob([backupCodes.join('\n') + '\n'], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'backup-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  if (step === 'password') {
    return (
      <form onSubmit={startSetup} style={s.form}>
        <h3 style={s.heading}>{t('mfa_setup_required_title')}</h3>
        <p style={s.sub}>{t('mfa_setup_password_label')}</p>
        <input
          style={s.input} type="password" placeholder="••••••••" autoFocus
          value={password} onChange={(e) => setPassword(e.target.value)} required
        />
        <div style={s.actions}>
          {onCancel && <button type="button" style={s.btnSecondary} onClick={onCancel}>{t('mfa_cancel_button')}</button>}
          <button type="submit" style={s.btn} disabled={loading}>{t('mfa_setup_get_code_button')}</button>
        </div>
      </form>
    );
  }

  if (step === 'scan') {
    return (
      <form onSubmit={confirmEnable} style={s.form}>
        <h3 style={s.heading}>{t('mfa_setup_scan_title')}</h3>
        <p style={s.sub}>{t('mfa_setup_scan_sub')}</p>
        {qrCode && <img src={qrCode} alt="MFA QR code" style={s.qr} />}
        <p style={s.manualKeyLabel}>{t('mfa_setup_manual_key_label')}</p>
        <code style={s.manualKey}>{manualKey}</code>
        <label style={s.label}>{t('mfa_setup_enter_code_label')}</label>
        <input
          style={s.input} type="text" inputMode="numeric" placeholder={t('mfa_code_placeholder')} autoFocus
          value={code} onChange={(e) => setCode(e.target.value)} required
        />
        <div style={s.actions}>
          {onCancel && <button type="button" style={s.btnSecondary} onClick={onCancel}>{t('mfa_cancel_button')}</button>}
          <button type="submit" style={s.btn} disabled={loading}>{loading ? t('mfa_setup_enabling') : t('mfa_setup_enable_button')}</button>
        </div>
      </form>
    );
  }

  // step === 'backup-codes'
  return (
    <div style={s.form}>
      <h3 style={s.heading}>{t('mfa_backup_codes_title')}</h3>
      <p style={s.sub}>{t('mfa_backup_codes_sub')}</p>
      <div style={s.codesBox}>
        {backupCodes.map((c) => <div key={c} style={s.codeItem}>{c}</div>)}
      </div>
      <div style={s.actions}>
        <button type="button" style={s.btnSecondary} onClick={copyBackupCodes}>{t('mfa_backup_codes_copy')}</button>
        <button type="button" style={s.btnSecondary} onClick={downloadBackupCodes}>{t('mfa_backup_codes_download')}</button>
      </div>
      <label style={s.checkboxRow}>
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        {t('mfa_backup_codes_confirm')}
      </label>
      <button
        type="button" style={{ ...s.btn, opacity: confirmed ? 1 : 0.5 }} disabled={!confirmed}
        onClick={() => onComplete(sessionTokens)}
      >
        {t('mfa_backup_codes_continue')}
      </button>
    </div>
  );
}

const s = {
  form: { display: 'flex', flexDirection: 'column', gap: '10px' },
  heading: { margin: 0, fontSize: '18px', fontWeight: 700, color: 'var(--heading)' },
  sub: { margin: 0, color: '#666', fontSize: '13px' },
  label: { fontSize: '13px', fontWeight: 600, color: '#333', marginTop: '4px' },
  input: { width: '100%', padding: '10px 12px', border: '1px solid #ddd', borderRadius: '8px', fontSize: '14px', boxSizing: 'border-box' },
  actions: { display: 'flex', gap: '8px', marginTop: '6px' },
  btn: { flex: 1, padding: '10px', background: 'var(--brand)', color: 'var(--on-brand)', border: 'none', borderRadius: '8px', fontSize: '14px', fontWeight: 600, cursor: 'pointer' },
  btnSecondary: { flex: 1, padding: '10px', background: '#f0f0f0', color: '#333', border: 'none', borderRadius: '8px', fontSize: '14px', fontWeight: 600, cursor: 'pointer' },
  qr: { alignSelf: 'center', width: '180px', height: '180px' },
  manualKeyLabel: { margin: '4px 0 0', fontSize: '12px', color: '#666' },
  manualKey: { display: 'block', textAlign: 'center', padding: '8px', background: '#f5f5f5', borderRadius: '6px', letterSpacing: '1px', wordBreak: 'break-all' },
  codesBox: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', background: '#f5f5f5', borderRadius: '8px', padding: '12px' },
  codeItem: { fontFamily: 'monospace', fontSize: '13px', textAlign: 'center' },
  checkboxRow: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: '#333', marginTop: '6px' },
};
