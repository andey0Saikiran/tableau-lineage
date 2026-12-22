// The filters of one worksheet, as its chart spec reports them. The
// workbook-wide list (which fields are filtered, on which sheets) comes from
// filterExtractor; this module reads each sheet's own filter element again for
// the members, the range and the context flag, which differ from sheet to sheet.
//
// Everything here comes from the workbook XML, and the workbook is untrusted,
// so every list and string has a ceiling.

import { filterExcludes, filterReaderFor, filterShape, summarizeFilter, type FilterFacts, type WorkbookFilter } from './filterExtractor';
import { attr, descendants } from './xmlHelpers';
import type { WorksheetFilterSpec } from './layoutTypes';

export { filterExcludes };

/** Most members listed for one filter. */
export const MAX_FILTER_MEMBERS = 50;
const MAX_NAME = 500;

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
  for (const wf of all) {
    if (!wf.worksheets.includes(sheetName)) continue;
    const shared = wf.scope === 'datasource';
    const wfDerivation = wf.derivation ?? null;
    const wfShape = filterShape(wf);
    const mine = shared
      ? undefined
      : own.find(
          (o) =>
            o.kind === wf.kind &&
            (o.field === wf.field || o.field.toLowerCase() === wf.field.toLowerCase()) &&
            (o.facts === null || ((o.facts.derivation ?? null) === wfDerivation && o.facts.shape === wfShape)),
        );
    const sharedWith = wf.worksheets.filter((w) => w !== sheetName && worksheetNames.has(w));
    const detail = mine?.facts ?? null;
    const spec: WorksheetFilterSpec = detail
      ? {
          field: clip(wf.field),
          kind: wf.kind,
          // The workbook-level filter merges every sheet that shows this field,
          // so the members and range are read again from this sheet's own element.
          isContext: detail.isContext,
          members: detail.members.slice(0, MAX_FILTER_MEMBERS).map((m) => clip(m)),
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
    const included = detail ? detail.includedValues : wf.range?.included_values ?? null;
    if (included != null) spec.includedValues = included;
    const summary = summarizeFilter(spec);
    if (summary !== undefined) spec.summary = summary;
    out.push(spec);
  }
  return out;
}
