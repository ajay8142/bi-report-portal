import { useState, useEffect, useRef } from 'react';
import api from '../../api/axiosInstance';
import toast from 'react-hot-toast';
import { useLanguage } from '../../context/LanguageContext';
import { useBranch } from '../../context/BranchContext';
import {
  TextField,
  MenuItem,
  Select,
  InputLabel,
  FormControl,
  Checkbox,
  ListItemText,
  OutlinedInput,
  Autocomplete,
} from '@mui/material';
import Icon from '../../components/ui/Icon';
import IconLabel from '../../components/ui/IconLabel';
import EmptyState from '../../components/ui/EmptyState';
import { PanelSkeleton, TableSkeleton } from '../../components/ui/Skeleton';

// Looks up the browser's actual public IP (server-side req.ip is unreliable behind
// NAT/proxies). Tries a couple of providers with a short timeout so a slow/blocked
// lookup never hangs report generation — falls back to the server's own detection.
async function fetchPublicIp() {
  const providers = [
    { url: 'https://api.ipify.org?format=json',       pick: (d) => d.ip },
    { url: 'https://api64.ipify.org?format=json',      pick: (d) => d.ip },
  ];
  for (const { url, pick } of providers) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`${url} responded ${res.status}`);
      const ip = pick(await res.json());
      if (ip) return ip;
    } catch (err) {
      console.warn('Public IP lookup failed:', err.message);
    }
  }
  return '';
}

function toHTMLDateValue(value) {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return value.split('T')[0];
  return '';
}

// "All" in a multi-select is the single value '*' (the server expands it to every value of
// the list, or to NULL — see resolveAllValueParams). Works out what a multi-select holds after
// the user ticks or unticks something. `selected` is the array MUI reports after the click.
function nextMultiValue(previous, selected, allValues, hasAllOption) {
  const wasAll = previous.includes('*');
  const nowAll = selected.includes('*');
  if (!hasAllOption) {
    // No "All" entry: '*' is only the "nothing chosen" stand-in.
    const next = nowAll && selected.length > 1 ? selected.filter((v) => v !== '*') : selected;
    return next.length === 0 ? ['*'] : next;
  }
  const everyPrev = allValues.length > 0 && allValues.every((v) => previous.includes(v));
  if (!wasAll && nowAll) return everyPrev ? [] : ['*']; // clicked "All": select everything (or clear, if already everything)
  if (wasAll && !nowAll) return [];                      // unticked "All": clear
  if (wasAll && nowAll && selected.length > 1) {         // unticked one value while "All" was on: keep the rest
    const toggled = selected.find((v) => v !== '*');
    return allValues.filter((v) => v !== toggled);
  }
  return selected;
}

