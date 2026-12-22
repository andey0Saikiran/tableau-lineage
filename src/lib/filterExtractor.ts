// Filter extraction from Tableau workbooks: which fields are filtered, how
// (categorical / quantitative / relative-date), where (worksheets or the data
// source itself), whether the filter is a context filter, the selected values
// when the workbook stores them, and the facts a <groupfilter> tree holds
// (Top N, condition, range).
//
// Filters repeat across worksheets in the XML (one <filter> per sheet that
// shows it), so results are deduplicated by data source, field, derivation and
// kind, with the worksheet list aggregated. A filter set to "All Using This
// Data Source" is stored once under <shared-views>; it is put on every worksheet
// whose <slices> names its column.

import { TableauExtractionError, readTwbXml, parseXmlDocument } from './extractor';
import {
  attr,
  buildFieldIndex,
  buildInstanceIndex,
  childElements,
  descendants,
  firstChild,
  localName,
  parseFieldRef,
  pseudoFieldLabel,
  resolveField,
  stripBrackets,
  type ColumnInstance,
  type FieldIndex,
} from './xmlHelpers';
import { cleanDataText } from './textSafety';
import type { FilterDetail, FilterRelativeDate, FilterTopN } from './layoutTypes';

export type FilterKind = 'categorical' | 'quantitative' | 'relative-date' | string;

export interface WorkbookFilter extends FilterDetail {
  /** Human-readable field name (caption when the workbook defines one). */
  field: string;
  datasource: string;
  kind: FilterKind;
  is_context: boolean;
  /**
   * Worksheets the filter is in effect on; ['(data source filter)'] when defined on the datasource.
   * For a filter set to "All Using This Data Source" these are the worksheets whose slices name its column.
   */
  worksheets: string[];
  /** Selected members for categorical filters, when stored (capped). */
  members: string[];
  /** e.g. 'in-range' for quantitative filters, plus min/max when stored. */
  range: { included_values: string | null; min: string | null; max: string | null } | null;
  /** True when the filter excludes its members instead of keeping them (read from the first element found). */
  exclude?: boolean;
}

export interface FilterExtractResult {
  filters: WorkbookFilter[];
  /** Distinct field names used by any filter: what variables drive the filtering. */
  fields_used: string[];
  count: number;
  fileLabel: string;
}

// Capture up to 500 selected members so the UI can offer a full "show all"
// view; the interface truncates the DISPLAY (first 5 when a filter has >10),
// not the data.
const MAX_MEMBERS = 500;

// Ceilings: the workbook is untrusted input.
const MAX_FILTER_ELEMENTS = 20000;
const MAX_WORKSHEETS_PER_FILTER = 2000;
const MAX_SLICE_ENTRIES = 200000;
const MAX_TEXT = 500;
const MAX_FORMULA = 4000;
const MAX_EXPRESSION = 2000;
const MAX_SUMMARY_MEMBERS = 5;
/** Longest name read between brackets when captions are put into an expression. */
const MAX_REF_LEN = 200;

/** Marker used in `worksheets` for a filter defined on the data source itself. */
export const DATASOURCE_FILTER_MARKER = '(data source filter)';

function clip(s: string, max = MAX_TEXT): string {
  return s.length > max ? s.slice(0, max) : s;
}

/** Workbook text made safe to return: invisible characters out, then clipped. */
function tidy(s: string, max = MAX_TEXT): string {
  return clip(cleanDataText(s), max);
}

/** `"West"` / `%null%` → `West` / `%null%`. */
function cleanMember(v: string): string {
  return v.replace(/^"|"$/g, '');
}

// Our reading of real files, not a documented rule: a filter excludes its
// members when its top groupfilter is "except", or when any groupfilter in it
// carries user:ui-enumeration="exclusive".
export function filterExcludes(f: Element): boolean {
  const top = firstChild(f, 'groupfilter');
  if (top && attr(top, 'function') === 'except') return true;
  return descendants(f, 'groupfilter').some((g) => attr(g, 'user:ui-enumeration') === 'exclusive');
}

