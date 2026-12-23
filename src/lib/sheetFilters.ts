// The filters of one worksheet, as its chart spec reports them. The
// workbook-wide list (which fields are filtered, on which sheets) comes from
// filterExtractor; this module reads each sheet's own filter element again for
// the members, the range and the context flag, which differ from sheet to sheet.
//
// Everything here comes from the workbook XML, and the workbook is untrusted,
// so every list and string has a ceiling.

import {
  MAX_FILTER_MEMBERS,
  expressionReferences,
  filterExcludes,
  filterReaderFor,
  filterShape,
  sameStoredSelection,
  summarizeFilter,
  unescapeMemberRef,
  type FilterFacts,
  type WorkbookFilter,
} from './filterExtractor';
import { attr, descendants } from './xmlHelpers';
import type { FieldRef, WorksheetFilterSpec } from './layoutTypes';

export { filterExcludes, MAX_FILTER_MEMBERS };

const MAX_NAME = 500;
/** Most fields listed as read by one filter. */
const MAX_USES_FIELDS = 100;
/** Most other worksheets listed for one filter; the true count is in sharedWithCount when it is higher. */
const MAX_SHARED_WITH = 200;

// How many worksheets of the document each workbook filter is on, counted once per filter.
const sharedCounts = new WeakMap<Set<string>, Map<WorkbookFilter, number>>();
function sheetsOfFilter(wf: WorkbookFilter, worksheetNames: Set<string>): number {
  let per = sharedCounts.get(worksheetNames);
  if (!per) {
    per = new Map();
    sharedCounts.set(worksheetNames, per);
  }
  let n = per.get(wf);
  if (n === undefined) {
    n = 0;
    for (const w of wf.worksheets) if (worksheetNames.has(w)) n++;
    per.set(wf, n);
  }
  return n;
}

/** The workbook filters of each worksheet, in the order of the workbook list. Built once, so a sheet does not scan the whole list. */
export function filtersBySheet(all: WorkbookFilter[]): Map<string, WorkbookFilter[]> {
  const out = new Map<string, WorkbookFilter[]>();
  for (const wf of all) {
    for (const w of wf.worksheets) {
      const list = out.get(w);
      if (!list) out.set(w, [wf]);
      else if (list[list.length - 1] !== wf) list.push(wf);
    }
  }
  return out;
}

export interface SheetFilterOptions {
  /** Resolves a reference as the worksheet spec resolves a shelf field. Without it, `usesFields` is not filled. */
  refOf?: (raw: string) => FieldRef;
  /** The result of `filtersBySheet(all)`, when the caller reads many sheets. */
  bySheet?: Map<string, WorkbookFilter[]>;
}

function clip(s: string, max = MAX_NAME): string {
  return s.length > max ? s.slice(0, max) : s;
}

/**
 * The filters one worksheet carries.
 *
 * @param ws the <worksheet> element
 * @param all the workbook-wide filter list from filterExtractor
 * @param worksheetNames every worksheet name in the workbook
 * @param fieldOf turns a raw column reference into the field name used by `all`
 */
