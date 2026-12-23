// ───────────────────────────────────────────────────────────────────────────
// Tableau workbook metadata extractor: client-side port of the original
// Python `lineage/extractor.py` (TableauExtractor).
//
// Runs ENTIRELY in the browser: a .twbx is just a ZIP whose first .twb entry is
// XML. We unzip with fflate and parse with the native DOMParser, so the file
// never leaves the user's machine.
//
// Faithful to the original four-phase algorithm, with two correctness fixes that
// the original got wrong on real workbooks:
//   FIX 1: parameter references by caption. The original keyed its parameter
//           map on the internal <name>, so a formula referencing
//           `[Parameters].[<caption>]` (what Tableau actually writes) never
//           resolved and leaked a phantom "Parameters" dependency. We resolve
//           `[Parameters].[X]` for X = caption OR internal name and strip the
//           qualifier, so no phantom node appears.
//   FIX 2: table-calc / LOD detection by token, not substring. The original
//           used a substring test, so `TOTAL` inside `[total_views]` falsely
//           flagged a field as a table calc. We match whole function calls
//           (`\bTOTAL\s*(`) and brace-anchored LOD keywords instead.
// ───────────────────────────────────────────────────────────────────────────

import { unzipSync, strFromU8 } from 'fflate';
import type {
  CalculatedField,
  ExtractResult,
  FieldType,
  LineageStats,
  LodType,
  Parameter,
  WorkbookColumn,
} from './types';

export class TableauExtractionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TableauExtractionError';
  }
}

// Table-calculation function names (from the original TABLE_CALC_FUNCTIONS set).
const TABLE_CALC_FUNCTIONS = [
  'LOOKUP', 'RUNNING_SUM', 'RUNNING_AVG', 'RUNNING_MIN', 'RUNNING_MAX',
  'RUNNING_COUNT', 'WINDOW_SUM', 'WINDOW_AVG', 'WINDOW_MIN', 'WINDOW_MAX',
  'WINDOW_COUNT', 'WINDOW_MEDIAN', 'WINDOW_PERCENTILE', 'WINDOW_STDEV',
  'WINDOW_VAR', 'FIRST', 'LAST', 'INDEX', 'SIZE', 'RANK_DENSE',
  'RANK_MODIFIED', 'RANK_PERCENTILE', 'RANK_UNIQUE', 'RANK', 'PREVIOUS_VALUE',
  'TOTAL', 'SCRIPT_BOOL', 'SCRIPT_INT', 'SCRIPT_REAL', 'SCRIPT_STR',
];

// `\b(FUNC|...)\s*\(`, a real function call, not an identifier substring.
// (RANK_* variants are listed before RANK so the regex prefers the longer name.)
const TABLE_CALC_RE = new RegExp(
  '\\b(' + TABLE_CALC_FUNCTIONS.join('|') + ')\\s*\\(',
  'i',
);

// LOD expression: a curly brace immediately followed by FIXED/INCLUDE/EXCLUDE.
const LOD_RE = /\{\s*(FIXED|INCLUDE|EXCLUDE)\b/i;

// Invisible markers stamped onto a resolved reference while a formula is
// rewritten, so a parameter, a counted table and a data source stay apart from
// a field of the same name. They are stripped from the formula before output.
// A workbook cannot bring one in: parseXmlDocument refuses a document that
// holds any of the three, whether as a character or as a character reference.
const PARAM_TAG = String.fromCharCode(1); // U+0001, marks a parameter
const TABLE_TAG = String.fromCharCode(2); // U+0002, marks a table whose generated row count a formula uses
const DS_TAG = String.fromCharCode(3); // U+0003, marks the data source written in front of another data source's field
const MARKER_CHARS = /[\u0001-\u0003]/;
const MARKER_CHARACTER_MESSAGE =
  'This file is not valid XML: it holds a control character (U+0001, U+0002 or U+0003) that XML does not allow.';
/** Tableau writes this in front of a table's id where a formula or a column means the table's row count. */
const TABLE_ROW_COUNT_PREFIX = '[__tableau_internal_object_id__].';
/** The stored name of Measure Names, the field Tableau generates to hold the names of the measures. */
const MEASURE_NAMES = '[:Measure Names]';

/**
 * True only for a real workbook-level <datasource>.
 *
 * Every worksheet also carries a <datasources> block listing the sources its
 * view references, so "parent is <datasources>" is not enough to tell a real
 * definition from a reference: on a 12-sheet workbook that counts one data
 * source as thirteen. A genuine definition sits in the <datasources> block
 * whose own parent is the workbook root.
 */
export function isTopLevelDatasource(ds: Element, root: Element): boolean {
  const parent = ds.parentNode as Element | null;
  if (!parent || parent.nodeName !== 'datasources') return false;
  return (parent.parentNode as Element | null) === root;
}

// Newer Tableau versions write some elements behind a feature-flag prefix, for
// example "_.fcp.ObjectModelEncapsulateLegacy.true...object-graph". The part
// after the three dots is the element name.
const FLAG_PREFIX = /^_\.fcp\.[^.]+\.(?:true|false)\.\.\./;

/** Element name with any feature-flag prefix removed. */
export function localName(el: Element): string {
  return (el.nodeName || '').replace(FLAG_PREFIX, '');
}

/**
 * The tables of the data model that `scope` describes, by the id the file uses
 * for them: every <object> inside an <object-graph>, with its caption. Either
 * element can carry a feature-flag prefix. The first name of an id is kept.
 * One walk in document order, whatever the nesting.
 */
export function tableNamesIn(scope: Element): Map<string, string> {
  const names = new Map<string, string>();
  let graphs = 0; // how many <object-graph> elements the walk is inside of
  let node: Node | null = scope.firstChild;
  while (node) {
    if (node.nodeType === 1) {
      const el = node as Element;
      const name = localName(el);
      if (name === 'object' && graphs > 0) {
        const id = el.getAttribute('id');
        const caption = el.getAttribute('caption');
        if (id && caption && !names.has(id)) names.set(id, caption);
      }
      if (el.firstChild) {
        if (name === 'object-graph') graphs++;
        node = el.firstChild;
        continue;
      }
    }
    // Nothing below this node: go to the next one, leaving every element that ends here.
    while (node !== scope && !node.nextSibling) {
      const parent: Node | null = node.parentNode;
      if (!parent) return names;
      node = parent;
      if (node !== scope && localName(node as Element) === 'object-graph') graphs--;
    }
    if (node === scope) break;
    node = node.nextSibling;
  }
  return names;
}

/**
 * The name of a table of the data model, for the id the file uses for it. A
 * copy of a data source keeps the ids of its tables and can rename them, so the
 * names of the data source that holds the reference (`own`) come before those
 * of the whole file (`all`). An id that neither describes loses its trailing
 * 32-character code, unless nothing else is left of it.
 */
export function tableNameOf(id: string, own?: ReadonlyMap<string, string> | null, all?: ReadonlyMap<string, string> | null): string {
  const known = own?.get(id) ?? all?.get(id);
  if (known !== undefined) return known;
  const bare = id.replace(/_[0-9A-Fa-f]{32}$/, '');
  return bare === '' ? id : bare;
}

/**
 * A column name without the brackets Tableau writes around it. One linear pass:
 * a regex with a repeated bracket class backtracks on a name made of brackets.
 */
function trimBrackets(s: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && (s[a] === '[' || s[a] === ']')) a++;
  while (b > a && (s[b - 1] === '[' || s[b - 1] === ']')) b--;
  return s.slice(a, b);
}

