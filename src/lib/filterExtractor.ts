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
  hasAncestor,
  isWorkbookWorksheet,
  localName,
  parseFieldRef,
  pseudoFieldLabel,
  resolveField,
  stripBrackets,
  unquoteStored,
  workbookWorksheets,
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
   * Worksheets that store this filter the same way: the same members, bounds, keep or exclude, and context
   * flag. A sheet that filters the same field with another selection is in another entry.
   * ['(data source filter)'] when defined on the datasource. For a filter set to "All Using This Data
   * Source" these are the worksheets whose slices name its column.
   */
  worksheets: string[];
  /** Selected members for categorical filters, when stored (capped). Every listed worksheet stores these. */
  members: string[];
  /** e.g. 'in-range' for quantitative filters, plus min/max when stored. Every listed worksheet stores these. */
  range: { included_values: string | null; min: string | null; max: string | null } | null;
  /** True when the filter excludes its members instead of keeping them. */
  exclude?: boolean;
  /**
   * Set for a filter the file stores on a data source and not on a sheet: the internal name of that data
   * source, and whether the filter stands inside the data source's extract. An extract filter limits the
   * rows the extract holds. `worksheets` is then ['(data source filter)'], and `datasource` is the caption
   * of that data source.
   */
  storedOn?: { datasource: string; extract: boolean };
}

export interface FilterExtractResult {
  filters: WorkbookFilter[];
  /**
   * Distinct field names used by any filter: what variables drive the filtering.
   * A field that only stores hidden data is not in it.
   */
  fields_used: string[];
  /** Entries that filter rows. An entry that stores hidden data (`hide`) is not a filter and is not counted. */
  count: number;
  /** Entries that store hidden data (Tableau's Hide command). They are in `filters`, marked `hide`. */
  hidden_data_count: number;
  fileLabel: string;
}

// Capture up to 500 selected members so the UI can offer a full "show all"
// view; the interface truncates the DISPLAY (first 5 when a filter has >10),
// not the data. A filter that stores more says so in memberCount and membersCut.
/** Most members listed for one filter, by the workbook list and by every sheet spec. */
export const MAX_FILTER_MEMBERS = 500;
const MAX_MEMBERS = MAX_FILTER_MEMBERS;

// Ceilings: the workbook is untrusted input.
const MAX_FILTER_ELEMENTS = 20000;
const MAX_WORKSHEETS_PER_FILTER = 2000;
const MAX_SLICE_ENTRIES = 200000;
const MAX_TEXT = 500;
const MAX_FORMULA = 4000;
const MAX_EXPRESSION = 2000;
/** How many members the one-line summary of a filter names before it counts the rest. */
export const MAX_SUMMARY_MEMBERS = 5;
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

/**
 * The internal name of a data source as the readers return it (`storedOn.datasource` of a filter, the
 * names a worksheet spec lists). One function, so a name found by one reader is found by the others.
 */
export function internalDatasourceName(name: string): string {
  return tidy(name);
}

/** `"West"` / `"annual \%"` / `%null%` → `West` / `annual %` / `%null%`. */
function cleanMember(v: string): string {
  const plain = unquoteStored(v);
  return plain === v ? v.replace(/^"|"$/g, '') : plain;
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
 * Index just after the closing bracket of the group that starts at `from`, or -1
 * when there is none within MAX_REF_LEN characters. "]]" is an escaped bracket.
 */
function readBracketGroup(text: string, from: number): number {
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
}

/** End of the reference that starts at `i` (a "["): up to `groups` bracket groups joined by dots; -1 when unclosed. */
function readReferenceEnd(text: string, i: number, groups: number): number {
  let end = readBracketGroup(text, i);
  for (let g = 1; end > 0 && g < groups && text[end] === '.' && text[end + 1] === '['; g++) {
    const next = readBracketGroup(text, end + 1);
    if (next < 0) break;
    end = next;
  }
  return end;
}

/**
 * The text with every field reference written as `[name]` or `[source].[name]`
 * replaced by the caption a person would recognise. A reference that does not
 * resolve is left as stored. One linear pass, no pattern matching on workbook text.
 */
function nameReferences(text: string, index: FieldIndex): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '[') {
      out += text[i];
      i++;
      continue;
    }
    const end = readReferenceEnd(text, i, 2);
    if (end < 0) {
      out += text.slice(i);
      break;
    }
    const raw = text.slice(i, end);
    const parsed = parseFieldRef(raw);
    const resolved = resolveField(parsed, index);
    out += resolved.meta || resolved.tableCount ? `[${resolved.field}]` : raw;
    i = end;
  }
  return out;
}

