// Reads each dashboard's exact layout out of the workbook XML: the zone tree,
// every object's box, the canvas size and the phone / tablet variants. Slots,
// pixel boxes, reading order and diagnostics come from layoutCore, so this file
// only has to read the XML faithfully. It never throws on odd input (apart from
// the parse error parseRoot raises); what it cannot read it skips, and says so.

import { TableauExtractionError, readTwbXml } from './extractor';
import {
  attr,
  attrBool,
  attrNum,
  buildFieldIndex,
  childElements,
  descendants,
  firstChild,
  formattedRunsText,
  localName,
  parseFieldRef,
  parseRoot,
  plainText,
  resolveField,
  splitBracketGroups,
} from './xmlHelpers';
import type { FieldIndex } from './xmlHelpers';
import {
  LEGEND_ZONE_TYPES,
  SIMPLE_ZONE_KINDS,
  canBeSheetZone,
  collapsedWarnings,
  finishVariant,
  hiddenWarnings,
  isHiddenWarning,
  storedColor,
} from './layoutCore';
import type { RawLayoutContainer, RawLayoutObject } from './layoutCore';
import { LAYOUT_UNITS, canBeShown } from './layoutTypes';
import { stripInvisible } from './textSafety';
import type {
  CollapsedSheet,
  ShownWhile,
  LayoutObject,
  ButtonInfo,
  CanvasSize,
  ContainerFlow,
  DashboardLayout,
  DeviceLayout,
  DeviceStackItem,
  LayoutVariant,
  LegendType,
  SizingMode,
  StoryPoint,
  ToggleTarget,
  UnitRect,
  WorkbookLayout,
  WorkbookThumbnail,
  ZoneKind,
  ZoneNode,
} from './layoutTypes';

export { TableauExtractionError };

const MAX_ZONES = 3000;
const MAX_DEPTH = 40;
const MAX_STYLE_PAIRS = 24;
/** Most style rules, and most formats in one rule, read from a dashboard's own style. */
const MAX_STYLE_RULES = 200;
const MAX_TEXT = 5000;
const MAX_LABEL = 60;
const MAX_NAME = 80;
const MAX_INSERTS = 40;
const MAX_INSERT_CHARS = 400;
const MAX_TOGGLE_SLOTS = 20;
/** Buttons named on one object as the ones that show and hide it. */
const MAX_TOGGLED_BY = 5;
const MAX_NUMBER = 1e7;
const MAX_THUMBNAIL_SIDE = 4000;
const MAX_SHORT = 500;
const MAX_STORY_POINTS = 200;
/** Most fields listed for the filter selections that one story point stores. */
const MAX_CAPTURED_FILTERS = 50;
const MAX_DEVICE_LAYOUTS = 20;
const MAX_TOGGLES = 50;
const MAX_THUMBNAIL_CHARS = 2_000_000;

const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n) : s);

/**
 * A size or position from the file. A value that is not a finite number, is
 * negative, or is far larger than any real canvas counts as missing, so it can
 * never turn into Infinity or NaN further down.
 */
function sizeNum(el: Element, name: string): number | null {
  const n = attrNum(el, name);
  return n != null && n >= 0 && n <= MAX_NUMBER ? n : null;
}

// ── Control labels ───────────────────────────────────────────────────────────

// These plain-word labels are our reading of Tableau's mode names. The file
// stores only the mode name; Tableau documents no list of them.
const FILTER_CONTROL_LABELS: Record<string, string> = {
  checkdropdown: 'multi-select dropdown',
  dropdown: 'single-select dropdown',
  checklist: 'multi-select list (checkboxes)',
  radiolist: 'single-select list (radio buttons)',
  list: 'single-select list',
  slider: 'slider',
  range: 'range slider',
  datetime: 'date picker',
  typeinlist: 'type-in list',
};

const PARAMETER_CONTROL_LABELS: Record<string, string> = {
  compact: 'dropdown',
  list: 'radio-button list',
  slider: 'slider',
  type_in: 'type-in box',
  datetime: 'date picker',
};

/** The control type in plain words. An unknown mode comes back as written; no mode gives null. */
export function controlLabel(kind: 'filter' | 'parameter', mode: string | null): string | null {
  if (mode == null) return null;
  const table = kind === 'filter' ? FILTER_CONTROL_LABELS : PARAMETER_CONTROL_LABELS;
  return Object.prototype.hasOwnProperty.call(table, mode) ? table[mode] : mode;
}

// ── Canvas ───────────────────────────────────────────────────────────────────

const DECLARED_SIZING = new Set(['fixed', 'range', 'automatic', 'vscroll']);

function readCanvas(sizeEl: Element | null): CanvasSize {
  if (!sizeEl) {
    return {
      sizing: 'automatic',
      declaredSizing: null,
      minWidth: null,
      minHeight: null,
      maxWidth: null,
      maxHeight: null,
      width: null,
      height: null,
    };
  }
  const minWidth = sizeNum(sizeEl, 'minwidth');
  const minHeight = sizeNum(sizeEl, 'minheight');
  const maxWidth = sizeNum(sizeEl, 'maxwidth');
  const maxHeight = sizeNum(sizeEl, 'maxheight');
  const declared = attr(sizeEl, 'sizing-mode');
  const any = [minWidth, minHeight, maxWidth, maxHeight].some((n) => n != null);
  const all = [minWidth, minHeight, maxWidth, maxHeight].every((n) => n != null);
  let sizing: SizingMode;
  if (declared != null && DECLARED_SIZING.has(declared)) sizing = declared as SizingMode;
  else if (all && minWidth === maxWidth && minHeight === maxHeight) sizing = 'fixed';
  else if (any) sizing = 'range';
  else sizing = 'automatic';
  return {
    sizing,
    declaredSizing: declared != null ? clip(declared, MAX_NAME) : null,
    minWidth,
    minHeight,
    maxWidth,
    maxHeight,
    width: maxWidth ?? minWidth,
    height: maxHeight ?? minHeight,
  };
}

// ── Windows, visibility and shared context ───────────────────────────────────

interface WindowInfo {
  name: string;
  cls: string;
  uuid: string | null;
  el: Element;
}