/**
 * The text with every field reference written as `[name]` or `[source].[name]`
 * replaced by the caption a person would recognise. A reference that does not
 * resolve is left as stored. One linear pass, no pattern matching on workbook text.
 */
function nameReferences(text: string, index: FieldIndex): string {
  let out = '';
  let i = 0;
  const readGroup = (from: number): number => {
    // Returns the index just after the closing bracket, or -1 when there is none within the ceiling.
    let j = from + 1;
    while (j < text.length && j - from <= MAX_REF_LEN) {
      if (text[j] === ']') {
        if (text[j + 1] === ']') {
          j += 2;
          continue;
        }
        return j + 1;
      }
      j++;
    }
    return -1;
  };
  while (i < text.length) {
    if (text[i] !== '[') {
      out += text[i];
      i++;
      continue;
    }
    let end = readGroup(i);
    if (end < 0) {
      out += text.slice(i);
      break;
    }
    if (text[end] === '.' && text[end + 1] === '[') {
      const second = readGroup(end + 1);
      if (second > 0) end = second;
    }
    const raw = text.slice(i, end);
    const parsed = parseFieldRef(raw);
    const resolved = resolveField(parsed, index);
    out += resolved.meta || resolved.tableCount ? `[${resolved.field}]` : raw;
    i = end;
  }
  return out;
}

/** Stored text and, when captions change it, the same text with captions. */
function expressionPair(raw: string | null, index: FieldIndex): { text: string | null; named?: string } {
  if (raw == null) return { text: null };
  const text = tidy(raw, MAX_EXPRESSION);
  const named = tidy(nameReferences(text, index), MAX_EXPRESSION);
  return named !== text ? { text, named } : { text };
}

// ── Facts of one filter element ──────────────────────────────────────────────

export interface FilterFacts extends FilterDetail {
  field: string;
  /** Internal data source name named by the column reference, or null. */
  dsInternal: string | null;
  /** Caption of that data source when the workbook has it. */
  dsLabel: string | null;
  kind: FilterKind;
  isContext: boolean;
  members: string[];
  exclude: boolean;
  min: string | null;
  max: string | null;
  /** Facts that make two filters on one field different filters (Top N count, condition, ...). */
  shape: string;
  /** The column attribute as stored. */
  column: string;
}

type InstanceIndex = Map<string, Map<string, ColumnInstance>>;

export interface FilterReader {
  read(el: Element, scope: Element, maxMembers: number): FilterFacts;
}

interface CalcDef {
  caption: string | null;
  formula: string;
}

function ownText(el: Element | undefined): string | null {
  const t = (el?.textContent ?? '').trim();
  return t ? t : null;
}

function readTopN(end: Element, index: FieldIndex): FilterTopN {
  const order = descendants(end, 'groupfilter').find((g) => attr(g, 'function') === 'order') ?? null;
  const rawCount = attr(end, 'count');
  let count: string | null = null;
  let countParameter: string | null = null;
  if (rawCount != null) {
    if (rawCount.trim().startsWith('[')) {
      const parsed = parseFieldRef(rawCount.trim());
      countParameter = tidy(resolveField(parsed, index).field);
    } else {
      count = tidy(rawCount);
    }
  }
  const by = expressionPair(order ? attr(order, 'expression') : null, index);
  const topN: FilterTopN = {
    end: attr(end, 'end') != null ? tidy(attr(end, 'end') as string, 40) : null,
    count,
    countParameter,
    units: attr(end, 'units') != null ? tidy(attr(end, 'units') as string, 40) : null,
    by: by.text,
    direction: order && attr(order, 'direction') != null ? tidy(attr(order, 'direction') as string, 20) : null,
  };
  if (by.named !== undefined) topN.byNamed = by.named;
  return topN;
}

function readRelativeDate(f: Element): FilterRelativeDate {
  const get = (name: string): string | null => {
    const v = attr(f, name);
    return v == null ? null : tidy(v, 60);
  };
  return {
    // Newer files write period-type-v2; the older name is kept as a fallback.
    period: get('period-type-v2') ?? get('period-type'),
    firstPeriod: get('first-period'),
    lastPeriod: get('last-period'),
    includeFuture: get('include-future'),
    includeNull: get('include-null'),
    anchor: get('anchor'),
  };
}

