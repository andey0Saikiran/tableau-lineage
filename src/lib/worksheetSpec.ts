// Worksheet chart specs: for every worksheet, the mark type, the rows and
// columns shelves, the marks-card encodings, sorts, filters, reference lines
// and a plain-language guess at the chart type. This is what someone needs to
// rebuild a sheet somewhere else (a Streamlit, Dash or React app, say) without
// opening Tableau.
//
// Everything here comes from the workbook XML. Where the file does not say
// something, the value is null, and anything worked out by us rather than read
// from the file says so in its note or reason.

import { readTwbXml } from './extractor';
import { MAX_FILTER_MEMBERS, extractFiltersFromXml, internalDatasourceName, unescapeMemberRef, type WorkbookFilter } from './filterExtractor';
import { filterExcludes, filtersBySheet, readSheetFilters } from './sheetFilters';
import { canBeSheetZone } from './layoutCore';
import {
  attr,
  attrBool,
  buildFieldIndex,
  buildInstanceIndex,
  childElements,
  descendants,
  fcpVariant,
  firstChild,
  formattedRunsText,
  localName,
  parseFieldRef,
  parseRoot,
  pseudoFieldLabel,
  resolveField,
  splitBracketGroups,
  stripBrackets,
  unquoteStored,
  type ColumnInstance,
  type FieldIndex,
  type ParsedFieldRef,
} from './xmlHelpers';
import type {
  ChartGuess,
  EncodingSpec,
  FieldRef,
  PaneSpec,
  ReferenceLineSpec,
  ShelfSpec,
  SortSpec,
  VizExtensionSpec,
  WorksheetSpec,
} from './layoutTypes';

// Workbooks are untrusted, so every list and string has a ceiling.
const MAX_SHELF_FIELDS = 200;
const MAX_PANES = 50;
const MAX_ENCODINGS = 50;
const MAX_REFERENCE_LINES = 50;
const MAX_SORTS = 100;
// The same ceiling as the filter lists, so a sort order and a filter on one field are cut alike.
const MAX_MEMBERS = MAX_FILTER_MEMBERS;
const MAX_TEXT = 2000;
const MAX_NAME = 500;
const MAX_NOTES = 40;
const MAX_INSERTS = 100;
const MAX_DATASOURCES = 50;
const MAX_DASHBOARD_REFS = 200;

function clip(s: string, max = MAX_NAME): string {
  return s.length > max ? s.slice(0, max) : s;
}

function clipOrNull(s: string | null): string | null {
  return s == null ? null : clip(s);
}

// ── Field labels ─────────────────────────────────────────────────────────────

/** "SUM(Sales)", "YEAR(Order Date)", or just "Region" for a plain dimension or a calculation. */
export function fieldLabel(ref: FieldRef): string {
  const d = ref.derivation;
  if (d == null || d === '' || d === 'None' || d === 'User') return ref.field;
  const name = d === 'Attribute' ? 'ATTR' : d.toUpperCase();
  return `${name}(${ref.field})`;
}

// ── Resolving field references ───────────────────────────────────────────────

/** What a worksheet's own dependency block says about a column. Used when the data source does not list it. */
interface ColumnStub {
  caption: string | null;
  role: 'dimension' | 'measure' | null;
  datatype: string | null;
  isCalculation: boolean;
}

interface RefContext {
  index: FieldIndex;
  instances: Map<string, Map<string, ColumnInstance>>;
  stubs: Map<string, Map<string, ColumnStub>>;
}

function buildStubs(ws: Element): Map<string, Map<string, ColumnStub>> {
  const out = new Map<string, Map<string, ColumnStub>>();
  for (const block of descendants(ws, 'datasource-dependencies')) {
    const ds = attr(block, 'datasource') || '';
    let map = out.get(ds);
    if (!map) {
      map = new Map();
      out.set(ds, map);
    }
    for (const col of childElements(block, 'column')) {
      const name = attr(col, 'name');
      if (!name) continue;
      const key = stripBrackets(name);
      if (map.has(key)) continue;
      const role = attr(col, 'role');
      map.set(key, {
        caption: attr(col, 'caption'),
        role: role === 'dimension' || role === 'measure' ? role : null,
        datatype: attr(col, 'datatype'),
        isCalculation: childElements(col, 'calculation').length > 0,
      });
    }
  }
  return out;
}

function findInstance(parsed: ParsedFieldRef, ctx: RefContext): ColumnInstance | null {
  if (parsed.datasource) return ctx.instances.get(parsed.datasource)?.get(parsed.token) ?? null;
  for (const m of ctx.instances.values()) {
    const hit = m.get(parsed.token);
    if (hit) return hit;
  }
  return null;
}

function findStub(ds: string | null, column: string, ctx: RefContext): ColumnStub | null {
  if (ds) return ctx.stubs.get(ds)?.get(column) ?? null;
  for (const m of ctx.stubs.values()) {
    const hit = m.get(column);
    if (hit) return hit;
  }
  return null;
}