function readWindows(root: Element): WindowInfo[] {
  const windowsEl = firstChild(root, 'windows');
  if (!windowsEl) return [];
  return childElements(windowsEl, 'window').map((el) => {
    const id = firstChild(el, 'simple-id');
    const uuid = id ? attr(id, 'uuid') : null;
    return { name: attr(el, 'name') ?? '', cls: attr(el, 'class') ?? '', uuid: uuid ? uuid.toLowerCase() : null, el };
  });
}

interface VisibilityNode {
  dashboardId: string;
  zoneId: string;
  inputGuid: string;
}

/** The field that shows and hides one zone. */
interface VisibilityRule {
  field: string;
  kind: 'parameter' | 'calculation' | 'field';
  datasource: string | null;
}

/**
 * Dynamic zone visibility lives in the workbook's datagraph: an edge from a
 * field node's value output to a visibility node's input means that field
 * shows and hides the zone. Returns dashboard uuid -> zone id -> the field.
 * The uuid is the one in the <simple-id> of the <dashboard> element itself.
 */
function readVisibility(root: Element, index: FieldIndex): Map<string, Map<string, VisibilityRule>> {
  const out = new Map<string, Map<string, VisibilityRule>>();
  const nodes: VisibilityNode[] = [];
  for (const n of descendants(root, 'dashboard-zone-visibility-node')) {
    const dashboardId = attr(n, 'dashboard-identifier');
    const zoneId = attr(n, 'zone-id');
    const inputGuid = attr(n, 'visibility-input-guid');
    if (dashboardId && zoneId && inputGuid) nodes.push({ dashboardId: dashboardId.toLowerCase(), zoneId, inputGuid });
  }
  if (nodes.length === 0) return out;
  const fieldByOutput = new Map<string, string>();
  for (const f of descendants(root, 'single-value-field-node')) {
    const fieldname = attr(f, 'fieldname');
    const output = attr(f, 'value-output-guid');
    if (fieldname && output) fieldByOutput.set(output, fieldname);
  }
  const fieldByInput = new Map<string, string>();
  for (const e of descendants(root, 'edge')) {
    const from = attr(e, 'from');
    const to = attr(e, 'to');
    if (!from || !to) continue;
    const fieldname = fieldByOutput.get(from);
    if (fieldname && !fieldByInput.has(to)) fieldByInput.set(to, fieldname);
  }
  for (const n of nodes) {
    const fieldname = fieldByInput.get(n.inputGuid);
    if (!fieldname) continue;
    let m = out.get(n.dashboardId);
    if (!m) {
      m = new Map();
      out.set(n.dashboardId, m);
    }
    if (m.has(n.zoneId)) continue;
    const r = resolveField(parseFieldRef(fieldname), index);
    m.set(n.zoneId, {
      field: clip(r.field, MAX_SHORT),
      kind: r.meta?.isParameter ? 'parameter' : r.meta?.isCalculation ? 'calculation' : 'field',
      datasource: r.datasourceLabel == null ? null : clip(r.datasourceLabel, MAX_SHORT),
    });
  }
  return out;
}

interface DashCtx {
  dashName: string;
  dashEl: Element;
  sheetNames: Set<string>;
  index: FieldIndex;
  /** Window by lower-case uuid, first one wins. */
  windowByUuid: Map<string, WindowInfo>;
  /** Zone id -> the field that shows and hides it, for this dashboard. */
  visibility: Map<string, VisibilityRule>;
  /** Sheet name -> zoom type this dashboard's window gives it. */
  fit: Map<string, string>;
}

function readFit(dashWindow: WindowInfo | null): Map<string, string> {
  const out = new Map<string, string>();
  if (!dashWindow) return out;
  const vps = firstChild(dashWindow.el, 'viewpoints');
  if (!vps) return out;
  for (const vp of childElements(vps, 'viewpoint')) {
    const name = attr(vp, 'name');
    const zoom = firstChild(vp, 'zoom');
    const type = zoom ? attr(zoom, 'type') : null;
    if (name && type && !out.has(name)) out.set(name, type);
  }
  return out;
}

// ── Zone kinds ───────────────────────────────────────────────────────────────

interface KindInfo {
  kind: ZoneKind;
  flow: ContainerFlow;
  legend: LegendType | null;
}

// The raw zone types live in layoutCore, so this reader and the worksheet reader tell a worksheet zone the same way.
const LEGENDS = LEGEND_ZONE_TYPES;
const SIMPLE_KINDS = SIMPLE_ZONE_KINDS;

function rawTypeOf(zone: Element): string | null {
  const raw = attr(zone, 'type-v2') ?? attr(zone, 'type');
  return raw != null ? clip(raw, MAX_NAME) : null;
}

/** Horizontal when every child spans almost the container's full height, else vertical. */
function guessFlow(rect: UnitRect, childRects: UnitRect[]): ContainerFlow {
  if (childRects.length === 0 || rect.h <= 0) return 'vertical';
  return childRects.every((c) => c.h >= rect.h * 0.98) ? 'horizontal' : 'vertical';
}

function classify(zone: Element, ctx: DashCtx, rectOf: (z: Element) => UnitRect): KindInfo {
  const raw = rawTypeOf(zone);
  const kids = childElements(zone, 'zone');
  const plain = (kind: ZoneKind): KindInfo => ({ kind, flow: 'tiled', legend: null });
  if (raw === 'layout-basic') return plain('container');
  if (raw === 'layout-flow') {
    const param = attr(zone, 'param');
    const flow: ContainerFlow =
      param === 'horz'
        ? 'horizontal'
        : param === 'vert'
          ? 'vertical'
          : guessFlow(rectOf(zone), kids.map(rectOf));
    return { kind: 'container', flow, legend: null };
  }
  if (raw != null && Object.prototype.hasOwnProperty.call(LEGENDS, raw)) {
    return { kind: 'legend', flow: 'tiled', legend: LEGENDS[raw] };
  }
  if (raw != null && Object.prototype.hasOwnProperty.call(SIMPLE_KINDS, raw)) return plain(SIMPLE_KINDS[raw]);
  if (raw === 'dashboard-object') {
    if (firstChild(zone, 'button')) return plain('button');
    if (firstChild(zone, 'add-in')) return plain('extension');
    return plain('unknown');
  }
  const name = attr(zone, 'name');
  if (name != null && canBeSheetZone(raw) && ctx.sheetNames.has(name)) return plain('sheet');
  if (kids.length > 0) return plain('container');
  return plain('unknown');
}