const MAX_EXPRESSION_REFS = 50;

/**
 * The field references written in an expression (`[name]`, `[source].[name]`, or a
 * table's row count with its marker), as stored and without repeats. One linear pass.
 */
export function expressionReferences(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let i = text.indexOf('[');
  while (i >= 0 && out.length < MAX_EXPRESSION_REFS) {
    const end = readReferenceEnd(text, i, 3);
    if (end < 0) break;
    const raw = text.slice(i, end);
    if (!seen.has(raw)) {
      seen.add(raw);
      out.push(raw);
    }
    i = text.indexOf('[', end);
  }
  return out;
}

/**
 * Tableau writes a percent sign inside a stored member as "\%" and a hash as "\#"
 * (the file's own escape; a member "[ds].[sum:Discount \% (copy):qk]" names the
 * instance "sum:Discount % (copy):qk"). Used to look up a field reference.
 */
export function unescapeMemberRef(s: string): string {
  if (s.indexOf('\\') < 0) return s;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && (s[i + 1] === '%' || s[i + 1] === '#')) continue;
    out += s[i];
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
  /** Stored member references of a Measure Names filter (before captions are put in), clipped to the member ceiling. */
  memberRefs: string[];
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

/**
 * One string per filtered field: entries of the workbook list that filter the same field the same way
 * (same data source by caption, date part, kind, Top N, condition or relative date) share it, whatever
 * each sheet selects. A filter set to all sheets of a data source has a string of its own, with its saved
 * values. The audit counts filters with it, so a field that ten sheets filter with ten selections is one
 * filter there. A range of members is a selection too: the file stores a run of selected members
 * by its first and its last member, on its own or beside single members. Two filters set to all sheets
 * of a data source with different saved values stay two. The audit leaves a filter that a data source
 * stores itself out before it asks for this string, so the string says nothing about where a filter is
 * stored.
 */
export function filterFieldKey(f: WorkbookFilter): string {
  return [
    f.datasource,
    f.field.toLowerCase(),
    f.derivation ?? '',
    f.kind,
    JSON.stringify([f.topN, f.condition, f.relativeDate]),
    f.scope === 'datasource'
      ? JSON.stringify([f.members, f.exclude === true, f.range?.min ?? null, f.range?.max ?? null, f.range?.included_values ?? null, f.rangeFrom ?? null, f.rangeTo ?? null])
      : '',
  ].join('\u0000');
}

type SelectionFacts = Pick<FilterDetail, 'selection' | 'allWhenEmpty' | 'selectionDetail'>;

// Group filter functions that can build a selection without naming a member.
const SELECTION_FUNCTIONS = new Set(['level-members', 'empty-level', 'crossjoin', 'except', 'union', 'reorder-dimensionality', 'member']);

/**
 * What a categorical filter selects when it lists no member. A level-members node is the whole level;
 * an empty-level node is the empty set of a level (Null is stored as a member node with %null%, not as this).
 * A filter that stores no group filter at all, or one that is a Top N, condition or range, gets nothing here.
 */
