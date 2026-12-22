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
import { extractFiltersFromXml, type WorkbookFilter } from './filterExtractor';
import {
  attr,
  buildFieldIndex,
  buildInstanceIndex,
  childElements,
  descendants,
  firstChild,
  parseFieldRef,
  parseRoot,
  pseudoFieldLabel,
  resolveField,
  splitBracketGroups,
  stripBrackets,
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
  WorksheetFilterSpec,
  WorksheetSpec,
} from './layoutTypes';

// Workbooks are untrusted, so every list and string has a ceiling.
const MAX_SHELF_FIELDS = 200;
const MAX_PANES = 50;
const MAX_ENCODINGS = 50;
const MAX_REFERENCE_LINES = 50;
const MAX_SORTS = 100;
const MAX_MEMBERS = 50;
const MAX_TEXT = 2000;
const MAX_NAME = 500;

function clip(s: string, max = MAX_NAME): string {
  return s.length > max ? s.slice(0, max) : s;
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

  const pseudo = pseudoFieldLabel(parsed.column);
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
    datasource: resolved.datasourceLabel,
    derivation: inst ? inst.derivation : null,
    pill,
    role,
    dataType: meta?.datatype ?? stub?.datatype ?? null,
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
  const formula = attr(rl, 'formula');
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
    scope: attr(rl, 'scope'),
  };
}

function readPane(pane: Element, ctx: RefContext): PaneSpec {
  const markEl = firstChild(pane, 'mark');
  const encodings: EncodingSpec[] = [];
  const encEl = firstChild(pane, 'encodings');
  if (encEl) {
    for (const e of childElements(encEl)) {
      if (encodings.length >= MAX_ENCODINGS) break;
      const col = attr(e, 'column');
      encodings.push({
        channel: clip(e.nodeName.replace(/^_\.fcp\.[^.]+\.(?:true|false)\.\.\./, '')),
        field: col && col.trim() !== '' ? makeRef(col.trim(), ctx) : null,
      });
    }
  }
  return {
    id: attr(pane, 'id'),
    mark: (markEl && attr(markEl, 'class')) || 'Automatic',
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

function manualOrder(el: Element): string[] {
  const out: string[] = [];
  for (const b of descendants(el, 'bucket')) {
    if (out.length >= MAX_MEMBERS) break;
    let t = (b.textContent ?? '').trim();
    if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) t = t.slice(1, -1);
    out.push(clip(t));
  }
  return out;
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
    const field = labelOf(attr(el, 'column'), ctx);
    if (!field) continue;
    add({
      field,
      kind,
      direction: direction(attr(el, 'direction')),
      by: kind === 'computed' ? labelOf(attr(el, 'using'), ctx) : null,
      manualOrder: kind === 'manual' ? manualOrder(el) : [],
    });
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

// ── Filters ──────────────────────────────────────────────────────────────────

// Our reading of real files, not a documented rule: a filter excludes its
// members when its top groupfilter is "except", or when any groupfilter in it
// carries user:ui-enumeration="exclusive".
function filterExcludes(f: Element): boolean {
  const top = firstChild(f, 'groupfilter');
  if (top && attr(top, 'function') === 'except') return true;
  return descendants(f, 'groupfilter').some((g) => attr(g, 'user:ui-enumeration') === 'exclusive');
}

function ownFilterMembers(f: Element): string[] {
  const out: string[] = [];
  for (const g of descendants(f, 'groupfilter')) {
    const m = attr(g, 'member');
    if (m == null || out.length >= MAX_MEMBERS) continue;
    const clean = m.replace(/^"|"$/g, '');
    if (!out.includes(clean)) out.push(clean);
  }
  return out;
}

function readFilters(
  ws: Element,
  sheetName: string,
  all: WorkbookFilter[],
  worksheetNames: Set<string>,
  ctx: RefContext,
): WorksheetFilterSpec[] {
  const own = descendants(ws, 'filter').map((el) => ({
    el,
    field: makeRef((attr(el, 'column') || '').trim(), ctx).field,
    kind: attr(el, 'class') || 'unknown',
  }));
  const out: WorksheetFilterSpec[] = [];
  for (const wf of all) {
    if (!wf.worksheets.includes(sheetName)) continue;
    const mine = own.find((o) => o.kind === wf.kind && (o.field === wf.field || o.field.toLowerCase() === wf.field.toLowerCase()));
    // The workbook-level filter merges every sheet that shows this field, so
    // the members and range are read again from this sheet's own element.
    const ownMembers = mine ? ownFilterMembers(mine.el) : [];
    const minEl = mine ? descendants(mine.el, 'min')[0] : undefined;
    const maxEl = mine ? descendants(mine.el, 'max')[0] : undefined;
    out.push({
      field: clip(wf.field),
      kind: wf.kind,
      isContext: mine ? attr(mine.el, 'context') === 'true' : wf.is_context,
      members: (mine ? ownMembers : wf.members).slice(0, MAX_MEMBERS).map((m) => clip(m)),
      exclude: mine ? filterExcludes(mine.el) : false,
      min: mine ? (minEl?.textContent ?? '').trim() || null : wf.range?.min ?? null,
      max: mine ? (maxEl?.textContent ?? '').trim() || null : wf.range?.max ?? null,
      sharedWith: wf.worksheets.filter((w) => w !== sheetName && worksheetNames.has(w)),
    });
  }
  return out;
}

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
      let m = member.trim();
      if (m.length >= 2 && m.startsWith('"') && m.endsWith('"')) m = m.slice(1, -1);
      const label = m.startsWith('[') ? clip(fieldLabel(makeRef(m, ctx))) : clip(m);
      if (!out.includes(label)) out.push(label);
    }
    return out;
  }
  return [];
}

