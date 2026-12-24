import { useForm } from 'react-hook-form';
import { yupResolver } from '@hookform/resolvers/yup';
import * as yup from 'yup';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import api from '../../api/axiosInstance';
import toast from 'react-hot-toast';
import profinchLogo from '../../assets/profinchlogo.png';
import { OfficeBuildingIllustration } from '../../components/ui/Illustration';
import MfaEnrollment from '../../components/MfaEnrollment';

// No user is logged in yet on this screen, so there's no assigned language to
// read — it always renders in the LanguageProvider's default (English).
const schema = yup.object({
  user_name: yup.string().trim().required('Username is required'),
  password:  yup.string().min(6, 'Min 6 characters').required('Password is required'),
});

export default function Login() {
  const { login } = useAuth();
  const { t } = useLanguage();
  const navigate  = useNavigate();
  const [loading, setLoading] = useState(false);
  const { register, handleSubmit, formState: { errors } } = useForm({ resolver: yupResolver(schema) });

  // Login is a 3-step flow: the password form, then either the MFA code
  // screen (mfa_required) or the forced MFA setup screen (mfa_setup_required).
  // The intermediate token (mfa_pending/mfa_setup) lives only in this
  // component's state — never written to localStorage.
  const [step, setStep] = useState('login'); // login | mfa_verify | mfa_setup
  const [pendingToken, setPendingToken] = useState('');
  const [code, setCode] = useState('');
  const [useBackupCode, setUseBackupCode] = useState(false);
  const [verifying, setVerifying] = useState(false);

  const completeLogin = (token, user, refreshToken) => {
    login(token, user, refreshToken);
    toast.success(t('toast_welcome_back'));
    navigate(user.role === 'ADMIN' ? '/admin/dashboard' : '/client/home');
  };

  const onSubmit = async (data) => {
    setLoading(true);
    try {
      const res = await api.post('/auth/login', data);
      if (res.data.mfa_required) {
        setPendingToken(res.data.token);
        setStep('mfa_verify');
      } else if (res.data.mfa_setup_required) {
        setPendingToken(res.data.token);
        setStep('mfa_setup');
      } else {
        completeLogin(res.data.token, res.data.user, res.data.refreshToken);
      }
    } catch (err) {
      toast.error(err.response?.data?.message || t('toast_login_failed'));
    } finally {
      setLoading(false);
    }
  };

  const onVerify = async (e) => {
    e.preventDefault();
    setVerifying(true);
    try {
      const res = await api.post('/mfa/verify', { code }, { headers: { Authorization: `Bearer ${pendingToken}` } });
      completeLogin(res.data.data.token, res.data.data.user, res.data.data.refreshToken);
    } catch (err) {
      toast.error(err.response?.data?.message || t('mfa_invalid_code'));
    } finally {
      setVerifying(false);
    }
  };

  const backToLogin = () => {
    setStep('login');
    setPendingToken('');
    setCode('');
    setUseBackupCode(false);
  };

  return (
    // Pinned to the light theme: the card is translucent white over a fixed
    // dark gradient, so it must not pick up the dark theme's light-on-dark text.
    <div style={s.page} data-theme="light">
      <div style={s.decorCircleOuter} />
      <div style={s.decorCircleInner} />
      <div style={s.building}><OfficeBuildingIllustration size={360} /></div>
      <svg style={s.wave} viewBox="0 0 1440 160" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0,70 C320,140 1120,10 1440,80 L1440,160 L0,160 Z" fill="var(--chrome-bg)" />
      </svg>

      <div className="page-enter" style={s.card}>
        <div style={s.logoWrap}>
          <img src={profinchLogo} alt="Profinch" style={s.logo} />
          <h2 style={s.title}>{t('app_name')}</h2>
        </div>

        {step === 'login' && (
          <form onSubmit={handleSubmit(onSubmit)}>
            <div style={s.field}>
              <label style={s.label}>{t('field_username')}</label>
              <input style={s.input} type="text" placeholder={t('placeholder_username')} {...register('user_name')} />
              {errors.user_name && <span style={s.err}>{errors.user_name.message}</span>}
            </div>
            <div style={s.field}>
              <label style={s.label}>{t('field_password')}</label>
              <input style={s.input} type="password" placeholder="••••••••" {...register('password')} />
              {errors.password && <span style={s.err}>{errors.password.message}</span>}
            </div>
            <button style={{ ...s.btn, opacity: loading ? 0.7 : 1 }} type="submit" disabled={loading}>
              {loading ? t('signing_in') : t('sign_in')}
            </button>
          </form>
        )}

        {step === 'mfa_verify' && (
          <form onSubmit={onVerify}>
            <h3 style={s.mfaHeading}>{t('mfa_verify_title')}</h3>
            <p style={s.mfaSub}>{useBackupCode ? '' : t('mfa_verify_sub')}</p>
            <div style={s.field}>
              <input
                style={s.input}
                type="text"
                inputMode={useBackupCode ? 'text' : 'numeric'}
                placeholder={useBackupCode ? t('mfa_backup_code_placeholder') : t('mfa_code_placeholder')}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoFocus
                required
              />
            </div>
            <button style={{ ...s.btn, opacity: verifying ? 0.7 : 1 }} type="submit" disabled={verifying}>
              {verifying ? t('mfa_verifying') : t('mfa_verify_button')}
            </button>
            <button type="button" style={s.linkBtn} onClick={() => setUseBackupCode((v) => !v)}>
              {useBackupCode ? t('mfa_use_authenticator_code') : t('mfa_use_backup_code')}
            </button>
            <button type="button" style={s.linkBtn} onClick={backToLogin}>{t('mfa_back_to_login')}</button>
          </form>
        )}

        {step === 'mfa_setup' && (
          <MfaEnrollment
            bearerToken={pendingToken}
            onComplete={(sessionTokens) => {
              if (sessionTokens) completeLogin(sessionTokens.token, sessionTokens.user, sessionTokens.refreshToken);
            }}
          />
        )}
      </div>
    </div>
  );
}