/** Older workbooks copy every parameter into the data sources as a <column> carrying this attribute. */
function isParameterCopy(col: Element): boolean {
  return col.hasAttribute('param-domain-type');
}

/** Find the first direct-child element named `tag` (not a descendant search). */
function findChild(el: Element, tag: string): Element | null {
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && (n as Element).tagName.toLowerCase() === tag) {
      return n as Element;
    }
  }
  return null;
}

/**
 * Columns that belong directly to `ds`, not those inside a datasource nested
 * within it. `getElementsByTagName` is recursive, so without this a literal
 * <datasource> inside another would double-count its columns.
 */
function ownColumns(ds: Element): Element[] {
  const out: Element[] = [];
  const cols = ds.getElementsByTagName('column');
  for (let i = 0; i < cols.length; i++) {
    const c = cols[i];
    let nested = false;
    for (let p = c.parentNode as Element | null; p && p !== ds; p = p.parentNode as Element | null) {
      if (p.nodeType === 1 && p.tagName.toLowerCase() === 'datasource') {
        nested = true;
        break;
      }
    }
    if (!nested) out.push(c);
  }
  return out;
}

interface ExtractState {
  fieldMap: Map<string, string>; // internal column name -> caption
  parameters: Parameter[];
  parameterNames: Set<string>; // display names
  paramAliasToDisplay: Map<string, string>; // caption|internal|cleanInternal -> display
  rawFields: Set<string>;
  calculatedFields: CalculatedField[];
  /** Names a person sees for the workbook's own fields (not parameters). */
  fieldNames: Set<string>;
  /** Tables of the data model across the whole file: the id the file uses for one -> its name. */
  tableCaptions: Map<string, string>;
  dataSources: Map<string, NamedDataSource>; // internal name -> what a formula needs of it
}

function newState(): ExtractState {
  return {
    fieldMap: new Map(),
    parameters: [],
    parameterNames: new Set(),
    paramAliasToDisplay: new Map(),
    rawFields: new Set(),
    calculatedFields: [],
    fieldNames: new Set(),
    tableCaptions: new Map(),
    dataSources: new Map(),
  };
}

// This file imports no other module of the project, so `npm run test:core` can load it with Node alone.
// That is why the helper below lives here and not in xmlHelpers, which re-exports it.

/**
 * A stored value as plain text. The file writes a string value with double
 * quotes around it and a backslash in front of each double quote, percent sign
 * and hash inside it: "annual \%" is the value annual %. In 283 real workbooks
 * a backslash inside a quoted filter member, sort value, alias key or parameter
 * value is only ever followed by one of those three characters, and none of
 * the three appears there without it. Any other backslash is left as written.
 * A value without the quotes (%null%, #2020-01-01#, a number) comes back as it is.
 */
