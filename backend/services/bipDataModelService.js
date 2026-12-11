// ============================================================
//  bipDataModelService.js
//  Supports the restricted-rows integration (see clientController.js's
//  automatic real-BIP restriction + reportingToolService.js's
//  getRestrictedDatasets): fetches a real BI Publisher Data Model's own
//  dataset SQL directly from the catalog, and shapes restricted rows back
//  into BI Publisher's own runtime XML convention — including nested
//  break-groups, confirmed live against the real server (not guessed) via
//  a sequence of controlled tests. See the project plan file for the full
//  record of what was tested and why.
// ============================================================

const AdmZip = require('adm-zip');
const { parseStringPromise } = require('xml2js');
const bip = require('./bipSoapService');

// --- Extraction -------------------------------------------------------
//
// A Data Model object always comes back from CatalogService.downloadObject
// as a zip containing _datamodel.xdm (+ ~metadata.meta, sample.xml) —
// confirmed live against many real downloaded Data Models (a 637-report
// catalog survey hit zero parse errors with this same approach). Parses
// the real XML structurally (not a whole-document regex scan) so it only
// ever reads <dataSets><dataSet><sql> blocks — never a
// <valueSets><valueSet><sql> LOV-backing query, which a flat regex scan
// would otherwise miscount as an extra dataset (confirmed live against a
// real report, Account_Balance_List, which has exactly this shape).
//
// Also reads the <output> section's own declared group structure per
// dataset, needed to correctly rebuild nested break-groups (see
// buildDataDsXml below) — a dataset with no nested sub-group there is
// "flat"; the survey found 247/637 real reports have at least one nested
// dataset, so this isn't a rare case to special-case away.

function parseGroupNode(groupXml) {
  const elements = (groupXml.element || []).map((el) => el.$.name);
  const children = (groupXml.group || []).map(parseGroupNode);
  return { name: groupXml.$.name, source: groupXml.$.source, elements, children };
}

// Returns [{name, sql, groupNode}, ...] for every real dataset, in
// document order. groupNode is null when the dataset has no corresponding
// <output> declaration (treated as flat, using every real column from each
// row — same as today) or when its declared group has no nested children
// (also flat, but the declared element list isn't needed either, since a
// flat dataset's rows already carry every column from the restricted
// query result).
async function extractDatasets(dataModelPath) {
  const buf = await bip.downloadObject(dataModelPath);
  const zip = new AdmZip(buf);
  const entry = zip.getEntry('_datamodel.xdm');
  if (!entry) {
    throw new Error(`${dataModelPath}: no _datamodel.xdm found in downloaded archive`);
  }
  const xml = entry.getData().toString('utf8');
  const parsed = await parseStringPromise(xml, { explicitArray: true, ignoreAttrs: false });

  const root = parsed.dataModel;
  const rawDataSets = root?.dataSets?.[0]?.dataSet || [];
  if (rawDataSets.length === 0) {
    throw new Error(`${dataModelPath}: no <dataSets><dataSet> found`);
  }

  const topGroups = (root?.output?.[0]?.nodeList?.[0]?.dataStructure?.[0]?.group || []).map(parseGroupNode);

  const datasets = [];
  for (const ds of rawDataSets) {
    const name = ds.$?.name;
    const sqlNode = ds.sql?.[0];
    // xml2js with explicitArray:true + a CDATA-only element gives either a
    // plain string (no attributes on <sql>) or {_: "..."} (attributes
    // present, e.g. BI Publisher's own re-save adding nsQuery/xmlRowTagName/
    // bindMultiValueAsCommaSepStr — confirmed live) — handle both.
    const sql = typeof sqlNode === 'string' ? sqlNode : sqlNode?._;
    if (!name || !sql) {
      throw new Error(`${dataModelPath}: dataSet missing a name or <sql> body (non-SQL data source?) — not supported`);
    }
    const groupNode = topGroups.find((g) => g.source === name) || null;
    datasets.push({ name, sql: sql.trim(), groupNode });
  }
  return datasets;
}

// --- XML rebuilding -----------------------------------------------------