// ── Zone details ─────────────────────────────────────────────────────────────

function readStyle(zone: Element): Record<string, string> {
  const out: Record<string, string> = {};
  const zs = firstChild(zone, 'zone-style');
  if (!zs) return out;
  let n = 0;
  for (const f of childElements(zs, 'format')) {
    if (n >= MAX_STYLE_PAIRS) break;
    const k = attr(f, 'attr');
    const v = attr(f, 'value');
    if (k == null || v == null || Object.prototype.hasOwnProperty.call(out, k)) continue;
    out[clip(k, 80)] = clip(v, MAX_SHORT);
    n++;
  }
  return out;
}

/**
 * The background color a dashboard's own style rules store. Real files hold it in the rule "table"
 * (57 dashboards of the test workbooks) or in the rule "dashboard" (18), never in both.
 */
function readDashBackground(d: Element): { color: string; rule: string } | undefined {
  const style = firstChild(d, 'style');
  if (!style) return undefined;
  let found: { color: string; rule: string } | undefined;
  for (const rule of childElements(style, 'style-rule').slice(0, MAX_STYLE_RULES)) {
    const element = attr(rule, 'element');
    if (element !== 'table' && element !== 'dashboard') continue;
    for (const f of childElements(rule, 'format').slice(0, MAX_STYLE_RULES)) {
      if (attr(f, 'attr') !== 'background-color') continue;
      const color = storedColor(attr(f, 'value'));
      if (color && (!found || element === 'table')) found = { color, rule: element };
    }
  }
  return found;
}

const OPTION_ATTRS = ['values', 'show-apply', 'show-all', 'custom-title', 'show-domain', 'show-null-ctrls'];
const IMAGE_OPTION_ATTRS = ['is-scaled', 'is-centered'];

function readOptions(zone: Element): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of OPTION_ATTRS) {
    const v = attr(zone, name);
    if (v != null) out[name] = clip(v, MAX_SHORT);
  }
  return out;
}

/** The runs of a formatted-text element joined, without the letter the file puts in front of whitespace-only runs. */
function formattedText(el: Element | null): string {
  if (!el) return '';
  const ft = firstChild(el, 'formatted-text');
  if (!ft) return '';
  return stripInvisible(formattedRunsText(ft));
}

export interface InsertedText {
  text: string;
  inserts: string[];
}

/**
 * Text objects and titles hold inserts written as <[data source].[field]>. The
 * file stores the internal ids; each one is replaced by the field or parameter
 * caption and stays visibly an insert, <Region>. Anything else between angle
 * brackets (<Page Name>) is left as written. The scan only looks for "<[" and
 * reads a short window after it, so the work is linear in the text.
 */
export function resolveInserts(text: string, index: FieldIndex, keepUnresolved = false): InsertedText {
  if (text.indexOf('<[') < 0) return { text, inserts: [] };
  const inserts: string[] = [];
  let out = '';
  let at = 0;
  let from = 0;
  // The next "]>" is looked up once and reused, so a text full of "<[" and no "]>" stays linear.
  let close = -2;
  while (true) {
    const open = text.indexOf('<[', from);
    if (open < 0) break;
    const stop = Math.min(text.length, open + MAX_INSERT_CHARS);
    if (close !== -1 && close < open + 2) close = text.indexOf(']>', open + 2);
    if (close < 0) break;
    if (close + 2 > stop) {
      from = open + 2;
      continue;
    }
    const ref = text.slice(open + 1, close + 1);
    if (splitBracketGroups(ref).length === 0) {
      from = open + 2;
      continue;
    }
    const parsed = parseFieldRef(ref);
    const resolved = resolveField(parsed, index);
    // A URL keeps a reference it cannot resolve as stored.
    if (keepUnresolved && resolved.meta == null && resolved.field === parsed.column) {
      from = close + 2;
      continue;
    }
    const caption = clip(resolved.field, MAX_LABEL);
    out += text.slice(at, open) + '<' + caption + '>';
    if (!inserts.includes(caption) && inserts.length < MAX_INSERTS) inserts.push(caption);
    at = close + 2;
    from = at;
  }
  return { text: out + text.slice(at), inserts };
}

/** Put the (possibly cut) text and its cut markers on a raw object. */
function setText(o: RawLayoutObject, full: InsertedText): void {
  o.text = clip(full.text, MAX_TEXT);
  if (full.text.length > MAX_TEXT) {
    o.textCutAt = MAX_TEXT;
    o.textLength = full.text.length;
  }
  if (full.inserts.length > 0) o.textInserts = full.inserts;
}

function dashboardTitleText(dashEl: Element, fallback: string, index: FieldIndex): InsertedText {
  const lo = firstChild(dashEl, 'layout-options');
  const title = lo ? firstChild(lo, 'title') : null;
  const text = formattedText(title);
  return resolveInserts(text.trim() === '' ? fallback : text, index);
}

function lastPathPart(s: string): string {
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return i >= 0 ? s.slice(i + 1) : s;
}

/**
 * The text right after `key` up to `stop`, read inside a short window. Button
 * text comes from the file, so no pattern is run over all of it.
 */
function between(text: string, key: string, stop: string, window: number): string | null {
  const i = text.indexOf(key);
  if (i < 0) return null;
  const start = i + key.length;
  const part = text.slice(start, start + window);
  const j = part.indexOf(stop);
  return j < 0 ? null : part.slice(0, j);
}

