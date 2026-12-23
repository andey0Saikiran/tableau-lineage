// Small XML helpers shared by the layout, worksheet-spec and interaction
// extractors. They exist for two reasons. @xmldom/xmldom (the parser used in
// Node, for tests and the MCP server) has no closest(), querySelector(),
// children or firstElementChild. And three extractors need the same rules for
// turning a Tableau field reference into the caption a person would recognise.

import { TableauExtractionError, isTopLevelDatasource, localName, parseXmlDocument, tableNameOf, tableNamesIn } from './extractor';

// Defined in the extractor, which imports no other module of this project; every other reader takes it from here.
export { localName };

export function parseRoot(xmlString: string): Element {
  const doc = parseXmlDocument(xmlString);
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new TableauExtractionError('Could not parse the workbook XML (.twb).');
  }
  const root = doc.documentElement;
  if (!root) throw new TableauExtractionError('Empty or invalid workbook XML.');
  return root;
}

/** Direct child elements, optionally only those named `tag`. */
export function childElements(el: Element, tag?: string): Element[] {
  const out: Element[] = [];
  const kids = el.childNodes;
  if (!kids) return out;
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i] as Element;
    if (k.nodeType !== 1) continue;
    if (tag && localName(k) !== tag) continue;
    out.push(k);
  }
  return out;
}

export function firstChild(el: Element, tag: string): Element | null {
  return childElements(el, tag)[0] ?? null;
}

/** Every descendant element named `tag`, in document order. */
export function descendants(el: Element, tag: string): Element[] {
  const out: Element[] = [];
  const walk = (node: Element) => {
    const kids = node.childNodes;
    if (!kids) return;
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i] as Element;
      if (k.nodeType !== 1) continue;
      if (localName(k) === tag) out.push(k);
      walk(k);
    }
  };
  walk(el);
  return out;
}

const FCP_ATTR = /^_\.fcp\.[^.]+\.(true|false)\.\.\.(.+)$/;

/** "true" or "false" for an element written behind a feature-flag prefix, else null. */
export function fcpVariant(el: Element): 'true' | 'false' | null {
  const m = /^_\.fcp\.[^.]+\.(true|false)\.\.\./.exec(el.nodeName || '');
  return m ? (m[1] as 'true' | 'false') : null;
}

/**
 * Attribute value, or null when the attribute is absent (xmldom versions
 * disagree on what an absent attribute returns, so presence is checked first).
 *
 * Attributes can also sit behind a feature-flag prefix, for example
 * "_.fcp.SetMembershipControl.true...type-v2". Asking for "type-v2" finds it.
 * When both a .true and a .false form of the same name exist, the .true form
 * (the newer schema) wins.
 */
export function attr(el: Element, name: string): string | null {
  if (typeof el.hasAttribute !== 'function') return null;
  if (el.hasAttribute(name)) {
    const v = el.getAttribute(name);
    return v == null ? null : v;
  }
  const attrs = el.attributes;
  if (!attrs) return null;
  let legacy: string | null = null;
  for (let i = 0; i < attrs.length; i++) {
    const a = attrs[i] ?? attrs.item(i);
    if (!a) continue;
    const m = FCP_ATTR.exec(a.name);
    if (!m || m[2] !== name) continue;
    if (m[1] === 'true') return a.value;
    legacy = a.value;
  }
  return legacy;
}