function ParamField({ param, value, onChange, error = false }) {
  const { t } = useLanguage();
  const { name, label, dataType, UIType, multiValuesAllowed, lovLabels, values: lovValues, defaultValue, mandatory, useNullForAll, selectAll } = param;

  const isLov = (UIType === 'menu' || UIType === 'check' || UIType === 'radio') && lovLabels?.length > 0;
  const isDate = dataType === 'date' || UIType === 'date';
  const isGlCode = (name || '').toUpperCase().replace(/[\s_]/g, '').includes('GLCODE');

  let indicator = '';
  if (mandatory) {
    indicator = ' *';
  } else if (useNullForAll && multiValuesAllowed) {
    indicator = t('indicator_all_suffix');
  }
  const displayLabel = `${label}${indicator}`;

  const labelFor = (val) => {
    const idx = lovValues.findIndex((v) => v === val);
    return idx >= 0 && lovLabels[idx] ? lovLabels[idx] : val;
  };

  // The report defines this parameter with "Add 'Select All' Option": offer an "All" entry.
  const allValues = (lovValues || []).filter((v) => v !== '' && v !== '*');
  const hasAllOption = [true, 1, 'true', '1'].includes(selectAll) && !!multiValuesAllowed;

  if (isLov && isGlCode && multiValuesAllowed) {
    const raw = Array.isArray(value) ? value : (value ? [value] : []);
    const isAll = raw.includes('*');
    const everyChecked = allValues.length > 0 && allValues.every((v) => raw.includes(v));
    const safeValue = hasAllOption ? raw : raw.filter(v => v !== '*');
    return (
      <Autocomplete
        multiple
        fullWidth
        disableCloseOnSelect
        options={hasAllOption ? ['*', ...lovValues] : lovValues}
        getOptionLabel={(v) => (v === '*' ? t('all') : labelFor(v))}
        value={safeValue}
        onChange={(e, newValue) => onChange(name, nextMultiValue(raw, newValue, allValues, hasAllOption))}
        renderOption={(props, option) => (
          <li {...props} key={option}>
            <Checkbox checked={option === '*' ? (isAll || everyChecked) : ((hasAllOption && isAll) || safeValue.indexOf(option) > -1)} />
            <ListItemText primary={option === '*' ? t('all') : labelFor(option)} />
          </li>
        )}
        renderInput={(params) => (
          <TextField {...params} error={error} label={displayLabel} InputLabelProps={{ shrink: true }} placeholder={t('search_gl_code_placeholder')} />
        )}
      />
    );
  }

  if (isLov && isGlCode && !multiValuesAllowed) {
    return (
      <Autocomplete
        fullWidth
        options={lovValues}
        getOptionLabel={labelFor}
        value={value || null}
        onChange={(e, newValue) => onChange(name, newValue || '')}
        renderInput={(params) => (
          <TextField {...params} error={error} label={displayLabel} InputLabelProps={{ shrink: true }} placeholder={t('search_gl_code_placeholder')} />
        )}
      />
    );
  }

  if (isLov && multiValuesAllowed) {
    const safeValue = Array.isArray(value) ? value : (value ? [value] : []);
    const isAll = safeValue.includes('*');
    const everyChecked = allValues.length > 0 && allValues.every((v) => safeValue.includes(v));
    return (
      <FormControl fullWidth error={error}>
        <InputLabel shrink id={`${name}-label`}>{displayLabel}</InputLabel>
        <Select
          multiple
          labelId={`${name}-label`}
          value={safeValue}
          onChange={(e) => onChange(name, nextMultiValue(safeValue, e.target.value, allValues, hasAllOption))}
          input={<OutlinedInput label={displayLabel} notched />}
          renderValue={(selected) => {
            if (selected.includes('*') || (hasAllOption && everyChecked)) return <span>{t('all')}</span>;
            return selected.map(labelFor).join(', ');
          }}
        >
          {hasAllOption && (
            <MenuItem key="*" value="*">
              <Checkbox checked={isAll || everyChecked} indeterminate={!isAll && !everyChecked && safeValue.length > 0} />
              <ListItemText primary={t('all')} />
            </MenuItem>
          )}
          {lovLabels.map((lbl, i) => {
            const val = lovValues[i] || lbl;
            return (
              <MenuItem key={val} value={val}>
                <Checkbox checked={(hasAllOption && isAll) || safeValue.indexOf(val) > -1} />
                <ListItemText primary={lbl} />
              </MenuItem>
            );
          })}
        </Select>
      </FormControl>
    );
  }

  if (isLov && !multiValuesAllowed) {
    return (
      <TextField
        select
        fullWidth
        error={error}
        label={displayLabel}
        value={value || ''}
        InputLabelProps={{ shrink: true }}
        onChange={(e) => onChange(name, e.target.value)}
      >
        <MenuItem value=""><em>{t('select_dash')}</em></MenuItem>
        {lovLabels.map((lbl, i) => (
          <MenuItem key={i} value={lovValues[i] || lbl}>{lbl}</MenuItem>
        ))}
      </TextField>
    );
  }

  if (isDate) {
    return (
      <FormControl fullWidth error={error}>
        <InputLabel shrink htmlFor={`date-${name}`}>{displayLabel}</InputLabel>
        <OutlinedInput
          id={`date-${name}`}
          type="date"
          label={displayLabel}
          notched
          inputProps={{ max: '9999-12-31' }}
          value={value || ''}
          onChange={(e) => {
            const val = e.target.value;
            if (val && val.split('-')[0]?.length > 4) return;
            onChange(name, val);
          }}
        />
      </FormControl>
    );
  }

  return (
    <TextField
      fullWidth
      error={error}
      type={dataType === 'integer' || dataType === 'float' ? 'number' : 'text'}
      label={displayLabel}
      placeholder={defaultValue || ''}
      InputLabelProps={{ shrink: true }}
      value={value || ''}
      onChange={(e) => onChange(name, e.target.value)}
    />
  );
}

