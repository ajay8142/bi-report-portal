import { useEffect, useState } from 'react';
import api from '../../api/axiosInstance';
import { useLanguage } from '../../context/LanguageContext';
import StatusChip from '../../components/ui/StatusChip';

// A collapsible section of a user's details panel (Users page): "Profile",
// "Restrictions". The header shows the title and an optional one-line summary.
export function DetailSection({ title, summary, defaultOpen = false, onOpen, children }) {
  const [open, setOpen] = useState(defaultOpen);
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && onOpen) onOpen();
  };
  return (
    <section style={s.section}>
      <button type="button" style={s.sectionHead} onClick={toggle} aria-expanded={open}>
        <span style={{ ...s.chevron, transform: open ? 'rotate(90deg)' : 'none' }} aria-hidden="true">›</span>
        <span style={s.sectionTitle}>{title}</span>
        {summary && <span style={s.sectionSummary}>{summary}</span>}
      </button>
      {open && <div className="reveal" style={s.sectionBody}>{children}</div>}
    </section>
  );
}

// Long lists get a search box (Account Class, Product Code).
const SEARCHABLE = /account class|product/i;

// One restriction as its own full-width dropdown: the header shows the name and
// how many values are allowed; opened, it lists every allowed value, with a
// search box for Account Class and Product Code.
function RestrictionItem({ dim }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const hasValues = dim.restricted && dim.values.length > 0;
  const hasRoles = dim.restricted && Array.isArray(dim.roles) && dim.roles.length > 0;
  const searchable = hasValues && SEARCHABLE.test(dim.name);
  const q = query.trim().toUpperCase();
  const shown = q ? dim.values.filter((v) => v.toUpperCase().includes(q)) : dim.values;
  return (
    <div style={s.item}>
      <button type="button" style={s.itemHead} onClick={() => setOpen(!open)} aria-expanded={open}>
        <span style={{ ...s.chevron, transform: open ? 'rotate(90deg)' : 'none' }} aria-hidden="true">›</span>
        <span style={s.itemTitle}>{dim.name}</span>
        {!dim.restricted
          ? <StatusChip tone="neutral">{t('restrictions_unrestricted')}</StatusChip>
          : dim.values.length === 0
            ? <StatusChip tone="danger">{t('restrictions_none_allowed')}</StatusChip>
            : <StatusChip tone="neutral">{t('restrictions_allowed_count', { count: dim.values.length })}</StatusChip>}
      </button>
      {open && (
        <div className="reveal" style={s.itemBody}>
          {!dim.restricted && <div style={s.note}>{t('restrictions_all_values')}</div>}
          {dim.restricted && dim.values.length === 0 && <div style={s.note}>{t('restrictions_nothing_visible')}</div>}
          {searchable && (
            <div style={s.searchWrap}>
              <span style={s.searchIcon} aria-hidden="true">⌕</span>
              <input
                type="search"
                style={s.search}
                placeholder={t('restrictions_search', { name: dim.name })}
                aria-label={t('restrictions_search', { name: dim.name })}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          )}
          {hasValues && (
            <>
              <div style={s.values}>
                {shown.map((v) => <span key={v} style={s.value}>{v}</span>)}
                {shown.length === 0 && <span style={s.note}>{t('restrictions_no_match')}</span>}
              </div>
              {q && <div style={s.note}>{t('restrictions_matches', { shown: shown.length, count: dim.values.length })}</div>}
            </>
          )}
          {hasRoles && (
            <div style={s.roleWrap}>
              <div style={s.note}>{t('restrictions_role_breakdown_note')}</div>
              {dim.roles.map((role) => (
                <div key={role.roleId} style={s.roleCard}>
                  <div style={s.roleHead}>{t('restrictions_role')}: {role.roleId}</div>
                  <div style={s.roleRow}>
                    <span style={s.roleLabel}>{t('restrictions_branches')}:</span>
                    <div style={s.values}>
                      {role.branches.map((b) => <span key={b} style={s.value}>{b}</span>)}
                    </div>
                  </div>
                  <div style={s.roleRow}>
                    <span style={s.roleLabel}>{t('restrictions_account_classes')}:</span>
                    <div style={s.values}>
                      {role.accountClasses.map((ac) => <span key={ac} style={s.value}>{ac}</span>)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// "Restrictions" section: Branch Code / Product Code / Account Class values
// this user is allowed, resolved the same way a report run resolves them (see
// backend clientController.getRestrictions). Account Class additionally
// carries a role -> branches -> account-classes breakdown (dim.roles), shown
// below the flat value list, since actual row-level restriction is applied
// per-role (branch AND account class combo), not as one flat allow-list.
// Loaded when opened — or right away when defaultOpen is set. `endpoint` is
// the user's own self-service route (/client/restrictions) — there is no
// admin-side equivalent today.
export default function UserRestrictions({ endpoint, defaultOpen = false }) {
  const { t } = useLanguage();
  // defaultOpen starts already "loading" via this initializer (not a setState
  // call inside the mount effect below) so the fetch it kicks off only ever
  // updates state from its own .then/.catch, never synchronously in an effect.
  const [state, setState] = useState(() => (defaultOpen ? { loading: true, error: null, data: null } : { loading: false, error: null, data: null }));

  const fetchData = () => {
    api.get(endpoint)
      .then((res) => setState({ loading: false, error: null, data: res.data.data }))
      .catch((err) => setState({ loading: false, error: err.response?.data?.message || t('restrictions_load_failed'), data: null }));
  };

  const load = () => {
    if (state.data || state.loading) return;
    setState({ loading: true, error: null, data: null });
    fetchData();
  };

  useEffect(() => {
    if (defaultOpen) fetchData();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetch once on mount only
  }, []);

  const summary = state.data
    ? state.data.dimensions.map((d) => `${d.name}: ${d.restricted ? d.values.length : t('restrictions_unrestricted').toLowerCase()}`).join(' · ')
    : null;

  return (
    <DetailSection title={t('restrictions_title')} summary={summary} defaultOpen={defaultOpen} onOpen={load}>
      {state.loading && <div style={s.note}>{t('loading')}</div>}
      {state.error && <div style={s.error}>{state.error}</div>}
      {state.data && (
        <div style={s.list}>
          {state.data.dimensions.map((d) => <RestrictionItem key={d.id} dim={d} />)}
        </div>
      )}
    </DetailSection>
  );
}

const s = {
  section:        { borderBottom:'1px solid var(--border)', padding:'4px 0' },
  sectionHead:    { display:'flex', alignItems:'center', gap:'10px', width:'100%', padding:'10px 2px', background:'none', border:'none', font:'inherit', cursor:'pointer', textAlign:'start' },
  chevron:        { display:'inline-block', width:'14px', fontSize:'18px', lineHeight:1, color:'var(--text-muted)', transition:'transform 0.15s' },
  sectionTitle:   { fontSize:'14px', fontWeight:700, color:'var(--heading)' },
  sectionSummary: { fontSize:'12px', color:'var(--text-muted)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', minWidth:0 },
  sectionBody:    { padding:'4px 0 16px' },
  list:           { display:'flex', flexDirection:'column', gap:'10px' },
  item:           { background:'var(--surface)', border:'1px solid var(--border)', borderRadius:'12px', boxShadow:'0 1px 3px rgba(0,0,0,0.05)', overflow:'hidden' },
  itemHead:       { display:'flex', alignItems:'center', gap:'10px', width:'100%', padding:'12px 16px', background:'none', border:'none', font:'inherit', cursor:'pointer', textAlign:'start' },
  itemTitle:      { flex:1, fontSize:'14px', fontWeight:700, color:'var(--heading)' },
  itemBody:       { display:'flex', flexDirection:'column', gap:'10px', padding:'4px 16px 16px', borderTop:'1px solid var(--border)', paddingTop:'14px' },
  note:           { fontSize:'12px', color:'var(--text-muted)' },
  error:          { fontSize:'13px', color:'var(--tone-danger-fg)' },
  roleWrap:       { display:'flex', flexDirection:'column', gap:'8px', marginTop:'4px' },
  roleCard:       { background:'var(--surface-muted)', border:'1px solid var(--border)', borderRadius:'10px', padding:'10px 12px', display:'flex', flexDirection:'column', gap:'6px' },
  roleHead:       { fontSize:'13px', fontWeight:700, color:'var(--heading)' },
  roleRow:        { display:'flex', flexDirection:'column', gap:'4px' },
  roleLabel:      { fontSize:'11px', fontWeight:600, color:'var(--text-muted)', textTransform:'uppercase' },
  searchWrap:     { position:'relative', maxWidth:'420px' },
  searchIcon:     { position:'absolute', insetInlineStart:'10px', top:'50%', transform:'translateY(-50%)', color:'var(--text-muted)', fontSize:'15px', pointerEvents:'none' },
  search:         { width:'100%', padding:'8px 10px 8px 30px', border:'1px solid var(--border)', borderRadius:'8px', fontSize:'13px', boxSizing:'border-box', background:'var(--surface-muted)', color:'var(--text-body)', outline:'none' },
  values:         { display:'flex', flexWrap:'wrap', gap:'6px' },
  value:          { padding:'3px 10px', borderRadius:'999px', background:'var(--brand-soft)', color:'var(--brand-strong)', fontSize:'12px', fontWeight:600, fontFamily:'ui-monospace, SFMono-Regular, Consolas, monospace' },
};
