// Rules every layout module shares: slot ids, pixel and percent boxes, reading
// order and the layout diagnostics. They live in one place because the slot id
// is a contract. The extractor assigns it, the code skeleton prints it and the
// migration check looks for it, so all three must agree on every character.

import { LAYOUT_UNITS, canBeShown } from './layoutTypes';
import type {
  ShownWhile,
  CanvasSize,
  LayoutContainer,
  LayoutDiagnostics,
  LayoutObject,
  LayoutVariant,
  LegendType,
  PxRect,
  UnitRect,
  ZoneKind,
  ZoneNode,
} from './layoutTypes';

const U = LAYOUT_UNITS;

/**
 * Lower-case, hyphen-separated form of a label, at most 40 characters. Letters
 * and digits of any script are kept, so a sheet named in Japanese still gets a
 * readable slot. Latin accents are folded ("Région" becomes "region").
 */
export function slugify(label: string): string {
  return label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

const SLOT_PREFIX: Record<Exclude<ZoneKind, 'container'>, string> = {
  sheet: 'sheet',
  filter: 'filter',
  parameter: 'param',
  legend: 'legend',
  highlighter: 'highlight',
  pages: 'pages',
  title: 'title',
  text: 'text',
  image: 'image',
  web: 'web',
  blank: 'blank',
  button: 'button',
  extension: 'ext',
  story: 'story',
  'story-nav': 'story-nav',
  unknown: 'obj',
};

/** Slot id before de-duplication: "<prefix>-<slug of the label>", or the prefix alone for an empty label. */
export function baseSlot(kind: LayoutObject['kind'], label: string, legend: LegendType | null): string {
  const prefix = kind === 'legend' && legend ? `legend-${legend}` : SLOT_PREFIX[kind];
  const slug = slugify(label);
  return slug ? `${prefix}-${slug}` : prefix;
}

/** Raw zone types (type-v2, else type) that are a legend, by the legend they draw. */
export const LEGEND_ZONE_TYPES: Record<string, LegendType> = { color: 'color', size: 'size', shape: 'shape', map: 'map' };

/** Raw zone types that name one kind of dashboard object outright. */
export const SIMPLE_ZONE_KINDS: Record<string, ZoneKind> = {
  filter: 'filter',
  paramctrl: 'parameter',
  highlighter: 'highlighter',
  currpage: 'pages',
  title: 'title',
  text: 'text',
  bitmap: 'image',
  web: 'web',
  empty: 'blank',
  flipboard: 'story',
  'flipboard-nav': 'story-nav',
  'add-in': 'extension',
};

/**
 * Whether a zone with this raw type can be a worksheet. Most files store a worksheet zone with no type,
 * some with "worksheet" and some with "NONE", so the rule is what the type is not: a container, a legend,
 * a control or another dashboard object. A zone is a worksheet when this holds and its name is a
 * worksheet's. The layout reader and the worksheet reader both use it, so they cannot disagree.
 */
export function canBeSheetZone(rawType: string | null): boolean {
  if (rawType == null) return true;
  if (rawType === 'layout-basic' || rawType === 'layout-flow' || rawType === 'dashboard-object') return false;
  const has = (table: object): boolean => Object.prototype.hasOwnProperty.call(table, rawType);
  return !has(LEGEND_ZONE_TYPES) && !has(SIMPLE_ZONE_KINDS);
}

// ── What a zone's stored style draws ─────────────────────────────────────────

const STORED_COLOR = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;
const BORDER_STYLES = new Set(['solid', 'dashed', 'dotted']);
const BOX_SIDES = ['top', 'right', 'bottom', 'left'];

/**
 * A stored color that a page can use as written: #rrggbb, or #rrggbbaa with transparency (the form the
 * file writes; all 2,906 zone colors of the 283 test workbooks have one of the two). Null for anything
 * else, and for a color that is fully transparent, which draws nothing.
 */
export function storedColor(v: string | null | undefined): string | null {
  if (v == null || !STORED_COLOR.test(v)) return null;
  if (v.length === 9 && v.slice(7) === '00') return null;
  return v;
}

/** A stored size in pixels: a whole number from 0 to 9999. Null for anything else. */
function storedPx(v: string | undefined): number | null {
  return v != null && /^[0-9]{1,4}$/.test(v) ? Number(v) : null;
}

/**
 * What the stored style of a zone draws, as CSS declarations in a fixed order: background-color, border,
 * margin and its sides, padding and its sides. It holds only what the file stores, and only values that
 * pass a strict check, because the workbook is untrusted and these strings go into generated code. A
 * border with the style "none" or the width 0 draws nothing and is left out.
 *
 * Tableau calls margin the outer padding and padding the inner padding. The fill color and the border
 * sit between the two, inside the stored box of the zone.
 */
export function zoneCss(style: Record<string, string>): [string, string][] {
  const out: [string, string][] = [];
  const get = (k: string): string | undefined => (Object.prototype.hasOwnProperty.call(style, k) ? style[k] : undefined);
  const fill = storedColor(get('background-color'));
  if (fill) out.push(['background-color', fill]);
  const borderStyle = get('border-style');
  const borderWidth = storedPx(get('border-width'));
  if (borderStyle != null && BORDER_STYLES.has(borderStyle) && borderWidth != null && borderWidth > 0) {
    const color = storedColor(get('border-color'));
    out.push(['border', color ? `${borderWidth}px ${borderStyle} ${color}` : `${borderWidth}px ${borderStyle}`]);
  }
  for (const prop of ['margin', 'padding']) {
    const all = storedPx(get(prop));
    if (all != null) out.push([prop, `${all}px`]);
    for (const side of BOX_SIDES) {
      const v = storedPx(get(`${prop}-${side}`));
      if (v != null) out.push([`${prop}-${side}`, `${v}px`]);
    }
  }
  return out;
}

/**
 * The stored margin of a zone on each side, in pixels. A value stored for one side wins over the value
 * stored for all sides, as in the CSS that `zoneCss` writes. Zero where the file stores none.
 */
export function zoneMargins(style: Record<string, string>): { top: number; right: number; bottom: number; left: number } {
  const get = (k: string): string | undefined => (Object.prototype.hasOwnProperty.call(style, k) ? style[k] : undefined);
  const all = storedPx(get('margin')) ?? 0;
  const side = (s: string): number => storedPx(get(`margin-${s}`)) ?? all;
  return { top: side('top'), right: side('right'), bottom: side('bottom'), left: side('left') };
}

/** True when the stored style draws something of its own: a fill color or a border. */
export function zoneIsDrawn(style: Record<string, string>): boolean {
  return zoneCss(style).some(([k]) => k === 'background-color' || k === 'border');
}

/**
 * The same facts in words, for the brief and for comments in the starter code:
 * "fill #e6e6e6; border 1px solid #000000; margin 4px (top 8px); padding 6px". Empty when the file stores none.
 */
export function zoneLookWords(style: Record<string, string>): string {
  const css = new Map(zoneCss(style));
  const bits: string[] = [];
  const fill = css.get('background-color');
  if (fill) bits.push(`fill ${fill}`);
  const border = css.get('border');
  if (border) bits.push(`border ${border}`);
  for (const prop of ['margin', 'padding']) {
    const all = css.get(prop);
    const sides: string[] = [];
    for (const side of BOX_SIDES) {
      const v = css.get(`${prop}-${side}`);
      if (v != null) sides.push(`${side} ${v}`);
    }
    if (all != null) bits.push(sides.length > 0 ? `${prop} ${all} (${sides.join(', ')})` : `${prop} ${all}`);
    else if (sides.length > 0) bits.push(`${prop} ${sides.join(', ')}`);
  }
  return bits.join('; ');
}

/**
 * Pixel box on the reference canvas, or null when the canvas has no pixel size.
 * Edges are rounded rather than sizes, so two zones that share an edge in
 * layout units still share it in pixels.
 */
export function toPxRect(rect: UnitRect, canvas: CanvasSize): PxRect | null {
  if (canvas.width == null || canvas.height == null) return null;
  const x0 = Math.round((rect.x / U) * canvas.width);
  const x1 = Math.round(((rect.x + rect.w) / U) * canvas.width);
  const y0 = Math.round((rect.y / U) * canvas.height);
  const y1 = Math.round(((rect.y + rect.h) / U) * canvas.height);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The box as percentages of the canvas, two decimals. */
export function toPctRect(rect: UnitRect): { x: number; y: number; w: number; h: number } {
  const pct = (v: number) => Math.round(v / 10) / 100;
  return { x: pct(rect.x), y: pct(rect.y), w: pct(rect.w), h: pct(rect.h) };
}

/** Columns covered on a 12-column grid, 1-based and inclusive. Always at least one column. */
export function col12Span(rect: UnitRect): { start: number; end: number } {
  const first = Math.min(11, Math.max(0, Math.round((rect.x / U) * 12)));
  const last = Math.min(12, Math.max(first + 1, Math.round(((rect.x + rect.w) / U) * 12)));
  return { start: first + 1, end: last };
}

export function rectArea(r: UnitRect): number {
  return Math.max(0, r.w) * Math.max(0, r.h);
}

/** The overlap of two boxes, or null when they do not overlap (touching edges do not count). */
export function intersection(a: UnitRect, b: UnitRect): UnitRect | null {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Reading order: top to bottom, then left to right. Items are grouped into
 * rows: an item joins the current row when its top edge is above the middle of
 * the shortest item already in that row. Using the shortest item keeps a tall
 * side panel from swallowing everything beside it into one row.
 */
export function readingOrder<T extends { rect: UnitRect }>(items: T[]): T[] {
  const indexed = items.map((item, i) => ({ item, i }));
  indexed.sort((a, b) => a.item.rect.y - b.item.rect.y || a.item.rect.x - b.item.rect.x || a.i - b.i);
  const rows: { top: number; minHeight: number; members: typeof indexed }[] = [];
  for (const entry of indexed) {
    const row = rows[rows.length - 1];
    const h = Math.max(entry.item.rect.h, 1);
    if (row && entry.item.rect.y < row.top + row.minHeight / 2) {
      row.members.push(entry);
      row.minHeight = Math.min(row.minHeight, h);
    } else {
      rows.push({ top: entry.item.rect.y, minHeight: h, members: [entry] });
    }
  }
  const out: T[] = [];
  for (const row of rows) {
    row.members.sort((a, b) => a.item.rect.x - b.item.rect.x || a.item.rect.y - b.item.rect.y || a.i - b.i);
    for (const m of row.members) out.push(m.item);
  }
  return out;
}

const MAX_RECTS_FOR_COVERAGE = 600;

/**
 * Area covered by at least one box (union) and by at least two (overlap), in
 * square layout units. Exact: the canvas is cut along every box edge and each
 * resulting cell is counted once.
 */
export function coverage(rects: UnitRect[]): { union: number; overlap: number } | null {
  const boxes = rects
    .map((r) => {
      const x0 = Math.min(U, Math.max(0, r.x));
      const y0 = Math.min(U, Math.max(0, r.y));
      const x1 = Math.min(U, Math.max(0, r.x + r.w));
      const y1 = Math.min(U, Math.max(0, r.y + r.h));
      return { x0, y0, x1, y1 };
    })
    .filter((b) => b.x1 > b.x0 && b.y1 > b.y0);
  if (boxes.length === 0) return { union: 0, overlap: 0 };
  if (boxes.length > MAX_RECTS_FOR_COVERAGE) return null;

  const xs = [...new Set(boxes.flatMap((b) => [b.x0, b.x1]))].sort((a, b) => a - b);
  const ys = [...new Set(boxes.flatMap((b) => [b.y0, b.y1]))].sort((a, b) => a - b);
  const xi = new Map(xs.map((v, i) => [v, i]));
  const yi = new Map(ys.map((v, i) => [v, i]));
  const cols = xs.length - 1;
  const rows = ys.length - 1;
  const count = new Uint16Array(cols * rows);
  for (const b of boxes) {
    const cx0 = xi.get(b.x0)!;
    const cx1 = xi.get(b.x1)!;
    const cy0 = yi.get(b.y0)!;
    const cy1 = yi.get(b.y1)!;
    for (let r = cy0; r < cy1; r++) {
      for (let c = cx0; c < cx1; c++) count[r * cols + c]++;
    }
  }
  let union = 0;
  let overlap = 0;
  for (let r = 0; r < rows; r++) {
    const h = ys[r + 1] - ys[r];
    for (let c = 0; c < cols; c++) {
      const n = count[r * cols + c];
      if (n === 0) continue;
      const area = (xs[c + 1] - xs[c]) * h;
      union += area;
      if (n > 1) overlap += area;
    }
  }
  return { union, overlap };
}

function pctOfCanvas(area: number): number {
  return Math.round((area / (U * U)) * 10000) / 100;
}

export function computeDiagnostics(
  objects: Pick<LayoutObject, 'kind' | 'rect' | 'floating' | 'hidden'>[],
  canvas: CanvasSize,
  extraWarnings: string[] = [],
): LayoutDiagnostics {
  const counts: Partial<Record<ZoneKind, number>> = {};
  for (const o of objects) counts[o.kind] = (counts[o.kind] ?? 0) + 1;

  const warnings = [...extraWarnings];
  const tiled = objects.filter((o) => !o.floating && !o.hidden);
  const floating = objects.filter((o) => o.floating);
  const cov = coverage(tiled.map((o) => o.rect));

  let tiledCoveragePct = 0;
  let tiledOverlapPct = 0;
  if (cov) {
    tiledCoveragePct = pctOfCanvas(cov.union);
    tiledOverlapPct = pctOfCanvas(cov.overlap);
  } else {
    warnings.push(`This layout has ${tiled.length} tiled objects, too many to measure coverage and overlap.`);
  }

  if (tiledOverlapPct >= 0.05) {
    warnings.push(
      `Tiled objects overlap on ${tiledOverlapPct}% of the canvas. The file itself stores overlapping boxes; Tableau Desktop does not normally produce this.`,
    );
  }
  if (objects.length > 0 && tiled.length === 0 && floating.length > 0) {
    warnings.push('Every object on this layout floats. There is no tiled arrangement to rebuild, only absolute positions.');
  } else if (floating.length > 0) {
    warnings.push(
      `${floating.length} object${floating.length === 1 ? ' floats' : 's float'} above the tiled layout and may cover what is underneath.`,
    );
  }
  warnings.push(...hiddenWarnings(objects, 'dashboard'));
  if (canvas.width == null || canvas.height == null) {
    warnings.push(
      canvas.sizing === 'automatic'
        ? 'Automatic sizing: the dashboard fills its window, so the file holds proportions and no pixel size.'
        : 'The file gives no pixel size on at least one axis, so pixel boxes are not available. Percentages still are.',
    );
  }

  return { tiledCoveragePct, tiledOverlapPct, counts, warnings };
}

/** A layout object before the derived fields (slot, pixel box, percent box, 12-column span, reading order) are filled in. */
export type RawLayoutObject = Omit<LayoutObject, 'slot' | 'px' | 'pct' | 'col12' | 'order'>;
export type RawLayoutContainer = Omit<LayoutContainer, 'px'>;

/**
 * Fill in everything that is derived from the raw zones: slots (in document
 * order, de-duplicated with -2, -3), pixel and percent boxes, 12-column spans,
 * reading order and diagnostics. Every extractor and every test builds its
 * variants through this one function.
 */
/**
 * One sentence for each reason an object is stored as hidden. Only the first kind can be left out of a rebuild:
 * an object behind a show/hide button or a show and hide rule is in the state the file was saved in.
 * `toggledBy` is filled in after the variant is built, so a caller that marks buttons calls this again.
 */
export function hiddenWarnings(objects: Array<{ hidden: boolean; shownWhile?: ShownWhile; toggledBy?: string[] }>, where: 'dashboard' | 'stack'): string[] {
  const hiddenOnes = objects.filter((o) => o.hidden);
  const conditional = hiddenOnes.filter((o) => o.shownWhile != null).length;
  const collapsed = hiddenOnes.filter((o) => o.shownWhile == null && canBeShown(o)).length;
  const plain = hiddenOnes.length - conditional - collapsed;
  const out: string[] = [];
  const n = (count: number): string => `${count} object${count === 1 ? ' is' : 's are'}`;
  const part = (count: number): string => `${count === 1 ? 'It is' : 'They are'} part of the ${where}.`;
  if (plain > 0) out.push(`${n(plain)} hidden in the saved file, and the file holds nothing that shows ${plain === 1 ? 'it' : 'them'}.`);
  if (collapsed > 0) out.push(`${n(collapsed)} stored as hidden behind a show/hide button, which is the state the file was saved in. ${part(collapsed)}`);
  if (conditional > 0) {
    out.push(`${n(conditional)} stored as hidden because the field that shows ${conditional === 1 ? 'it' : 'them'} was false when the file was saved. ${part(conditional)}`);
  }
  return out;
}

/**
 * What the file stores about how a picture sits in its box (the image object's fit and center options), in words.
 * Empty for other objects and when the file stores neither option.
 */
export function imageFitWords(o: { kind: string; options: Record<string, string> }): string[] {
  if (o.kind !== 'image') return [];
  const out: string[] = [];
  const on = (v: string | undefined): boolean | null => (v === '1' || v === 'true' ? true : v === '0' || v === 'false' ? false : null);
  const scaled = on(o.options['is-scaled']);
  const centered = on(o.options['is-centered']);
  if (scaled != null) out.push(scaled ? 'picture scaled to fit its box' : 'picture kept at its own size');
  if (centered != null) out.push(centered ? 'picture centered' : 'picture not centered');
  return out;
}

/** One sentence about worksheets stored with no height or no width (see `CollapsedSheet`). Empty when there are none. */
export function collapsedWarnings(objects: Array<{ collapsed?: unknown }>, where: 'dashboard' | 'stack'): string[] {
  const n = objects.filter((o) => o.collapsed != null).length;
  if (n === 0) return [];
  return [
    `${n} worksheet${n === 1 ? ' is' : 's are'} stored with no height or no width. Tableau gives a worksheet in a container no space while its filters leave it nothing to show, ` +
      `which is how one sheet is swapped for another. ${n === 1 ? 'It is' : 'They are'} part of the ${where}.`,
  ];
}

/** True for a sentence `hiddenWarnings` writes, so a caller can replace them once buttons are marked. */
export function isHiddenWarning(text: string): boolean {
  return /^\d+ objects? (?:is|are) (?:hidden in the saved file, and|stored as hidden )/.test(text);
}

export function finishVariant(
  canvas: CanvasSize,
  tree: ZoneNode[],
  rawObjects: RawLayoutObject[],
  rawContainers: RawLayoutContainer[],
  extraWarnings: string[] = [],
): LayoutVariant {
  const used = new Set<string>();
  const objects: LayoutObject[] = rawObjects.map((o) => {
    const base = baseSlot(o.kind, o.label, o.legend);
    let slot = base;
    for (let n = 2; used.has(slot); n++) slot = `${base}-${n}`;
    used.add(slot);
    return { ...o, slot, px: toPxRect(o.rect, canvas), pct: toPctRect(o.rect), col12: col12Span(o.rect), order: 0 };
  });
  readingOrder(objects).forEach((o, i) => {
    o.order = i + 1;
  });
  const containers: LayoutContainer[] = rawContainers.map((c) => ({ ...c, px: toPxRect(c.rect, canvas) }));
  return { canvas, tree, objects, containers, diagnostics: computeDiagnostics(objects, canvas, extraWarnings) };
}