export function unquoteStored(v: string): string {
  if (v.length < 2 || v.charCodeAt(0) !== 34 || v.charCodeAt(v.length - 1) !== 34) return v;
  const inner = v.slice(1, -1);
  return inner.indexOf('\\') < 0 ? inner : inner.replace(/\\(["%#])/g, '$1');
}

// ── Phase 1: parameters (must run first, replacement & dep-splitting need it) ─
function extractParameters(root: Element, s: ExtractState): void {
  const datasources = root.getElementsByTagName('datasource');
  for (let i = 0; i < datasources.length; i++) {
    const ds = datasources[i];
    const dsName = ds.getAttribute('caption') || ds.getAttribute('name') || '';
    if (dsName.toLowerCase() !== 'parameters') continue;

    const columns = ownColumns(ds);
    for (let j = 0; j < columns.length; j++) {
      const col = columns[j];
      const internalName = col.getAttribute('name') || ''; // e.g. [Parameter 1]
      if (!internalName) continue;
      const caption = col.getAttribute('caption') || '';
      // A string value is stored with quotes around it and its own escapes inside; the value is the plain text.
      const value = unquoteStored(col.getAttribute('value') || '');
      const datatype = col.getAttribute('datatype') || 'string';

      const cleanInternal = trimBrackets(internalName);
      const displayName = caption || cleanInternal;

      s.parameterNames.add(displayName);
      // FIX 1: index every alias a formula might reference so [Parameters].[X]
      // resolves whether X is the caption, the bracketed name, or the bare name.
      s.paramAliasToDisplay.set(internalName, displayName);
      s.paramAliasToDisplay.set(cleanInternal, displayName);
      if (caption) s.paramAliasToDisplay.set(caption, displayName);

      const allowedValues = extractParamMembers(col);
      s.parameters.push({
        name: displayName,
        internal_name: internalName,
        value,
        datatype,
        allowed_values: allowedValues,
        domain_type: readDomainType(col),
        range: readParamRange(col),
      });
    }
  }
}

// The file writes "any" for a parameter that accepts every value (142 of 538 parameters in the test
// workbooks; "all" was never seen). Both mean the same and are returned as "all".
function readDomainType(col: Element): 'list' | 'range' | 'all' | null {
  const t = (col.getAttribute('param-domain-type') || '').toLowerCase();
  if (t === 'any') return 'all';
  return t === 'list' || t === 'range' || t === 'all' ? t : null;
}

function readParamRange(col: Element): NonNullable<Parameter['range']> | null {
  const el = findChild(col, 'range');
  if (!el) return null;
  const get = (n: string): string | null => (el.hasAttribute(n) ? el.getAttribute(n) : null);
  return { min: get('min'), max: get('max'), step: get('granularity') };
}

/** Read a list parameter's <members> so the dictionary can show its options. */
function extractParamMembers(col: Element): Parameter['allowed_values'] {
  const membersEl = findChild(col, 'members');
  if (!membersEl) return null;
  const members = membersEl.getElementsByTagName('member');
  const out: { value: string; alias?: string }[] = [];
  for (let i = 0; i < members.length; i++) {
    const v = members[i].getAttribute('value');
    if (v == null) continue;
    const alias = members[i].getAttribute('alias');
    const plain = unquoteStored(v);
    out.push(alias ? { value: plain, alias } : { value: plain });
  }
  return out.length ? out : null;
}

// ── Phase 2: build the internal-name -> caption maps ─────────────────────────
//
// Two maps, not one. A document-wide map alone is actively wrong: two data
// sources routinely declare the same internal column name (`[sales]`,
// `[amount]`, `[order_date]`: a dev and a prod extract, or 2023 and 2024 of the
// same table), and a single last-write-wins map stamps one data source's caption
// into the other's formulas. That misreports the formula, points the lineage
// edge at a data source the calculation never touches, and makes the real column
// look unreferenced, which the audit then reports as safe to delete.
//
// So: a per-data-source map is consulted first, and the global map is only a
// fallback for names the owning data source does not define (published data
// sources keep their captions in the worksheet dependency stubs, not on the
// data source itself).
function buildFieldMappings(root: Element, s: ExtractState): void {
  const columns = root.getElementsByTagName('column');
  for (let i = 0; i < columns.length; i++) {
    const name = columns[i].getAttribute('name');
    const caption = columns[i].getAttribute('caption');
    // First write wins globally, so a worksheet stub cannot override a real
    // definition that appeared earlier.
    if (name && caption && !s.fieldMap.has(name)) s.fieldMap.set(name, caption);
  }
}

/** True for a column that belongs to the Parameters data source or to a worksheet's stub of it. */
function inParametersSource(col: Element): boolean {
  for (let p = col.parentNode as Element | null; p && p.nodeType === 1; p = p.parentNode as Element | null) {
    if (p.tagName === 'datasource') {
      const n = (p.getAttribute('caption') || p.getAttribute('name') || '').toLowerCase();
      if (n === 'parameters') return true;
    } else if (p.tagName === 'datasource-dependencies' && p.getAttribute('datasource') === 'Parameters') {
      return true;
    }
  }
  return false;
}

/**
 * The names the workbook's own fields go by, so a parameter whose caption is
 * the same as a field's can be told apart in a formula. A parameter's copies
 * inside the data sources are not fields.
 */
function collectFieldNames(root: Element, s: ExtractState): void {
  const columns = root.getElementsByTagName('column');
  for (let i = 0; i < columns.length; i++) {
    const col = columns[i];
    const name = col.getAttribute('name');
    if (!name || isParameterCopy(col) || inParametersSource(col)) continue;
    s.fieldNames.add(col.getAttribute('caption') || trimBrackets(name));
  }
}

interface NamedDataSource {
  /** The name Tableau shows for the data source. */
  caption: string;
  el: Element;
  /** False for the empty copy of a data source that a worksheet holds. */
  hasColumns: boolean;
  /** Its own column captions, read the first time a formula names it. */
  own?: DsCaptions;
}

/**
 * The data sources by the name the file uses for them. A formula in one data source reads a field
 * of another one (a blend) as [federated.0abc...].[Sales]: the first group is that name.
 * The file repeats a data source as an empty element inside each worksheet, so the element that
 * holds the columns is the one kept.
 */
function collectDataSources(root: Element, s: ExtractState): void {
  const all = root.getElementsByTagName('datasource');
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    const name = el.getAttribute('name');
    if (!name || name.toLowerCase() === 'parameters') continue;
    const had = s.dataSources.get(name);
    if (had && had.hasColumns) continue;
    const hasColumns = el.getElementsByTagName('column').length > 0;
    if (had && !hasColumns) continue;
    s.dataSources.set(name, { caption: el.getAttribute('caption') || name, el, hasColumns });
  }
}

/** The name of the table a formula of the data source `scope` counts the rows of. */
function tableCaption(id: string, s: ExtractState, scope?: DsCaptions | null): string {
  const own = scope ? scope.tables ?? (scope.tables = tableNamesIn(scope.el)) : null;
  return tableNameOf(id, own, s.tableCaptions);
}

/**
 * What one data source declares: captions for its own columns, and the set of
 * column names it owns at all.
 *
 * The `owned` set is what makes the fallback safe. A column declared with no
 * caption still belongs to this data source, and its internal name IS its
 * display name, so the global map must not be consulted for it. Without that
 * distinction a rename in a *different* data source ("Net Amount") leaks into
 * this one's formulas, which is the same corruption in a form that needs only
 * one side to have been renamed.
 */
interface DsCaptions {
  captions: Map<string, string>;
  owned: Set<string>;
  /** The data source itself. */
  el: Element;
  /** The tables of its own data model, id -> name; read the first time a formula counts a table. */
  tables?: Map<string, string>;
}

function ownCaptions(ds: Element): DsCaptions {
  const captions = new Map<string, string>();
  const owned = new Set<string>();
  for (const col of ownColumns(ds)) {
    const name = col.getAttribute('name');
    if (!name) continue;
    owned.add(name);
    const caption = col.getAttribute('caption');
    if (caption && !captions.has(name)) captions.set(name, caption);
  }
  return { captions, owned, el: ds };
}

// ── Phase 3: calculated fields (the ones carrying a <calculation> child) ──────
function extractCalculatedFields(root: Element, s: ExtractState): void {
  const datasources = root.getElementsByTagName('datasource');
  for (let i = 0; i < datasources.length; i++) {
    const ds = datasources[i];
    const dsName = ds.getAttribute('caption') || ds.getAttribute('name') || 'Unknown';
    if (dsName.toLowerCase() === 'parameters') continue;

    const columns = ownColumns(ds);
    // Resolve this data source's own captions ahead of the document-wide map.
    const scoped = ownCaptions(ds);
    for (let j = 0; j < columns.length; j++) {
      const col = columns[j];
      const calc = findChild(col, 'calculation');
      if (!calc) continue;
      // A parameter's copy is a parameter, listed once under parameters.
      if (isParameterCopy(col)) continue;

      const rawName = col.getAttribute('name') || '';
      // A calculation with no caption is stored as name='[Close Year]'.
      const fieldName = col.getAttribute('caption') || trimBrackets(rawName);
      const rawFormula = calc.getAttribute('formula') || '';

      // `tagged` carries PARAM_TAG markers on resolved parameter refs and TABLE_TAG
      // markers on table row counts; `formula` is the clean, human-readable version
      // stored on the field. Dependencies are read from a copy with comments and
      // string literals blanked out, so a commented-out reference never counts as
      // real usage.
      const tagged = replaceFieldNames(rawFormula, s, scoped);
      const formula = untagReferences(tagged, s);
      const { ingredients, paramDeps, tableRowCounts } = extractDependencies(stripNonCode(tagged));
      const { fieldType, isTableCalc, lodType } = determineFieldType(formula);

      s.calculatedFields.push({
        datasource: dsName,
        field_name: fieldName,
        formula,
        ingredients: [...ingredients].sort(),
        ...(tableRowCounts.size > 0 ? { table_row_counts: [...tableRowCounts].sort() } : {}),
        parameter_dependencies: [...paramDeps].sort(),
        field_type: fieldType,
        is_table_calc: isTableCalc,
        lod_type: lodType,
      });
    }
  }
}

/**
 * The formula as a person reads it: parameter, table and data source markers
 * removed. A parameter whose caption is also a field's caption keeps its
 * [Parameters]. qualifier, otherwise the two cannot be told apart. A table's
 * row count reads [Orders], the table's name. Every other reference is unchanged.
 */
function untagReferences(tagged: string, s: ExtractState): string {
  if (tagged.indexOf(PARAM_TAG) < 0 && tagged.indexOf(TABLE_TAG) < 0 && tagged.indexOf(DS_TAG) < 0) return tagged;
  return tagged.replace(/\[([\u0001\u0002\u0003])([^\]]*)\]/g, (_m, tag: string, name: string) =>
    tag === PARAM_TAG && s.fieldNames.has(name) ? '[Parameters].[' + name + ']' : '[' + name + ']',
  );
}

function replaceFieldNames(formula: string, s: ExtractState, scoped?: DsCaptions): string {
  // FIX 1: resolve any [Parameters].[X] reference (X may be caption or name),
  // drop the [Parameters]. qualifier, and stamp it as a parameter so it survives
  // as a param dependency (no phantom "Parameters" token).
  formula = formula.replace(
    /\[Parameters\]\.\s*\[([^\]]+)\]/gi,
    (_m, inner: string) => '[' + PARAM_TAG + (s.paramAliasToDisplay.get(inner) ?? inner) + ']',
  );

  // Regular fields: internal name -> caption, resolved against the owning data
  // source first. One bracket-anchored pass, never a loop of split/join.
  //
  // The old loop rewrote the formula once per entry in the map, feeding each
  // result into the next. That chained (a caption could be re-matched by a later
  // internal name) and, on a workbook whose captions each contain other internal
  // names, expanded the string multiplicatively until the tab ran out of memory.
  // Scanning once means every token is resolved from the original text exactly
  // once, so output size is bounded and replacement cannot straddle tokens.
  //
  // Bare parameter references are deliberately NOT rewritten: real Tableau always
  // writes params as [Parameters].[X] (handled above), so treating a bare [X] as
  // a field avoids hijacking a same-named field reference.
  //
  // The row count of a table is written with two bracket groups,
  // [__tableau_internal_object_id__].[Orders_1A2B...]. Read as two references it
  // gives two dependencies that are not fields. It is one reference, to the
  // table: it is resolved in this same pass so nothing rewrites it again, and it
  // is stamped as a table so it is never taken for a field of that name.
  //
  // A field of another data source (a blend) is also written with two groups,
  // [federated.0abc...].[Sales]. The first group names the data source: it is
  // not a dependency, it is shown by the data source's caption, and the field
  // after it is resolved with that data source's own captions.
  let other: DsCaptions | null = null; // set by a data source in front of a dot, used by the next reference
  return formula.replace(/\[__tableau_internal_object_id__\]\s*\.\s*\[([^\]]+)\]|\[([^\]]+)\]/g, (whole, tableId: string | undefined, inner: string, offset: number) => {
    if (tableId !== undefined) {
      other = null;
      return '[' + TABLE_TAG + tableCaption(tableId, s, scoped) + ']';
    }
    if (inner.startsWith(PARAM_TAG) || inner.startsWith(TABLE_TAG) || inner.startsWith(DS_TAG)) {
      other = null;
      return whole; // already resolved
    }
    const named = s.dataSources.get(inner);
    if (named && QUALIFIES_NEXT.test(formula.slice(offset + whole.length, offset + whole.length + 64))) {
      other = named.own ?? (named.own = ownCaptions(named.el));
      return '[' + DS_TAG + named.caption + ']';
    }
    const scope = other ?? scoped;
    other = null;
    const key = '[' + inner + ']';
    const own = scope?.captions.get(key);
    if (own) return '[' + own + ']';
    // Owned but uncaptioned: the internal name is the display name. Consulting
    // the global map here would import another data source's rename.
    if (scope?.owned.has(key)) return whole;
    const global = s.fieldMap.get(key);
    return global ? '[' + global + ']' : whole;
  });
}