function makeRef(raw: string, ctx: RefContext): FieldRef {
  const parsed = parseFieldRef(raw);
  const inst = findInstance(parsed, ctx);
  const column = inst ? inst.column : parsed.column;
  const resolved = resolveField({ ...parsed, column }, ctx.index);
  const meta = resolved.meta;
  const stub = findStub(parsed.datasource, column, ctx);

  // The instance is authoritative for how the pill is used. Without one, fall
  // back to the two-letter suffix of the token (nk, ok discrete; qk continuous).
  let pill: FieldRef['pill'] = null;
  if (inst && inst.type) {
    if (inst.type === 'nominal' || inst.type === 'ordinal') pill = 'discrete';
    else if (inst.type === 'quantitative') pill = 'continuous';
  } else if (!inst) {
    if (parsed.suffix === 'nk' || parsed.suffix === 'ok') pill = 'discrete';
    else if (parsed.suffix === 'qk') pill = 'continuous';
  }

  // Only a real label counts: a column named like an Object method must not come back as a function.
  const pseudoRaw = pseudoFieldLabel(parsed.column);
  const pseudo = typeof pseudoRaw === 'string' ? pseudoRaw : null;
  let source: FieldRef['source'];
  if (parsed.column === ':Measure Names') source = 'measure-names';
  else if (parsed.column === 'Multiple Values') source = 'measure-values';
  else if (resolved.tableCount || column.endsWith('(generated)') || column === 'Number of Records') source = 'generated';
  else if (parsed.datasource === 'Parameters' || meta?.isParameter) source = 'parameter';
  else if (meta?.isGroup) source = 'set-or-group';
  else if (meta?.isCalculation || (!meta && stub?.isCalculation)) source = 'calculation';
  else if (meta || stub) source = 'field';
  else source = 'unknown';

  const role = meta?.role ?? stub?.role ?? null;
  const field = pseudo ?? (meta ? resolved.field : stub?.caption || resolved.field);

  return {
    raw: clip(raw),
    field: clip(field),
    datasource: resolved.datasourceLabel == null ? null : clip(resolved.datasourceLabel),
    derivation: inst && inst.derivation != null ? clip(inst.derivation) : null,
    pill,
    role,
    dataType: clipOrNull(meta?.datatype ?? stub?.datatype ?? null),
    source,
    tableCalc: inst ? inst.tableCalc : false,
  };
}

function labelOf(raw: string | null, ctx: RefContext): string | null {
  if (raw == null || raw.trim() === '') return null;
  return clip(fieldLabel(makeRef(raw, ctx)));
}

// ── Shelves ──────────────────────────────────────────────────────────────────

const SHELF_BREAKS = new Set([' ', '\t', '\r', '\n', '(', ')', '+', '/', '*']);

/**
 * Splits a shelf expression into operands. Operators and parentheses only
 * count outside brackets, because field names can contain "/" and "+".
 */
function shelfOperands(expr: string): string[] {
  const chunks: string[] = [];
  let buf = '';
  let inBracket = false;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (inBracket) {
      buf += c;
      if (c === ']') {
        if (expr[i + 1] === ']') {
          buf += ']';
          i++;
        } else {
          inBracket = false;
        }
      }
      continue;
    }
    if (c === '[') {
      inBracket = true;
      buf += c;
    } else if (SHELF_BREAKS.has(c)) {
      if (buf) chunks.push(buf);
      buf = '';
    } else {
      buf += c;
    }
  }
  if (buf) chunks.push(buf);
  return chunks.filter((c) => c.includes('['));
}

function readShelf(table: Element | null, tag: 'rows' | 'cols', ctx: RefContext): ShelfSpec {
  const el = table ? firstChild(table, tag) : null;
  const expression = el ? (el.textContent ?? '').trim() : '';
  const fields: FieldRef[] = [];
  if (expression) {
    for (const chunk of shelfOperands(expression)) {
      if (fields.length >= MAX_SHELF_FIELDS) break;
      if (splitBracketGroups(chunk).length === 0) continue;
      fields.push(makeRef(chunk, ctx));
    }
  }
  return { expression: clip(expression, MAX_TEXT), fields };
}

// ── Panes ────────────────────────────────────────────────────────────────────

function axisName(value: string | null, ctx: RefContext): string | null {
  if (value == null || value === '') return null;
  // Only a value that looks like a field reference is resolved; anything else is a plain axis title.
  if (value.trim().startsWith('[') && splitBracketGroups(value).length > 0) return labelOf(value.trim(), ctx);
  return clip(value);
}

function referenceLineKind(rl: Element): string {
  if (attr(rl, 'boxplot-whisker-type') != null) return 'boxplot';
  if (attr(rl, 'paired-id') != null) return 'band';
  const f = attr(rl, 'formula');
  if (f === 'quantiles' || f === 'percentile' || f === 'stdev' || f === 'confidence' || f === 'medianconfidence') {
    return 'distribution';
  }
  return 'line';
}

function readReferenceLine(rl: Element, ctx: RefContext): ReferenceLineSpec {
  const formula = clipOrNull(attr(rl, 'formula'));
  const parts: string[] = [];
  if (formula) parts.push(formula);
  const param = attr(rl, 'reference-parameter');
  if (param && param.trim() !== '') {
    const label = labelOf(param, ctx);
    if (label) parts.push(label);
  } else {
    const v = attr(rl, 'value');
    if (formula === 'constant' && v != null && v.trim() !== '') parts.push(v.trim());
  }
  return {
    kind: referenceLineKind(rl),
    axisField: labelOf(attr(rl, 'axis-column'), ctx),
    value: parts.length ? clip(parts.join(' ')) : null,
    label: clip(attr(rl, 'label') || attr(rl, 'label-type') || '') || null,
    scope: clipOrNull(attr(rl, 'scope')),
    computedFrom: labelOf(attr(rl, 'value-column'), ctx),
  };
}

/** Of two twins written behind a feature-flag prefix, the .true one is the one in use. */
function preferTrue(list: Element[]): Element | null {
  return list.find((e) => fcpVariant(e) === 'true') ?? list[0] ?? null;
}

