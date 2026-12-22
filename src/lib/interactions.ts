// Dashboard actions (filter, highlight, URL, go to sheet, parameter, set) and
// the scope of each dashboard filter control, read from the workbook XML.
// Everything comes from the file as written. A field the file does not state is
// null or an empty list, never a guess.

import { extractFiltersFromXml } from './filterExtractor';
import type { FilterScope, WorkbookAction, WorkbookInteractions, WorkbookLayout } from './layoutTypes';
import {
  attr,
  buildFieldIndex,
  childElements,
  descendants,
  firstChild,
  localName,
  parseFieldRef,
  parseRoot,
  resolveField,
  splitBracketGroups,
  type FieldIndex,
} from './xmlHelpers';

const MAX_PARAMS = 30;
const MAX_ACTIONS = 500;
const MAX_TEXT = 1000;

const ACTION_TAGS = new Set(['action', 'nav-action', 'edit-group-action', 'edit-parameter-action']);

const TARGET_SHEETS_NOTE = "Target sheets are the sheets on the action's target dashboard minus the ones the action excludes.";

function clip(s: string): string {
  return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) : s;
}

function triggerOf(action: Element): string | null {
  const act = firstChild(action, 'activation');
  const type = act ? attr(act, 'type') : null;
  if (!type) return null;
  if (type === 'on-select') return 'select';
  if (type === 'on-hover') return 'hover';
  if (type === 'explicit') return 'menu';
  return type;
}

/** Every <param name value> under the action, as written. */
function readParams(action: Element): Record<string, string> {
  const out: Record<string, string> = {};
  let count = 0;
  for (const p of descendants(action, 'param')) {
    const name = attr(p, 'name');
    if (!name || name === '__proto__') continue;
    if (Object.prototype.hasOwnProperty.call(out, name)) continue;
    if (count >= MAX_PARAMS) break;
    out[name] = clip(attr(p, 'value') ?? '');
    count++;
  }
  return out;
}

function splitCommas(value: string): string[] {
  return value.split(',').map((s) => s.trim()).filter((s) => s !== '');
}

/**
 * Split a comma-separated list of sheet names. A sheet name can itself hold a
 * comma, so the longest run of pieces that forms a known sheet name wins. When
 * the layout knows the dashboard, pieces that match no sheet are dropped.
 */
function splitSheetList(value: string, known: string[] | null): string[] {
  const whole = value.trim();
  if (whole === '') return [];
  if (known && known.includes(whole)) return [whole];
  const parts = value.split(',');
  const out: string[] = [];
  let i = 0;
  while (i < parts.length) {
    let matched = false;
    if (known) {
      for (let j = parts.length; j > i; j--) {
        const candidate = parts.slice(i, j).join(',').trim();
        if (known.includes(candidate)) {
          if (!out.includes(candidate)) out.push(candidate);
          i = j;
          matched = true;
          break;
        }
      }
    }
    if (!matched) {
      const single = parts[i].trim();
      if (!known && single !== '' && !out.includes(single)) out.push(single);
      i++;
    }
  }
  return out;
}

/** Index of the first "=" that sits outside square brackets, or -1. */
function topLevelEquals(s: string): number {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '[') depth++;
    else if (c === ']') {
      if (s[i + 1] === ']') i++;
      else if (depth > 0) depth--;
    } else if (c === '=' && depth === 0) return i;
  }
  return -1;
}