function xmlEscValue(v) {
  if (v === null || v === undefined) return '';
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// BI Publisher's RTF "Insert Field" always writes a field's code in
// UPPERCASE (<?BRANCH?>, <?CUSTOMER_NO?>, ...), regardless of how the
// dataset's SQL happened to case its own column alias or how the Data
// Model's <output> declares the element's display name — confirmed live
// against Dormant_Activated: its MainQuery SQL quotes aliases as
// "Branch"/"Customer_No" (Title_Case, carried through verbatim into the
// <output> group's element name/value attributes), while its real RTF
// template's field codes are BRANCH/CUSTOMER_NO. RTF/XSL field binding is
// case-sensitive, so without this the for-each loop over the group still
// matches (group names are already uppercase, e.g. G_1) but every field
// inside it resolves to nothing — a well-formed but entirely empty table,
// no error. The *lookup* into row/by-element-name still uses the original
// casing; only the emitted XML tag is uppercased to match the template.
function fieldsXml(elementNames, row) {
  return elementNames.map((col) => `<${col.toUpperCase()}>${xmlEscValue(row[col])}</${col.toUpperCase()}>`).join('');
}

function rowXml(rowTag, row) {
  const fields = Object.entries(row).map(([col, val]) => `<${col.toUpperCase()}>${xmlEscValue(val)}</${col.toUpperCase()}>`).join('');
  return `<${rowTag}>${fields}</${rowTag}>`;
}

function hasNestedChildren(groupNode) {
  return !!(groupNode && groupNode.children && groupNode.children.length > 0);
}

// Renders one group level for a set of (already dataset-scoped) flat rows
// — recursive, so an arbitrarily deep nesting is supported even though
// every real case found tonight was exactly 2 levels deep. Groups
// CONSECUTIVE rows sharing the same values for this level's own elements
// (not a full re-sort) — matches the restricted dataset's own SQL, which
// already ORDERs BY the same fields real reports group by (confirmed on
// Account_Balance_List's real MainQuery SQL), so adjacency is the correct,
// safe grouping signal rather than an assumption.
// A leaf group (no nested children) emits one instance per row, containing
// that row's own values for the leaf's declared elements — not a
// deduplicating group-by, since a leaf is the repeating detail level.
function renderGroupInstances(groupNode, rows) {
  if (!hasNestedChildren(groupNode)) {
    return rows.map((row) => `<${groupNode.name}>${fieldsXml(groupNode.elements, row)}</${groupNode.name}>`);
  }
  // Consecutive grouping is deliberate: BI Publisher's own data engine does
  // the same — confirmed live 2026-12-03 on Loan Account Summary by Product,
  // whose native output repeats "Branch 000 / Product CR03" whenever the row
  // order changes product (its SQL orders by BRANCH_CODE only). Grouping
  // globally here would make our output differ from the original report.
  const instances = [];
  let i = 0;
  while (i < rows.length) {
    const keyRow = rows[i];
    let j = i + 1;
    while (j < rows.length && groupNode.elements.every((el) => rows[j][el] === keyRow[el])) j++;
    const groupRows = rows.slice(i, j);
    const ownFields = fieldsXml(groupNode.elements, keyRow);
    const childrenXml = groupNode.children
      .map((child) => renderGroupInstances(child, groupRows).join(''))
      .join('');
    instances.push(`<${groupNode.name}>${ownFields}${childrenXml}</${groupNode.name}>`);
    i = j;
  }
  return instances;
}

// Matches BI Publisher's own confirmed-live runtime shape:
//   - Whenever a dataset has ANY declared <output> group at all — leaf
//     (flat) or with nested child groups — it renders using that group's
//     own name directly, not a generic ROWSET/ROW. Confirmed live against a
//     real production report (STTM_Branch_Test_Report): its Data Model has
//     include_rowsettag="false" and a flat (non-nested) top-level group
//     "G_1" covering every column, and the real RTF template genuinely
//     requires <DATA_DS><G_1>...</G_1>...</DATA_DS> — a <ROWSET><ROW>
//     payload (this function's earlier behaviour) rendered a correctly
//     well-formed but entirely EMPTY table, no error raised at all. This
//     also explains why earlier synthetic test objects (hand-authored,
//     SOAP-uploaded) measured ROWSET/ROW for a "flat" dataset: they were
//     never opened in BI Publisher's own Data Model editor, so none of
//     them ever had a real <output> group populated for their dataset —
//     they hit the genuinely-no-group case below, not "flat-with-a-group".
//   - ROWSET/ROW (single dataset) or <Name><NAME_ROW>...</Name> (2+
//     datasets) is the fallback ONLY when a dataset has NO declared group
//     at all (extractDatasets returns groupNode: null for it) — confirmed
//     live via several synthetic multi-dataset tests, none of which had a
//     populated <output> for the datasets in question.
// datasetResults: [{name, rows, groupNode}, ...], same order as
// extractDatasets (preserves the Data Model's own declaration order).
function buildDataDsXml(datasetResults) {
  const ungroupedCount = datasetResults.filter((d) => !d.groupNode).length;
  const sectionsXml = datasetResults.map(({ name, rows, groupNode }) => {
    if (groupNode) {
      return renderGroupInstances(groupNode, rows).join('');
    }
    if (ungroupedCount === 1) {
      return `<ROWSET>${rows.map((r) => rowXml('ROW', r)).join('')}</ROWSET>`;
    }
    const rowTag = `${name.toUpperCase()}_ROW`;
    return `<${name}>${rows.map((r) => rowXml(rowTag, r)).join('')}</${name}>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><DATA_DS>${sectionsXml}</DATA_DS>`;
}

module.exports = { extractDatasets, buildDataDsXml };