function readVizExtension(panesEl: Element | null): VizExtensionSpec | null {
  if (!panesEl) return null;
  for (const pane of childElements(panesEl, 'pane')) {
    const addIn = preferTrue(childElements(pane, 'add-in'));
    if (!addIn) continue;
    return {
      id: clipOrNull(attr(addIn, 'add-in-id')),
      url: clipOrNull(attr(addIn, 'extension-url')),
      version: clipOrNull(attr(addIn, 'extension-version')),
    };
  }
  return null;
}

function readPane(pane: Element, ctx: RefContext): PaneSpec {
  const markEl = preferTrue(childElements(pane, 'mark'));
  const encodings: EncodingSpec[] = [];
  const encEl = firstChild(pane, 'encodings');
  if (encEl) {
    const kids = childElements(encEl);
    // A viz extension stores every encoding twice (a plain one and a custom one). Keep the .true twin.
    // The twins share an encoding id when the file writes one, and a column otherwise.
    const twinKey = (e: Element): string => `${attr(e, 'encoding-id') ?? ''}|${attr(e, 'column') ?? ''}`;
    const trueKeys = new Set<string>();
    for (const e of kids) if (fcpVariant(e) === 'true') trueKeys.add(twinKey(e));
    for (const e of kids) {
      if (encodings.length >= MAX_ENCODINGS) break;
      if (fcpVariant(e) === 'false' && trueKeys.has(twinKey(e))) continue;
      const col = attr(e, 'column');
      const customType = attr(e, 'custom-type-name');
      const enc: EncodingSpec = {
        channel: clip(localName(e)),
        field: col && col.trim() !== '' ? makeRef(col.trim(), ctx) : null,
      };
      if (customType != null) enc.customType = clip(customType);
      encodings.push(enc);
    }
  }
  return {
    id: clipOrNull(attr(pane, 'id')),
    mark: clip((markEl && attr(markEl, 'class')) || 'Automatic'),
    encodings,
    xAxisName: axisName(attr(pane, 'x-axis-name'), ctx),
    yAxisName: axisName(attr(pane, 'y-axis-name'), ctx),
    referenceLines: childElements(pane, 'reference-line')
      .slice(0, MAX_REFERENCE_LINES)
      .map((rl) => readReferenceLine(rl, ctx)),
  };
}

function readPanes(table: Element | null, ctx: RefContext): PaneSpec[] {
  const panesEl = table ? firstChild(table, 'panes') : null;
  const panes = panesEl ? childElements(panesEl, 'pane').slice(0, MAX_PANES) : [];
  if (panes.length === 0) {
    // A sheet with nothing on it has no pane; give consumers one to read.
    return [{ id: null, mark: 'Automatic', encodings: [], xAxisName: null, yAxisName: null, referenceLines: [] }];
  }
  return panes.map((p) => readPane(p, ctx));
}

// ── Sorts ────────────────────────────────────────────────────────────────────

function direction(v: string | null): 'ASC' | 'DESC' | null {
  const u = (v ?? '').toUpperCase();
  return u === 'ASC' || u === 'DESC' ? u : null;
}

/**
 * A member of Measure Names is written as a field reference. Print it as the
 * field's label. Only members of Measure Names are read this way, because a
 * member of another field can look like a reference ("[18,24]"). A reference
 * to a field the file does not define says so instead of passing for a caption.
 */
function measureNameMember(member: string, ctx: RefContext): { label: string; ref: FieldRef | null } {
  const m = unescapeMemberRef(member.trim());
  if (m.startsWith('[') && splitBracketGroups(m).length >= 2) {
    const ref = makeRef(m, ctx);
    const label = fieldLabel(ref);
    return { label: clip(ref.source === 'unknown' ? `${label} (not defined in this file)` : label), ref };
  }
  return { label: clip(member.trim()), ref: null };
}

function manualOrder(el: Element, ctx: RefContext, onMeasureNames: boolean): { order: string[]; count: number; refs: FieldRef[] } {
  const order: string[] = [];
  const refs: FieldRef[] = [];
  let count = 0;
  for (const b of descendants(el, 'bucket')) {
    count++;
    if (order.length >= MAX_MEMBERS) continue;
    const t = unquoteStored((b.textContent ?? '').trim());
    if (onMeasureNames) {
      const m = measureNameMember(t, ctx);
      order.push(m.label);
      if (m.ref) refs.push(m.ref);
    } else {
      order.push(clip(t));
    }
  }
  return { order, count, refs };
}

function readSorts(view: Element | null, ctx: RefContext): SortSpec[] {
  const out: SortSpec[] = [];
  if (!view) return out;
  const add = (s: SortSpec) => {
    if (out.length < MAX_SORTS) out.push(s);
  };
  for (const el of childElements(view)) {
    const tag = el.nodeName;
    let kind: string | null = null;
    if (tag === 'computed-sort') kind = 'computed';
    else if (tag === 'manual-sort') kind = 'manual';
    else if (tag === 'natural-sort') kind = 'natural';
    else if (tag === 'alphabetic-sort') kind = 'alphabetic';
    else if (tag === 'sort') kind = attr(el, 'class') || 'unknown';
    if (kind == null) continue;
    kind = clip(kind);
    const column = attr(el, 'column');
    const field = labelOf(column, ctx);
    if (!field) continue;
    const manual = kind === 'manual' ? manualOrder(el, ctx, column != null && parseFieldRef(column.trim()).column === ':Measure Names') : null;
    const sort: SortSpec = {
      field,
      kind,
      direction: direction(attr(el, 'direction')),
      by: kind === 'computed' ? labelOf(attr(el, 'using'), ctx) : null,
      manualOrder: manual ? manual.order : [],
    };
    if (manual) {
      sort.manualOrderCount = manual.count;
      if (manual.refs.length > 0) sort.usesFields = manual.refs;
    }
    add(sort);
  }
  for (const s of [...descendants(view, 'shelf-sort-v2'), ...descendants(view, 'shelf-sort')]) {
    const field = labelOf(attr(s, 'dimension-to-sort'), ctx);
    if (!field) continue;
    add({
      field,
      kind: 'computed',
      direction: direction(attr(s, 'direction')),
      by: labelOf(attr(s, 'measure-to-sort-by'), ctx),
      manualOrder: [],
    });
  }
  return out;
}