/** What follows a bracket group that names something else: a dot, then the next group. */
const QUALIFIES_NEXT = /^\s*\.\s*\[/;

/**
 * Blank out comments and string literals so they cannot produce phantom
 * dependencies. Without this, `// replaced [Old Field]` or `CONTAINS([x],"[y]")`
 * make dead fields look alive, which would corrupt any unused-field audit.
 *
 * Character scanner rather than a regex: a `//` inside a string literal (say
 * "https://example.com") must not start a comment. Removed spans are replaced
 * with spaces so offsets into the formula stay meaningful.
 */
export function stripNonCode(formula: string): string {
  let out = '';
  let i = 0;
  const n = formula.length;

  while (i < n) {
    const c = formula[i];
    const next = i + 1 < n ? formula[i + 1] : '';

    // Line comment: `//` to end of line.
    if (c === '/' && next === '/') {
      while (i < n && formula[i] !== '\n') {
        out += ' ';
        i++;
      }
      continue;
    }

    // Block comment: `/* ... */` (unterminated runs to the end).
    if (c === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < n && !(formula[i] === '*' && formula[i + 1] === '/')) {
        out += formula[i] === '\n' ? '\n' : ' ';
        i++;
      }
      if (i < n) {
        out += '  ';
        i += 2;
      }
      continue;
    }

    // String literal: single or double quoted, backslash escapes honoured.
    if (c === '"' || c === "'") {
      const quote = c;
      out += ' ';
      i++;
      while (i < n && formula[i] !== quote) {
        if (formula[i] === '\\' && i + 1 < n) {
          out += '  ';
          i += 2;
          continue;
        }
        out += formula[i] === '\n' ? '\n' : ' ';
        i++;
      }
      if (i < n) {
        out += ' '; // closing quote
        i++;
      }
      continue;
    }

    out += c;
    i++;
  }

  return out;
}