function readSelection(groupfilters: Element[], hasMembers: boolean): SelectionFacts {
  if (hasMembers) return { selection: 'listed' };
  if (groupfilters.length === 0) return {};
  let level = false;
  let empty = false;
  let byAction = false;
  let exclusive = false;
  let manualEmpty: Element | null = null;
  for (const g of groupfilters) {
    const fn = attr(g, 'function') ?? '';
    if (fn === 'level-members') level = true;
    else if (fn === 'empty-level') empty = true;
    else if (!SELECTION_FUNCTIONS.has(fn)) return {};
    if (attr(g, 'user:ui-action-filter') != null) byAction = true;
    if (attr(g, 'user:ui-enumeration') === 'exclusive') exclusive = true;
    if (attr(g, 'user:ui-manual-selection-is-empty') === 'true') manualEmpty = g;
  }
  const action = byAction ? ', set by a dashboard action' : '';
  if (manualEmpty) {
    const allWhenEmpty = attr(manualEmpty, 'user:ui-manual-selection-all-when-empty') === 'true';
    const says = allWhenEmpty ? 'the file says all members are shown when it is empty' : 'the file does not say that all members are shown when it is empty';
    return { selection: 'empty', allWhenEmpty, selectionDetail: `manual selection stored as empty; ${says}${action}` };
  }
  if (level) {
    if (empty && exclusive) return { selection: 'all', selectionDetail: `exclude mode with no member listed, so every member is kept${action}` };
    const stored = empty ? 'the whole level minus an empty set, so nothing is removed' : 'the whole level, not a list';
    return { selection: 'all', selectionDetail: `all members kept (the file stores ${stored})${action}` };
  }
  if (empty) return { selection: 'empty', selectionDetail: `empty selection stored: no member is kept${action}` };
  return {};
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

  /**
   * `[source].[sum:Sales:qk]` becomes `Sales (Sum)`, and a table's row count becomes `Orders (Count)`;
   * anything that does not resolve stays as stored.
   */
  const measureMemberName = (member: string, scope: Element): string => {
    const p = parseFieldRef(unescapeMemberRef(member));
    if (!p.datasource) return member;
    const inst = findInstance(p.token, p.datasource, scope);
    const r = resolveField({ ...p, column: inst ? inst.column : p.column }, index);
    if (!r.meta && !r.tableCount) return member;
    return inst && inst.derivation ? `${r.field} (${inst.derivation})` : r.field;
  };

  return {
    read(f, scope, maxMembers) {
      const column = (attr(f, 'column') || '').trim();
      let parsed = parseFieldRef(column);
      // A filter stored on a data source names its column without the data source: the column is that
      // data source's own, so its caption and its calculation are looked up there first. A file that names
      // another data source in the column is read the same way: the filter cuts the rows of the data
      // source that stores it. A column that data source does not list still gets the name the file gives
      // it elsewhere, as every reference does (`resolveField`).
      if (localName(scope) === 'datasource') {
        const own = attr(scope, 'name');
        if (own) parsed = { ...parsed, datasource: own };
      }
      const inst = findInstance(parsed.token, parsed.datasource, scope);
      // The column instance is the authority for the base field and the derivation;
      // the token itself is only parsed when the file has no instance for it.
      const baseColumn = inst ? inst.column : parsed.column;
      const resolved = resolveField({ ...parsed, column: baseColumn }, index);
      const kind = (attr(f, 'class') || 'unknown') as FilterKind;
      const derivation = inst && inst.derivation != null ? tidy(inst.derivation, 60) : null;

      const members: string[] = [];
      const memberSet = new Set<string>();
      const memberRefs: string[] = [];
      // Distinct members as stored, counted past the list ceiling so the count is the file's own.
      const storedMembers = new Set<string>();
      const groupfilters = descendants(f, 'groupfilter');
      // On Measure Names the members are field references; they are shown by caption.
      const namesMeasures = pseudoFieldLabel(baseColumn) === 'Measure Names';
      for (const g of groupfilters) {
        // An empty-level node names a level in its member attribute; it is the empty set, not a member.
        if (attr(g, 'function') === 'empty-level') continue;
        const member = attr(g, 'member');
        if (!member) continue;
        const stored = cleanMember(member);
        if (storedMembers.has(stored)) continue;
        storedMembers.add(stored);
        if (members.length >= maxMembers) continue;
        const clean = namesMeasures ? measureMemberName(stored, scope) : stored;
        if (!memberSet.has(clean)) {
          memberSet.add(clean);
          members.push(clean);
          if (namesMeasures) memberRefs.push(stored);
        }
      }
      // Distinct labels can be fewer than distinct stored members (two references with one caption).
      const memberCount = members.length < maxMembers ? members.length : storedMembers.size;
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
        memberRefs,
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
      if (memberCount > 0) {
        facts.memberCount = memberCount;
        facts.membersCut = memberCount > members.length;
      }
      if (kind === 'categorical') Object.assign(facts, readSelection(groupfilters, members.length > 0));
      // Tableau's Hide: the schema calls this element a hide data filter and allows no other kind.
      if (attr(f, 'kind') === 'hide') facts.hide = true;

      const def = findCalc(baseColumn, parsed.datasource, scope);
      if (def) {
        facts.calculation = {
          name: tidy(def.caption || baseColumn),
          internalName: tidy(baseColumn),
          formula: tidy(def.formula, MAX_FORMULA),
          ...(parsed.datasource ? { datasourceInternalName: tidy(parsed.datasource) } : {}),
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
  if (!d.hide) return summarizeStored(d);
  // Hidden data: the same stored selection, said as what the view shows.
  const total = d.memberCount ?? d.members.length;
  if (d.kind === 'categorical' && total > 0) {
    const shown = d.members.slice(0, MAX_SUMMARY_MEMBERS).map((m) => tidy(m, 100));
    const more = total - shown.length;
    const noun = total === 1 ? 'member' : 'members';
    const verb = d.exclude ? 'hides' : 'shows only';
    return clip(`${verb} ${total} ${noun} in the view: ${shown.join(', ')}${more > 0 ? `, and ${more} more` : ''} (${HIDE_NOTE})`);
  }
  const plain = summarizeStored(d);
  return clip(plain === undefined ? HIDE_NOTE : `${plain} (${HIDE_NOTE})`);
}

/** What a hide data filter is, in the words every summary of one carries. */
export const HIDE_NOTE = 'hidden data, not a row filter: the rows still feed the table calculations of the view';

function summarizeStored(d: SummaryInput): string | undefined {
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
    // The stored count, not the length of a list that may have been cut.
    const total = d.memberCount ?? d.members.length;
    if (total === 0) return d.selectionDetail ?? 'no member selection stored';
    const shown = d.members.slice(0, MAX_SUMMARY_MEMBERS).map((m) => tidy(m, 100));
    const more = total - shown.length;
    const verb = d.exclude ? 'excludes' : 'keeps';
    const noun = total === 1 ? 'member' : 'members';
    return clip(`${verb} ${total} ${noun}: ${shown.join(', ')}${more > 0 ? `, and ${more} more` : ''}`);
  }
  return undefined;
}

// ── Where a filter lives ─────────────────────────────────────────────────────

type Location =
  | { type: 'sheet'; name: string; scope: Element }
  | { type: 'datasource'; name: string; scope: Element }
  | { type: 'shared'; name: string; scope: Element };

/**
 * Nearest enclosing worksheet, dashboard, data source or shared view; null when none (skip).
 * A story point keeps the changed state of its sheet, filters included, in a <worksheet> element of its
 * own, and an extension can hold a <worksheet> element in its settings. Neither is a worksheet of the
 * workbook, so a filter inside one is the state of that story point or extension and is skipped.
 */
function filterLocation(el: Element): Location | null {
  for (let p = el.parentNode as Element | null; p; p = p.parentNode as Element | null) {
    if (p.nodeType !== 1) continue;
    const tag = localName(p).toLowerCase();
    if (tag === 'worksheet') {
      return isWorkbookWorksheet(p) ? { type: 'sheet', name: p.getAttribute('name') || 'Unnamed worksheet', scope: p } : null;
    }
    if (tag === 'story-point') return null;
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
  for (const ws of workbookWorksheets(root)) {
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

/** Longest stored selection kept as written inside a merge key. A longer one is replaced by its digest. */
const MAX_KEY_SELECTION = 2000;

/** A 64-bit digest of a string with its length in front. It only shortens a merge key; it is not a security measure. */
function digest(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `#${s.length}:${(h2 >>> 0).toString(36)}:${(h1 >>> 0).toString(36)}`;
}

/**
 * What one filter element stores, as one string. Two elements on the same field are one entry of the
 * workbook list only when this matches: the same members (in any order), keep or exclude, bounds,
 * selection when no member is listed, and context flag. The Top N, condition and relative-date facts
 * are in `shape`, which is part of the key as well.
 */
function storedSelectionKey(f: FilterFacts): string {
  const s = JSON.stringify([
    [...f.members].sort(),
    f.exclude,
    f.min,
    f.max,
    f.includedValues ?? null,
    f.selection ?? null,
    f.allWhenEmpty ?? null,
    f.isContext,
    f.memberCount ?? null,
    f.hide === true,
  ]);
  return s.length <= MAX_KEY_SELECTION ? s : digest(s);
}

// The stored selection each entry of a workbook list was built from, so a sheet can find its own element again.
const entrySelection = new WeakMap<WorkbookFilter, string>();

/**
 * Whether a filter element is one of those a workbook entry was built from: the same stored selection.
 * True for an entry that did not come from `extractFiltersFromXml` (nothing to compare with).
 */
export function sameStoredSelection(wf: WorkbookFilter, facts: FilterFacts): boolean {
  const key = entrySelection.get(wf);
  return key === undefined || key === storedSelectionKey(facts);
}

interface Pending {
  entry: WorkbookFilter;
  sheets: Set<string>;
  /** Members that did not fit the entry's list, so the stored count can be kept. */
  dropped: Set<string>;
  /** Members a sheet's own list already left out, beyond what that list holds. */
  cutExtra: number;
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
    // A filter on a data source is that data source's, in its extract or not. Two data sources can carry
    // one caption, so the internal name keeps their filters apart.
    const storedOn = loc.type === 'datasource' ? { datasource: internalDatasourceName(attr(loc.scope, 'name') ?? ''), extract: hasAncestor(f, 'extract', loc.scope) } : null;
    const selectionKey = storedSelectionKey(facts);
    const key = [
      datasource,
      facts.field.toLowerCase(),
      facts.derivation ?? '',
      facts.kind,
      loc.type === 'shared' ? 'datasource' : 'worksheet',
      facts.shape,
      // One entry is one stored filter. A sheet that stores the same field with another selection, range or
      // context flag gets an entry of its own, so no entry reports a value that no sheet stores.
      selectionKey,
      storedOn ? JSON.stringify([storedOn.datasource, storedOn.extract]) : '',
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
      };
      // A filter the data source stores has no worksheet scope: `storedOn` says where it is.
      if (storedOn) entry.storedOn = storedOn;
      else entry.scope = loc.type === 'shared' ? 'datasource' : 'worksheet';
      if (loc.type === 'shared') entry.scopeDatasource = datasource;
      if (facts.calculation) entry.calculation = facts.calculation;
      if (facts.topN) entry.topN = facts.topN;
      if (facts.condition !== undefined) entry.condition = facts.condition;
      if (facts.conditionNamed !== undefined) entry.conditionNamed = facts.conditionNamed;
      if (facts.rangeFrom !== undefined) entry.rangeFrom = facts.rangeFrom;
      if (facts.rangeTo !== undefined) entry.rangeTo = facts.rangeTo;
      if (facts.relativeDate) entry.relativeDate = facts.relativeDate;
      if (facts.hide) entry.hide = true;
      entrySelection.set(entry, selectionKey);
      pending = { entry, sheets: new Set(), dropped: new Set(), cutExtra: 0 };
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
      if (have.has(m)) continue;
      if (entry.members.length >= MAX_MEMBERS) {
        pending.dropped.add(m);
        continue;
      }
      have.add(m);
      entry.members.push(m);
    }
    if (facts.memberCount !== undefined) pending.cutExtra = Math.max(pending.cutExtra, facts.memberCount - facts.members.length);
    // What the filter selects when no member is listed. Every sheet of this entry stores the same answer.
    if (facts.selection !== undefined && facts.selection !== 'listed' && entry.selection === undefined) {
      entry.selection = facts.selection;
      if (facts.selectionDetail !== undefined) entry.selectionDetail = facts.selectionDetail;
      if (facts.allWhenEmpty !== undefined) entry.allWhenEmpty = facts.allWhenEmpty;
    }

    // Quantitative: range info when stored. Every sheet of this entry stores the same bounds.
    if (facts.includedValues || facts.min !== null || facts.max !== null) {
      entry.range = {
        included_values: facts.includedValues || null,
        min: facts.min || null,
        max: facts.max || null,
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
  for (const p of merged.values()) {
    const e = p.entry;
    const total = e.members.length + p.dropped.size + p.cutExtra;
    if (total > 0) {
      e.memberCount = total;
      e.membersCut = total > e.members.length;
    }
    if (e.members.length > 0) {
      e.selection = 'listed';
      delete e.selectionDetail;
      delete e.allWhenEmpty;
    }
  }
  for (const f of filtersOut) {
    const summary = summarizeFilter({ ...f, min: f.range?.min ?? null, max: f.range?.max ?? null, exclude: f.exclude === true });
    if (summary !== undefined) f.summary = summary;
  }
  // Hidden data is listed with the filters because the file stores it the same way, but it is not one:
  // the hidden rows still feed the view's calculations. So it is counted on its own.
  const rowFilters = filtersOut.filter((x) => !x.hide);
  const fieldsUsed = [...new Set(rowFilters.map((x) => x.field))].sort();
  return { filters: filtersOut, fields_used: fieldsUsed, count: rowFilters.length, hidden_data_count: filtersOut.length - rowFilters.length, fileLabel };
}

// ── Worksheet usage ────────────────────────────────────────────────────────────

export interface WorksheetUsage {
  name: string;
  /** Caption-resolved fields the worksheet uses (from datasource-dependencies). */
  fields: string[];
  /** Filters this worksheet stores. `hide` is set on hidden data, which is not a row filter. */
  filters: { field: string; kind: string; is_context: boolean; hide?: true }[];
}

export function extractWorksheetsFromXml(
  xmlString: string,
  fileLabel = 'Tableau Workbook',
): WorksheetUsage[] {
  const root = parseRoot(xmlString);
  const index = buildFieldIndex(root);
  const filterResult = extractFiltersFromRoot(root, fileLabel);
  const bySheet = new Map<string, WorksheetUsage['filters']>();
  for (const f of filterResult.filters) {
    for (const w of f.worksheets) {
      const list = bySheet.get(w);
      const item: WorksheetUsage['filters'][number] = { field: f.field, kind: f.kind, is_context: f.is_context };
      if (f.hide) item.hide = true;
      if (list) list.push(item);
      else bySheet.set(w, [item]);
    }
  }

  const out: WorksheetUsage[] = [];
  // Only the worksheets of the workbook: a story point's copy of a sheet is not another worksheet.
  const worksheets = workbookWorksheets(root);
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