export function readSheetFilters(
  ws: Element,
  sheetName: string,
  all: WorkbookFilter[],
  worksheetNames: Set<string>,
  fieldOf: (rawColumn: string) => string,
  options: SheetFilterOptions = {},
): WorksheetFilterSpec[] {
  const root = ws.ownerDocument?.documentElement ?? null;
  const reader = root ? filterReaderFor(root) : null;
  // This sheet's own <filter> elements. A filter set to "All Using This Data
  // Source" is not among them: it is stored once on the shared view and comes
  // from the workbook-wide list.
  const own = descendants(ws, 'filter').map((el) => {
    const column = (attr(el, 'column') || '').trim();
    const facts: FilterFacts | null = reader && column ? reader.read(el, ws, MAX_FILTER_MEMBERS) : null;
    return {
      el,
      field: fieldOf(column),
      kind: attr(el, 'class') || 'unknown',
      facts,
    };
  });
  const out: WorksheetFilterSpec[] = [];
  const candidates = options.bySheet ? options.bySheet.get(sheetName) ?? [] : all.filter((wf) => wf.worksheets.includes(sheetName));
  for (const wf of candidates) {
    const shared = wf.scope === 'datasource';
    const wfDerivation = wf.derivation ?? null;
    const wfShape = filterShape(wf);
    const onField = (o: (typeof own)[number]): boolean =>
      o.kind === wf.kind &&
      (o.field === wf.field || o.field.toLowerCase() === wf.field.toLowerCase()) &&
      (o.facts === null || ((o.facts.derivation ?? null) === wfDerivation && o.facts.shape === wfShape));
    // A sheet can store two filters on one field (a filter and hidden data). The entry of the workbook list
    // names the one it was built from by its stored selection; the first on the field is the fallback.
    const mine = shared ? undefined : own.find((o) => onField(o) && o.facts !== null && sameStoredSelection(wf, o.facts)) ?? own.find(onField);
    // Walk the list only as far as the ceiling, so a filter on every sheet does not make the reading quadratic.
    const sharedWith: string[] = [];
    for (const w of wf.worksheets) {
      if (sharedWith.length >= MAX_SHARED_WITH) break;
      if (w !== sheetName && worksheetNames.has(w)) sharedWith.push(w);
    }
    const sharedTotal = sheetsOfFilter(wf, worksheetNames) - (worksheetNames.has(sheetName) ? 1 : 0);
    const detail = mine?.facts ?? null;
    const spec: WorksheetFilterSpec = detail
      ? {
          field: clip(wf.field),
          kind: wf.kind,
          // The workbook-level entry groups the sheets that store this filter the same way.
          // The members and range still come from this sheet's own element, which holds them in full.
          isContext: detail.isContext,
          members: detail.members.map((m) => clip(m)),
          exclude: detail.exclude,
          min: detail.min,
          max: detail.max,
          sharedWith,
        }
      : {
          field: clip(wf.field),
          kind: wf.kind,
          isContext: wf.is_context,
          members: wf.members.slice(0, MAX_FILTER_MEMBERS).map((m) => clip(m)),
          exclude: wf.exclude === true,
          min: wf.range?.min ?? null,
          max: wf.range?.max ?? null,
          sharedWith,
        };
    const src = detail ?? wf;
    if (sharedTotal > sharedWith.length) spec.sharedWithCount = sharedTotal;
    if (src.memberCount !== undefined) spec.memberCount = src.memberCount;
    if (src.membersCut !== undefined) spec.membersCut = src.membersCut;
    if (src.selection !== undefined) spec.selection = src.selection;
    if (src.allWhenEmpty !== undefined) spec.allWhenEmpty = src.allWhenEmpty;
    if (src.selectionDetail !== undefined) spec.selectionDetail = src.selectionDetail;
    spec.derivation = (detail ? detail.derivation : wf.derivation) ?? null;
    spec.scope = shared ? 'datasource' : 'worksheet';
    if (shared && wf.scopeDatasource !== undefined) spec.scopeDatasource = wf.scopeDatasource;
    if (src.calculation) spec.calculation = src.calculation;
    if (src.topN) spec.topN = src.topN;
    if (src.condition !== undefined) spec.condition = src.condition;
    if (src.conditionNamed !== undefined) spec.conditionNamed = src.conditionNamed;
    if (src.rangeFrom !== undefined) spec.rangeFrom = src.rangeFrom;
    if (src.rangeTo !== undefined) spec.rangeTo = src.rangeTo;
    if (src.relativeDate) spec.relativeDate = src.relativeDate;
    if (src.hide) spec.hide = true;
    const included = detail ? detail.includedValues : wf.range?.included_values ?? null;
    if (included != null) spec.includedValues = included;
    if (options.refOf) {
      const uses = usedFields(src, detail ? detail.memberRefs : [], wf.datasource, options.refOf);
      if (uses.length > 0) spec.usesFields = uses;
    }
    const summary = summarizeFilter(spec);
    if (summary !== undefined) spec.summary = summary;
    out.push(spec);
  }
  return out;
}

/**
 * The fields a filter reads besides the filtered one: those named in its Top N "by" expression or condition,
 * and the members of a Measure Names filter. An expression that names no data source reads the filter's own.
 */
function usedFields(
  d: { topN?: { by: string | null }; condition?: string },
  memberRefs: string[],
  datasource: string,
  refOf: (raw: string) => FieldRef,
): FieldRef[] {
  const out: FieldRef[] = [];
  const seen = new Set<string>();
  const add = (raw: string, inExpression: boolean): void => {
    if (out.length >= MAX_USES_FIELDS || seen.has(raw)) return;
    seen.add(raw);
    const ref = refOf(raw);
    const bare = inExpression && ref.datasource === null && (ref.source === 'field' || ref.source === 'calculation');
    out.push(bare && datasource ? { ...ref, datasource: clip(datasource) } : ref);
  };
  if (d.topN?.by) for (const raw of expressionReferences(d.topN.by)) add(raw, true);
  if (d.condition) for (const raw of expressionReferences(d.condition)) add(raw, true);
  for (const raw of memberRefs) {
    // A member of Measure Names is a field reference ("[source].[sum:Sales:qk]"); a plain name is not.
    if (raw.startsWith('[') && raw.includes('].[')) add(unescapeMemberRef(raw), false);
  }
  return out;
}