function extractDependencies(taggedFormula: string): {
  ingredients: Set<string>;
  paramDeps: Set<string>;
  tableRowCounts: Set<string>;
} {
  const ingredients = new Set<string>();
  const paramDeps = new Set<string>();
  const tableRowCounts = new Set<string>();
  const matches = taggedFormula.matchAll(/\[([^\]]+)\]/g);
  for (const m of matches) {
    const token = m[1];
    // FIX 3: classify by ORIGIN (the marker), not by name membership, so a field
    // and a parameter, or a field and a table, that share a name don't collide.
    if (token.startsWith(PARAM_TAG)) paramDeps.add(token.slice(PARAM_TAG.length));
    else if (token.startsWith(TABLE_TAG)) tableRowCounts.add(token.slice(TABLE_TAG.length));
    else if (token.startsWith(DS_TAG)) continue; // names a data source, which is not a dependency of its own
    else ingredients.add(token);
  }
  return { ingredients, paramDeps, tableRowCounts };
}

function determineFieldType(formula: string): {
  fieldType: FieldType;
  isTableCalc: boolean;
  lodType: LodType;
} {
  // FIX 2: token-anchored detection (no substring false positives).
  const isTableCalc = TABLE_CALC_RE.test(formula);
  const lodMatch = formula.match(LOD_RE);
  const lodType = (lodMatch ? lodMatch[1].toUpperCase() : null) as LodType;

  let fieldType: FieldType;
  if (lodType) fieldType = 'lod';
  else if (isTableCalc) fieldType = 'table_calc';
  else fieldType = 'calculated';

  return { fieldType, isTableCalc, lodType };
}