function buttonInfo(zone: Element, ctx: DashCtx): ButtonInfo | null {
  const btn = firstChild(zone, 'button');
  if (!btn) return null;
  const actionAttr = attr(btn, 'action') ?? '';
  const metadata = attr(btn, 'button-click-action-metadata');
  const exportEl = firstChild(btn, 'export-button-action');
  const toggleEl = firstChild(btn, 'toggle-action');

  const info: ButtonInfo = { action: null, target: null, caption: null, tooltip: null, image: null, toggles: [] };
  if (actionAttr.includes('goto-sheet')) {
    info.action = 'navigate';
    let id = between(actionAttr, 'window-id=', '}', 80);
    if (id != null) {
      if (id.startsWith('"')) id = id.slice(1);
      if (id.startsWith('{') && id.indexOf('"') < 0) {
        const uuid = (id + '}').toLowerCase();
        const w = ctx.windowByUuid.get(uuid);
        info.target = w && w.name ? clip(w.name, MAX_SHORT) : null;
      }
    }
  } else if (metadata === 'pdf' || metadata === 'image' || metadata === 'powerpoint' || exportEl) {
    info.action = 'export';
    if (metadata === 'pdf' || metadata === 'image' || metadata === 'powerpoint') info.target = metadata;
    else {
      const raw = clip(exportEl?.textContent ?? '', 4000);
      const key = 'dashboard-button-export-type=';
      const k = raw.indexOf(key);
      if (k >= 0) {
        let i = k + key.length;
        if (raw[i] === '"') i++;
        let n = i;
        while (n < raw.length && n - i < 40 && raw[n] >= 'a' && raw[n] <= 'z') n++;
        info.target = n > i ? raw.slice(i, n) : null;
      }
    }
  } else if (toggleEl) {
    info.action = 'toggle';
    const list = between(clip(toggleEl.textContent ?? '', 20000), 'zone-ids=[', ']', 4000);
    if (list != null) {
      info.toggles = list
        .split(/[\s,]+/)
        .filter((s) => s !== '')
        .slice(0, MAX_TOGGLES)
        .map((s) => clip(s, 40));
    }
  }
  const state = firstChild(btn, 'button-visual-state');
  if (state) {
    const text = (tag: string): string | null => {
      const t = stripInvisible(plainText(firstChild(state, tag)));
      return t === '' ? null : clip(t, MAX_SHORT);
    };
    info.caption = text('caption');
    info.tooltip = text('tooltip-text');
    info.image = text('image-path');
  }
  return info;
}

// ── One layout variant ───────────────────────────────────────────────────────

function buildVariant(sizeEl: Element | null, zonesEl: Element | null, ctx: DashCtx, what: string): LayoutVariant {
  const canvas = readCanvas(sizeEl);
  const warnings: string[] = [];
  if (!sizeEl) warnings.push(`The file gives no size for this ${what}.`);

  const topZones = zonesEl ? childElements(zonesEl, 'zone') : [];
  if (!zonesEl || topZones.length === 0) {
    warnings.push(`The file holds no layout zones for this ${what}.`);
    return finishVariant(canvas, [], [], [], warnings);
  }

  // Zone boxes: layout units normally, pixels when the zones say is-pixels.
  const inPixels = attr(zonesEl, 'is-pixels') === 'true';
  let scaleX = 1;
  let scaleY = 1;
  if (inPixels) {
    const num = (z: Element, n: string): number => sizeNum(z, n) ?? 0;
    const maxX = Math.max(0, ...topZones.map((z) => num(z, 'x') + Math.max(0, num(z, 'w'))));
    const maxY = Math.max(0, ...topZones.map((z) => num(z, 'y') + Math.max(0, num(z, 'h'))));
    const cw = canvas.width ?? maxX;
    const ch = canvas.height ?? maxY;
    scaleX = cw > 0 ? LAYOUT_UNITS / cw : 1;
    scaleY = ch > 0 ? LAYOUT_UNITS / ch : 1;
    warnings.push('This file stores zone boxes in pixels (is-pixels). They were converted to proportions.');
  }
  const rectOf = (z: Element): UnitRect => ({
    x: Math.round((sizeNum(z, 'x') ?? 0) * scaleX),
    y: Math.round((sizeNum(z, 'y') ?? 0) * scaleY),
    w: Math.round((sizeNum(z, 'w') ?? 0) * scaleX),
    h: Math.round((sizeNum(z, 'h') ?? 0) * scaleY),
  });

  // The tiled root: the first top-level container that covers the whole canvas.
  let rootIdx = -1;
  for (let i = 0; i < topZones.length; i++) {
    if (classify(topZones[i], ctx, rectOf).kind !== 'container') continue;
    const r = rectOf(topZones[i]);
    if (r.x <= 100 && r.y <= 100 && r.w >= 99800 && r.h >= 99800) {
      rootIdx = i;
      break;
    }
  }
  if (rootIdx < 0) warnings.push('This layout has no tiled root container. Every top-level object is positioned on its own.');

  // Ids: the first zone to use an id keeps it; missing or repeated ones become auto-N.
  const realIds = new Set<string>();
  const idOf = new Map<Element, string>();
  const used = new Set<string>();
  const order: Element[] = [];
  const collect = (z: Element, depth: number): void => {
    if (order.length >= MAX_ZONES || depth > MAX_DEPTH) return;
    order.push(z);
    for (const k of childElements(z, 'zone')) collect(k, depth + 1);
  };
  for (const z of topZones) collect(z, 0);
  for (const z of order) {
    const id = attr(z, 'id');
    if (id) realIds.add(id);
  }
  let auto = 0;
  for (const z of order) {
    const id = attr(z, 'id');
    if (id && !used.has(id)) {
      idOf.set(z, id);
      used.add(id);
      continue;
    }
    let candidate: string;
    do {
      auto++;
      candidate = `auto-${auto}`;
    } while (realIds.has(candidate) || used.has(candidate));
    idOf.set(z, candidate);
    used.add(candidate);
  }
  if (order.length >= MAX_ZONES || topZones.some((z) => !idOf.has(z))) {
    warnings.push(`This layout is larger than the ${MAX_ZONES} zones this reader keeps. The rest were skipped.`);
  }

  const objects: RawLayoutObject[] = [];
  const containers: RawLayoutContainer[] = [];
  const treeById = new Map<Element, ZoneNode>();

  const walk = (
    z: Element,
    parent: Element | null,
    depth: number,
    floating: boolean,
    parentHidden: boolean,
    outer: ShownWhile | null,
    path: ContainerFlow[],
  ): void => {
    const id = idOf.get(z);
    if (id == null) return;
    const info = classify(z, ctx, rectOf);
    const rect = rectOf(z);
    const rawId = attr(z, 'id');
    const hidden = parentHidden || attrBool(z, 'hidden-by-user') === true || attrBool(z, 'hidden') === true;
    const fixedSize = attrBool(z, 'is-fixed') === true ? sizeNum(z, 'fixed-size') : null;
    const style = readStyle(z);
    const rule = rawId != null ? ctx.visibility.get(rawId) ?? null : null;
    const visibleWhen = rule ? rule.field : null;
    // The rule that decides whether this zone shows: its own, or the nearest enclosing container's.
    const shownWhile: ShownWhile | null = rule ? { field: rule.field, kind: rule.kind, datasource: rule.datasource, own: true, zoneId: id } : outer ? { ...outer, own: false } : null;
    const parentId = parent ? idOf.get(parent) ?? null : null;
    // The name the author gave the item in the hierarchy, for example "Filter panel" on a container.
    const itemName = clip((attr(z, 'friendly-name') ?? '').replace(/\s+/g, ' ').trim(), MAX_SHORT);
    const kids = depth >= MAX_DEPTH ? [] : childElements(z, 'zone').filter((k) => idOf.has(k));
    const node: ZoneNode = { id, kind: info.kind, children: [] };
    treeById.set(z, node);

    const childPath = info.kind === 'container' ? [...path, info.flow] : path;
    if (info.kind === 'container') {
      containers.push({
        id,
        flow: info.flow,
        rawType: rawTypeOf(z),
        rect,
        floating,
        hidden,
        distributeEvenly: attr(z, 'layout-strategy-id') === 'distribute-evenly',
        fixedSize,
        parentId,
        childIds: kids.map((k) => idOf.get(k) ?? ''),
        depth,
        visibleWhen,
        ...(shownWhile ? { shownWhile } : {}),
        ...(itemName ? { name: itemName } : {}),
        style,
      });
    } else {
      const o = objectFor(z, info, id, rect, floating, hidden, fixedSize, style, visibleWhen, parentId, path, ctx);
      if (shownWhile) o.shownWhile = shownWhile;
      if (itemName) o.itemName = itemName;
      objects.push(o);
    }
    for (const k of kids) {
      walk(k, z, depth + 1, floating, hidden, shownWhile, childPath);
      const child = treeById.get(k);
      if (child) node.children.push(child);
    }
  };

  topZones.forEach((z, i) => walk(z, null, 0, i !== rootIdx, false, null, []));

  const tree: ZoneNode[] = [];
  if (rootIdx >= 0) {
    const n = treeById.get(topZones[rootIdx]);
    if (n) tree.push(n);
  }
  topZones.forEach((z, i) => {
    const n = treeById.get(z);
    if (n && i !== rootIdx) tree.push(n);
  });

  const variant = finishVariant(canvas, tree, objects, containers, warnings);
  resolveToggleTargets(variant, containers);
  markCollapsedSheets(variant);
  // The sentences about hidden objects were written before the buttons were followed. Write them again in place.
  const w = variant.diagnostics.warnings;
  const at = w.findIndex(isHiddenWarning);
  if (at >= 0) {
    const rest = w.filter((x) => !isHiddenWarning(x));
    rest.splice(at, 0, ...hiddenWarnings(variant.objects, 'dashboard'));
    variant.diagnostics.warnings = rest;
  }
  variant.diagnostics.warnings.push(...collapsedWarnings(variant.objects, 'dashboard'));
  return variant;
}