const s = {
  page:  {
    position:'relative', overflow:'hidden',
    minHeight:'100vh', display:'flex', alignItems:'center', justifyContent:'center',
    // Soft blue wash (brand colour via --brand-rgb, so it re-skins itself for
    // another bank) over a light neutral base; the building/circles/wave below
    // sit on top of this as scenery, with the dark chrome wave anchoring the
    // bottom edge.
    background:`
      radial-gradient(ellipse at 15% 15%, rgba(var(--brand-rgb), 0.16) 0%, transparent 55%),
      radial-gradient(ellipse at 85% 90%, rgba(var(--brand-rgb), 0.12) 0%, transparent 60%),
      #EEF3FB
    `.replace(/\s+/g,' '),
  },
  decorCircleOuter: { position:'absolute', insetInlineStart:'-120px', top:'-120px', width:'420px', height:'420px', borderRadius:'50%', border:'1px solid rgba(var(--brand-rgb), 0.18)' },
  decorCircleInner: { position:'absolute', insetInlineStart:'-60px', top:'60px', width:'260px', height:'260px', borderRadius:'50%', background:'rgba(var(--brand-rgb), 0.08)' },
  building: { position:'absolute', insetInlineEnd:'0', bottom:'0', lineHeight:0, pointerEvents:'none' },
  wave:     { position:'absolute', insetInlineStart:0, bottom:0, width:'100%', height:'110px' },
  card:  { position:'relative', zIndex:1, background:'rgba(255,255,255,0.95)', padding:'40px', borderRadius:'16px', boxShadow:'0 8px 40px rgba(11,31,58,0.18)', width:'100%', maxWidth:'400px', backdropFilter:'blur(8px)' },
  logoWrap: { textAlign:'center', marginBottom:'16px' },
  logo:     { height:'56px', objectFit:'contain' },
  title:    { margin:'10px 0 0', fontSize:'22px', fontWeight:700, color:'var(--heading)' },
  sub:   { textAlign:'center', color:'var(--text-muted)', marginBottom:'28px', fontSize:'14px' },
  field: { marginBottom:'16px' },
  label: { display:'block', marginBottom:'6px', fontSize:'13px', fontWeight:600, color:'var(--text-body)' },
  input: { width:'100%', padding:'10px 12px', border:'1px solid var(--border)', borderRadius:'8px', fontSize:'14px', boxSizing:'border-box' },
  err:   { color:'var(--tone-danger-fg)', fontSize:'12px', marginTop:'4px', display:'block' },
  btn:   { width:'100%', padding:'12px', background:'var(--chrome-bg)', color:'var(--on-brand)', border:'none', borderRadius:'8px', fontSize:'15px', fontWeight:600, cursor:'pointer', marginTop:'4px' },
  mfaHeading: { margin:'0 0 6px', fontSize:'18px', fontWeight:700, color:'var(--heading)', textAlign:'center' },
  mfaSub: { margin:'0 0 16px', fontSize:'13px', color:'var(--text-muted)', textAlign:'center', minHeight:'16px' },
  linkBtn: { display:'block', width:'100%', background:'none', border:'none', color:'var(--brand)', fontSize:'13px', cursor:'pointer', marginTop:'10px', padding:0 },
};