/**
 * Every declared column across all real datasources, referenced or not.
 * `rawFields` below is derived from formula references only, so it cannot see a
 * column that nothing mentions; this pass is what makes an unused-field audit
 * possible.
 */
function collectAllColumns(root: Element): WorkbookColumn[] {
  const out: WorkbookColumn[] = [];
  const seen = new Map<string, number>();
  const datasources = root.getElementsByTagName('datasource');

  for (let i = 0; i < datasources.length; i++) {
    const ds = datasources[i];
    const dsName = ds.getAttribute('caption') || ds.getAttribute('name') || 'Unknown';
    if (dsName.toLowerCase() === 'parameters') continue;

    for (const col of ownColumns(ds)) {
      const internalName = col.getAttribute('name') || '';
      if (!internalName) continue;
      // The row count Tableau generates for each table of the data model (TableName(Count) in its help) is
      // stored as a column named by the table's id. It is not a column of the data, and its
      // caption is the table's name, so listing it would call a table an unused column.
      if (internalName.startsWith(TABLE_ROW_COUNT_PREFIX)) continue;
      // Measure Names is generated by Tableau too. The file stores a column element for it once
      // it carries aliases or a sort. It is not a column of the data either.
      if (internalName === MEASURE_NAMES) continue;
      const caption = col.getAttribute('caption') || '';
      const cleanInternal = trimBrackets(internalName);
      const key = `${dsName}\0${cleanInternal.toLowerCase()}`;
      const entry: WorkbookColumn = {
        name: caption || cleanInternal,
        internal_name: internalName,
        datasource: dsName,
        datatype: col.getAttribute('datatype') || '',
        role: col.getAttribute('role') || '',
        hidden: col.getAttribute('hidden') === 'true',
        is_calculated: findChild(col, 'calculation') != null,
      };
      const at = seen.get(key);
      if (at === undefined) {
        seen.set(key, out.length);
        out.push(entry);
        continue;
      }
      // A data source built on a file lists the file's columns first, by their names in the file
      // and without brackets. The data source's own element for the same column comes later and
      // holds what Tableau shows: the display name, the role, whether it is hidden. That element
      // describes the field, so it replaces the file's entry. Kept the other way round, a renamed
      // column is listed under a name no worksheet uses, and the audit calls a used column unused.
      if (!out[at].internal_name.startsWith('[') && internalName.startsWith('[')) out[at] = entry;
    }
  }

  return out.sort((a, b) => a.datasource.localeCompare(b.datasource) || a.name.localeCompare(b.name));
}

// ── Phase 4: raw fields = referenced names that are neither calc nor param ────
function identifyRawFields(s: ExtractState): void {
  const allReferenced = new Set<string>();
  const calculatedNames = new Set(s.calculatedFields.map((f) => f.field_name));
  for (const f of s.calculatedFields) for (const ing of f.ingredients) allReferenced.add(ing);
  s.rawFields = new Set(
    [...allReferenced].filter((x) => !calculatedNames.has(x) && !s.parameterNames.has(x)),
  );
}

function computeStats(s: ExtractState, datasourceCount: number): LineageStats {
  let lod = 0;
  let tableCalcs = 0;
  for (const f of s.calculatedFields) {
    if (f.lod_type) lod++;
    if (f.is_table_calc) tableCalcs++;
  }
  return {
    datasources: datasourceCount,
    calculated_fields: s.calculatedFields.length,
    raw_fields: s.rawFields.size,
    parameters: s.parameters.length,
    lod_fields: lod,
    table_calcs: tableCalcs,
    total_fields: s.calculatedFields.length + s.rawFields.size,
  };
}

/** The workbook's data sources, as the structure panel counts them: not the Parameters pseudo source. */
function countDatasources(root: Element): number {
  let n = 0;
  const datasources = root.getElementsByTagName('datasource');
  for (let i = 0; i < datasources.length; i++) {
    const ds = datasources[i];
    if (!isTopLevelDatasource(ds, root)) continue;
    const label = ds.getAttribute('caption') || ds.getAttribute('name') || 'Unknown';
    if (label.toLowerCase() !== 'parameters') n++;
  }
  return n;
}

/**
 * Extract lineage from a .twb XML string. Exposed separately so it can be unit
 * tested in Node (with an injected DOMParser) without a real ZIP.
 */
