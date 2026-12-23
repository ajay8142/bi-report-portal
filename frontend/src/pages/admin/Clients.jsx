import { Fragment, useState, useEffect } from 'react';
import { useForm } from 'react-hook-form';
import api from '../../api/axiosInstance';
import toast from 'react-hot-toast';
import { useReportEngine } from '../../context/ReportEngineContext';
import { useLanguage } from '../../context/LanguageContext';
import { LANGUAGES } from '../../constants/languages';
import Icon from '../../components/ui/Icon';
import EmptyState from '../../components/ui/EmptyState';
import StatusChip from '../../components/ui/StatusChip';
import { TableSkeleton } from '../../components/ui/Skeleton';
import { DetailSection } from './UserRestrictions';
import UserRoles from './UserRoles';

// USERS.REPORT_SERVER holds the backend's own tag for each engine (see
// ENGINE_TO_SERVER in backend/config/reportEngine.js). Display it under the same
// product names as the top-bar edition dropdown — the stored value is untouched.
const SERVER_LABEL_KEYS = {
  'BIP Server':             'edition_bip_enterprise',
  'Profinch Report Server': 'edition_bip_free',
};

// USERS.RESTRICTION_FROM — translated label for each stored value.
const RESTRICTION_FROM_LABEL_KEYS = {
  'Oracle Core Banking':  'restriction_from_oracle_core_banking',
  'Profinch Report Hub':  'restriction_from_profinch_report_hub',
};

// One label/value pair in a user's details panel.
function Fact({ label, value, children }) {
  return (
    <div style={s.fact}>
      <div style={s.factLabel}>{label}</div>
      <div style={s.factValue}>{children ?? (value || '—')}</div>
    </div>
  );
}