/** Percent-decoding that never throws: a stray "%" in a sheet or field name is left as written. */
function decodePercent(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The sheet a "tsl:Target%20Sheet?..." link filters: the part between "tsl:" and "?". */
function tslTarget(expression: string): string | null {
  const q = expression.indexOf('?');
  const name = decodePercent(expression.slice(4, q >= 0 ? q : expression.length)).trim();
  return name ? clip(name) : null;
}

/** Captions of the fields a "tsl:" link expression filters on. */
function tslFields(expression: string, index: FieldIndex): string[] {
  const q = expression.indexOf('?');
  const body = q >= 0 ? expression.slice(q + 1) : expression;
  const out: string[] = [];
  for (const piece of body.split('&')) {
    const eq = topLevelEquals(piece);
    // Real files percent-encode the left side: "%5Bds%5D.%5BRegion%5D~s0".
    const left = decodePercent(eq >= 0 ? piece.slice(0, eq) : piece);
    if (splitBracketGroups(left).length === 0) continue;
    const caption = resolveField(parseFieldRef(left.trim()), index).field;
    if (caption && !out.includes(caption)) out.push(caption);
  }
  return out;
}

function captionOf(ref: string | undefined, index: FieldIndex): string | null {
  if (!ref) return null;
  if (splitBracketGroups(ref).length === 0) return clip(ref);
  return clip(resolveField(parseFieldRef(ref), index).field);
}

function lastBracketGroup(ref: string): string {
  const groups = splitBracketGroups(ref);
  return groups.length ? groups[groups.length - 1] : ref.trim();
}

function blankAction(name: string, caption: string): WorkbookAction {
  return {
    name,
    caption,
    kind: 'unknown',
    command: null,
    trigger: null,
    sourceScope: null,
    sourceDashboard: null,
    sourceWorksheets: [],
    excludedSourceWorksheets: [],
    targetDashboard: null,
    targetWorksheets: [],
    excludedTargetWorksheets: [],
    fields: [],
    url: null,
    parameter: null,
    set: null,
    onClear: null,
    params: {},
  };
}

/** Set the target fields for a filter or highlight action from its "target" and "exclude" params. */
function applyTarget(a: WorkbookAction, layout: WorkbookLayout | undefined, target: string | null | undefined): void {
  if (!target) return;
  const dash = layout?.dashboards.find((d) => d.name === target) ?? null;
  if (!dash) {
    a.targetWorksheets = [target];
    return;
  }
  a.targetDashboard = dash.name;
  const excluded = splitSheetList(a.params['exclude'] ?? '', dash.worksheets);
  a.excludedTargetWorksheets = excluded;
  a.targetWorksheets = dash.worksheets.filter((w) => !excluded.includes(w));
}

function readAction(el: Element, tag: string, index: FieldIndex, layout: WorkbookLayout | undefined): WorkbookAction {
  const name = clip(attr(el, 'name') ?? '');
  const a = blankAction(name, clip(attr(el, 'caption') || name));
  a.trigger = triggerOf(el);
  a.params = readParams(el);

  const source = firstChild(el, 'source');
  if (source) {
    a.sourceScope = attr(source, 'type');
    a.sourceDashboard = attr(source, 'dashboard');
    const ws = attr(source, 'worksheet');
    a.sourceWorksheets = ws ? [ws] : [];
    for (const ex of childElements(source, 'exclude-sheet')) {
      const n = attr(ex, 'name');
      if (n && !a.excludedSourceWorksheets.includes(n)) a.excludedSourceWorksheets.push(n);
    }
  }

  const p = a.params;
  if (tag === 'action') {
    const link = firstChild(el, 'link');
    const command = firstChild(el, 'command');
    const cmd = command ? attr(command, 'command') : null;
    const expression = link ? attr(link, 'expression') ?? '' : '';
    a.command = cmd;
    if (cmd === 'tsc:tsl-filter' || cmd === 'tsc:brush') {
      // The command decides. Older files also carry a tsl: link beside it, and
      // that link is then the only place the fields are listed.
      a.kind = cmd === 'tsc:tsl-filter' ? 'filter' : 'highlight';
      applyTarget(a, layout, p['target']);
      if (p['field-captions']) a.fields = splitCommas(p['field-captions']);
      else if (expression.startsWith('tsl:')) a.fields = tslFields(expression, index);
      a.onClear = p['on-empty'] ?? null;
    } else if (link) {
      if (expression.startsWith('tsl:')) {
        a.kind = 'filter';
        a.fields = tslFields(expression, index);
        applyTarget(a, layout, p['target'] ?? tslTarget(expression));
      } else {
        a.kind = 'url';
        a.url = clip(expression);
      }
    } else if (command) {
      a.kind = 'unknown';
    }
  } else if (tag === 'nav-action') {
    a.kind = 'go-to-sheet';
    const dest = p['sheet'];
    if (dest) {
      if (layout?.dashboards.some((d) => d.name === dest)) a.targetDashboard = dest;
      else a.targetWorksheets = [dest];
    }
  } else if (tag === 'edit-parameter-action') {
    a.kind = 'parameter';
    a.parameter = captionOf(p['target-parameter'], index);
    const src = captionOf(p['source-field'], index);
    a.fields = src ? [src] : [];
    const clear = firstChild(el, 'clear-option');
    a.onClear = clear ? attr(clear, 'type') : null;
  } else if (tag === 'edit-group-action') {
    a.kind = 'set';
    const group = p['target-group'];
    a.set = group ? clip(lastBracketGroup(group)) : null;
    a.onClear = p['selection-clear-set-option'] ?? null;
  }
  return a;
}

interface ReadActions {
  actions: WorkbookAction[];
  disabled: number;
}

function readActions(root: Element, layout: WorkbookLayout | undefined): ReadActions {
  const out: ReadActions = { actions: [], disabled: 0 };
  const index = buildFieldIndex(root);
  for (const block of childElements(root, 'actions')) {
    for (const el of childElements(block)) {
      // An action element can sit behind a feature-flag prefix like any other.
      const tag = localName(el);
      if (!ACTION_TAGS.has(tag)) continue;
      if (attr(el, 'enabled') === 'false') {
        out.disabled++;
        continue;
      }
      if (out.actions.length >= MAX_ACTIONS) continue;
      out.actions.push(readAction(el, tag, index, layout));
    }
  }
  return out;
}

/** Every enabled workbook action, in file order. */
export function extractActionsFromXml(xmlString: string, layout?: WorkbookLayout): WorkbookAction[] {
  return readActions(parseRoot(xmlString), layout).actions;
}

function filterScopes(xmlString: string, layout: WorkbookLayout): FilterScope[] {
  const sheetsByField = new Map<string, Set<string>>();
  for (const f of extractFiltersFromXml(xmlString).filters) {
    let set = sheetsByField.get(f.field);
    if (!set) {
      set = new Set();
      sheetsByField.set(f.field, set);
    }
    for (const w of f.worksheets) set.add(w);
  }
  const out: FilterScope[] = [];
  for (const dash of layout.dashboards) {
    for (const o of dash.objects) {
      if (o.kind !== 'filter') continue;
      const field = o.field ?? o.label;
      const carrying = sheetsByField.get(field);
      out.push({
        dashboard: dash.name,
        slot: o.slot,
        field,
        ownerSheet: o.sheet,
        appliesTo: dash.worksheets.filter((w) => carrying?.has(w) === true),
        notAppliedTo: dash.worksheets.filter((w) => carrying?.has(w) !== true),
      });
    }
  }
  return out;
}

export function extractInteractionsFromXml(xmlString: string, layout: WorkbookLayout): WorkbookInteractions {
  const root = parseRoot(xmlString);
  const { actions, disabled } = readActions(root, layout);
  const notes: string[] = [];
  if (disabled === 1) notes.push('1 action is switched off in the workbook and was left out.');
  else if (disabled > 1) notes.push(`${disabled} actions are switched off in the workbook and were left out.`);
  if (actions.some((a) => a.kind === 'filter' || a.kind === 'highlight')) notes.push(TARGET_SHEETS_NOTE);
  return { actions, filterScopes: filterScopes(xmlString, layout), notes };
}