// ── Measure Values (the sheet's filters themselves are read in sheetFilters.ts) ──

/** Measures behind Measure Values, from the sheet's own filter on Measure Names. */
function readMeasureValues(ws: Element, ctx: RefContext, notes: string[]): string[] {
  for (const f of descendants(ws, 'filter')) {
    const col = (attr(f, 'column') || '').trim();
    if (!col || parseFieldRef(col).column !== ':Measure Names') continue;
    if (filterExcludes(f)) {
      notes.push('The Measure Names filter excludes members, so the measures shown are not listed here.');
      return [];
    }
    const out: string[] = [];
    for (const g of descendants(f, 'groupfilter')) {
      const member = attr(g, 'member');
      if (!member || out.length >= MAX_MEMBERS) continue;
      const m = unquoteStored(member.trim());
      const label = m.startsWith('[') ? clip(fieldLabel(makeRef(unescapeMemberRef(m), ctx))) : clip(m);
      if (!out.includes(label)) out.push(label);
    }
    return out;
  }
  return [];
}

// ── Title, caption, window, data sources, dashboards ─────────────────────────

/**
 * End of an insert such as "<[data source].[instance]>" that starts at `start`
 * (the "<"), or -1. The scan stops after MAX_NAME characters, so a long run of
 * "<[" cannot make the reading quadratic.
 */
function insertEnd(text: string, start: number): number {
  const limit = Math.min(text.length, start + MAX_NAME);
  let i = start + 1;
  let groups = 0;
  while (i < limit && text[i] === '[') {
    i++;
    while (i < limit) {
      if (text[i] === ']') {
        if (text[i + 1] === ']') {
          i += 2;
          continue;
        }
        break;
      }
      i++;
    }
    if (i >= limit) return -1;
    i++;
    groups++;
    if (text[i] === '.' && text[i + 1] === '[') {
      i++;
      continue;
    }
    break;
  }
  return groups > 0 && text[i] === '>' ? i + 1 : -1;
}

/**
 * Replaces each field or parameter insert with "<label>", the label the shelves
 * would show for it. Inserts such as <Sheet Name> or <Value> are left alone.
 */
function resolveInserts(text: string, ctx: RefContext, labels: string[]): string {
  let out = '';
  let from = 0;
  let found = 0;
  let i = text.indexOf('<[');
  while (i !== -1 && found < MAX_INSERTS) {
    const end = insertEnd(text, i);
    if (end === -1) {
      i = text.indexOf('<[', i + 2);
      continue;
    }
    const label = clip(fieldLabel(makeRef(text.slice(i + 1, end - 1), ctx)));
    out += text.slice(from, i) + '<' + label + '>';
    if (!labels.includes(label)) labels.push(label);
    from = end;
    found++;
    i = text.indexOf('<[', end);
  }
  return out + text.slice(from);
}

function formattedText(ws: Element, tag: 'title' | 'caption', ctx: RefContext, inserts: string[]): string | null {
  const opts = firstChild(ws, 'layout-options');
  const el = opts ? firstChild(opts, tag) : null;
  const ft = el ? firstChild(el, 'formatted-text') : null;
  if (!ft) return null;
  const text = formattedRunsText(ft).trim();
  return text === '' ? null : clip(resolveInserts(text, ctx, inserts), MAX_TEXT);
}

/** The zoom type of each worksheet window, read once per document. The first window of a name wins. */
function readFits(root: Element): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const windows of childElements(root, 'windows')) {
    for (const w of childElements(windows, 'window')) {
      const name = attr(w, 'name');
      if (attr(w, 'class') !== 'worksheet' || name == null || out.has(name)) continue;
      const vp = firstChild(w, 'viewpoint');
      const zoom = vp ? firstChild(vp, 'zoom') : null;
      out.set(name, zoom ? clipOrNull(attr(zoom, 'type')) : null);
    }
  }
  return out;
}

function readDatasources(view: Element | null, index: FieldIndex): string[] {
  const out: string[] = [];
  const list = view ? firstChild(view, 'datasources') : null;
  if (!list) return out;
  for (const d of childElements(list, 'datasource')) {
    const name = attr(d, 'name') || '';
    const label = attr(d, 'caption') || index.datasources.get(name)?.label || name;
    if (label && out.length < MAX_DATASOURCES && !out.includes(clip(label))) out.push(clip(label));
  }
  return out;
}

/**
 * The data sources of the sheet's view by internal name, each once, with the caption the sheet shows
 * for it. `readDatasources` keeps one line per caption; this list keeps one per data source.
 */