/** Facts that make two filters on one field different filters (Top N count, condition, range, relative date). */
export function filterShape(d: FilterDetail): string {
  return JSON.stringify([d.topN, d.condition, d.rangeFrom, d.rangeTo, d.relativeDate]);
}

/** Builds the reader for one workbook. Lookups are cached; every loop is bounded by the file's own element counts. */
function createFilterReader(root: Element): FilterReader {
  const index = buildFieldIndex(root);
  const scopeInstances = new Map<Element, InstanceIndex>();
  let rootInstances: InstanceIndex | null = null;
  let topCalcs: Map<string, Map<string, CalcDef>> | null = null;

  const instancesOf = (scope: Element): InstanceIndex => {
    let m = scopeInstances.get(scope);
    if (!m) {
      m = buildInstanceIndex(scope);
      scopeInstances.set(scope, m);
    }
    return m;
  };
  const findInstance = (token: string, ds: string | null, scope: Element): ColumnInstance | null => {
    const lookIn = (all: InstanceIndex): ColumnInstance | null => {
      if (ds) return all.get(ds)?.get(token) ?? null;
      for (const m of all.values()) {
        const hit = m.get(token);
        if (hit) return hit;
      }
      return null;
    };
    const local = lookIn(instancesOf(scope));
    if (local) return local;
    if (!rootInstances) rootInstances = buildInstanceIndex(root);
    return lookIn(rootInstances);
  };

  const calcsIn = (cols: Element[], into: Map<string, CalcDef>): void => {
    for (const col of cols) {
      const name = attr(col, 'name');
      const calc = firstChild(col, 'calculation');
      const formula = calc ? attr(calc, 'formula') : null;
      if (name && formula && !into.has(stripBrackets(name))) into.set(stripBrackets(name), { caption: attr(col, 'caption'), formula });
    }
  };
  // Calculations declared in a scope's dependency blocks, by data source then column; built once per scope.
  const scopeCalcs = new Map<Element, Map<string, Map<string, CalcDef>>>();
  const calcsOf = (scope: Element): Map<string, Map<string, CalcDef>> => {
    let m = scopeCalcs.get(scope);
    if (!m) {
      m = new Map();
      for (const block of descendants(scope, 'datasource-dependencies')) {
        const ds = attr(block, 'datasource') || '';
        let defs = m.get(ds);
        if (!defs) {
          defs = new Map();
          m.set(ds, defs);
        }
        calcsIn(childElements(block, 'column'), defs);
      }
      scopeCalcs.set(scope, m);
    }
    return m;
  };
  const findCalc = (column: string, ds: string | null, scope: Element): CalcDef | null => {
    const local = calcsOf(scope);
    if (ds) {
      const hit = local.get(ds)?.get(column);
      if (hit) return hit;
    } else {
      for (const defs of local.values()) {
        const hit = defs.get(column);
        if (hit) return hit;
      }
    }
    if (!topCalcs) {
      topCalcs = new Map();
      for (const d of descendants(root, 'datasource')) {
        const name = attr(d, 'name');
        if (!name || topCalcs.has(name)) continue;
        const defs = new Map<string, CalcDef>();
        calcsIn(childElements(d, 'column'), defs);
        topCalcs.set(name, defs);
      }
    }
    if (ds) return topCalcs.get(ds)?.get(column) ?? null;
    for (const defs of topCalcs.values()) {
      const hit = defs.get(column);
      if (hit) return hit;
    }
    return null;
  };

  /** `[source].[sum:Sales:qk]` becomes `Sales (Sum)`; anything that does not resolve stays as stored. */
  const measureMemberName = (member: string): string => {
    const p = parseFieldRef(member);
    if (!p.datasource) return member;
    const inst = findInstance(p.token, p.datasource, root);
    const r = resolveField({ ...p, column: inst ? inst.column : p.column }, index);
    if (!r.meta) return member;
    return inst && inst.derivation ? `${r.field} (${inst.derivation})` : r.field;
  };

  return {
    read(f, scope, maxMembers) {
      const column = (attr(f, 'column') || '').trim();
      const parsed = parseFieldRef(column);
      const inst = findInstance(parsed.token, parsed.datasource, scope);
      // The column instance is the authority for the base field and the derivation;
      // the token itself is only parsed when the file has no instance for it.
      const baseColumn = inst ? inst.column : parsed.column;
      const resolved = resolveField({ ...parsed, column: baseColumn }, index);
      const kind = (attr(f, 'class') || 'unknown') as FilterKind;
      const derivation = inst && inst.derivation != null ? tidy(inst.derivation, 60) : null;

      const members: string[] = [];
      const memberSet = new Set<string>();
      const groupfilters = descendants(f, 'groupfilter');
      // On Measure Names the members are field references; they are shown by caption.
      const namesMeasures = pseudoFieldLabel(baseColumn) === 'Measure Names';
      for (const g of groupfilters) {
        const member = attr(g, 'member');
        if (member && members.length < maxMembers) {
          const clean = namesMeasures ? measureMemberName(cleanMember(member)) : cleanMember(member);
          if (!memberSet.has(clean)) {
            memberSet.add(clean);
            members.push(clean);
          }
        }
      }

      const minText = ownText(descendants(f, 'min')[0]);
      const maxText = ownText(descendants(f, 'max')[0]);
      const included = attr(f, 'included-values');

      const facts: FilterFacts = {
        field: resolved.field,
        dsInternal: parsed.datasource,
        dsLabel: resolved.datasourceLabel,
        kind,
        isContext: attr(f, 'context') === 'true',
        members,
        exclude: filterExcludes(f),
        min: minText,
        max: maxText,
        shape: '',
        column,
        derivation,
        includedValues: included != null ? tidy(included, 60) : null,
      };

      const end = groupfilters.find((g) => attr(g, 'function') === 'end');
      if (end) facts.topN = readTopN(end, index);
      const cond = groupfilters.find((g) => attr(g, 'function') === 'filter');
      if (cond && attr(cond, 'expression') != null) {
        const pair = expressionPair(attr(cond, 'expression'), index);
        if (pair.text != null) facts.condition = pair.text;
        if (pair.named !== undefined) facts.conditionNamed = pair.named;
      }
      const range = groupfilters.find((g) => attr(g, 'function') === 'range');
      if (range) {
        const from = attr(range, 'from');
        const to = attr(range, 'to');
        facts.rangeFrom = from != null ? tidy(from) : null;
        facts.rangeTo = to != null ? tidy(to) : null;
      }
      if (kind === 'relative-date') facts.relativeDate = readRelativeDate(f);

      const def = findCalc(baseColumn, parsed.datasource, scope);
      if (def) {
        facts.calculation = {
          name: tidy(def.caption || baseColumn),
          internalName: tidy(baseColumn),
          formula: tidy(def.formula, MAX_FORMULA),
        };
      }
      facts.summary = summarizeFilter(facts);
      facts.shape = filterShape(facts);
      return facts;
    },
  };
}