const FORMATS = ['pdf', 'xlsx', 'html', 'csv', 'rtf', 'xml'];

// Internal/system parameters that should never be shown as input fields —
// they're still submitted with their default/current value when the report runs.
const HIDDEN_PARAMS = ['PM_USER_ID', 'PM_ROLE_ID', 'PM_MODULE', 'REPORT_LANGUAGE'];
// `hidden` comes from ReportingTool's "Hidden — set by Report Hub" switch; the
// server sets those values itself (clientController.applyHiddenParams).
const isVisibleParam = (p) => !p.hidden && !HIDDEN_PARAMS.includes((p.name || '').toUpperCase());

// "Has the user chosen/typed something?" — a multi-select counts only if it has an entry.
const hasValue = (v) => (Array.isArray(v)
  ? v.some((x) => x !== null && x !== undefined && String(x).trim() !== '')
  : v !== null && v !== undefined && String(v).trim() !== '');

export default function GenerateReport() {
  const { t, language } = useLanguage();
  const { currentBranch, loaded: branchLoaded } = useBranch() || {};
  const [modules,      setModules]      = useState([]);
  const [activeModule, setActiveModule] = useState(null);
  const [reports,      setReports]      = useState([]);
  const [activeReport, setActiveReport] = useState(null);
  const [params,       setParams]       = useState([]);
  const [paramValues,  setParamValues]  = useState({});
  const [format,       setFormat]       = useState('pdf');
  const [loading,      setLoading]      = useState(true);
  const [running,      setRunning]      = useState(false);
  // Names of mandatory parameters the user left empty when pressing Generate.
  const [missing,      setMissing]      = useState([]);

  useEffect(() => {
    api.get('/client/modules')
      .then(r => setModules(r.data.data))
      .catch(() => toast.error(t('toast_load_modules_failed')))
      .finally(() => setLoading(false));
  }, [t]);

  const loadReports = async (mod) => {
    setActiveModule(mod);
    setActiveReport(null);
    setParams([]);
    setParamValues({});
    setLoading(true);
    try {
      const res = await api.get('/client/modules/reports', { params: { path: mod.absolutePath } });
      setReports(res.data.data);
    } catch { toast.error(t('toast_load_reports_failed')); }
    finally  { setLoading(false); }
  };

  const loadParams = async (report) => {
    setActiveReport(report);
    setParams([]);
    setParamValues({});
    setMissing([]);
    setLoading(true);
    try {
      const res = await api.get('/client/reports/parameters', { params: { path: report.absolutePath } });
      const ps  = res.data.data || [];
      setParams(ps);
      const defaults = {};
      ps.forEach(p => {
        const isDate = p.dataType === 'date' || p.UIType === 'date';
        if (p.defaultValue) {
          if (isDate) {
            defaults[p.name] = toHTMLDateValue(p.defaultValue);
          } else {
            defaults[p.name] = p.multiValuesAllowed ? [p.defaultValue] : p.defaultValue;
          }
        } else if (p.multiValuesAllowed) {
          defaults[p.name] = [];
        } else {
          defaults[p.name] = '';
        }
      });
      setParamValues(defaults);
    } catch { toast.error(t('toast_load_parameters_failed')); }
    finally  { setLoading(false); }
  };

  // Account Class's allowed-values package call now depends on the user's
  // current branch (PKG_USER_REPORT_RESTRICTION.GET_ALLOWED_ACCOUNT_CLASSES,
  // P_CURR_BRANCH — see clientController.applyCoreBankingFilter), so a branch
  // switch while a report's parameters are already on screen must re-fetch
  // them, or the Account Class dropdown would keep showing the previous
  // branch's allowed values. Skips the initial branch resolution on mount
  // (null -> the real value isn't a user-driven switch) and only reacts to
  // an actual change afterwards.
  const branchInitRef = useRef(false);
  const prevBranchRef = useRef(null);
  useEffect(() => {
    if (!branchLoaded) return;
    if (!branchInitRef.current) {
      branchInitRef.current = true;
      prevBranchRef.current = currentBranch;
      return;
    }
    if (prevBranchRef.current !== currentBranch) {
      prevBranchRef.current = currentBranch;
      // Deferred to a timer so this effect never calls setState (loadParams'
      // first lines do) synchronously on its own render pass.
      if (activeReport) setTimeout(() => loadParams(activeReport), 0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only react to the branch itself changing
  }, [currentBranch, branchLoaded]);

  const handleParamChange = (name, val) => {
    setParamValues(prev => ({ ...prev, [name]: val }));
    setMissing(prev => (prev.includes(name) ? prev.filter(n => n !== name) : prev));
  };

  const runReport = async (action) => {
    // Every mandatory (asterisk) parameter needs a value before the report runs.
    const empty = params.filter(p => p.mandatory && isVisibleParam(p) && !hasValue(paramValues[p.name]));
    if (empty.length) {
      setMissing(empty.map(p => p.name));
      toast(t('warn_fill_mandatory', { fields: empty.map(p => p.label || p.name).join(', ') }), { icon: '⚠️' });
      // Bring the first empty field into view.
      const first = empty[0].name;
      setTimeout(() => {
        const cell = [...document.querySelectorAll('[data-param]')].find(el => el.dataset.param === first);
        cell?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        cell?.querySelector('input, [role="combobox"], select, textarea')?.focus({ preventScroll: true });
      }, 0);
      return;
    }
    setMissing([]);
    setRunning(true);
    try {
      const paramPayload = params.map(p => ({
        name:               p.name,
        dataType:           p.dataType,
        UIType:             p.UIType,
        multiValuesAllowed: p.multiValuesAllowed,
        dateFormatString:   p.dateFormatString,
        useNullForAll:      p.useNullForAll,
        values: (() => {
          const value = paramValues[p.name];
          if (Array.isArray(value)) {
            return value.filter(v => v !== null && v !== undefined && v !== '');
          }
          return value ? [String(value)] : [];
        })(),
      }));

      // req.ip resolves to the loopback address (::1) when the app is accessed over
      // localhost/NAT, so ask a public IP lookup service for the client's real IP.
      const clientIp = await fetchPublicIp();

      const res = await api.post('/client/reports/run', {
        reportPath: activeReport.absolutePath,
        format,
        params: paramPayload,
        action,
        clientIp,
      }, { responseType: 'blob' });

      const blob     = new Blob([res.data], { type: res.headers['content-type'] });
      const url      = URL.createObjectURL(blob);
      const filename = activeReport.displayName + '.' + format;

      if (action === 'preview') {
        // PDF is the only format with a preview feature — Generate always opens one
        // for it. Wrap the blob in a small page of our own: a full-bleed iframe
        // (toolbar=0 hides the browser's built-in PDF toolbar) plus a Download
        // button, since the browser's own PDF toolbar is hidden.
        const win = window.open('', '_blank');
        win.document.write(`<!DOCTYPE html>
<html>
<head>
<title>${filename}</title>
<style>
  html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; }
  iframe { position: fixed; inset: 0; width: 100%; height: 100%; border: none; }
  .download-btn {
    position: fixed; top: 14px; right: 18px; z-index: 10;
    display: inline-flex; align-items: center; gap: 6px;
    padding: 8px 16px; background: #EA580C; color: #fff; /* keep in sync with --brand in theme.css: this is a standalone popup document with no access to the app's stylesheet */
    font: 600 13px/1 system-ui, sans-serif; text-decoration: none;
    border-radius: 6px; box-shadow: 0 2px 8px rgba(0,0,0,0.25);
  }
</style>
</head>
<body>
  <a class="download-btn" href="${url}" download="${filename}">${t('viewer_download_button')}</a>
  <iframe src="${url}#toolbar=0"></iframe>
</body>
</html>`);
        win.document.close();
      } else {
        // No preview feature for any other format — Generate downloads it directly.
        const a    = document.createElement('a');
        a.href     = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
      }
      toast.success(action === 'preview' ? t('toast_report_opened_success') : t('toast_report_downloaded_success'));
    } catch {
      toast.error(t('toast_run_report_failed'));
    }
    finally  { setRunning(false); }
  };

  return (
    <div style={s.page}>
      <h2 style={s.heading}>{t('heading_generate_report')}</h2>

      {/* Breadcrumb */}
      <div style={s.breadcrumb}>
        <span
          style={activeModule ? s.crumbLink : s.crumbCurrent}
          onClick={() => { setActiveModule(null); setActiveReport(null); setReports([]); setParams([]); }}
        >
          <IconLabel icon="folder" tone="brand">{t('modules')}</IconLabel>
        </span>
        {activeModule && (
          <>
            <Icon name="chevron" style={s.sep} />
            <span
              style={activeReport ? s.crumbLink : s.crumbCurrent}
              onClick={() => { setActiveReport(null); setParams([]); }}
            >
              <IconLabel icon="folderOpen" tone="brand">{activeModule.displayName}</IconLabel>
            </span>
          </>
        )}
        {activeReport && (
          <>
            <Icon name="chevron" style={s.sep} />
            <span style={s.crumbCurrent}><IconLabel icon="report" tone="brand">{activeReport.displayName}</IconLabel></span>
          </>
        )}
      </div>

      {loading && (activeReport
        ? <div style={s.panel}><PanelSkeleton /></div>
        : <TableSkeleton headers={[t('col_sno'), activeModule ? t('col_report_name') : t('col_module_name')]} />
      )}

      {/* Modules Table */}
      {!activeModule && !loading && (modules.length === 0 ? (
        <EmptyState icon="folderEmpty" title={t('empty_no_modules_assigned')} hint={t('empty_hint_contact_admin')} />
      ) : (
        <div className="table-scroll" style={s.tableWrap}>
          <table className="data-table" style={s.table}>
            <thead>
              <tr>
                <th style={{ ...s.th, ...s.thNum }}>{t('col_sno')}</th>
                <th style={s.th}>{t('col_module_name')}</th>
              </tr>
            </thead>
            <tbody>
              {modules.map((mod, i) => (
                <tr
                  key={mod.absolutePath}
                  style={{ ...(i % 2 === 0 ? s.rowEven : s.rowOdd), cursor: 'pointer' }}
                  onClick={() => loadReports(mod)}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--row-hover)'}
                  onMouseLeave={e => e.currentTarget.style.background = i % 2 === 0 ? 'var(--surface)' : 'var(--surface-alt)'}
                >
                  <td style={{ ...s.td, ...s.tdNum }}>{i + 1}</td>
                  <td style={s.td}><IconLabel icon="folderOpen" tone="brand">{mod.displayName}</IconLabel></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}

      {/* Reports Table */}
      {activeModule && !activeReport && !loading && (reports.length === 0 ? (
        <EmptyState icon="folderEmpty" title={t('empty_no_reports_assigned')} hint={t('empty_hint_contact_admin')} />
      ) : (
        <div className="table-scroll" style={s.tableWrap}>
          <table className="data-table" style={s.table}>
            <thead>
              <tr>
                <th style={{ ...s.th, ...s.thNum }}>{t('col_sno')}</th>
                <th style={s.th}>{t('col_report_name')}</th>
              </tr>
            </thead>
            <tbody>
              {reports.map((r, i) => (
                <tr
                  key={r.absolutePath}
                  style={{ ...(i % 2 === 0 ? s.rowEven : s.rowOdd), cursor: 'pointer' }}
                  onClick={() => loadParams(r)}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--row-hover)'}
                  onMouseLeave={e => e.currentTarget.style.background = i % 2 === 0 ? 'var(--surface)' : 'var(--surface-alt)'}
                >
                  <td style={{ ...s.td, ...s.tdNum }}>{i + 1}</td>
                  <td style={s.td}><IconLabel icon="report">{r.displayName}</IconLabel></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}

      {/* Parameters & Output */}
      {activeReport && !loading && (
        <>
          {/* Parameters Panel */}
          <div style={s.panel}>
            <h3 style={s.panelTitle}>{t('parameters')}</h3>
            {(() => {
              const visibleParams = params.filter(isVisibleParam);
              return visibleParams.length === 0 ? (
                <EmptyState bare icon="tune" tone="neutral" title={t('msg_no_parameters')} />
              ) : (
                <div style={s.paramGrid}>
                  {visibleParams.map(p => (
                    <div key={p.name} data-param={p.name} style={s.paramCell}>
                      <ParamField param={p} value={paramValues[p.name]} onChange={handleParamChange} error={missing.includes(p.name)} />
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>

          {/* Output Options Panel */}
          <div style={{ ...s.panel, background: 'var(--surface-alt)', marginTop: '16px' }}>
            <h3 style={s.panelTitle}>{t('output_options')}</h3>
            <div style={s.outputRow}>
              <div style={s.outputField}>
                <label style={s.label}>{t('output_format')}</label>
                <select
                  value={format}
                  onChange={e => setFormat(e.target.value)}
                  style={s.select}
                >
                  {FORMATS.map(fmt => (
                    <option key={fmt} value={fmt}>{fmt.toUpperCase()}</option>
                  ))}
                </select>
              </div>
              <div style={s.outputField}>
                <label style={s.label}>{t('report_language')}</label>
                {/* Locked to the language assigned to this user (USERS.REPORT_LANGUAGE) —
                    reports always generate in that language; see clientController.runReport. */}
                <div style={s.staticValue}>{t(`lang_name_${language}`)}</div>
              </div>
            </div>
            <div style={s.runWrap}>
              {/* Generate is always available for any assigned, enabled report — no
                  flag gates it any more. PDF previews first (with its own Download
                  button inside the preview tab); every other format has no preview
                  feature, so Generate downloads it directly. */}
              <button
                style={{ ...s.runBtn, opacity: running ? 0.7 : 1, cursor: running ? 'not-allowed' : 'pointer' }}
                onClick={() => runReport(format === 'pdf' ? 'preview' : 'download')}
                disabled={running}
              >
                {running ? t('running') : <><Icon name="view" /> {t('word_generate')}</>}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

const s = {
  page:       { padding: '32px' },
  heading:    { fontSize: '22px', fontWeight: 700, color: 'var(--heading)', marginBottom: '8px', textAlign: 'center' },
  breadcrumb: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '2px', marginBottom: '16px', fontSize: '14px' },
  crumbLink:  { cursor: 'pointer', color: 'var(--link)', fontWeight: 600 },
  crumbCurrent:{ color: 'var(--text-body)', fontWeight: 600 },
  sep:        { margin: '0 4px', color: 'var(--text-sep)' },
  // maxHeight + the table-scroll class (overflow-y: auto, ui.css) make the list
  // itself scroll in its own box — with the table's own sticky header pinned
  // at its top — instead of scrolling the whole page, so the title/breadcrumb
  // area above it never moves.
  tableWrap:  { overflowX: 'auto', maxHeight: 'calc(100vh - 280px)' },
  table:      { width: '100%', borderCollapse: 'collapse', background: 'var(--surface)', borderRadius: '10px', boxShadow: '0 2px 10px rgba(0,0,0,0.08)' },
  th:         { padding: '12px 16px', background: 'var(--table-head-bg)', color: 'var(--table-head-text)', textAlign: 'left', fontSize: '13px', fontWeight: 600 },
  thNum:      { width: '70px', textAlign: 'center' },
  td:         { padding: '12px 16px', fontSize: '13px', color: 'var(--text-body)', verticalAlign: 'middle' , textAlign: 'left'},
  tdNum:      { width: '70px', textAlign: 'center', color: 'var(--text-faint)', fontWeight: 600 },
  rowEven:    { background: 'var(--surface)' },
  rowOdd:     { background: 'var(--surface-alt)' },
  panel:      { background: 'var(--surface)', borderRadius: '10px', boxShadow: '0 2px 10px rgba(0,0,0,0.08)', padding: '24px' },
  panelTitle: { fontSize: '15px', fontWeight: 700, color: 'var(--heading)', marginBottom: '20px', textAlign: 'center' },
  paramGrid:  { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '20px' },
  paramCell:  { minWidth: 0 },
  outputRow:  { display: 'flex', gap: '24px', flexWrap: 'wrap', justifyContent: 'center', marginBottom: '20px' },
  outputField:{ display: 'flex', flexDirection: 'column', gap: '6px', minWidth: '200px' },
  label:      { fontSize: '13px', fontWeight: 600, color: 'var(--text-2)' },
  select:     { padding: '10px 14px', borderRadius: '8px', border: '1px solid var(--border-strong)', fontSize: '14px', color: 'var(--text-body)', background: 'var(--surface)', cursor: 'pointer' },
  staticValue:{ padding: '10px 14px', borderRadius: '8px', border: '1px solid var(--border-soft)', fontSize: '14px', color: 'var(--text-body)', background: 'var(--page-bg)' },
  runWrap:    { display: 'flex', justifyContent: 'center' },
  runBtn:     { display: 'inline-flex', alignItems: 'center', gap: '8px', padding: '12px 36px', background: 'var(--brand)', color: 'var(--on-brand)', border: 'none', borderRadius: '8px', fontSize: '15px', fontWeight: 700, cursor: 'pointer' },
};
