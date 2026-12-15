import { useState, useEffect, useRef } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import api from '../../api/axiosInstance';
import toast from 'react-hot-toast';
import { useLanguage } from '../../context/LanguageContext';
import { MASK_TYPES, usesFirst, usesLast, maskValue, describeMask } from '../../utils/masking';
import Icon from '../../components/ui/Icon';
import EmptyState from '../../components/ui/EmptyState';
import StatusChip from '../../components/ui/StatusChip';
import { TableSkeleton } from '../../components/ui/Skeleton';

// Admin "Masking" page: the shared list of masked columns (MASKING_RULES).
// A user sees these columns masked in a report when that report's assignment
// has Masking switched on (Assign Reports). The backend finds them in each
// report's SQL by name, also when the SQL renames them (maskingEngine.js).

const EMPTY = { columnName: '', maskType: 'SHOW_LAST', showFirst: 4, showLast: 2, maskChar: 'X', isActive: true };
const SAMPLE = '1234567890';
const MASK_CHAR = /^[!#-&(-~]$/; // same rule as the backend: one printable ASCII character, not a quote
const tone = (name) => ({ background: `var(--tone-${name}-bg)`, color: `var(--tone-${name}-fg)` });

export default function MaskingRules() {
  const { t } = useLanguage();
  const [rules, setRules]       = useState([]);
  const [loaded, setLoaded]     = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId]     = useState(null);
  const [saving, setSaving]     = useState(false);
  const [sample, setSample]     = useState(SAMPLE);
  const [options, setOptions]   = useState({ q: '', list: [] });
  const [searching, setSearching] = useState(false);
  const searchSeq = useRef(0);

  const { register, handleSubmit, reset, control, formState: { errors } } = useForm({ defaultValues: EMPTY });
  const form = useWatch({ control });
  const columnName = String(form.columnName || '').trim().toUpperCase();

  useEffect(() => {
    let alive = true;
    api.get('/admin/masking-rules')
      .then((res) => { if (alive) setRules(res.data.data); })
      .catch(() => { if (alive) toast.error(t('toast_masking_rules_load_failed')); })
      .finally(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, [reloadKey, t]);
  const reload = () => setReloadKey((k) => k + 1);

  // Column picker: column names in the database containing what was typed
  // (after a short pause; the lookup takes a second or two on a large schema).
  useEffect(() => {
    if (!showForm || columnName.length < 3 || !/^[A-Z0-9_$#]+$/.test(columnName)) return undefined;
    const seq = ++searchSeq.current;
    const timer = setTimeout(() => {
      setSearching(true);
      api.get('/admin/masking-rules/columns', { params: { q: columnName } })
        .then((res) => { if (seq === searchSeq.current) setOptions({ q: columnName, list: res.data.data }); })
        .catch(() => { if (seq === searchSeq.current) setOptions({ q: columnName, list: [] }); })
        .finally(() => { if (seq === searchSeq.current) setSearching(false); });
    }, 400);
    return () => clearTimeout(timer);
  }, [columnName, showForm]);
  const suggestions = columnName.length >= 3 && columnName.includes(options.q) ? options.list : [];

  const columnField = register('columnName', {
    required: t('validation_required'),
    pattern: { value: /^[A-Za-z][A-Za-z0-9_$#]*$/, message: t('validation_masking_column') },
  });
  const countRules = {
    required: t('validation_required'),
    valueAsNumber: true,
    min: { value: 1, message: t('validation_masking_count') },
    max: { value: 50, message: t('validation_masking_count') },
  };

  const scrollToForm = () => setTimeout(() => document.getElementById('masking-form')?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 0);
  const openAdd = () => { reset(EMPTY); setEditId(null); setShowForm(true); scrollToForm(); };
  const openEdit = (r) => {
    reset({
      columnName: r.columnName,
      maskType: r.maskType,
      showFirst: r.showFirst || EMPTY.showFirst,
      showLast: r.showLast || EMPTY.showLast,
      maskChar: r.maskChar || 'X',
      isActive: r.isActive,
    });
    setEditId(r.ruleId);
    setShowForm(true);
    scrollToForm();
  };
  const close = () => { setShowForm(false); setEditId(null); reset(EMPTY); };

  const onSubmit = async (data) => {
    const body = {
      columnName: data.columnName.trim().toUpperCase(),
      maskType: data.maskType,
      ...(usesFirst(data.maskType) ? { showFirst: Number(data.showFirst) } : {}),
      ...(usesLast(data.maskType) ? { showLast: Number(data.showLast) } : {}),
      maskChar: data.maskChar,
      isActive: !!data.isActive,
    };
    setSaving(true);
    try {
      if (editId) await api.put(`/admin/masking-rules/${editId}`, body);
      else await api.post('/admin/masking-rules', body);
      toast.success(t('toast_masking_rule_saved'));
      close();
      reload();
    } catch (err) {
      toast.error(err.response?.data?.message || t('toast_operation_failed'));
    } finally { setSaving(false); }
  };

  const onDelete = async (r) => {
    if (!window.confirm(t('confirm_delete_masking_rule', { column: r.columnName }))) return;
    try {
      await api.delete(`/admin/masking-rules/${r.ruleId}`);
      toast.success(t('toast_masking_rule_deleted'));
      if (editId === r.ruleId) close();
      reload();
    } catch (err) { toast.error(err.response?.data?.message || t('toast_delete_failed')); }
  };

  const preview = maskValue(sample, form);

  return (
    <div style={s.page}>
      <div style={s.header}>
        <h2 style={s.heading}>{t('heading_masking')}</h2>
        <button style={s.addBtn} onClick={openAdd}><Icon name="add" /> {t('add_masked_column')}</button>
      </div>
      <p style={s.sub}>{t('sub_masking')}</p>

      {showForm && (
        <div id="masking-form" className="reveal" style={s.formCard}>
          <h3 style={s.formTitle}>{editId ? t('form_title_edit_masking') : t('form_title_add_masking')}</h3>
          <form onSubmit={handleSubmit(onSubmit)}>
            <div style={s.formRow}>
              <div style={{ ...s.field, minWidth: '260px' }}>
                <label style={s.label} htmlFor="mask-column">{t('masking_column')} *</label>
                <input
                  id="mask-column"
                  style={{ ...s.input, fontFamily: 'monospace' }}
                  list="mask-column-options"
                  autoComplete="off"
                  spellCheck={false}
                  {...columnField}
                  onChange={(e) => { e.target.value = e.target.value.toUpperCase(); columnField.onChange(e); }}
                />
                <datalist id="mask-column-options">
                  {suggestions.map((o) => (
                    <option key={o.columnName} value={o.columnName} label={t('masking_in_tables', { count: o.tableCount })} />
                  ))}
                </datalist>
                {errors.columnName
                  ? <span style={s.err}>{errors.columnName.message}</span>
                  : <span style={s.help}>{searching ? t('masking_searching') : t('masking_column_hint')}</span>}
              </div>
              <div style={s.field}>
                <label style={s.label} htmlFor="mask-type">{t('masking_type')} *</label>
                <select id="mask-type" style={s.input} {...register('maskType')}>
                  {MASK_TYPES.map((mt) => <option key={mt} value={mt}>{t(`mask_type_${mt}`)}</option>)}
                </select>
              </div>
              {usesFirst(form.maskType) && (
                <div style={s.fieldSmall}>
                  <label style={s.label} htmlFor="mask-first">{t('masking_show_first')} *</label>
                  <input id="mask-first" type="number" min={1} max={50} style={s.input} {...register('showFirst', countRules)} />
                  {errors.showFirst && <span style={s.err}>{errors.showFirst.message}</span>}
                </div>
              )}
              {usesLast(form.maskType) && (
                <div style={s.fieldSmall}>
                  <label style={s.label} htmlFor="mask-last">{t('masking_show_last')} *</label>
                  <input id="mask-last" type="number" min={1} max={50} style={s.input} {...register('showLast', countRules)} />
                  {errors.showLast && <span style={s.err}>{errors.showLast.message}</span>}
                </div>
              )}
              <div style={s.fieldSmall}>
                <label style={s.label} htmlFor="mask-char">{t('masking_char')} *</label>
                <input
                  id="mask-char"
                  maxLength={1}
                  style={{ ...s.input, textAlign: 'center', fontFamily: 'monospace' }}
                  {...register('maskChar', { required: t('validation_required'), pattern: { value: MASK_CHAR, message: t('validation_masking_char') } })}
                />
                {errors.maskChar && <span style={s.err}>{errors.maskChar.message}</span>}
              </div>
            </div>

            <div style={s.exampleRow}>
              <label style={s.checkLabel}>
                <input type="checkbox" {...register('isActive')} /> {t('masking_active')}
              </label>
              <div style={s.example}>
                <span style={s.exampleLabel}>{t('masking_example')}</span>
                <input
                  aria-label={t('masking_try_value')}
                  title={t('masking_try_value')}
                  style={s.sampleInput}
                  value={sample}
                  onChange={(e) => setSample(e.target.value)}
                />
                <span aria-hidden="true">→</span>
                <code style={s.code} data-testid="mask-preview">{preview ?? '—'}</code>
              </div>
            </div>

            <div style={s.formActions}>
              <button style={s.submitBtn} type="submit" disabled={saving}>{saving ? t('saving') : t('save')}</button>
              <button style={s.cancelBtn} type="button" onClick={close}>{t('cancel')}</button>
            </div>
          </form>
        </div>
      )}

      {!loaded ? (
        <TableSkeleton headers={[t('col_sno'), t('col_column'), t('col_mask'), t('col_example'), t('col_status'), t('col_actions')]} />
      ) : rules.length === 0 ? (
        <EmptyState
          icon="shield"
          title={t('empty_no_masking_rules')}
          hint={t('empty_hint_masking')}
          action={<button className="btn btn--primary" onClick={openAdd}><Icon name="add" /> {t('add_masked_column')}</button>}
        />
      ) : (
        <div className="table-scroll" style={s.tableWrap}>
          <table className="data-table" style={s.table}>
            <thead>
              <tr>
                <th style={{ ...s.th, ...s.thNum }}>{t('col_sno')}</th>
                <th style={s.th}>{t('col_column')}</th>
                <th style={s.th}>{t('col_mask')}</th>
                <th style={s.th}>{t('col_example')}</th>
                <th style={s.th}>{t('col_status')}</th>
                <th style={s.th}>{t('col_actions')}</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((r, i) => (
                <tr key={r.ruleId} style={i % 2 === 0 ? s.rowEven : s.rowOdd}>
                  <td style={{ ...s.td, ...s.tdNum }}>{i + 1}</td>
                  <td style={{ ...s.td, fontFamily: 'monospace', fontWeight: 600 }}>{r.columnName}</td>
                  <td style={s.td}>{describeMask(t, r)}{r.maskChar && r.maskChar !== 'X' ? ` · ${r.maskChar}` : ''}</td>
                  <td style={{ ...s.td, fontFamily: 'monospace', whiteSpace: 'nowrap' }}>{SAMPLE} → {maskValue(SAMPLE, r)}</td>
                  <td style={s.td}>
                    <StatusChip tone={r.isActive ? 'success' : 'neutral'} dot>
                      {r.isActive ? t('badge_active') : t('badge_inactive')}
                    </StatusChip>
                  </td>
                  <td style={{ ...s.td, whiteSpace: 'nowrap' }}>
                    <button style={{ ...s.actionBtn, ...tone('success') }} onClick={() => openEdit(r)}>{t('action_edit')}</button>
                    <button style={{ ...s.actionBtn, ...tone('danger') }} onClick={() => onDelete(r)}>{t('action_delete')}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const s = {
  page:        { padding:'32px' },
  header:      { display:'flex', justifyContent:'space-between', alignItems:'center', gap:'16px', marginBottom:'8px', flexWrap:'wrap' },
  heading:     { fontSize:'22px', fontWeight:700, color:'var(--heading)', margin:0 },
  sub:         { color:'var(--text-3)', margin:'0 0 20px', fontSize:'14px', maxWidth:'900px', lineHeight:1.5 },
  addBtn:      { display:'inline-flex', alignItems:'center', gap:'6px', padding:'10px 20px', background:'var(--brand)', color:'var(--on-brand)', border:'none', borderRadius:'8px', cursor:'pointer', fontWeight:600 },
  formCard:    { background:'var(--surface)', borderRadius:'10px', padding:'24px', marginBottom:'24px', boxShadow:'0 2px 10px rgba(0,0,0,0.08)' },
  formTitle:   { margin:'0 0 16px', fontSize:'16px', fontWeight:700, color:'var(--heading)' },
  formRow:     { display:'flex', gap:'16px', flexWrap:'wrap', alignItems:'flex-start' },
  field:       { flex:'1', minWidth:'200px' },
  fieldSmall:  { flex:'0 0 150px' },
  label:       { display:'block', marginBottom:'6px', fontSize:'13px', fontWeight:600, color:'var(--text-body)' },
  input:       { width:'100%', padding:'10px 12px', border:'1px solid var(--border)', borderRadius:'8px', fontSize:'14px', boxSizing:'border-box' },
  help:        { color:'var(--text-muted)', fontSize:'12px', marginTop:'4px', display:'block' },
  err:         { color:'#e53935', fontSize:'12px', marginTop:'4px', display:'block' },
  exampleRow:  { display:'flex', alignItems:'center', gap:'24px', marginTop:'16px', flexWrap:'wrap' },
  checkLabel:  { display:'inline-flex', alignItems:'center', gap:'8px', fontSize:'14px', color:'var(--text-body)', cursor:'pointer' },
  example:     { display:'inline-flex', alignItems:'center', gap:'10px', padding:'8px 12px', background:'var(--surface-muted)', borderRadius:'8px', flexWrap:'wrap' },
  exampleLabel:{ fontSize:'11px', fontWeight:700, color:'var(--text-muted)', textTransform:'uppercase', letterSpacing:'0.4px' },
  sampleInput: { width:'150px', padding:'6px 8px', border:'1px solid var(--border)', borderRadius:'6px', fontFamily:'monospace', fontSize:'13px' },
  code:        { fontFamily:'monospace', fontWeight:700, fontSize:'14px', color:'var(--heading)', minWidth:'120px' },
  formActions: { marginTop:'16px', display:'flex', gap:'12px' },
  submitBtn:   { padding:'10px 24px', background:'var(--brand)', color:'var(--on-brand)', border:'none', borderRadius:'8px', cursor:'pointer', fontWeight:600 },
  cancelBtn:   { padding:'10px 24px', background:'var(--surface-muted)', color:'var(--text-body)', border:'none', borderRadius:'8px', cursor:'pointer', fontWeight:600 },
  // maxHeight + the table-scroll class (overflow-y: auto, ui.css) make the list
  // itself scroll in its own box — with the table's own sticky header pinned
  // at its top — instead of scrolling the whole page, so the title area above
  // it never moves.
  tableWrap:   { overflowX:'auto', maxHeight: 'calc(100vh - 280px)' },
  table:       { width:'100%', borderCollapse:'collapse', background:'var(--surface)', borderRadius:'10px', boxShadow:'0 2px 10px rgba(0,0,0,0.08)' },
  th:          { padding:'12px 16px', background:'var(--table-head-bg)', color:'var(--table-head-text)', textAlign:'left', fontSize:'13px', fontWeight:600 },
  thNum:       { width:'70px', textAlign:'center' },
  td:          { padding:'12px 16px', fontSize:'13px', color:'var(--text-body)', textAlign:'left', verticalAlign:'middle' },
  tdNum:       { width:'70px', textAlign:'center', color:'var(--text-faint)', fontWeight:600 },
  rowEven:     { background:'var(--surface)' },
  rowOdd:      { background:'var(--surface-alt)' },
  actionBtn:   { display:'inline-flex', alignItems:'center', gap:'5px', padding:'5px 10px', marginInlineEnd:'6px', border:'none', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:600 },
};