const readers = new WeakMap<Element, FilterReader>();

/** One reader per workbook root, so the sheet filters of a workbook share one index. */
export function filterReaderFor(root: Element): FilterReader {
  let r = readers.get(root);
  if (!r) {
    r = createFilterReader(root);
    readers.set(root, r);
  }
  return r;
}

// ── One sentence per filter ──────────────────────────────────────────────────

export interface SummaryInput extends FilterDetail {
  kind: string;
  members: string[];
  exclude: boolean;
  min: string | null;
  max: string | null;
}

/**
 * One short sentence built only from what the file stores about the filter.
 * The wording of stored values is kept (top, DESC, in-range); nothing is
 * translated into Tableau menu labels.
 */
export function summarizeFilter(d: SummaryInput): string | undefined {
  if (d.topN) {
    const t = d.topN;
    const which = t.end ? t.end : 'top or bottom (not stored)';
    const n = t.count ?? 'N';
    const by = t.byNamed ?? t.by;
    let s = `keeps the ${which} ${n}`;
    if (by) s += ` by ${by}`;
    if (t.direction) s += `, order ${t.direction}`;
    if (t.countParameter) s += `, where N is the value of the parameter "${t.countParameter}"`;
    return clip(s);
  }
  if (d.condition != null) return clip(`keeps members where ${d.conditionNamed ?? d.condition}`);
  if (d.relativeDate) {
    const r = d.relativeDate;
    const parts: string[] = [];
    if (r.period) parts.push(`period ${r.period}`);
    if (r.firstPeriod != null) parts.push(`first period ${r.firstPeriod}`);
    if (r.lastPeriod != null) parts.push(`last period ${r.lastPeriod}`);
    if (r.anchor != null) parts.push(`anchor ${r.anchor}`);
    if (r.includeFuture != null) parts.push(`include future ${r.includeFuture}`);
    if (r.includeNull != null) parts.push(`include null ${r.includeNull}`);
    return clip(`relative date filter${parts.length ? ': ' + parts.join(', ') : ''}`);
  }
  if (d.rangeFrom != null || d.rangeTo != null) {
    return clip(`keeps members in the range ${d.rangeFrom ?? '(no start stored)'} to ${d.rangeTo ?? '(no end stored)'}`);
  }
  if (d.kind === 'quantitative') {
    const limits: string[] = [];
    if (d.min != null) limits.push(`min ${tidy(d.min, 100)}`);
    if (d.max != null) limits.push(`max ${tidy(d.max, 100)}`);
    const included = d.includedValues ? `included values ${d.includedValues}` : '';
    // With neither limit stored, "range: included values in-range" would read as if a range were known.
    if (limits.length === 0) return clip(`quantitative filter with no limits stored${included ? ` (${included})` : ''}`);
    return clip(`quantitative range: ${limits.concat(included ? [included] : []).join(', ')}`);
  }
  if (d.kind === 'categorical') {
    if (d.members.length === 0) return 'no member selection stored';
    const shown = d.members.slice(0, MAX_SUMMARY_MEMBERS).map((m) => tidy(m, 100));
    const more = d.members.length - shown.length;
    const verb = d.exclude ? 'excludes' : 'keeps';
    const noun = d.members.length === 1 ? 'member' : 'members';
    return clip(`${verb} ${d.members.length} ${noun}: ${shown.join(', ')}${more > 0 ? `, and ${more} more` : ''}`);
  }
  return undefined;
}