export function attrNum(el: Element, name: string): number | null {
  const v = attr(el, name);
  if (v == null || v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** "true" / "false" become booleans; anything else, or a missing attribute, is null. */
export function attrBool(el: Element, name: string): boolean | null {
  const v = attr(el, name);
  if (v === 'true') return true;
  if (v === 'false') return false;
  return null;
}

/** True when `el` has an ancestor named `tag` below `stopAt` (or anywhere, when stopAt is omitted). */
export function hasAncestor(el: Element, tag: string, stopAt?: Element | null): boolean {
  for (let p = el.parentNode as Element | null; p && p !== stopAt; p = p.parentNode as Element | null) {
    if (p.nodeType === 1 && localName(p) === tag) return true;
  }
  return false;
}

/**
 * The worksheets of the workbook: the children of its worksheet list. A <worksheet> element anywhere
 * else is not one of them. A story point keeps the changed state of its sheet in a <worksheet> element
 * of its own, filters included, and an extension can hold one in its settings.
 */
export function workbookWorksheets(root: Element): Element[] {
  const out: Element[] = [];
  for (const list of childElements(root, 'worksheets')) {
    for (const ws of childElements(list, 'worksheet')) out.push(ws);
  }
  return out;
}

/** True for a <worksheet> element that is a child of the workbook's worksheet list. */
export function isWorkbookWorksheet(el: Element): boolean {
  const list = el.parentNode as Element | null;
  if (!list || list.nodeType !== 1 || localName(list) !== 'worksheets') return false;
  const top = list.parentNode as Element | null;
  return top != null && top.nodeType === 1 && top === el.ownerDocument?.documentElement;
}

/** Text content with runs of whitespace collapsed and the ends trimmed. */
export function plainText(el: Element | null): string {
  if (!el) return '';
  return (el.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * The text of a formatted-text element: its runs joined.
 *
 * A run that holds only whitespace is stored with the letter U+00C6 in front
 * of it, most often before a line break (a new line in a title or text
 * object), sometimes before a space or a tab. In 283 real workbooks every run
 * that contains that letter (1,328 runs) has this shape, so the letter is
 * dropped and the whitespace kept. The same letter and a line break at the end
 * of a longer run is read as a line break too. A run that is the letter alone,
 * or the letter followed by other text, is left as written.
 */
export function formattedRunsText(ft: Element): string {
  let out = '';
  for (const r of childElements(ft, 'run')) {
    const t = r.textContent ?? '';
    out += t.length > 1 && t.charCodeAt(0) === 0xc6 && t.trim().length === 1 ? t.slice(1) : t;
  }
  return out.replace(/\u00c6\r?\n/g, '\n');
}

// Stored values as plain text. The function lives in extractor.ts, which must not import this file.
export { unquoteStored } from './extractor';

// ── Field references ─────────────────────────────────────────────────────────

export interface ColumnMeta {
  /** Internal column name without brackets. */
  name: string;
  caption: string | null;
  role: 'dimension' | 'measure' | null;
  /** nominal, ordinal or quantitative, as written. */
  type: string | null;
  datatype: string | null;
  isCalculation: boolean;
  /** True for a column of the Parameters data source. */
  isParameter: boolean;
  /** True for a set or a group: Tableau stores those as <group>, not <column>. */
  isGroup: boolean;
}

export interface DatasourceMeta {
  /** Internal name, e.g. "federated.0abc123". */
  name: string;
  /** Caption when the data source has one, else the internal name. */
  label: string;
  /** Keyed by internal column name without brackets. */
  columns: Map<string, ColumnMeta>;
  /**
   * The tables of this data source's own data model: object id to caption. A copy of a data
   * source keeps the ids and can rename the tables, so these come before the file-wide names.
   */
  tables: Map<string, string>;
}

export interface FieldIndex {
  datasources: Map<string, DatasourceMeta>;
  /**
   * Internal column name to metadata across the whole document, first one wins.
   * Needed for published data sources, where captions only exist on the column
   * stubs inside each worksheet's dependencies and not on the data source.
   */
  global: Map<string, ColumnMeta>;
  /**
   * Logical tables of the newer data model across the whole file: object id to caption, the
   * first one of an id. Tableau generates a row-count field per table (TableName(Count) in its
   * help) and refers to it by the table's id, which ends in a 32-character code nobody would
   * recognise. A data source's own names are in its DatasourceMeta.
   */
  tables: Map<string, string>;
}

export const PARAMETERS_DATASOURCE = 'Parameters';

export function stripBrackets(s: string): string {
  const t = s.trim();
  return t.startsWith('[') && t.endsWith(']') ? t.slice(1, -1).replace(/\]\]/g, ']') : t;
}

function columnMeta(col: Element, isParameter: boolean): ColumnMeta | null {
  const rawName = attr(col, 'name');
  if (!rawName) return null;
  const role = attr(col, 'role');
  return {
    name: stripBrackets(rawName),
    caption: attr(col, 'caption'),
    role: role === 'dimension' || role === 'measure' ? role : null,
    type: attr(col, 'type'),
    datatype: attr(col, 'datatype'),
    isCalculation: childElements(col, 'calculation').length > 0,
    isParameter,
    isGroup: false,
  };
}

/** Copy what `from` knows into the blanks of `into`. Never overwrites. */
function fillGaps(into: ColumnMeta, from: ColumnMeta): void {
  if (into.caption === null) into.caption = from.caption;
  if (into.role === null) into.role = from.role;
  if (into.type === null) into.type = from.type;
  if (into.datatype === null) into.datatype = from.datatype;
  if (from.isCalculation) into.isCalculation = true;
}

export function buildFieldIndex(root: Element): FieldIndex {
  const datasources = new Map<string, DatasourceMeta>();
  for (const ds of descendants(root, 'datasource')) {
    if (!isTopLevelDatasource(ds, root)) continue;
    const name = attr(ds, 'name') || '';
    if (!name) continue;
    const isParameters = name === PARAMETERS_DATASOURCE;
    const columns = new Map<string, ColumnMeta>();
    // The data source's own <column> children are the fields a person sees:
    // bracketed names with captions and roles. The physical column list inside
    // <relation><columns> repeats the same names without brackets or captions,
    // and it comes first in the file, so it may only fill gaps.
    const own = childElements(ds, 'column');
    const nested = descendants(ds, 'column').filter(
      // Skip the columns of a data source nested inside this one.
      (col) => col.parentNode !== ds && !hasAncestor(col, 'datasource', ds),
    );
    for (const col of [...own, ...nested]) {
      const meta = columnMeta(col, isParameters);
      if (!meta) continue;
      const known = columns.get(meta.name);
      if (!known) columns.set(meta.name, meta);
      else fillGaps(known, meta);
    }
    // Sets and groups are <group> elements. A reference to one resolves like a
    // field, but there is no <column> to describe it.
    for (const g of childElements(ds, 'group')) {
      const rawName = attr(g, 'name');
      if (!rawName) continue;
      const gname = stripBrackets(rawName);
      if (columns.has(gname)) continue;
      columns.set(gname, {
        name: gname,
        caption: attr(g, 'caption'),
        role: null,
        type: null,
        datatype: null,
        isCalculation: false,
        isParameter: false,
        isGroup: true,
      });
    }
    datasources.set(name, { name, label: attr(ds, 'caption') || name, columns, tables: tableNamesIn(ds) });
  }

  // A published data source keeps its captions on the column stubs inside each
  // worksheet's <datasource-dependencies>, not on the data source itself. Those
  // stubs name their data source, so they fill the gaps of that one only.
  for (const block of descendants(root, 'datasource-dependencies')) {
    const ds = datasources.get(attr(block, 'datasource') || '');
    if (!ds) continue;
    for (const col of childElements(block, 'column')) {
      const meta = columnMeta(col, ds.name === PARAMETERS_DATASOURCE);
      if (!meta) continue;
      const known = ds.columns.get(meta.name);
      if (!known) ds.columns.set(meta.name, meta);
      else fillGaps(known, meta);
    }
  }

  const global = new Map<string, ColumnMeta>();
  for (const col of descendants(root, 'column')) {
    const meta = columnMeta(col, false);
    if (!meta || !meta.caption) continue;
    if (!global.has(meta.name)) global.set(meta.name, meta);
  }

  return { datasources, global, tables: tableNamesIn(root) };
}

/**
 * "[a].[b]" becomes ["a", "b"]. A closing bracket inside a name is written
 * doubled ("]]") and is unescaped here. Text outside brackets is ignored.
 */
export function splitBracketGroups(ref: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < ref.length) {
    if (ref[i] !== '[') {
      i++;
      continue;
    }
    let j = i + 1;
    let buf = '';
    while (j < ref.length) {
      if (ref[j] === ']') {
        if (ref[j + 1] === ']') {
          buf += ']';
          j += 2;
          continue;
        }
        break;
      }
      buf += ref[j];
      j++;
    }
    out.push(buf);
    i = j + 1;
  }
  return out;
}

export interface ParsedFieldRef {
  raw: string;
  /** Internal data source name, when the reference names one. */
  datasource: string | null;
  /** The last bracket group as written, without brackets: "none:Region:nk" or "Region". */
  token: string;
  /** Internal column name without brackets: "Region". */
  column: string;
  /** Lower-case derivation prefix of an instance token ("sum", "none", "usr", "yr"); null for a plain column. */
  prefix: string | null;
  /** Instance suffix ("nk", "ok", "qk"); null for a plain column. */
  suffix: string | null;
  /** True for the row count Tableau generates per logical table (TableName(Count) in its help); `column` is then the table's id. */
  tableCount: boolean;
}

// An instance token looks like "sum:Sales:qk": a lower-case derivation, the
// column, then a two-letter kind. The column itself may contain colons, so the
// split is on the first and the last colon. Some table calculations append an
// index ("...:qk:1"); it is dropped.
const INSTANCE_TOKEN = /^([a-z][a-z0-9-]*):(.+):([a-z]{2})(?::\d+)?$/;

/** Tableau puts this marker in front of a logical table's id, e.g. in the generated row-count field of a table. */
export const TABLE_OBJECT = '__tableau_internal_object_id__';

export function parseFieldRef(raw: string): ParsedFieldRef {
  const groups = splitBracketGroups(raw);
  const token = groups.length ? groups[groups.length - 1] : raw.trim();
  // "[datasource].[__tableau_internal_object_id__].[cnt:Orders_1A2B...:qk]":
  // the marker is not a data source, the group before it is.
  let before = groups.length - 2;
  const tableCount = before >= 0 && groups[before] === TABLE_OBJECT;
  if (tableCount) before--;
  const datasource = before >= 0 ? groups[before] : null;
  const m = INSTANCE_TOKEN.exec(token);
  if (m) return { raw, datasource, token, column: m[2], prefix: m[1], suffix: m[3], tableCount };
  return { raw, datasource, token, column: token, prefix: null, suffix: null, tableCount };
}

export interface ResolvedField {
  /** Caption a person would recognise; falls back to the internal name. */
  field: string;
  /** Caption of the data source, when the reference names one that exists. */
  datasourceLabel: string | null;
  meta: ColumnMeta | null;
  /** True when the reference is the generated row count of a logical table; `field` is then the table's caption. */
  tableCount: boolean;
}

// A Map, because column names come from the workbook: a column called
// "constructor" must not find a property of Object.
const PSEUDO_FIELDS = new Map<string, string>([
  [':Measure Names', 'Measure Names'],
  ['Multiple Values', 'Measure Values'],
]);

/** Measure Names / Measure Values placeholder, or null for a real field. */
export function pseudoFieldLabel(column: string): string | null {
  return PSEUDO_FIELDS.get(column) ?? null;
}

/**
 * Caption for a parsed reference. Looks in the named data source first, then
 * in every data source, then in the document-wide sweep, and finally falls
 * back to the internal column name.
 */
export function resolveField(parsed: ParsedFieldRef, index: FieldIndex): ResolvedField {
  const ds = parsed.datasource ? index.datasources.get(parsed.datasource) ?? null : null;
  const pseudo = pseudoFieldLabel(parsed.column);
  if (pseudo) return { field: pseudo, datasourceLabel: ds?.label ?? null, meta: null, tableCount: false };

  if (parsed.tableCount) {
    // The data source of the reference names its own tables; the file-wide names are the fallback.
    const caption = tableNameOf(parsed.column, ds?.tables, index.tables);
    return { field: caption, datasourceLabel: ds?.label ?? null, meta: null, tableCount: true };
  }

  // A table-calculation instance can nest a second derivation in front of the
  // column ("pcto:sum:Sales:qk" parses to column "sum:Sales"). Try the column
  // as written first, then with one leading "word:" removed.
  const candidates = [parsed.column];
  const inner = /^[a-z][a-z0-9-]*:(.+)$/.exec(parsed.column);
  if (inner) candidates.push(inner[1]);

  for (const name of candidates) {
    let meta = ds?.columns.get(name) ?? null;
    if (!meta && !ds) {
      for (const other of index.datasources.values()) {
        meta = other.columns.get(name) ?? null;
        if (meta) break;
      }
    }
    if (!meta) meta = index.global.get(name) ?? null;
    if (meta) return { field: meta.caption || meta.name, datasourceLabel: ds?.label ?? null, meta, tableCount: false };
  }
  return { field: parsed.column, datasourceLabel: ds?.label ?? null, meta: null, tableCount: false };
}

// ── Column instances ─────────────────────────────────────────────────────────

/** One <column-instance>: how a column is used on a shelf (aggregated, as a date part, and so on). */
export interface ColumnInstance {
  /** Instance token without brackets, e.g. "sum:Sales:qk". */
  token: string;
  /** Internal column name without brackets. */
  column: string;
  /** The derivation attribute exactly as written: Sum, Avg, None, User, Year, Month-Trunc. */
  derivation: string | null;
  /** nominal, ordinal or quantitative. */
  type: string | null;
  pivot: string | null;
  /** True when the instance carries a <table-calc>. */
  tableCalc: boolean;
}

/**
 * Column instances declared under `scope` (a worksheet, a dashboard, or the
 * whole workbook), keyed by internal data source name and then by instance
 * token. This is the authoritative link from "[sum:Sales:qk]" to the column and
 * the aggregation; parseFieldRef is the fallback when an instance is missing.
 */
function lastGroup(ref: string): string {
  const groups = splitBracketGroups(ref);
  return groups.length ? groups[groups.length - 1] : stripBrackets(ref);
}

export function buildInstanceIndex(scope: Element): Map<string, Map<string, ColumnInstance>> {
  const out = new Map<string, Map<string, ColumnInstance>>();
  for (const block of descendants(scope, 'datasource-dependencies')) {
    const ds = attr(block, 'datasource') || '';
    let map = out.get(ds);
    if (!map) {
      map = new Map();
      out.set(ds, map);
    }
    for (const ci of childElements(block, 'column-instance')) {
      const name = attr(ci, 'name');
      const column = attr(ci, 'column');
      if (!name || !column) continue;
      // A table row count is written with two groups,
      // "[__tableau_internal_object_id__].[cnt:Orders_1A2B...:qk]". The last one is the token.
      const token = lastGroup(name);
      if (map.has(token)) continue;
      map.set(token, {
        token,
        column: lastGroup(column),
        derivation: attr(ci, 'derivation'),
        type: attr(ci, 'type'),
        pivot: attr(ci, 'pivot'),
        tableCalc: childElements(ci, 'table-calc').length > 0,
      });
    }
  }
  return out;
}