function readDatasourceNames(view: Element | null, index: FieldIndex): Array<{ name: string; caption: string }> {
  const out: Array<{ name: string; caption: string }> = [];
  const list = view ? firstChild(view, 'datasources') : null;
  if (!list) return out;
  const seen = new Set<string>();
  for (const d of childElements(list, 'datasource')) {
    const raw = attr(d, 'name') || '';
    const name = internalDatasourceName(raw);
    const caption = attr(d, 'caption') || index.datasources.get(raw)?.label || raw;
    if (!name || seen.has(name) || out.length >= MAX_DATASOURCES) continue;
    seen.add(name);
    out.push({ name, caption: clip(caption) });
  }
  return out;
}

/**
 * The dashboards that place each worksheet, read once per document (a worksheet that asked for its own
 * answer would walk every dashboard, which is quadratic in the sheets). Filter and legend zones also
 * carry the sheet name, so a zone counts only when its type can be a worksheet's: none in most files,
 * "worksheet" or "NONE" in some. The layout reader uses the same rule.
 */
function readDashboardPlacement(root: Element): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const group of childElements(root, 'dashboards')) {
    for (const d of childElements(group, 'dashboard')) {
      const name = attr(d, 'name');
      if (!name) continue;
      const shown = clip(name);
      const placed = new Set<string>();
      for (const z of descendants(d, 'zone')) {
        const zoneName = attr(z, 'name');
        if (zoneName != null && canBeSheetZone(attr(z, 'type-v2') ?? attr(z, 'type'))) placed.add(zoneName);
      }
      for (const sheet of placed) {
        const list = out.get(sheet);
        if (!list) out.set(sheet, [shown]);
        else if (list.length < MAX_DASHBOARD_REFS && !list.includes(shown)) list.push(shown);
      }
    }
  }
  return out;
}

// ── Chart guess ──────────────────────────────────────────────────────────────

const AGGREGATIONS = new Set([
  'Sum', 'Avg', 'Count', 'CountD', 'Min', 'Max', 'Median', 'Stdev', 'Stdevp', 'Var', 'Varp', 'Percentile',
]);
const DATE_PARTS = new Set(['Year', 'Quarter', 'Month', 'Week', 'Day', 'Hour', 'Weekday', 'MY', 'MDY']);

// A continuous pill is a measure axis unless the column is a dimension. An
// aggregate of a dimension (a distinct count of an id) is still a measure axis.
function isMeasureAxis(f: FieldRef): boolean {
  if (f.pill !== 'continuous') return false;
  return f.role !== 'dimension' || (f.derivation != null && AGGREGATIONS.has(f.derivation));
}

function isDate(f: FieldRef): boolean {
  if (f.dataType === 'date' || f.dataType === 'datetime') return true;
  const d = f.derivation;
  return d != null && (DATE_PARTS.has(d) || d.endsWith('-Trunc'));
}

function isGeographic(f: FieldRef): boolean {
  return f.source === 'generated' && (f.field.startsWith('Latitude') || f.field.startsWith('Longitude'));
}

// A Map, not an object: the key comes from the workbook, and a mark class named "constructor" must not find a function.
const EXPLICIT_MARKS = new Map<string, [string, string]>([
  ['bar', ['bar chart', 'bar']],
  ['line', ['line chart', 'line']],
  ['area', ['area chart', 'area']],
  ['pie', ['pie chart', 'pie']],
  ['ganttbar', ['Gantt chart', 'Gantt bar']],
  ['square', ['highlight table or heat map', 'square']],
  ['heatmap', ['density map', 'heatmap']],
  ['multipolygon', ['filled map or polygon', 'multipolygon']],
  ['polygon', ['filled map or polygon', 'polygon']],
]);

type GuessInput = Pick<WorksheetSpec, 'mark' | 'rows' | 'cols' | 'panes'> & { vizExtension?: VizExtensionSpec | null };

/** The guess for one explicit mark type. */
function explicitGuess(mark: string, rows: ShelfSpec, cols: ShelfSpec): ChartGuess {
  const key = mark.toLowerCase();
  const rowMeasure = rows.fields.some(isMeasureAxis);
  const colMeasure = cols.fields.some(isMeasureAxis);
  const stored = (what: string): string => `The mark type is ${mark}, which the file stores explicitly, so this is ${what}.`;
  const known = EXPLICIT_MARKS.get(key);
  if (key === 'pie' && known && rows.fields.length + cols.fields.length > 0) {
    return {
      type: known[0],
      reason: `The mark type is Pie, which the file stores explicitly, but fields also sit on rows or columns. That can be one pie per row or column member, or a pie used as part of another chart, so the type is less certain.`,
      confidence: 'medium',
    };
  }
  if (known) return { type: known[0], reason: `The mark type is ${mark}, which the file stores explicitly.`, confidence: 'high' };
  if (key === 'circle' || key === 'shape') {
    if (rowMeasure && colMeasure) {
      return { type: 'scatter plot', reason: stored('a scatter plot because both shelves hold a measure'), confidence: 'medium' };
    }
    return { type: 'circle or shape chart', reason: `The mark type is ${mark}, which the file stores explicitly.`, confidence: 'medium' };
  }
  if (key === 'text') {
    if (rows.fields.length === 0 && cols.fields.length === 0) {
      return { type: 'single number (KPI)', reason: 'The mark type is Text, which the file stores explicitly, and both shelves are empty.', confidence: 'medium' };
    }
    return { type: 'text table', reason: 'The mark type is Text, which the file stores explicitly, and fields sit on the shelves.', confidence: 'medium' };
  }
  return { type: clip(key), reason: `The mark type is ${mark}, which the file stores explicitly.`, confidence: 'high' };
}