// ── Where a filter lives ─────────────────────────────────────────────────────

type Location =
  | { type: 'sheet'; name: string; scope: Element }
  | { type: 'datasource'; name: string; scope: Element }
  | { type: 'shared'; name: string; scope: Element };

/** Nearest enclosing worksheet, dashboard, data source or shared view; null when none (skip). */
function filterLocation(el: Element): Location | null {
  for (let p = el.parentNode as Element | null; p; p = p.parentNode as Element | null) {
    if (p.nodeType !== 1) continue;
    const tag = localName(p).toLowerCase();
    if (tag === 'worksheet') return { type: 'sheet', name: p.getAttribute('name') || 'Unnamed worksheet', scope: p };
    if (tag === 'dashboard') return { type: 'sheet', name: p.getAttribute('name') || 'Dashboard', scope: p };
    if (tag === 'datasource') return { type: 'datasource', name: DATASOURCE_FILTER_MARKER, scope: p };
    if (tag === 'shared-view') return { type: 'shared', name: p.getAttribute('name') || '', scope: p };
  }
  return null;
}

/** Column text of each <slices> entry to the worksheets that list it, in document order. */
function sheetsBySlice(root: Element): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let entries = 0;
  for (const ws of descendants(root, 'worksheet')) {
    const name = attr(ws, 'name') || 'Unnamed worksheet';
    for (const slices of descendants(ws, 'slices')) {
      for (const col of childElements(slices, 'column')) {
        if (entries++ >= MAX_SLICE_ENTRIES) return out;
        const key = (col.textContent ?? '').trim();
        if (!key) continue;
        const list = out.get(key);
        if (!list) out.set(key, [name]);
        else if (list[list.length - 1] !== name && !list.includes(name)) list.push(name);
      }
    }
  }
  return out;
}

