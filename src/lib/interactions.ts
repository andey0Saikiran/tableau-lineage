// Dashboard actions (filter, highlight, URL, go to sheet, parameter, set) and
// the scope of each dashboard filter control, read from the workbook XML.
// Everything comes from the file as written. A field the file does not state is
// null or an empty list, never a guess.

import { extractFiltersFromXml } from './filterExtractor';
import { resolveInserts } from './layoutExtractor';
import type { FilterScope, WorkbookAction, WorkbookInteractions, WorkbookLayout } from './layoutTypes';
import {
  attr,
  attrBool,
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
// An exclude list names sheets, so it can be long on a big dashboard. It has its own, larger ceiling.
const MAX_LIST_TEXT = 50000;
const MAX_LIST_PARTS = 5000;
const MAX_LIST_CHECKS = 400000;
const MAX_FIELDS = 200;

const ACTION_TAGS = new Set(['action', 'nav-action', 'edit-group-action', 'edit-parameter-action']);

const TARGET_SHEETS_NOTE = "Target sheets are the sheets on the action's target dashboard minus the ones the action excludes.";

function clip(s: string): string {
  return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) : s;
}

/** An attribute value that is a short keyword (a type or mode name): cut at 80 characters. */
function word(el: Element | null, name: string): string | null {
  const v = el ? attr(el, name) : null;
  return v != null && v.length > 80 ? v.slice(0, 80) : v;
}

function triggerOf(action: Element): string | null {
  const act = firstChild(action, 'activation');
  const type = word(act, 'type');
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
    const raw = attr(p, 'name');
    const name = raw != null && raw.length > 80 ? raw.slice(0, 80) : raw;
    if (!name || name === '__proto__') continue;
    if (Object.prototype.hasOwnProperty.call(out, name)) continue;
    if (count >= MAX_PARAMS) break;
    out[name] = clip(attr(p, 'value') ?? '');
    count++;
  }
  return out;
}

function splitCommas(value: string): string[] {
  const out: string[] = [];
  for (const piece of value.split(',', MAX_FIELDS)) {
    const t = piece.trim();
    if (t !== '') out.push(t);
  }
  return out;
}

/** One param's value with a larger ceiling than `params` keeps, for lists of sheet names. */
function longParam(action: Element, name: string): string {
  for (const p of descendants(action, 'param')) {
    if (attr(p, 'name') === name) {
      const v = attr(p, 'value') ?? '';
      return v.length > MAX_LIST_TEXT ? v.slice(0, MAX_LIST_TEXT) : v;
    }
  }
  return '';
}

// First comma-free piece of each known sheet name -> the known names that start with it, longest first.
const nameIndexCache = new WeakMap<string[], Map<string, string[]>>();

function nameIndex(known: string[]): Map<string, string[]> {
  let idx = nameIndexCache.get(known);
  if (idx) return idx;
  idx = new Map();
  for (const name of known) {
    if (name === '' || name !== name.trim()) continue;
    const comma = name.indexOf(',');
    const key = (comma < 0 ? name : name.slice(0, comma)).trimEnd();
    const list = idx.get(key);
    if (list) list.push(name);
    else idx.set(key, [name]);
  }
  for (const list of idx.values()) list.sort((a, b) => b.length - a.length);
  nameIndexCache.set(known, idx);
  return idx;
}

function skipSpace(s: string, i: number): number {
  while (i < s.length && s.charCodeAt(i) <= 32) i++;
  return i;
}

/**
 * Split a comma-separated list of sheet names. A sheet name can itself hold a
 * comma, so the longest known name that fits at each position wins. When the
 * layout knows the dashboard, pieces that match no sheet are dropped. The scan
 * moves left to right once and compares only against names that start with the
 * same first piece, so the work is linear in the text; a budget stops a hostile
 * list of look-alike names.
 */