/** Explicit marks across all panes, each once, in order. Text is dropped when other marks exist, because a Text pane usually only adds labels. */
function explicitMarks(panes: PaneSpec[]): string[] {
  const out: string[] = [];
  for (const p of panes) {
    if (p.mark.toLowerCase() !== 'automatic' && !out.some((m) => m.toLowerCase() === p.mark.toLowerCase())) out.push(p.mark);
  }
  const withoutText = out.filter((m) => m.toLowerCase() !== 'text');
  return withoutText.length > 0 ? withoutText : out;
}

/** True when one measure axis appears twice on the shelves (the usual way a donut chart is built). */
function repeatsAMeasure(fields: FieldRef[]): boolean {
  const seen = new Set<string>();
  for (const f of fields) {
    if (!isMeasureAxis(f)) continue;
    const label = fieldLabel(f);
    if (seen.has(label)) return true;
    seen.add(label);
  }
  return false;
}

export function guessChart(spec: GuessInput): ChartGuess {
  const { rows, cols } = spec;
  const all = [...rows.fields, ...cols.fields];
  const geo = all.filter(isGeographic);
  if (geo.length > 0) {
    const names = geo.map((f) => f.field).filter((n, i, a) => a.indexOf(n) === i).join(' and ');
    return { type: 'map', reason: `The shelves hold the generated ${names} fields, which Tableau uses to draw a map.`, confidence: 'medium' };
  }

  const ext = spec.vizExtension;
  if (ext || spec.panes.some((p) => p.mark.toLowerCase() === 'vizextension')) {
    const name = ext?.id ? ` (${ext.id})` : '';
    return {
      type: `viz extension${name}`,
      reason: `The mark type is VizExtension${ext?.id ? `, from the extension ${ext.id}` : ''}, which the file stores explicitly. The extension decides how the fields are drawn, so the shelves do not name the chart.`,
      confidence: 'medium',
    };
  }

  const marks = explicitMarks(spec.panes);
  const keys = new Set(marks.map((m) => m.toLowerCase()));
  if (marks.length >= 2) {
    if (keys.size === 2 && keys.has('pie') && keys.has('circle')) {
      if (repeatsAMeasure(all)) {
        return {
          type: 'donut chart',
          reason: 'The panes use Pie and Circle marks and one measure sits on the shelves twice. That is the usual way to build a donut chart (the circle is the hole). The file does not name the chart type.',
          confidence: 'medium',
        };
      }
      return {
        type: 'pie chart',
        reason: 'The panes use Pie and Circle marks. The circle may be a hole (a donut chart) or a separate layer. The file does not say which.',
        confidence: 'low',
      };
    }
    return {
      type: 'combination chart',
      reason: `The panes use different marks (${marks.join(', ')}), so more than one chart type shares the view. Whether they share an axis is not determined.`,
      confidence: 'medium',
    };
  }

  const first = spec.mark;
  if (first.toLowerCase() !== 'automatic') return explicitGuess(first, rows, cols);
  if (marks.length === 1) {
    // The default pane is Automatic and another pane carries the only explicit mark: use it, with less trust.
    const g = explicitGuess(marks[0], rows, cols);
    return {
      type: g.type,
      reason: `The default pane's mark is Automatic and another pane stores ${marks[0]}. ${g.reason}`,
      confidence: g.confidence === 'high' ? 'medium' : g.confidence,
    };
  }

  const rowMeasure = rows.fields.some(isMeasureAxis);
  const colMeasure = cols.fields.some(isMeasureAxis);
  const tail = 'Inferred, not stored in the file.';
  if (rows.fields.length === 0 && cols.fields.length === 0) {
    const hasText = spec.panes.some((p) => p.encodings.some((e) => e.channel === 'text'));
    return hasText
      ? { type: 'single number (KPI)', reason: `Both shelves are empty and the marks card has a text field. ${tail}`, confidence: 'low' }
      : { type: 'text', reason: `Both shelves are empty and there is no text field. ${tail}`, confidence: 'low' };
  }
  if (!rowMeasure && !colMeasure) {
    return { type: 'text table', reason: `Neither shelf holds a continuous measure. ${tail}`, confidence: 'low' };
  }
  if (rowMeasure && colMeasure) {
    return { type: 'scatter plot', reason: `Both shelves hold a continuous measure. ${tail}`, confidence: 'low' };
  }
  const otherDate = rowMeasure ? cols.fields.some(isDate) : rows.fields.some(isDate);
  if (otherDate) {
    return { type: 'line chart', reason: `One shelf holds a continuous measure and the other a date. ${tail}`, confidence: 'low' };
  }
  return { type: 'bar chart', reason: `One shelf holds a continuous measure and the other does not hold a date. ${tail}`, confidence: 'low' };
}

// ── Mark grain ───────────────────────────────────────────────────────────────

// Marks-card channels that split the marks. Tooltip does not; wedge-size and angle carry measures.
const SPLITTING_CHANNELS = new Set(['color', 'size', 'shape', 'text', 'label', 'lod', 'path']);
const NON_SPLITTING_DERIVATIONS = new Set([...AGGREGATIONS, 'Attribute', 'Collect', 'Kurtosis', 'Skewness']);

function splitsMarks(f: FieldRef, aggregated: boolean | null): boolean {
  if (f.source === 'measure-values' || f.source === 'parameter') return false;
  if (f.source === 'measure-names') return true;
  if (isGeographic(f) || f.tableCalc) return false;
  const d = f.derivation;
  if (d != null && NON_SPLITTING_DERIVATIONS.has(d)) return false;
  if (f.role === 'measure') {
    // A measure with no aggregation (or one the calculation aggregates itself) splits marks only when the view does not aggregate.
    return d !== 'User' && aggregated === false;
  }
  return true;
}