function parseRoot(xmlString: string): Element {
  const doc = parseXmlDocument(xmlString);
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new TableauExtractionError('Could not parse the workbook XML (.twb).');
  }
  const root = doc.documentElement;
  if (!root) throw new TableauExtractionError('Empty or invalid workbook XML.');
  return root;
}

export function extractFiltersFromXml(
  xmlString: string,
  fileLabel = 'Tableau Workbook',
): FilterExtractResult {
  return extractFiltersFromRoot(parseRoot(xmlString), fileLabel);
}

interface Pending {
  entry: WorkbookFilter;
  sheets: Set<string>;
}

function extractFiltersFromRoot(root: Element, fileLabel: string): FilterExtractResult {
  const reader = filterReaderFor(root);
  const merged = new Map<string, Pending>();
  let slices: Map<string, string[]> | null = null;

  const filters = root.getElementsByTagName('filter');
  const limit = Math.min(filters.length, MAX_FILTER_ELEMENTS);
  for (let i = 0; i < limit; i++) {
    const f = filters[i];
    if (!(attr(f, 'column') || '')) continue;
    const loc = filterLocation(f);
    if (loc === null) continue;

    const facts = reader.read(f, loc.scope, MAX_MEMBERS);
    let where: string[];
    if (loc.type === 'shared') {
      // Stored once for every sheet on the data source; a sheet is in scope when its slices name this column.
      if (!slices) slices = sheetsBySlice(root);
      where = slices.get(facts.column) ?? [];
      // A shared filter no sheet lists is not in effect anywhere, so it is not reported.
      if (where.length === 0) continue;
    } else {
      where = [loc.name];
    }

    const datasource = facts.dsLabel ?? (facts.dsInternal || fileLabel);
    const key = [
      datasource,
      facts.field.toLowerCase(),
      facts.derivation ?? '',
      facts.kind,
      loc.type === 'shared' ? 'datasource' : 'worksheet',
      facts.shape,
      // A shared filter is one filter: two with different saved values stay two. Per-sheet filters merge their members.
      loc.type === 'shared' ? JSON.stringify([facts.members, facts.exclude, facts.min, facts.max, facts.includedValues]) : '',
    ].join('\u0000');
    let pending = merged.get(key);
    if (!pending) {
      const entry: WorkbookFilter = {
        field: facts.field,
        datasource,
        kind: facts.kind,
        is_context: false,
        worksheets: [],
        members: [],
        range: null,
        exclude: facts.exclude,
        derivation: facts.derivation,
        scope: loc.type === 'shared' ? 'datasource' : 'worksheet',
      };
      if (loc.type === 'shared') entry.scopeDatasource = datasource;
      if (facts.calculation) entry.calculation = facts.calculation;
      if (facts.topN) entry.topN = facts.topN;
      if (facts.condition !== undefined) entry.condition = facts.condition;
      if (facts.conditionNamed !== undefined) entry.conditionNamed = facts.conditionNamed;
      if (facts.rangeFrom !== undefined) entry.rangeFrom = facts.rangeFrom;
      if (facts.rangeTo !== undefined) entry.rangeTo = facts.rangeTo;
      if (facts.relativeDate) entry.relativeDate = facts.relativeDate;
      pending = { entry, sheets: new Set() };
      merged.set(key, pending);
    }
    const entry = pending.entry;
    if (facts.isContext) entry.is_context = true;
    for (const w of where) {
      if (entry.worksheets.length >= MAX_WORKSHEETS_PER_FILTER) break;
      if (!pending.sheets.has(w)) {
        pending.sheets.add(w);
        entry.worksheets.push(w);
      }
    }

    // Categorical: the explicitly selected members from the nested groupfilters.
    const have = new Set(entry.members);
    for (const m of facts.members) {
      if (entry.members.length >= MAX_MEMBERS) break;
      if (!have.has(m)) {
        have.add(m);
        entry.members.push(m);
      }
    }

    // Quantitative: range info when stored.
    if (facts.includedValues || facts.min !== null || facts.max !== null) {
      entry.range = {
        included_values: facts.includedValues || entry.range?.included_values || null,
        min: facts.min || entry.range?.min || null,
        max: facts.max || entry.range?.max || null,
      };
      entry.includedValues = entry.range.included_values;
    }
  }

  const filtersOut = [...merged.values()]
    .map((p) => p.entry)
    .sort(
      (a, b) =>
        a.datasource.localeCompare(b.datasource) ||
        a.field.localeCompare(b.field) ||
        (a.derivation ?? '').localeCompare(b.derivation ?? ''),
    );
  for (const f of filtersOut) {
    const summary = summarizeFilter({ ...f, min: f.range?.min ?? null, max: f.range?.max ?? null, exclude: f.exclude === true });
    if (summary !== undefined) f.summary = summary;
  }
  const fieldsUsed = [...new Set(filtersOut.map((x) => x.field))].sort();
  return { filters: filtersOut, fields_used: fieldsUsed, count: filtersOut.length, fileLabel };
}