const MAX_COLLAPSED_WITH = 12;

/**
 * Mark each worksheet that is shown but stored with no height or no width, and name what shares its container.
 * That is the closed side of a sheet swap, a state of the saved file and not a missing object.
 */
function markCollapsedSheets(variant: LayoutVariant): void {
  // Only inside a container: a worksheet with no size that sits in no container has nothing that gives it space.
  const candidates = variant.objects.filter((o) => o.kind === 'sheet' && !o.hidden && o.parentId != null && (o.rect.w <= 0 || o.rect.h <= 0));
  if (candidates.length === 0) return;
  const byParent = new Map<string, LayoutObject[]>();
  for (const o of variant.objects) {
    if (o.parentId == null) continue;
    const list = byParent.get(o.parentId);
    if (list) list.push(o);
    else byParent.set(o.parentId, [o]);
  }
  for (const o of candidates) {
    const noH = o.rect.h <= 0;
    const noW = o.rect.w <= 0;
    const containerId = o.parentId as string;
    const mates = (byParent.get(containerId) ?? []).filter((m) => m !== o).sort((a, b) => a.order - b.order);
    const c: CollapsedSheet = {
      side: noH && noW ? 'both' : noH ? 'height' : 'width',
      containerId,
      with: mates.slice(0, MAX_COLLAPSED_WITH).map((m) => m.slot),
    };
    if (mates.length > MAX_COLLAPSED_WITH) c.withCut = true;
    o.collapsed = c;
  }
}

/** Say what each zone id on a show/hide button points at: the slots inside it, or that it is gone. */
function resolveToggleTargets(variant: LayoutVariant, containers: RawLayoutContainer[]): void {
  if (!variant.objects.some((o) => o.button != null && o.button.toggles.length > 0)) return;
  const slotById = new Map<string, string>();
  for (const o of variant.objects) slotById.set(o.id, o.slot);
  const containerById = new Map<string, RawLayoutContainer>();
  for (const c of containers) containerById.set(c.id, c);
  const inside = (id: string): { slots: string[]; cut: boolean } => {
    const slots: string[] = [];
    let cut = false;
    const seen = new Set<string>();
    const stack = [id];
    while (stack.length > 0) {
      const cur = stack.pop() as string;
      if (seen.has(cur)) continue;
      seen.add(cur);
      const slot = slotById.get(cur);
      if (slot != null) {
        if (slots.length < MAX_TOGGLE_SLOTS) slots.push(slot);
        else cut = true;
        continue;
      }
      const c = containerById.get(cur);
      if (c) for (let i = c.childIds.length - 1; i >= 0; i--) stack.push(c.childIds[i]);
    }
    return { slots, cut };
  };
  const objectById = new Map<string, LayoutObject>();
  for (const o of variant.objects) if (!objectById.has(o.id)) objectById.set(o.id, o);
  // Every object inside a zone, without the cap of `inside`: used to mark what a button shows and hides.
  const mark = (zoneId: string, buttonSlot: string, button: LayoutObject): void => {
    const seen = new Set<string>();
    const stack = [zoneId];
    while (stack.length > 0) {
      const cur = stack.pop() as string;
      if (seen.has(cur)) continue;
      seen.add(cur);
      const target = objectById.get(cur);
      if (target) {
        if (target === button) continue;
        const list = target.toggledBy ?? [];
        if (list.length < MAX_TOGGLED_BY && !list.includes(buttonSlot)) list.push(buttonSlot);
        target.toggledBy = list;
        continue;
      }
      const c = containerById.get(cur);
      if (c) for (const k of c.childIds) stack.push(k);
    }
  };
  for (const o of variant.objects) {
    if (!o.button || o.button.toggles.length === 0) continue;
    o.button.toggleTargets = o.button.toggles.map((zoneId): ToggleTarget => {
      if (!slotById.has(zoneId) && !containerById.has(zoneId)) return { zoneId, found: false, slots: [] };
      const r = inside(zoneId);
      const t: ToggleTarget = { zoneId, found: true, slots: r.slots };
      if (r.cut) t.slotsCut = true;
      mark(zoneId, o.slot, o);
      return t;
    });
  }
}