export default function Clients() {
  const { engine } = useReportEngine();
  const { t } = useLanguage();
  const [clients, setClients]   = useState([]);
  const [listLoading, setListLoading] = useState(true); // until the first list has arrived
  const [showForm, setShowForm] = useState(false);
  const [loading, setLoading]   = useState(false);
  const [editId, setEditId]     = useState(null);
  const [showPwdForm, setShowPwdForm] = useState(null);
  // The user whose details panel is open (one at a time). The list itself only
  // shows S No. and Name; everything else is revealed by clicking a name.
  const [expandedId, setExpandedId] = useState(null);

  const { register, handleSubmit, reset, formState: { errors } } = useForm({ defaultValues: { report_language: 'en', restriction_from: 'Oracle Core Banking' } });
  const { register: regPwd, handleSubmit: handlePwd, reset: resetPwd, formState: { errors: pwdErrors } } = useForm();

  // USER_NAME is stored upper-cased in the DB — mirror that live as the admin types
  // so what's on screen always matches what will actually be saved.
  const userNameField = register('user_name', { required: 'Username is required', minLength: { value: 3, message: 'Min 3 characters' } });

  const fetchClients = async () => {
    try {
      const res = await api.get('/admin/clients');
      setClients(res.data.data);
    } catch { toast.error(t('toast_load_clients_failed')); }
    finally { setListLoading(false); }
  };

  useEffect(() => { if (engine) Promise.resolve().then(fetchClients); }, [engine]);

  const openAddForm = () => { setShowForm(true); setEditId(null); reset({ report_language: 'en', restriction_from: 'Oracle Core Banking' }); showFormCard('user-form'); };

  const onSubmit = async (data) => {
    setLoading(true);
    try {
      if (editId) {
        await api.put(`/admin/clients/${editId}`, { name: data.name, user_name: data.user_name, report_language: data.report_language, restriction_from: data.restriction_from });
        toast.success(t('toast_client_updated'));
      } else {
        await api.post('/admin/clients', data);
        toast.success(t('toast_client_created'));
      }
      reset(); setShowForm(false); setEditId(null);
      fetchClients();
    } catch (err) {
      toast.error(err.response?.data?.message || t('toast_operation_failed'));
    } finally { setLoading(false); }
  };

  // Edit / password forms open above the list — bring them into view.
  const showFormCard = (id) => setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 0);

  // Debug on = every report this user runs is traced; the trace is stored with the
  // run's entry in Report Logs (see backend/controllers/clientController.js).
  const handleToggleDebug = async (client) => {
    const next = client.DEBUG_ENABLED === 1 ? 0 : 1;
    try {
      await api.put(`/admin/clients/${client.USER_ID}`, { debug_enabled: next });
      toast.success(t(next ? 'toast_debug_on' : 'toast_debug_off'));
      fetchClients();
    } catch { toast.error(t('toast_update_failed')); }
  };

  const handleDelete = async (id) => {
    if (!window.confirm(t('confirm_delete_client'))) return;
    try {
      await api.delete(`/admin/clients/${id}`);
      setExpandedId(null);
      toast.success(t('toast_client_deleted'));
      fetchClients();
    } catch { toast.error(t('toast_delete_failed')); }
  };

  const handleToggleActive = async (client) => {
    try {
      await api.put(`/admin/clients/${client.USER_ID}`, { is_active: client.IS_ACTIVE === 1 ? 0 : 1 });
      toast.success(t('toast_status_updated'));
      fetchClients();
    } catch { toast.error(t('toast_update_failed')); }
  };

  const handleToggleMfaRequired = async (client) => {
    const required = client.MFA_REQUIRED !== 1;
    try {
      await api.put(`/admin/users/${client.USER_ID}/mfa-required`, { required });
      toast.success(t('toast_mfa_required_updated'));
      fetchClients();
    } catch { toast.error(t('toast_mfa_required_update_failed')); }
  };

  const handleResetMfa = async (client) => {
    if (!window.confirm(t('mfa_reset_confirm'))) return;
    try {
      await api.post(`/admin/users/${client.USER_ID}/mfa-reset`);
      toast.success(t('toast_mfa_reset'));
      fetchClients();
    } catch { toast.error(t('toast_mfa_reset_failed')); }
  };

  const handleRequireMfaForAll = async (scope) => {
    if (!window.confirm(t('mfa_require_all_confirm'))) return;
    try {
      await api.post(`/admin/mfa/require-${scope}`, {});
      toast.success(t('toast_mfa_require_all_done'));
      fetchClients();
    } catch (err) {
      toast.error(err.response?.data?.message || t('toast_mfa_require_all_failed'));
    }
  };

  const onChangePwd = async (data) => {
    if (data.newPassword !== data.confirmPassword)
      return toast.error(t('toast_passwords_mismatch'));
    try {
      await api.put('/auth/change-password', { currentPassword: data.currentPassword, newPassword: data.newPassword });
      toast.success(t('toast_password_changed'));
      setShowPwdForm(null); resetPwd();
    } catch (err) { toast.error(err.response?.data?.message || t('toast_failed_generic')); }
  };

  return (
    <div style={s.page}>
      <div style={s.header}>
        <h2 style={s.heading}>{t('heading_user_management')}</h2>
        <div style={{ display: 'flex', gap: '10px' }}>
          <button style={s.actionBtn} onClick={() => handleRequireMfaForAll('all-admins')}>{t('mfa_require_all_admins')}</button>
          <button style={s.actionBtn} onClick={() => handleRequireMfaForAll('all-users')}>{t('mfa_require_all_users')}</button>
          <button style={s.addBtn} onClick={openAddForm}>
            <Icon name="add" /> {t('add_user')}
          </button>
        </div>
      </div>

      {/* Create / Edit Form */}
      {showForm && (
        <div id="user-form" className="reveal" style={s.formCard}>
          <h3 style={s.formTitle}>{editId ? t('form_title_edit_client') : t('form_title_create_client')}</h3>
          <form onSubmit={handleSubmit(onSubmit)}>
            <div style={s.formRow}>
              <div style={s.field}>
                <label style={s.label}>{t('full_name')} *</label>
                <input style={s.input} {...register('name', { required: t('validation_name_required'), minLength: { value: 3, message: t('validation_min3') } })} />
                {errors.name && <span style={s.err}>{errors.name.message}</span>}
              </div>
              <div style={s.field}>
                <label style={s.label}>{t('username')} *</label>
                <input
                  style={s.input}
                  {...userNameField}
                  onChange={e => { e.target.value = e.target.value.toUpperCase(); userNameField.onChange(e); }}
                />
                {errors.user_name && <span style={s.err}>{errors.user_name.message}</span>}
              </div>
              <div style={s.field}>
                <label style={s.label}>{t('report_language')} *</label>
                <select style={s.input} {...register('report_language', { required: true })}>
                  {LANGUAGES.map(l => (
                    <option key={l.code} value={l.code}>{t(`lang_name_${l.code}`)}</option>
                  ))}
                </select>
              </div>
              <div style={s.field}>
                <label style={s.label}>{t('restriction_from')} *</label>
                <select style={s.input} {...register('restriction_from', { required: true })}>
                  <option value="Oracle Core Banking">{t('restriction_from_oracle_core_banking')}</option>
                  <option value="Profinch Report Hub">{t('restriction_from_profinch_report_hub')}</option>
                </select>
              </div>
              {!editId && (
                <>
                  <div style={s.field}>
                    <label style={s.label}>{t('email')} *</label>
                    <input style={s.input} type="email" {...register('email', { required: t('validation_email_required'), pattern: { value: /^[^\s@]+@[^\s@]+\.[^\s@]+$/, message: t('validation_email_invalid') } })} />
                    {errors.email && <span style={s.err}>{errors.email.message}</span>}
                  </div>
                  <div style={s.field}>
                    <label style={s.label}>{t('password')} *</label>
                    <input style={s.input} type="password" {...register('password', {
                      required: t('validation_password_required'),
                      pattern: { value: /^(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*]).{8,}$/, message: t('validation_password_complexity') }
                    })} />
                    {errors.password && <span style={s.err}>{errors.password.message}</span>}
                  </div>
                </>
              )}
            </div>
            <div style={s.formActions}>
              <button style={s.submitBtn} type="submit" disabled={loading}>{loading ? t('saving') : t('save')}</button>
              <button style={s.cancelBtn} type="button" onClick={() => { setShowForm(false); reset(); setEditId(null); }}>{t('cancel')}</button>
            </div>
          </form>
        </div>
      )}

      {/* Password Change Form */}
      {showPwdForm && (
        <div id="user-pwd-form" className="reveal" style={s.formCard}>
          <h3 style={s.formTitle}>{t('form_title_change_password')}</h3>
          <form onSubmit={handlePwd(onChangePwd)}>
            <div style={s.formRow}>
              <div style={s.field}>
                <label style={s.label}>{t('current_password')} *</label>
                <input style={s.input} type="password" {...regPwd('currentPassword', { required: t('validation_required') })} />
                {pwdErrors.currentPassword && <span style={s.err}>{pwdErrors.currentPassword.message}</span>}
              </div>
              <div style={s.field}>
                <label style={s.label}>{t('new_password')} *</label>
                <input style={s.input} type="password" {...regPwd('newPassword', {
                  required: t('validation_required'),
                  pattern: { value: /^(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*]).{8,}$/, message: t('validation_password_complexity') }
                })} />
                {pwdErrors.newPassword && <span style={s.err}>{pwdErrors.newPassword.message}</span>}
              </div>
              <div style={s.field}>
                <label style={s.label}>{t('confirm_password')} *</label>
                <input style={s.input} type="password" {...regPwd('confirmPassword', { required: t('validation_required') })} />
                {pwdErrors.confirmPassword && <span style={s.err}>{pwdErrors.confirmPassword.message}</span>}
              </div>
            </div>
            <div style={s.formActions}>
              <button style={s.submitBtn} type="submit">{t('update_password')}</button>
              <button style={s.cancelBtn} type="button" onClick={() => { setShowPwdForm(null); resetPwd(); }}>{t('cancel')}</button>
            </div>
          </form>
        </div>
      )}

      {clients.length > 0 && <p style={s.hint}>{t('sub_click_user_details')}</p>}

      {/* Users: just S No. and Name. Clicking a name opens that user's details, with
          the actions (Edit / Disable / Pwd / Delete / Debug) at the bottom. */}
      {listLoading ? (
        <TableSkeleton headers={[t('col_sno'), t('col_name')]} />
      ) : clients.length === 0 ? (
        <EmptyState
          icon="personAdd"
          title={t('empty_no_clients')}
          hint={t('empty_hint_add_user')}
          action={<button className="btn btn--primary" onClick={openAddForm}><Icon name="add" /> {t('add_user')}</button>}
        />
      ) : (
      <div className="table-scroll" style={s.tableWrap}>
        <table className="data-table" style={s.table}>
          <thead>
            <tr>
              <th style={{ ...s.th, ...s.thNum }}>{t('col_sno')}</th>
              <th style={s.th}>{t('col_name')}</th>
            </tr>
          </thead>
          <tbody>
            {clients.map((c, i) => {
              const open = expandedId === c.USER_ID;
              const debugOn = c.DEBUG_ENABLED === 1;
              const background = i % 2 === 0 ? s.rowEven : s.rowOdd;
              return (
                <Fragment key={c.USER_ID}>
                  <tr style={{ ...background, ...s.rowClickable }} onClick={() => setExpandedId(open ? null : c.USER_ID)}>
                    <td style={{ ...s.td, ...s.tdNum }}>{i + 1}</td>
                    <td style={s.td}>
                      <button type="button" style={s.nameBtn} aria-expanded={open} aria-controls={`user-details-${c.USER_ID}`}>
                        {c.NAME}
                      </button>
                    </td>
                  </tr>
                  {open && (
                    <tr style={background}>
                      <td colSpan={2} style={s.detailsCell}>
                        <div id={`user-details-${c.USER_ID}`} className="reveal" style={s.details}>
                          <DetailSection title={t('profile_section_title')} defaultOpen>
                          <div style={s.facts}>
                            <Fact label={t('col_username')} value={c.USER_NAME} />
                            <Fact label={t('col_email')} value={c.EMAIL} />
                            <Fact label={t('col_report_server')} value={SERVER_LABEL_KEYS[c.REPORT_SERVER] ? t(SERVER_LABEL_KEYS[c.REPORT_SERVER]) : c.REPORT_SERVER} />
                            <Fact label={t('col_report_language')} value={t(`lang_name_${(c.REPORT_LANGUAGE || 'en').toLowerCase()}`)} />
                            <Fact label={t('col_restriction_from')} value={RESTRICTION_FROM_LABEL_KEYS[c.RESTRICTION_FROM] ? t(RESTRICTION_FROM_LABEL_KEYS[c.RESTRICTION_FROM]) : c.RESTRICTION_FROM} />
                            <Fact label={t('col_status')}>
                              <StatusChip tone={c.IS_ACTIVE ? 'success' : 'danger'} dot>
                                {c.IS_ACTIVE ? t('badge_active') : t('badge_inactive')}
                              </StatusChip>
                            </Fact>
                            <Fact label={t('debug_label')}>
                              <StatusChip tone={debugOn ? 'purple' : 'neutral'} icon={debugOn ? 'bug' : undefined}>
                                {debugOn ? t('debug_enabled') : t('debug_disabled')}
                              </StatusChip>
                            </Fact>
                            <Fact label={t('col_mfa')}>
                              <StatusChip tone={c.MFA_ENABLED === 1 ? 'success' : 'neutral'}>
                                {c.MFA_ENABLED === 1 ? t('mfa_status_enabled') : t('mfa_status_disabled')}
                              </StatusChip>
                              {c.MFA_REQUIRED === 1 && <span style={{ marginInlineStart: '8px', fontSize: '12px', color: 'var(--text-muted)' }}>{t('mfa_status_required')}</span>}
                            </Fact>
                            <Fact label={t('col_created')} value={new Date(c.CREATED_AT).toLocaleDateString()} />
                          </div>
                          <div style={s.actions}>
                            <button style={s.actionBtn} onClick={() => { setEditId(c.USER_ID); reset({ name: c.NAME, user_name: c.USER_NAME, report_language: (c.REPORT_LANGUAGE || 'EN').toLowerCase(), restriction_from: c.RESTRICTION_FROM || 'Oracle Core Banking' }); setShowForm(true); showFormCard('user-form'); }}>
                              {t('action_edit')}
                            </button>
                            <button style={s.actionBtn} onClick={() => handleToggleActive(c)}>
                              {c.IS_ACTIVE ? t('action_disable') : t('action_enable')}
                            </button>
                            <button style={s.actionBtn} onClick={() => { setShowPwdForm(c.USER_ID); showFormCard('user-pwd-form'); }}>
                              {t('action_pwd')}
                            </button>
                            <button style={s.actionBtn} onClick={() => handleDelete(c.USER_ID)}>
                              {t('action_delete')}
                            </button>
                            <button style={s.actionBtn} onClick={() => handleToggleDebug(c)}>
                              <Icon name="bug" /> {debugOn ? t('action_debug_disable') : t('action_debug_enable')}
                            </button>
                            <button style={s.actionBtn} onClick={() => handleToggleMfaRequired(c)}>
                              {c.MFA_REQUIRED === 1 ? `${t('mfa_required_toggle')}: ${t('word_enabled')}` : `${t('mfa_required_toggle')}: ${t('word_disabled')}`}
                            </button>
                            {c.MFA_ENABLED === 1 && (
                              <button style={s.actionBtn} onClick={() => handleResetMfa(c)}>
                                {t('mfa_reset_button')}
                              </button>
                            )}
                          </div>
                          </DetailSection>
                          <UserRoles userId={c.USER_ID} />
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      )}
    </div>
  );
}

const s = {
  page:        { padding:'32px' },
  header:      { display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:'24px' },
  heading:     { fontSize:'22px', fontWeight:700, color:'var(--heading)', margin:0 },
  hint:        { margin:'-12px 0 16px', fontSize:'13px', color:'var(--text-muted)' },
  addBtn:      { display:'inline-flex', alignItems:'center', gap:'6px', padding:'10px 20px', background:'var(--brand)', color:'var(--on-brand)', border:'none', borderRadius:'8px', cursor:'pointer', fontWeight:600 },
  formCard:    { background:'var(--surface)', borderRadius:'10px', padding:'24px', marginBottom:'24px', boxShadow:'0 2px 10px rgba(0,0,0,0.08)' },
  formTitle:   { margin:'0 0 16px', fontSize:'16px', fontWeight:700, color:'var(--heading)' },
  formRow:     { display:'flex', gap:'16px', flexWrap:'wrap' },
  field:       { flex:'1', minWidth:'200px' },
  label:       { display:'block', marginBottom:'6px', fontSize:'13px', fontWeight:600, color:'var(--text-body)' },
  input:       { width:'100%', padding:'10px 12px', border:'1px solid var(--border)', borderRadius:'8px', fontSize:'14px', boxSizing:'border-box' },
  err:         { color:'#e53935', fontSize:'12px', marginTop:'4px', display:'block' },
  formActions: { marginTop:'16px', display:'flex', gap:'12px' },
  submitBtn:   { padding:'10px 24px', background:'var(--brand)', color:'var(--on-brand)', border:'none', borderRadius:'8px', cursor:'pointer', fontWeight:600 },
  cancelBtn:   { padding:'10px 24px', background:'var(--surface-muted)', color:'var(--text-body)', border:'none', borderRadius:'8px', cursor:'pointer', fontWeight:600 },
  // maxHeight + the table-scroll class (overflow-y: auto, ui.css) make the list
  // itself scroll in its own box — with the table's own sticky header pinned
  // at its top — instead of scrolling the whole page, so the title area above
  // it never moves. An expanded user's details panel scrolls within this same
  // box along with the rest of the list.
  tableWrap:   { overflowX:'auto', maxHeight: 'calc(100vh - 280px)' },
  table:       { width:'100%', borderCollapse:'collapse', background:'var(--surface)', borderRadius:'10px', boxShadow:'0 2px 10px rgba(0,0,0,0.08)' },
  th:          { padding:'12px 16px', background:'var(--table-head-bg)', color:'var(--table-head-text)', textAlign:'left', fontSize:'13px', fontWeight:600 },
  thNum:       { width:'70px', textAlign:'center' },
  td:          { padding:'12px 16px', fontSize:'13px', color:'var(--text-body)', textAlign:'left' },
  tdNum:       { width:'70px', textAlign:'center', color:'var(--text-faint)', fontWeight:600 },
  rowClickable:{ cursor:'pointer' },
  nameBtn:     { display:'inline-flex', alignItems:'center', gap:'8px', padding:0, background:'none', border:'none', font:'inherit', fontSize:'14px', fontWeight:600, color:'var(--link)', cursor:'pointer', textAlign:'left' },
  detailsCell: { padding:'0 16px 16px 86px' },
  details:     { padding:'16px 18px', background:'var(--surface-muted)', borderRadius:'10px' },
  facts:       { display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(200px, 1fr))', gap:'14px 24px', marginBottom:'16px' },
  fact:        { minWidth:0 },
  factLabel:   { fontSize:'11px', fontWeight:700, color:'var(--text-muted)', textTransform:'uppercase', letterSpacing:'0.4px', marginBottom:'3px' },
  factValue:   { fontSize:'13.5px', color:'var(--text-body)', wordBreak:'break-word' },
  actions:     { display:'flex', flexWrap:'wrap', gap:'6px 0', paddingTop:'14px', borderTop:'1px solid var(--border)' },
  rowEven:     { background:'var(--surface)' },
  rowOdd:      { background:'var(--surface-alt)' },
  // Two colours only (white + brand blue), same look for every action — no more
  // one colour per button (green/amber/red/purple).
  actionBtn:   { display:'inline-flex', alignItems:'center', gap:'5px', padding:'5px 10px', marginInlineEnd:'6px', border:'1px solid var(--brand)', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:600, background:'var(--surface)', color:'var(--brand)' },
};