export function extractFromXml(xmlString: string, fileLabel = 'Tableau Workbook'): ExtractResult {
  const doc = parseXmlDocument(xmlString);
  const parserError = doc.getElementsByTagName('parsererror');
  if (parserError.length > 0) {
    throw new TableauExtractionError('Could not parse the workbook XML (.twb).');
  }
  const root = doc.documentElement;
  if (!root) throw new TableauExtractionError('Empty or invalid workbook XML.');

  const s = newState();
  extractParameters(root, s);
  buildFieldMappings(root, s);
  collectFieldNames(root, s);
  // A formula names the row count of a table by the table's id, which ends in a
  // 32-character code: COUNT([__tableau_internal_object_id__].[Orders_1A2B...]).
  // Tableau's help calls the field TableName(Count). The readers print it with
  // the table's name, COUNT([Orders]).
  s.tableCaptions = tableNamesIn(root);
  collectDataSources(root, s);
  extractCalculatedFields(root, s);
  identifyRawFields(s);

  return {
    fields: s.calculatedFields,
    parameters: s.parameters,
    rawFields: [...s.rawFields].sort(),
    stats: computeStats(s, countDatasources(root)),
    fileLabel,
    allColumns: collectAllColumns(root),
  };
}

export const MAX_TWB_BYTES = 150 * 1024 * 1024; // guardrail: DOMParser holds the whole tree in memory
/**
 * Most elements one workbook may hold. The largest of 283 real workbooks has
 * 4,091, as a real XML parser counts them. An earlier scan said 4,093 because
 * it also counted a "<" inside CDATA. The parser used in Node needs 1 to 3 kB
 * of memory per element, so 500,000 elements already cost 1 to 1.5 GB, and a
 * small archive can inflate to millions.
 */
export const MAX_XML_ELEMENTS = 500_000;

/**
 * Unzip a .twbx and return its .twb XML as a string. Shared by every extractor
 * so the size guard and the "skip the data extract" rule live in one place.
 *
 * The size limit is enforced from the ZIP central directory BEFORE decompressing,
 * so an oversized entry is never allocated (a check after the fact cannot prevent
 * the allocation it is guarding against).
 */
export function readTwbXml(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let oversized = false;
  let seenTwb = false;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes, {
      filter: (file) => {
        if (!file.name.toLowerCase().endsWith('.twb')) return false;
        // Only the first .twb is read; a later one is never inflated.
        if (seenTwb) return false;
        seenTwb = true;
        if (file.originalSize > MAX_TWB_BYTES) {
          oversized = true;
          return false;
        }
        return true;
      },
    });
  } catch {
    throw new TableauExtractionError('This file is not a valid .twbx archive.');
  }

  const twbName = Object.keys(entries)[0];
  if (!twbName) {
    if (oversized) {
      throw new TableauExtractionError(
        `The workbook definition inside this .twbx is larger than ${Math.round(
          MAX_TWB_BYTES / (1024 * 1024),
        )} MB, which is too large to parse. This is a limit on the .twb XML itself, not on the packaged file size.`,
      );
    }
    throw new TableauExtractionError('No .twb workbook was found inside the .twbx archive.');
  }
  return strFromU8(entries[twbName]);
}

/**
 * Workbook text that a strict XML parser will accept. A byte-order mark or a
 * blank line before the XML declaration is harmless in a .twb but fatal to the
 * parser used in Node, and people sometimes paste a note above the declaration
 * when they share a workbook. Whatever comes before the first tag cannot hold
 * markup, so it is dropped. A long run of text with no tag is left alone: that
 * is not a workbook, and the parser should say so.
 */
export function cleanXmlText(xml: string): string {
  const firstTag = xml.indexOf('<');
  if (firstTag <= 0 || firstTag > 4096) return xml;
  return xml.slice(firstTag);
}

/**
 * Number of element start tags in `xml`, counted with one linear scan and
 * without building a tree. A "<" inside a comment or a CDATA section is text,
 * not an element, so those are skipped. A comment or CDATA section that never
 * ends is not skipped: counting on can only over-count, and the parser refuses
 * such a file anyway, so an unclosed one cannot hide elements from the ceiling.
 */
export function countXmlElements(xml: string): number {
  let n = 0;
  let i = xml.indexOf('<');
  while (i >= 0) {
    const c = xml.charCodeAt(i + 1);
    if (c === 33) {
      // "<!--" or "<![CDATA[": jump to the end of it. Declarations such as <!DOCTYPE are not elements.
      const close = xml.startsWith('<!--', i) ? '-->' : xml.startsWith('<![CDATA[', i) ? ']]>' : null;
      if (close) {
        const end = xml.indexOf(close, i + 4);
        if (end >= 0) {
          i = xml.indexOf('<', end + close.length);
          continue;
        }
      }
    } else if (c !== 47 && c !== 63) {
      // Not a closing tag or a processing instruction.
      n++;
    }
    i = xml.indexOf('<', i + 1);
  }
  return n;
}

/** Short, printable form of workbook text for an error message. */
function shortLabel(text: string): string {
  const clean = text.replace(/[^\x20-\x7e]/g, '?');
  return clean.length > 40 ? clean.slice(0, 40) + '...' : clean;
}

/**
 * Whether the digits at `at` read as 1, 2 or 3: leading zeros, one of the
 * three digits, and no further digit. What follows the number is not looked
 * at, so a reference a lenient parser would still decode (`&#2abc;`) counts.
 */