function objectFor(
  z: Element,
  info: KindInfo,
  id: string,
  rect: UnitRect,
  floating: boolean,
  hidden: boolean,
  fixedSize: number | null,
  style: Record<string, string>,
  visibleWhen: string | null,
  parentId: string | null,
  path: ContainerFlow[],
  ctx: DashCtx,
): RawLayoutObject {
  const kind = info.kind as Exclude<ZoneKind, 'container'>;
  const name = attr(z, 'name');
  const param = attr(z, 'param');
  const o: RawLayoutObject = {
    id,
    kind,
    rawType: rawTypeOf(z),
    label: '',
    rect,
    floating,
    hidden,
    parentId,
    path: [...path],
    fixedSize,
    sheet: null,
    field: null,
    fieldRef: null,
    control: null,
    controlLabel: null,
    legend: null,
    text: null,
    image: null,
    url: null,
    button: null,
    showTitle: null,
    showCaption: null,
    fit: null,
    visibleWhen,
    options: {},
    style,
  };
  const resolved = (ref: string | null): string | null =>
    ref ? clip(resolveField(parseFieldRef(ref), ctx.index).field, MAX_SHORT) : null;

  switch (kind) {
    case 'sheet': {
      const n = clip(name ?? '', MAX_SHORT);
      o.label = n;
      o.sheet = n;
      o.showTitle = attrBool(z, 'show-title');
      o.showCaption = attrBool(z, 'show-caption');
      const fitType = ctx.fit.get(name ?? '');
      o.fit = fitType != null ? clip(fitType, MAX_NAME) : null;
      break;
    }
    case 'filter':
    case 'parameter': {
      const mode = attr(z, 'mode');
      o.fieldRef = param != null ? clip(param, MAX_SHORT) : null;
      o.field = resolved(param);
      o.label = o.field ?? clip(name ?? '', MAX_SHORT);
      o.sheet = kind === 'filter' && name != null ? clip(name, MAX_SHORT) : null;
      o.control = mode != null ? clip(mode, MAX_NAME) : null;
      o.controlLabel = controlLabel(kind, o.control);
      o.options = readOptions(z);
      break;
    }
    case 'legend':
      o.legend = info.legend;
      o.sheet = name != null ? clip(name, MAX_SHORT) : null;
      o.label = clip(name ?? '', MAX_SHORT);
      break;
    case 'highlighter':
      o.fieldRef = param != null ? clip(param, MAX_SHORT) : null;
      o.field = resolved(param);
      o.sheet = name != null ? clip(name, MAX_SHORT) : null;
      o.label = o.field ?? clip(name ?? '', MAX_SHORT);
      break;
    case 'pages':
      o.sheet = name != null ? clip(name, MAX_SHORT) : null;
      o.label = clip(name ?? '', MAX_SHORT);
      break;
    case 'title': {
      const full = dashboardTitleText(ctx.dashEl, ctx.dashName, ctx.index);
      setText(o, full);
      o.label = clip(full.text, MAX_LABEL);
      break;
    }
    case 'text': {
      const full = resolveInserts(formattedText(z), ctx.index);
      setText(o, full);
      // The label is only the first words, so only the start of the text is tidied.
      o.label = clip(clip(full.text, MAX_LABEL * 4).replace(/\s+/g, ' ').trim(), MAX_LABEL);
      break;
    }
    case 'image': {
      o.image = param != null ? clip(param, MAX_SHORT) : null;
      o.label = param != null ? clip(lastPathPart(param), MAX_SHORT) : '';
      const link = attr(z, 'url');
      const full = link != null ? resolveInserts(link, ctx.index, true) : null;
      o.url = full ? clip(full.text, MAX_SHORT * 4) : null;
      if (full && full.inserts.length > 0) o.urlInserts = full.inserts;
      // "Fit Image" and "Center Image" of the image object, as stored. Absent when the file does not store them.
      for (const name of IMAGE_OPTION_ATTRS) {
        const v = attr(z, name);
        if (v != null) o.options[name] = clip(v, MAX_NAME);
      }
      break;
    }
    case 'web': {
      const raw = attr(z, 'url') ?? param;
      const full = raw != null ? resolveInserts(raw, ctx.index, true) : null;
      const url = full ? full.text : null;
      o.url = url != null ? clip(url, MAX_SHORT * 4) : null;
      if (full && full.inserts.length > 0) o.urlInserts = full.inserts;
      o.label = url != null && url !== '' ? clip(url, MAX_SHORT) : 'web page';
      break;
    }
    case 'blank':
      o.label = '';
      break;
    case 'button': {
      const b = buttonInfo(z, ctx);
      o.button = b;
      o.label = b?.caption ?? b?.tooltip ?? (b?.action ? `${b.action} button` : 'button');
      break;
    }
    case 'extension':
      o.label = name != null && name !== '' ? clip(name, MAX_SHORT) : 'extension';
      break;
    case 'story':
      o.label = 'story';
      break;
    case 'story-nav':
      o.label = 'story navigation';
      break;
    default:
      o.label = clip(name ?? o.rawType ?? '', MAX_SHORT);
  }
  return o;
}