// ── Title, caption, window, data sources, dashboards ─────────────────────────

function formattedText(ws: Element, tag: 'title' | 'caption'): string | null {
  const opts = firstChild(ws, 'layout-options');
  const el = opts ? firstChild(opts, tag) : null;
  const ft = el ? firstChild(el, 'formatted-text') : null;
  if (!ft) return null;
  const text = childElements(ft, 'run')
    .map((r) => r.textContent ?? '')
    .join('')
    // Real files separate runs with "Æ" and a line break; read that pair as a newline.
    .replace(/\u00C6\r?\n/g, '\n')
    .trim();
  return text === '' ? null : clip(text, MAX_TEXT);
}

function readFit(root: Element, sheetName: string): string | null {
  for (const windows of childElements(root, 'windows')) {
    for (const w of childElements(windows, 'window')) {
      if (attr(w, 'class') !== 'worksheet' || attr(w, 'name') !== sheetName) continue;
      const vp = firstChild(w, 'viewpoint');
      const zoom = vp ? firstChild(vp, 'zoom') : null;
      return zoom ? attr(zoom, 'type') : null;
    }
  }
  return null;
}

function readDatasources(view: Element | null, index: FieldIndex): string[] {
  const out: string[] = [];
  const list = view ? firstChild(view, 'datasources') : null;
  if (!list) return out;
  for (const d of childElements(list, 'datasource')) {
    const name = attr(d, 'name') || '';
    const label = attr(d, 'caption') || index.datasources.get(name)?.label || name;
    if (label && !out.includes(label)) out.push(clip(label));
  }
  return out;
}