function splitSheetList(value: string, known: string[] | null): string[] {
  const whole = value.trim();
  if (whole === '') return [];
  if (known && known.includes(whole)) return [whole];
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (name: string): void => {
    if (!seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  };
  const idx = known ? nameIndex(known) : null;
  let budget = MAX_LIST_CHECKS;
  let pos = 0;
  let steps = 0;
  while (pos < value.length && steps < MAX_LIST_PARTS) {
    pos = skipSpace(value, pos);
    if (pos >= value.length) break;
    if (value[pos] === ',') {
      pos++;
      continue;
    }
    steps++;
    const comma = value.indexOf(',', pos);
    const end = comma < 0 ? value.length : comma;
    let next = comma < 0 ? value.length : comma + 1;
    if (idx) {
      const candidates = idx.get(value.slice(pos, end).trimEnd());
      if (candidates) {
        for (const name of candidates) {
          if (budget-- <= 0) break;
          if (!value.startsWith(name, pos)) continue;
          const after = skipSpace(value, pos + name.length);
          if (after < value.length && value[after] !== ',') continue;
          add(name);
          next = after < value.length ? after + 1 : value.length;
          break;
        }
      }
    } else {
      const single = value.slice(pos, end).trim();
      if (single !== '') add(single);
    }
    pos = next;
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
  for (const piece of body.split('&', MAX_FIELDS)) {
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
function applyTarget(
  a: WorkbookAction,
  layout: WorkbookLayout | undefined,
  target: string | null | undefined,
  exclude: string,
): void {
  if (!target) return;
  const dash = layout?.dashboards.find((d) => d.name === target) ?? null;
  if (!dash) {
    a.targetWorksheets = [target];
    return;
  }
  a.targetDashboard = dash.name;
  const excluded = splitSheetList(exclude, dash.worksheets);
  a.excludedTargetWorksheets = excluded;
  const skip = new Set(excluded);
  a.targetWorksheets = dash.worksheets.filter((w) => !skip.has(w));
}

/** URL actions: what the link opens in, the web page zone it names and the caption in the link menu. */
function readUrlTarget(a: WorkbookAction, link: Element, layout: WorkbookLayout | undefined): void {
  const text = (tag: string): string | null => {
    const t = firstChild(link, tag);
    const v = t ? (t.textContent ?? '').trim() : '';
    return v === '' ? null : clip(v);
  };
  a.urlActionType = text('url-action-type');
  a.urlTargetZone = text('url-action-target');
  const caption = attr(link, 'caption');
  a.linkCaption = caption ? clip(caption) : null;
  if (a.urlTargetZone == null) return;
  // Zone ids belong to one dashboard, so the target is looked up on the source dashboard only.
  const dash = a.sourceDashboard != null ? layout?.dashboards.find((d) => d.name === a.sourceDashboard) ?? null : null;
  if (!dash) {
    a.urlTargetNote = a.sourceDashboard == null
      ? 'The action names no source dashboard, so the web page zone cannot be looked up.'
      : 'The source dashboard is not in the layout, so the web page zone cannot be looked up.';
    return;
  }
  const hit = dash.objects.find((o) => o.id === a.urlTargetZone);
  if (hit) {
    a.urlTargetSlot = hit.slot;
    if (hit.kind !== 'web') a.urlTargetNote = `Zone ${a.urlTargetZone} is a ${hit.kind} object, not a web page object.`;
  } else {
    a.urlTargetNote = `Zone ${a.urlTargetZone} is not in the file's layout for ${a.sourceDashboard}.`;
  }
}

function readAction(el: Element, tag: string, index: FieldIndex, layout: WorkbookLayout | undefined): WorkbookAction {
  const name = clip(attr(el, 'name') ?? '');
  const a = blankAction(name, clip(attr(el, 'caption') || name));
  a.trigger = triggerOf(el);
  a.params = readParams(el);

  const source = firstChild(el, 'source');
  if (source) {
    a.sourceScope = word(source, 'type');
    a.sourceDashboard = attr(source, 'dashboard');
    const ws = attr(source, 'worksheet');
    a.sourceWorksheets = ws ? [ws] : [];
    const seenExcluded = new Set<string>();
    for (const ex of childElements(source, 'exclude-sheet')) {
      if (seenExcluded.size >= MAX_LIST_PARTS) break;
      const n = attr(ex, 'name');
      if (n && !seenExcluded.has(n)) {
        seenExcluded.add(n);
        a.excludedSourceWorksheets.push(n);
      }
    }
  }

  const p = a.params;
  const exclude = longParam(el, 'exclude');
  const act = firstChild(el, 'activation');
  const autoClear = act ? attrBool(act, 'auto-clear') : null;
  if (tag === 'action') {
    const link = firstChild(el, 'link');
    const command = firstChild(el, 'command');
    const cmd = word(command, 'command');
    const expression = link ? attr(link, 'expression') ?? '' : '';
    a.command = cmd;
    if (cmd === 'tsc:tsl-filter' || cmd === 'tsc:brush') {
      // The command decides. Older files also carry a tsl: link beside it, and
      // that link is then the only place the fields are listed.
      a.kind = cmd === 'tsc:tsl-filter' ? 'filter' : 'highlight';
      applyTarget(a, layout, p['target'], exclude);
      if (p['field-captions']) a.fields = splitCommas(p['field-captions']);
      else if (expression.startsWith('tsl:')) a.fields = tslFields(expression, index);
      a.onClear = p['on-empty'] ?? null;
      a.autoClear = autoClear;
    } else if (link) {
      if (expression.startsWith('tsl:')) {
        a.kind = 'filter';
        a.fields = tslFields(expression, index);
        applyTarget(a, layout, p['target'] ?? tslTarget(expression), exclude);
        a.autoClear = autoClear;
      } else {
        a.kind = 'url';
        const full = resolveInserts(expression, index, true);
        a.url = clip(full.text);
        if (full.inserts.length > 0) a.urlInserts = full.inserts;
        readUrlTarget(a, link, layout);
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
    a.sourceField = src;
    a.fields = src ? [src] : [];
    const agg = firstChild(el, 'agg-type');
    a.aggregation = word(agg, 'type');
    const clear = firstChild(el, 'clear-option');
    a.onClear = word(clear, 'type');
    const clearValue = clear ? attr(clear, 'value') : null;
    a.onClearValue = clearValue != null ? clip(clearValue) : null;
  } else if (tag === 'edit-group-action') {
    a.kind = 'set';
    const group = p['target-group'];
    a.set = group ? clip(lastBracketGroup(group)) : null;
    a.onClear = p['selection-clear-set-option'] ?? null;
    const mode = firstChild(el, 'add-or-remove-marks');
    a.addOrRemove = word(mode, 'value');
  }
  return a;
}

interface ReadActions {
  actions: WorkbookAction[];
  disabled: number;
}

/** A sheet-scoped action with no source dashboard fires wherever its source sheet sits; say where, labelled as inferred. */
function inferSourceDashboards(a: WorkbookAction, layout: WorkbookLayout | undefined): void {
  if (!layout || a.sourceDashboard != null || a.sourceScope !== 'sheet' || a.sourceWorksheets.length === 0) return;
  const sources = new Set(a.sourceWorksheets);
  a.sourceDashboardsInferred = layout.dashboards.filter((d) => d.worksheets.some((w) => sources.has(w))).map((d) => d.name);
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
      const action = readAction(el, tag, index, layout);
      inferSourceDashboards(action, layout);
      out.actions.push(action);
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
    // Hidden data is not a filter a card controls.
    if (f.hide) continue;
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
