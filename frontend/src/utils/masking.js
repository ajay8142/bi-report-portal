// Data masking helpers for the admin Masking page. A rule names a business
// concept (e.g. "Account Number") from the masking dictionary
// (backend/config/maskingDimensions.seed.json) rather than a raw column name;
// the mask-type math itself is unaffected by that.
// maskValue is a copy of backend/services/maskingEngine.js maskValue (the
// rows' final masking pass, which gives the same result as the masking SQL),
// so the page's live example shows exactly what a report will show.
// Keep the two in sync.

export const MASK_TYPES = ['SHOW_LAST', 'SHOW_FIRST', 'SHOW_FIRST_LAST', 'MASK_ALL'];

// Which "characters shown" counts a type uses.
export const usesFirst = (type) => type === 'SHOW_FIRST' || type === 'SHOW_FIRST_LAST';
export const usesLast = (type) => type === 'SHOW_LAST' || type === 'SHOW_FIRST_LAST';

// TRIM(TO_CHAR(value)) as Oracle gives it: spaces trimmed, '' is NULL,
// numbers without a leading zero (0.5 -> .5).
function oracleText(value) {
  if (value === null || value === undefined) return null;
  let s = typeof value === 'number' ? String(value).replace(/^(-?)0\./, '$1.') : String(value);
  s = s.replace(/^ +| +$/g, '');
  return s === '' ? null : s;
}

// rule: { maskType, showFirst, showLast, maskChar }
export function maskValue(value, rule) {
  const v = oracleText(value);
  if (v === null) return null;
  const ch = Array.from(v);
  const n = ch.length;
  const c = Array.from(String(rule.maskChar || 'X'))[0] || 'X';
  const first = Number(rule.showFirst) || 0;
  const last = Number(rule.showLast) || 0;
  const fill = (k) => c.repeat(Math.max(k, 0));
  switch (rule.maskType) {
    case 'SHOW_LAST':
      return n <= last ? fill(n) : fill(n - last) + ch.slice(n - last).join('');
    case 'SHOW_FIRST':
      return n <= first ? fill(n) : ch.slice(0, first).join('') + fill(n - first);
    case 'SHOW_FIRST_LAST':
      return n <= first + last ? fill(n) : ch.slice(0, first).join('') + fill(n - first - last) + ch.slice(n - last).join('');
    default:
      return fill(n);
  }
}

// "Show last 2" etc., in the page's language.
export function describeMask(t, rule) {
  const vars = { first: rule.showFirst, last: rule.showLast };
  return t(`mask_desc_${rule.maskType}`, vars);
}