function readDashboards(root: Element, sheetName: string): string[] {
  const out: string[] = [];
  for (const group of childElements(root, 'dashboards')) {
    for (const d of childElements(group, 'dashboard')) {
      const name = attr(d, 'name');
      if (!name || out.includes(name)) continue;
      // Filter and legend zones also carry the sheet name, but they have a type.
      const placed = descendants(d, 'zone').some(
        (z) => attr(z, 'name') === sheetName && attr(z, 'type-v2') == null && attr(z, 'type') == null,
      );
      if (placed) out.push(clip(name));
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

const EXPLICIT_MARKS: Record<string, [string, string]> = {
  bar: ['bar chart', 'bar'],
  line: ['line chart', 'line'],
  area: ['area chart', 'area'],
  pie: ['pie chart', 'pie'],
  ganttbar: ['Gantt chart', 'Gantt bar'],
  square: ['highlight table or heat map', 'square'],
  heatmap: ['density map', 'heatmap'],
  multipolygon: ['filled map or polygon', 'multipolygon'],
  polygon: ['filled map or polygon', 'polygon'],
};

export function guessChart(spec: Pick<WorksheetSpec, 'mark' | 'rows' | 'cols' | 'panes'>): ChartGuess {
  const { rows, cols } = spec;
  const all = [...rows.fields, ...cols.fields];
  const geo = all.filter(isGeographic);
  if (geo.length > 0) {
    const names = geo.map((f) => f.field).filter((n, i, a) => a.indexOf(n) === i).join(' and ');
    return { type: 'map', reason: `The shelves hold the generated ${names} fields, which Tableau uses to draw a map.`, confidence: 'medium' };
  }

  const mark = spec.mark;
  const key = mark.toLowerCase();
  const rowMeasure = rows.fields.some(isMeasureAxis);
  const colMeasure = cols.fields.some(isMeasureAxis);
  const stored = (what: string): string => `The mark type is ${mark}, which the file stores explicitly, so this is ${what}.`;

  if (key !== 'automatic') {
    const known = EXPLICIT_MARKS[key];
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
    return { type: key, reason: `The mark type is ${mark}, which the file stores explicitly.`, confidence: 'high' };
  }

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

// ── Putting a worksheet together ─────────────────────────────────────────────

function usesMeasureNamesOrValues(fields: FieldRef[]): boolean {
  return fields.some((f) => f.source === 'measure-names' || f.source === 'measure-values');
}

function readWorksheet(
  ws: Element,
  root: Element,
  index: FieldIndex,
  filters: WorkbookFilter[],
  worksheetNames: Set<string>,
): WorksheetSpec {
  const name = clip(attr(ws, 'name') || '');
  const ctx: RefContext = { index, instances: buildInstanceIndex(ws), stubs: buildStubs(ws) };
  const table = firstChild(ws, 'table');
  const view = table ? firstChild(table, 'view') : null;

  const rows = readShelf(table, 'rows', ctx);
  const cols = readShelf(table, 'cols', ctx);
  const panes = readPanes(table, ctx);
  const mark = panes[0].mark;
  const notes: string[] = [];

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
    notes.push(
      `Uses a table calculation on ${label}. Its result depends on how the view is laid out (addressing and partitioning), which this spec does not reproduce.`,
    );
  }

  for (const f of everyField) {
    if (!f.raw.includes('[__tableau_internal_object_id__]')) continue;
    const note = `${fieldLabel(f)} is the row count Tableau generates for the table ${f.field}.`;
    if (!notes.includes(note)) notes.push(note);
  }

  let measureValues: string[] = [];
  if (usesMeasureNamesOrValues(everyField)) {
    notes.push('Uses Measure Names or Measure Values: several measures share one axis or one column.');
    measureValues = readMeasureValues(ws, ctx, notes);
  }

  return {
    name,
    title: formattedText(ws, 'title'),
    caption: formattedText(ws, 'caption'),
    datasources: readDatasources(view, index),
    rows,
    cols,
    panes,
    mark,
    chartGuess: guessChart({ mark, rows, cols, panes }),
    filters: readFilters(ws, name, filters, worksheetNames, ctx),
    sorts: readSorts(view, ctx).slice(0, MAX_SORTS),
    measureValues,
    // The file's marker for a true dual axis is not verified, so this stays unknown.
    dualAxis: null,
    fit: readFit(root, name),
    dashboards: readDashboards(root, name),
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
  return sheets.map((ws) => readWorksheet(ws, root, index, filters, names));
}

export function extractWorksheetSpecsFromTwbx(buffer: ArrayBuffer, filename = 'workbook.twbx'): WorksheetSpec[] {
  return extractWorksheetSpecsFromXml(readTwbXml(buffer), filename);
}