function readMarkGrain(rows: ShelfSpec, cols: ShelfSpec, panes: PaneSpec[], aggregated: boolean | null): string[] {
  const out: string[] = [];
  const add = (f: FieldRef) => {
    if (out.length >= MAX_SHELF_FIELDS || !splitsMarks(f, aggregated)) return;
    const label = fieldLabel(f);
    if (!out.includes(label)) out.push(label);
  };
  for (const f of rows.fields) add(f);
  for (const f of cols.fields) add(f);
  for (const p of panes) for (const e of p.encodings) if (e.field && SPLITTING_CHANNELS.has(e.channel)) add(e.field);
  return out;
}

/** Whether mark labels are on, from the style rules of the sheet and its panes. */
function readLabelsShown(ws: Element): boolean | null {
  let seen = false;
  for (const f of descendants(ws, 'format')) {
    if (attr(f, 'attr') !== 'mark-labels-show') continue;
    const rule = f.parentNode as Element | null;
    if (!rule || localName(rule) !== 'style-rule' || attr(rule, 'element') !== 'mark') continue;
    const v = attr(f, 'value');
    if (v === 'true') return true;
    if (v === 'false') seen = true;
  }
  return seen ? false : null;
}

// ── Putting a worksheet together ─────────────────────────────────────────────

function usesMeasureNamesOrValues(fields: FieldRef[]): boolean {
  return fields.some((f) => f.source === 'measure-names' || f.source === 'measure-values');
}

/** What is read once per document and looked up per worksheet. */
interface DocumentLookups {
  filters: WorkbookFilter[];
  filtersBySheet: Map<string, WorkbookFilter[]>;
  /** What each data source stores as filters of its own (data source filters and extract filters), by internal name. */
  storedOn: Map<string, StoredFilterFacts>;
  worksheetNames: Set<string>;
  fits: Map<string, string | null>;
  dashboards: Map<string, string[]>;
}

/** Most field names one note about the filters of a data source lists. */
const MAX_NOTE_FIELDS = 8;
/**
 * Where the filters a data source stores can be read, as the note of a worksheet says it. A migration brief
 * prints the note with a pointer to its own Data section in place of this sentence.
 */
export const STORED_FILTERS_WHERE = 'See the filter list of the workbook, or the data source in a migration brief.';

/** The counts and the first field names of the filters one data source stores. Counted once for the document. */
interface StoredFilterFacts {
  onSource: number;
  inExtract: number;
  /** The first MAX_NOTE_FIELDS distinct field names, in the order of the filter list. */
  fields: string[];
  fieldCount: number;
}

/** Most data sources of one sheet that get a note of their own about the filters they store. */
const MAX_STORED_NOTES = 4;

function storedFilterFacts(filters: WorkbookFilter[]): Map<string, StoredFilterFacts> {
  const out = new Map<string, StoredFilterFacts>();
  const seen = new Map<string, Set<string>>();
  for (const f of filters) {
    if (!f.storedOn) continue;
    const key = f.storedOn.datasource;
    let facts = out.get(key);
    let names = seen.get(key);
    if (!facts || !names) {
      facts = { onSource: 0, inExtract: 0, fields: [], fieldCount: 0 };
      names = new Set<string>();
      out.set(key, facts);
      seen.set(key, names);
    }
    if (f.storedOn.extract) facts.inExtract++;
    else facts.onSource++;
    if (!names.has(f.field)) {
      names.add(f.field);
      facts.fieldCount++;
      if (facts.fields.length < MAX_NOTE_FIELDS) facts.fields.push(f.field);
    }
  }
  return out;
}

/**
 * One note for each data source of the sheet that stores filters of its own. Such a filter limits the
 * data of the sheet and is not among the sheet's filters, so a rebuild of one sheet would miss it.
 */
function storedFilterNotes(view: Element | null, index: FieldIndex, storedOn: Map<string, StoredFilterFacts>): string[] {
  const out: string[] = [];
  const list = view ? firstChild(view, 'datasources') : null;
  if (!list || storedOn.size === 0) return out;
  const seen = new Set<string>();
  let left = 0;
  for (const d of childElements(list, 'datasource')) {
    const raw = attr(d, 'name') || '';
    // The name the stored filters carry: `storedOn.datasource` of a filter.
    const name = internalDatasourceName(raw);
    // A sheet can list a data source twice. It gets one note and takes one of the four places.
    if (seen.has(name)) continue;
    seen.add(name);
    const facts = storedOn.get(name);
    if (!facts) continue;
    if (out.length >= MAX_STORED_NOTES) {
      left++;
      continue;
    }
    const label = attr(d, 'caption') || index.datasources.get(raw)?.label || name;
    const { onSource, inExtract } = facts;
    const kinds = [
      onSource > 0 ? `${onSource} data source filter${onSource === 1 ? '' : 's'}` : '',
      inExtract > 0 ? `${inExtract} extract filter${inExtract === 1 ? '' : 's'}` : '',
    ]
      .filter((k) => k !== '')
      .join(' and ');
    const shown = facts.fields.map((f) => clip(f, 80));
    const more = facts.fieldCount - shown.length;
    const one = onSource + inExtract === 1;
    // The statement comes first and the field names last, so a reader that cuts a long note keeps the statement.
    out.push(
      `The data source ${clip(label)} stores ${kinds} of its own. ` +
        `${one ? 'It limits' : 'They limit'} the data of this sheet as well and ${one ? 'is' : 'are'} not among the filters of the sheet. ` +
        `${STORED_FILTERS_WHERE} Filtered there: ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}.`,
    );
  }
  if (left > 0) out.push(`${left} more data source${left === 1 ? '' : 's'} of this sheet store${left === 1 ? 's' : ''} filters of ${left === 1 ? 'its' : 'their'} own. ${STORED_FILTERS_WHERE}`);
  return out;
}