// ── Dashboards ───────────────────────────────────────────────────────────────

/**
 * The fields of the filter elements a story point holds. A story point keeps the changed state of its
 * sheet, filters included, in a copy of the sheet's element. The walk does not enter a story point
 * nested in this one, so every element is read for one story point only.
 */
function capturedFilterFields(sp: Element, index: FieldIndex): string[] {
  const fields: string[] = [];
  const stack: Element[] = [sp];
  while (stack.length > 0 && fields.length < MAX_CAPTURED_FILTERS) {
    const el = stack.pop() as Element;
    const kids = childElements(el);
    for (let i = kids.length - 1; i >= 0; i--) {
      if (localName(kids[i]) !== 'story-point') stack.push(kids[i]);
    }
    if (el === sp || localName(el) !== 'filter') continue;
    const column = attr(el, 'column');
    if (!column) continue;
    const name = clip(resolveField(parseFieldRef(column), index).field, MAX_SHORT);
    if (!fields.includes(name)) fields.push(name);
  }
  return fields;
}

function readStoryPoints(zonesEl: Element | null, index: FieldIndex): StoryPoint[] {
  const out: StoryPoint[] = [];
  if (!zonesEl) return out;
  for (const flip of descendants(zonesEl, 'flipboard')) {
    for (const sp of descendants(flip, 'story-point')) {
      if (out.length >= MAX_STORY_POINTS) return out;
      const captured = attr(sp, 'captured-sheet');
      const point: StoryPoint = { caption: clip(attr(sp, 'caption') ?? '', MAX_SHORT), sheet: captured != null ? clip(captured, MAX_SHORT) : null };
      const fields = capturedFilterFields(sp, index);
      if (fields.length > 0) point.capturedFilters = fields;
      out.push(point);
    }
  }
  return out;
}

/** parseRoot, but a parser that throws its own error type still gives the one error callers expect. */
function parseOrFail(xmlString: string): Element {
  try {
    return parseRoot(xmlString);
  } catch (e) {
    if (e instanceof TableauExtractionError) throw e;
    throw new TableauExtractionError('Could not parse the workbook XML (.twb).');
  }
}

/**
 * Decide whether a device layout's boxes mean anything. An automatic phone
 * layout is one vertical stack: Tableau lists the zones in stacking order and
 * leaves each one's desktop box in the file untouched. Read as positions,
 * those boxes would put objects off the screen and on top of each other. So
 * when the layout is automatic, or every box is a copy of the desktop one, the
 * order is reported and the geometry notes that came from the boxes are dropped.
 */
function asDeviceArrangement(
  v: LayoutVariant,
  base: LayoutVariant,
  autoGenerated: boolean,
): LayoutVariant & { arrangement: 'stack' | 'boxes'; stack: DeviceStackItem[] } {
  const desktop = new Map<string, UnitRect>();
  for (const o of base.objects) desktop.set(o.id, o.rect);
  let shared = 0;
  let copied = 0;
  for (const o of v.objects) {
    const d = desktop.get(o.id);
    if (!d) continue;
    shared++;
    if (d.x === o.rect.x && d.y === o.rect.y && d.w === o.rect.w && d.h === o.rect.h) copied++;
  }
  const stacked = autoGenerated || (shared > 0 && copied === shared);
  if (!stacked) return { ...v, arrangement: 'boxes', stack: [] };

  const warnings = [
    autoGenerated
      ? 'Tableau generated this layout automatically. Objects are stacked top to bottom in the order given. The boxes stored in the file are copies of the desktop layout, not positions on the device.'
      : 'Every box stored for this layout is a copy of the desktop one, so only the order of the objects is meaningful.',
    ...hiddenWarnings(v.objects, 'stack'),
    ...collapsedWarnings(v.objects, 'stack'),
  ];
  return {
    ...v,
    diagnostics: { ...v.diagnostics, tiledCoveragePct: 0, tiledOverlapPct: 0, warnings },
    arrangement: 'stack',
    stack: v.objects.filter((o) => !o.hidden || canBeShown(o)).map((o) => ({ slot: o.slot, heightPx: o.fixedSize })),
  };
}