// ── Worksheet usage ────────────────────────────────────────────────────────────

export interface WorksheetUsage {
  name: string;
  /** Caption-resolved fields the worksheet uses (from datasource-dependencies). */
  fields: string[];
  /** Filters this worksheet applies. */
  filters: { field: string; kind: string; is_context: boolean }[];
}

export function extractWorksheetsFromXml(
  xmlString: string,
  fileLabel = 'Tableau Workbook',
): WorksheetUsage[] {
  const root = parseRoot(xmlString);
  const index = buildFieldIndex(root);
  const filterResult = extractFiltersFromRoot(root, fileLabel);
  const bySheet = new Map<string, { field: string; kind: string; is_context: boolean }[]>();
  for (const f of filterResult.filters) {
    for (const w of f.worksheets) {
      const list = bySheet.get(w);
      const item = { field: f.field, kind: f.kind, is_context: f.is_context };
      if (list) list.push(item);
      else bySheet.set(w, [item]);
    }
  }

  const out: WorksheetUsage[] = [];
  const worksheets = root.getElementsByTagName('worksheet');
  for (let i = 0; i < worksheets.length; i++) {
    const ws = worksheets[i];
    const name = ws.getAttribute('name') || `Worksheet ${i + 1}`;
    const fields = new Set<string>();

    const depBlocks = ws.getElementsByTagName('datasource-dependencies');
    for (let d = 0; d < depBlocks.length; d++) {
      const block = depBlocks[d];
      const ds = block.getAttribute('datasource') || null;
      const resolve = (internal: string | null) => {
        if (!internal) return;
        const parsed = parseFieldRef(internal);
        fields.add(resolveField({ ...parsed, datasource: ds }, index).field);
      };
      const cols = block.getElementsByTagName('column');
      for (let c = 0; c < cols.length; c++) {
        const caption = cols[c].getAttribute('caption');
        if (caption) fields.add(caption);
        else resolve(cols[c].getAttribute('name'));
      }
      const instances = block.getElementsByTagName('column-instance');
      for (let c = 0; c < instances.length; c++) resolve(instances[c].getAttribute('column'));
    }

    out.push({ name, fields: [...fields].sort(), filters: bySheet.get(name) ?? [] });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function extractWorksheetsFromTwbx(
  buffer: ArrayBuffer,
  filename = 'workbook.twbx',
): WorksheetUsage[] {
  return extractWorksheetsFromXml(
    readTwbXml(buffer),
    filename.replace(/\.twbx$/i, ''),
  );
}

export function extractFiltersFromTwbx(
  buffer: ArrayBuffer,
  filename = 'workbook.twbx',
): FilterExtractResult {
  return extractFiltersFromXml(readTwbXml(buffer), filename.replace(/\.twbx$/i, ''));
}