function readWorksheet(ws: Element, index: FieldIndex, doc: DocumentLookups): WorksheetSpec {
  const rawName = attr(ws, 'name') || '';
  const name = clip(rawName);
  const ctx: RefContext = { index, instances: buildInstanceIndex(ws), stubs: buildStubs(ws) };
  const table = firstChild(ws, 'table');
  const view = table ? firstChild(table, 'view') : null;

  const rows = readShelf(table, 'rows', ctx);
  const cols = readShelf(table, 'cols', ctx);
  const panes = readPanes(table, ctx);
  const mark = panes[0].mark;
  const notes: string[] = [];
  const addNote = (note: string) => {
    if (notes.includes(note)) return;
    if (notes.length < MAX_NOTES) notes.push(note);
    else if (notes.length === MAX_NOTES) notes.push('More notes were left out.');
  };
  const vizExtension = readVizExtension(table ? firstChild(table, 'panes') : null);
  const aggEl = view ? firstChild(view, 'aggregation') : null;
  const aggregated = aggEl ? attrBool(aggEl, 'value') : null;

  if (vizExtension) {
    addNote(
      `This sheet draws with a viz extension${vizExtension.id ? ` (${vizExtension.id})` : ''}. The fields are listed once, as the file stores them; the extension's own settings are not read.`,
    );
  }
  if (panes.length > 1) {
    notes.push(
      `This sheet has ${panes.length} mark panes (several measures or a dual axis). The spec lists each pane; whether two of them share one area as a dual axis is not determined.`,
    );
  }
  if (mark.toLowerCase() === 'automatic') {
    notes.push('The mark type is Automatic, so the chart type shown here is inferred.');
  }

  const everyField: FieldRef[] = [...rows.fields, ...cols.fields];
  for (const p of panes) for (const e of p.encodings) if (e.field) everyField.push(e.field);

  const seen = new Set<string>();
  for (const f of everyField) {
    if (!f.tableCalc) continue;
    const label = fieldLabel(f);
    if (seen.has(label)) continue;
    seen.add(label);
    addNote(
      `Uses a table calculation on ${label}. Its result depends on how the view is laid out (addressing and partitioning), which this spec does not reproduce.`,
    );
  }

  for (const f of everyField) {
    if (!f.raw.includes('[__tableau_internal_object_id__]')) continue;
    addNote(`${fieldLabel(f)} is the row count Tableau generates for the table ${f.field}.`);
  }

  let measureValues: string[] = [];
  if (usesMeasureNamesOrValues(everyField)) {
    notes.push('Uses Measure Names or Measure Values: several measures share one axis or one column.');
    measureValues = readMeasureValues(ws, ctx, notes);
  }

  const inserts: string[] = [];
  const title = formattedText(ws, 'title', ctx, inserts);
  const caption = formattedText(ws, 'caption', ctx, inserts);

  for (const note of storedFilterNotes(view, index, doc.storedOn)) addNote(note);

  return {
    name,
    title,
    caption,
    datasources: readDatasources(view, index),
    datasourceInternalNames: readDatasourceNames(view, index),
    rows,
    cols,
    panes,
    mark,
    vizExtension,
    chartGuess: guessChart({ mark, rows, cols, panes, vizExtension }),
    aggregated,
    markGrain: vizExtension ? undefined : readMarkGrain(rows, cols, panes, aggregated),
    labelsShown: readLabelsShown(ws),
    titleInserts: inserts.slice(0, MAX_INSERTS),
    filters: readSheetFilters(ws, name, doc.filters, doc.worksheetNames, (raw) => makeRef(raw, ctx).field, {
      refOf: (raw) => makeRef(raw, ctx),
      bySheet: doc.filtersBySheet,
    }),
    sorts: readSorts(view, ctx).slice(0, MAX_SORTS),
    measureValues,
    // The file's marker for a true dual axis is not verified, so this stays unknown.
    dualAxis: null,
    fit: doc.fits.get(rawName) ?? null,
    dashboards: doc.dashboards.get(rawName) ?? [],
    notes,
  };
}

export function extractWorksheetSpecsFromXml(xmlString: string, fileLabel = 'Tableau Workbook'): WorksheetSpec[] {
  const root = parseRoot(xmlString);
  const index = buildFieldIndex(root);
  const filters = extractFiltersFromXml(xmlString, fileLabel).filters;
  const sheets: Element[] = [];
  for (const group of childElements(root, 'worksheets')) {
    for (const ws of childElements(group, 'worksheet')) sheets.push(ws);
  }
  const names = new Set(sheets.map((s) => attr(s, 'name') || ''));
  const storedOn = storedFilterFacts(filters);
  const doc: DocumentLookups = {
    filters,
    filtersBySheet: filtersBySheet(filters),
    storedOn,
    worksheetNames: names,
    fits: readFits(root),
    dashboards: readDashboardPlacement(root),
  };
  return sheets.map((ws) => readWorksheet(ws, index, doc));
}

export function extractWorksheetSpecsFromTwbx(buffer: ArrayBuffer, filename = 'workbook.twbx'): WorksheetSpec[] {
  return extractWorksheetSpecsFromXml(readTwbXml(buffer), filename);
}
