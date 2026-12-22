// The filters of one worksheet, as its chart spec reports them. The
// workbook-wide list (which fields are filtered, on which sheets) comes from
// filterExtractor; this module reads each sheet's own filter element again for
// the members, the range and the context flag, which differ from sheet to sheet.
//
// Everything here comes from the workbook XML, and the workbook is untrusted,
// so every list and string has a ceiling.

import type { WorkbookFilter } from './filterExtractor';
import { attr, descendants, firstChild } from './xmlHelpers';
import type { WorksheetFilterSpec } from './layoutTypes';

/** Most members listed for one filter. */
export const MAX_FILTER_MEMBERS = 50;
const MAX_NAME = 500;

function clip(s: string, max = MAX_NAME): string {
  return s.length > max ? s.slice(0, max) : s;
}

// Our reading of real files, not a documented rule: a filter excludes its
// members when its top groupfilter is "except", or when any groupfilter in it
// carries user:ui-enumeration="exclusive".
export function filterExcludes(f: Element): boolean {
  const top = firstChild(f, 'groupfilter');
  if (top && attr(top, 'function') === 'except') return true;
  return descendants(f, 'groupfilter').some((g) => attr(g, 'user:ui-enumeration') === 'exclusive');
}

function ownFilterMembers(f: Element): string[] {
  const out: string[] = [];
  for (const g of descendants(f, 'groupfilter')) {
    const m = attr(g, 'member');
    if (m == null || out.length >= MAX_FILTER_MEMBERS) continue;
    const clean = m.replace(/^"|"$/g, '');
    if (!out.includes(clean)) out.push(clean);
  }
  return out;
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
  const own = descendants(ws, 'filter').map((el) => ({
    el,
    field: fieldOf((attr(el, 'column') || '').trim()),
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
      members: (mine ? ownMembers : wf.members).slice(0, MAX_FILTER_MEMBERS).map((m) => clip(m)),
      exclude: mine ? filterExcludes(mine.el) : false,
      min: mine ? (minEl?.textContent ?? '').trim() || null : wf.range?.min ?? null,
      max: mine ? (maxEl?.textContent ?? '').trim() || null : wf.range?.max ?? null,
      sharedWith: wf.worksheets.filter((w) => w !== sheetName && worksheetNames.has(w)),
    });
  }
  return out;
}