export function extractLayoutFromXml(xmlString: string, fileLabel = 'Tableau Workbook'): WorkbookLayout {
  const root = parseOrFail(xmlString);
  const index = buildFieldIndex(root);
  const windows = readWindows(root);
  const visibility = readVisibility(root, index);
  const windowByUuid = new Map<string, WindowInfo>();
  const dashWindowByName = new Map<string, WindowInfo>();
  for (const w of windows) {
    if (w.uuid != null && !windowByUuid.has(w.uuid)) windowByUuid.set(w.uuid, w);
    if (w.cls === 'dashboard' && !dashWindowByName.has(w.name)) dashWindowByName.set(w.name, w);
  }

  const worksheetsEl = firstChild(root, 'worksheets');
  const worksheetNames: string[] = [];
  const sheetNames = new Set<string>();
  if (worksheetsEl) {
    for (const w of childElements(worksheetsEl, 'worksheet')) {
      const n = attr(w, 'name');
      if (n && !sheetNames.has(n)) {
        sheetNames.add(n);
        worksheetNames.push(n);
      }
    }
  }

  const dashboardsEl = firstChild(root, 'dashboards');
  const dashboards: DashboardLayout[] = [];
  const captured = new Set<string>();

  if (dashboardsEl) {
    childElements(dashboardsEl, 'dashboard').forEach((d, i) => {
      const dashName = attr(d, 'name') ?? `Dashboard ${i + 1}`;
      const dashWindow = dashWindowByName.get(dashName) ?? null;
      // A visibility node names the dashboard by the uuid of its own <simple-id>. That is where every real
      // file checked stores it; the window's uuid is a different one and is only tried when the first finds nothing.
      const ownId = firstChild(d, 'simple-id');
      const ownUuid = ownId ? attr(ownId, 'uuid') : null;
      const ownRules = ownUuid ? visibility.get(ownUuid.toLowerCase()) : undefined;
      const ctx: DashCtx = {
        dashName,
        dashEl: d,
        sheetNames,
        index,
        windowByUuid,
        visibility: ownRules ?? (dashWindow?.uuid ? visibility.get(dashWindow.uuid) : undefined) ?? new Map(),
        fit: readFit(dashWindow),
      };
      const zonesEl = firstChild(d, 'zones');
      const base = buildVariant(firstChild(d, 'size'), zonesEl, ctx, 'dashboard');

      const devices: DeviceLayout[] = [];
      const dl = firstChild(d, 'devicelayouts');
      if (dl) {
        childElements(dl, 'devicelayout')
          .slice(0, MAX_DEVICE_LAYOUTS)
          .forEach((dev, j) => {
            const v = buildVariant(firstChild(dev, 'size'), firstChild(dev, 'zones'), ctx, 'device layout');
            const autoGenerated = attrBool(dev, 'auto-generated') === true;
            devices.push({
              ...asDeviceArrangement(v, base, autoGenerated),
              name: clip(attr(dev, 'name') ?? `Device ${j + 1}`, MAX_SHORT),
              autoGenerated,
            });
          });
      }

      const isStory = attr(d, 'type') === 'storyboard';
      const storyPoints = isStory ? readStoryPoints(zonesEl, index) : [];
      for (const sp of storyPoints) if (sp.sheet) captured.add(sp.sheet);

      const worksheets: string[] = [];
      const listed = new Set<string>();
      for (const o of [...base.objects].sort((a, b) => a.order - b.order)) {
        if (o.kind === 'sheet' && o.sheet && !listed.has(o.sheet)) {
          listed.add(o.sheet);
          worksheets.push(o.sheet);
        }
      }
      const background = readDashBackground(d);
      dashboards.push({ ...base, name: dashName, isStory, storyPoints, worksheets, devices, ...(background ? { background } : {}) });
    });
  }

  const placed = new Set<string>();
  for (const d of dashboards) for (const w of d.worksheets) placed.add(w);
  const orphanWorksheets = worksheetNames.filter((n) => !placed.has(n) && !captured.has(n)).sort();

  return { fileLabel, dashboards, worksheetNames, orphanWorksheets };
}

export function extractLayoutFromTwbx(buffer: ArrayBuffer, filename = 'Tableau Workbook'): WorkbookLayout {
  return extractLayoutFromXml(readTwbXml(buffer), filename);
}

// ── Thumbnails ───────────────────────────────────────────────────────────────

/** The bytes of a short base64 string, or null when it does not decode. */
function decodeBase64(chunk: string): number[] | null {
  try {
    const bin = atob(chunk);
    const out: number[] = new Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const IEND_CHUNK = [0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];

const sameBytes = (a: number[], b: number[], at = 0): boolean => b.every((v, i) => a[at + i] === v);

/**
 * Looks at the two ends of a PNG only: the signature, the IHDR chunk with its
 * width and height, and the closing IEND chunk. Returns the pixel size, or the
 * reason the image cannot be a PNG a client can show. Constant work.
 */
function checkPng(base64: string): { width: number; height: number } | string {
  if (base64.length % 4 !== 0) return 'its data is not complete base64';
  const head = decodeBase64(base64.slice(0, 32));
  if (!head || head.length < 24 || !sameBytes(head, PNG_SIGNATURE)) return 'it does not start with the PNG signature';
  if (!sameBytes(head, [0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8)) return 'its first chunk is not a PNG header';
  const word = (at: number): number => head[at] * 16777216 + head[at + 1] * 65536 + head[at + 2] * 256 + head[at + 3];
  const width = word(16);
  const height = word(20);
  if (width < 1 || height < 1 || width > MAX_THUMBNAIL_SIDE || height > MAX_THUMBNAIL_SIDE) {
    return `it claims ${width} x ${height} pixels, over the ${MAX_THUMBNAIL_SIDE} x ${MAX_THUMBNAIL_SIDE} this reader keeps`;
  }
  const tail = decodeBase64(base64.slice(-24));
  if (!tail || tail.length < 12 || !sameBytes(tail, IEND_CHUNK, tail.length - 12)) return 'it does not end with a PNG end chunk';
  return { width, height };
}

export interface ThumbnailRead {
  thumbnails: WorkbookThumbnail[];
  /** One plain note for each stored thumbnail that was left out, and why. */
  omitted: string[];
}

/** Thumbnails that pass the PNG checks, plus a note for each one left out. */
export function readThumbnailsFromXml(xmlString: string): ThumbnailRead {
  const root = parseOrFail(xmlString);
  const holder = firstChild(root, 'thumbnails');
  const out: ThumbnailRead = { thumbnails: [], omitted: [] };
  if (!holder) return out;
  for (const t of childElements(holder, 'thumbnail')) {
    const name = clip(attr(t, 'name') ?? '', MAX_SHORT);
    const skip = (why: string): void => {
      if (out.omitted.length < 50) out.omitted.push(`The thumbnail "${stripInvisible(name)}" was left out: ${why}.`);
    };
    const text = t.textContent ?? '';
    // Check the raw length first so a huge blob is never copied.
    if (text.length > MAX_THUMBNAIL_CHARS * 1.1) {
      skip('it is larger than this reader keeps');
      continue;
    }
    const base64 = text.replace(/\s+/g, '');
    if (base64.length === 0) continue;
    if (base64.length > MAX_THUMBNAIL_CHARS) {
      skip('it is larger than this reader keeps');
      continue;
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
      skip('its data is not base64');
      continue;
    }
    const png = checkPng(base64);
    if (typeof png === 'string') {
      skip(png);
      continue;
    }
    out.thumbnails.push({
      name,
      width: sizeNum(t, 'width') ?? png.width,
      height: sizeNum(t, 'height') ?? png.height,
      mimeType: 'image/png',
      base64,
    });
  }
  return out;
}

export function extractThumbnailsFromXml(xmlString: string): WorkbookThumbnail[] {
  return readThumbnailsFromXml(xmlString).thumbnails;
}

export function extractThumbnailsFromTwbx(buffer: ArrayBuffer): WorkbookThumbnail[] {
  return extractThumbnailsFromXml(readTwbXml(buffer));
}