function readsAsMarker(xml: string, at: number, hex: boolean): boolean {
  let i = at;
  while (xml.charCodeAt(i) === 48) i++; // leading zeros
  const c = xml.charCodeAt(i);
  if (!(c >= 49 && c <= 51)) return false; // not 1, 2 or 3 (also at the end of the text)
  const next = xml.charCodeAt(i + 1);
  const moreDigits = (next >= 48 && next <= 57) || (hex && ((next >= 65 && next <= 70) || (next >= 97 && next <= 102)));
  return !moreDigits; // a longer number is another character
}

/**
 * Whether `xml` holds text that could be a character reference to one of the
 * marker characters: `&#2;`, `&#02;`, `&#x2;`, and the forms only a lenient
 * parser decodes (`&#X2;`, `&#0x2;`, a missing semicolon). One linear scan. It
 * may say yes for text that is no reference (inside a comment or CDATA), never
 * no for one that is.
 */
export function mayReferenceMarker(xml: string): boolean {
  for (let i = xml.indexOf('&#'); i >= 0; i = xml.indexOf('&#', i + 2)) {
    const c = xml.charCodeAt(i + 2);
    if (c === 120 || c === 88) {
      if (readsAsMarker(xml, i + 3, true)) return true; // &#x2;
    } else {
      if (readsAsMarker(xml, i + 2, false)) return true; // &#2;
      const d = xml.charCodeAt(i + 3);
      if (c === 48 && (d === 120 || d === 88) && readsAsMarker(xml, i + 4, true)) return true; // &#0x2;
    }
  }
  return false;
}

/** Whether any attribute value or text of the parsed document holds a marker character. */
function documentHoldsMarker(doc: Document): boolean {
  const all = doc.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    const el = all.item(i);
    if (!el) continue;
    const attrs = el.attributes;
    for (let a = 0; a < attrs.length; a++) {
      const attr = attrs.item(a);
      if (attr && MARKER_CHARS.test(attr.value)) return true;
    }
    for (let n = el.firstChild; n; n = n.nextSibling) {
      // Text (3) and CDATA (4).
      if ((n.nodeType === 3 || n.nodeType === 4) && MARKER_CHARS.test(n.nodeValue || '')) return true;
    }
  }
  return false;
}

// Every reader of one workbook parses the same text; the last parse is kept so
// they share it. No reader changes the tree it is given. Dropping it after each
// request was tried and measured worse: the next tool call parses again, and
// peak memory on a 200,000-element workbook rose from 690 MB to 1.3 GB.
let lastParsed: { xml: string; doc: Document } | null = null;

/**
 * Parse workbook text. A browser reports broken XML with a <parsererror>
 * element, which every caller checks for. The parser used in Node throws its
 * own error instead, so that is turned into the one error callers expect.
 * A document whose root is not <workbook>, or that holds more than
 * MAX_XML_ELEMENTS elements, is refused before it is analysed.
 */
export function parseXmlDocument(xml: string): Document {
  if (lastParsed && lastParsed.xml === xml) return lastParsed.doc;
  const text = cleanXmlText(xml);
  // XML allows none of the three marker characters anywhere, and a browser
  // refuses a file that holds one. The parser used in Node reads it.
  if (text.indexOf(PARAM_TAG) >= 0 || text.indexOf(TABLE_TAG) >= 0 || text.indexOf(DS_TAG) >= 0) {
    throw new TableauExtractionError(MARKER_CHARACTER_MESSAGE);
  }
  const count = countXmlElements(text);
  if (count > MAX_XML_ELEMENTS) {
    throw new TableauExtractionError(
      `This workbook has ${count.toLocaleString('en-US')} XML elements, more than the limit of ${MAX_XML_ELEMENTS.toLocaleString('en-US')}. A real workbook has a few thousand.`,
    );
  }
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(text, 'application/xml');
  } catch {
    throw new TableauExtractionError('Could not parse the workbook XML (.twb).');
  }
  // A parse error is left for the caller to report in its own words.
  if (doc.getElementsByTagName('parsererror').length === 0) {
    const root = doc.documentElement;
    if (root && root.nodeName !== 'workbook') {
      throw new TableauExtractionError(
        `This file is not a Tableau workbook. Its root element is <${shortLabel(root.nodeName)}>, not <workbook>.`,
      );
    }
  }
  // A character reference such as &#2; gives the same character after parsing.
  // The text is searched first, so the tree is only walked for a file that
  // could hold one; the walk decides, because the same text inside a comment
  // or a CDATA section is not a reference.
  if (mayReferenceMarker(text) && documentHoldsMarker(doc)) {
    throw new TableauExtractionError(MARKER_CHARACTER_MESSAGE);
  }
  lastParsed = { xml, doc };
  return doc;
}

/**
 * Full browser entry point: unzip a .twbx ArrayBuffer, find its .twb, and
 * extract lineage. Nothing is uploaded, this all runs locally.
 */
export function extractFromTwbx(buffer: ArrayBuffer, filename = 'workbook.twbx'): ExtractResult {
  const xml = readTwbXml(buffer);
  const fileLabel = filename.replace(/\.twbx$/i, '').replace(/\.twb$/i, '');
  const result = extractFromXml(xml, fileLabel);

  if (result.fields.length === 0) {
    throw new TableauExtractionError('No calculated fields were found in this workbook.');
  }
  return result;
}
