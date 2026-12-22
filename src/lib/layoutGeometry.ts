// Layout geometry: the tiled objects of one layout variant as a flat CSS grid
// (exact, for targets that have a grid) and as nested rows and columns (for
// targets that do not). Pure functions of a LayoutVariant; no XML in here.
// Everything is done on integer layout units (LAYOUT_UNITS per axis).

import { coverage, intersection, readingOrder, rectArea } from './layoutCore';
import { LAYOUT_UNITS } from './layoutTypes';
import type {
  FlowGap,
  FlowNode,
  FlowSplit,
  FloatAnchor,
  GridPlacement,
  GridTrack,
  LayoutFlow,
  LayoutGrid,
  LayoutObject,
  LayoutVariant,
  UnitRect,
} from './layoutTypes';

const U = LAYOUT_UNITS;
/** Edges closer than this are treated as the same line (about 0.12% of the canvas). */
const SNAP = 120;
/** Empty space at least this big becomes a gap of its own (about 0.3% of the canvas). */
const MINGAP = 300;
/** Cut tolerances, tried in order. Larger ones split boxes that overlap a little in the file. */
const TOLERANCES = [150, 1500, 3000];
/** Overlap in the file bigger than this makes a cut approximate. */
const REAL_OVERLAP = 150;

const isVisible = (o: LayoutObject): boolean => !o.hidden && o.rect.w > 0 && o.rect.h > 0;

// ── Grid ─────────────────────────────────────────────────────────────────────

interface Snapped {
  /** Snapped line value for every distinct input value. */
  map: Map<number, number>;
  lines: number[];
  maxMove: number;
}

/** Cluster the edge values on one axis and pick one line per cluster. */
function snapAxis(edges: number[]): Snapped {
  const votes = new Map<number, number>();
  for (const e of edges) votes.set(e, (votes.get(e) ?? 0) + 1);
  const values = [...new Set([0, U, ...edges])].sort((a, b) => a - b);

  const map = new Map<number, number>();
  const lines: number[] = [];
  let maxMove = 0;
  let i = 0;
  while (i < values.length) {
    const first = values[i];
    const cluster: number[] = [];
    while (i < values.length && values[i] - first <= SNAP) {
      cluster.push(values[i]);
      i++;
    }
    let line: number;
    if (cluster.includes(0)) line = 0;
    else if (cluster.includes(U)) line = U;
    else {
      line = cluster[0];
      let best = -1;
      for (const v of cluster) {
        const n = votes.get(v) ?? 0;
        if (n > best) {
          best = n;
          line = v;
        }
      }
    }
    lines.push(line);
    for (const v of cluster) {
      map.set(v, line);
      if (votes.has(v)) maxMove = Math.max(maxMove, Math.abs(v - line));
    }
  }
  return { map, lines, maxMove };
}

function makeTracks(lines: number[], size: number | null, used: boolean[]): GridTrack[] {
  const tracks: GridTrack[] = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    const start = lines[i];
    const end = lines[i + 1];
    tracks.push({
      start,
      end,
      share: (end - start) / U,
      px: size == null ? null : Math.round((end * size) / U) - Math.round((start * size) / U),
      empty: !used[i],
    });
  }
  return tracks;
}

const clampUnit = (v: number): number => Math.min(U, Math.max(0, v));

/** The tiled, visible objects as one grid. Every object edge is a line, snapped when edges nearly agree. */
export function buildGrid(variant: LayoutVariant): LayoutGrid {
  const input = variant.objects.filter((o) => !o.floating && isVisible(o));
  if (input.length === 0) {
    return {
      cols: makeTracks([0, U], variant.canvas.width, [false]),
      rows: makeTracks([0, U], variant.canvas.height, [false]),
      placements: [],
      maxSnap: 0,
      overlapping: [],
    };
  }

  const xs = input.flatMap((o) => [clampUnit(o.rect.x), clampUnit(o.rect.x + o.rect.w)]);
  const ys = input.flatMap((o) => [clampUnit(o.rect.y), clampUnit(o.rect.y + o.rect.h)]);
  const sx = snapAxis(xs);
  const sy = snapAxis(ys);

  const colUsed: boolean[] = sx.lines.slice(1).map(() => false);
  const rowUsed: boolean[] = sy.lines.slice(1).map(() => false);

  const span = (s: Snapped, a: number, b: number): [number, number] => {
    let start = s.lines.indexOf(s.map.get(clampUnit(a)) ?? 0);
    let end = s.lines.indexOf(s.map.get(clampUnit(b)) ?? 0);
    // An object thinner than the snap distance still gets one track.
    start = Math.max(0, Math.min(start, s.lines.length - 2));
    if (end <= start) end = start + 1;
    return [start, end];
  };

  const placements: GridPlacement[] = input.map((o) => {
    const [c0, c1] = span(sx, o.rect.x, o.rect.x + o.rect.w);
    const [r0, r1] = span(sy, o.rect.y, o.rect.y + o.rect.h);
    for (let c = c0; c < c1; c++) colUsed[c] = true;
    for (let r = r0; r < r1; r++) rowUsed[r] = true;
    return { slot: o.slot, id: o.id, colStart: c0 + 1, colEnd: c1 + 1, rowStart: r0 + 1, rowEnd: r1 + 1 };
  });

  const overlapping = new Set<string>();
  for (let a = 0; a < input.length; a++) {
    for (let b = a + 1; b < input.length; b++) {
      const hit = intersection(input[a].rect, input[b].rect);
      if (hit && hit.w > SNAP && hit.h > SNAP) {
        overlapping.add(input[a].slot);
        overlapping.add(input[b].slot);
      }
    }
  }

  return {
    cols: makeTracks(sx.lines, variant.canvas.width, colUsed),
    rows: makeTracks(sy.lines, variant.canvas.height, rowUsed),
    placements,
    maxSnap: Math.max(sx.maxMove, sy.maxMove),
    overlapping: input.filter((o) => overlapping.has(o.slot)).map((o) => o.slot),
  };
}

// ── Backdrops ────────────────────────────────────────────────────────────────

/** Visible background objects (a picture or blank panel) that sit behind at least two other visible objects. */
export function findBackdrops(variant: LayoutVariant): string[] {
  const visible = variant.objects.filter(isVisible);
  const out: string[] = [];
  for (const o of visible) {
    const plain = o.kind === 'image' || o.kind === 'blank' || (o.kind === 'text' && (o.text == null || o.text.trim() === ''));
    if (!plain) continue;
    let inside = 0;
    for (const other of visible) {
      if (other === o) continue;
      const cx = other.rect.x + other.rect.w / 2;
      const cy = other.rect.y + other.rect.h / 2;
      if (cx >= o.rect.x && cx <= o.rect.x + o.rect.w && cy >= o.rect.y && cy <= o.rect.y + o.rect.h) inside++;
      if (inside >= 2) break;
    }
    if (inside >= 2) out.push(o.slot);
  }
  return out;
}

// ── Flow ─────────────────────────────────────────────────────────────────────

interface Item {
  slot: string;
  id: string;
  rect: UnitRect;
}

type Axis = 'rows' | 'columns';

interface Interval {
  item: Item;
  start: number;
  end: number;
}

interface Run {
  /** Axis-direction extent of the child, region edges included. */
  start: number;
  end: number;
  node: 'gap' | Item[];
}

interface FlowState {
  approximate: boolean;
  unsplittable: number;
}

const startOf = (r: UnitRect, axis: Axis): number => (axis === 'rows' ? r.y : r.x);
const sizeOf = (r: UnitRect, axis: Axis): number => (axis === 'rows' ? r.h : r.w);

function withExtent(region: UnitRect, axis: Axis, start: number, end: number): UnitRect {
  return axis === 'rows'
    ? { x: region.x, y: start, w: region.w, h: end - start }
    : { x: start, y: region.y, w: end - start, h: region.h };
}

function gapNode(rect: UnitRect, share: number): FlowGap {
  return { type: 'gap', rect, share };
}

/** Split along one axis at one tolerance, or null when there is nothing to split. */
function trySplit(items: Item[], region: UnitRect, axis: Axis, tol: number, state: FlowState): Run[] | null {
  const rStart = startOf(region, axis);
  const rEnd = rStart + sizeOf(region, axis);

  const intervals: (Interval & { sStart: number; sEnd: number })[] = items.map((item) => {
    const start = Math.max(rStart, startOf(item.rect, axis));
    const end = Math.max(start, Math.min(rEnd, startOf(item.rect, axis) + sizeOf(item.rect, axis)));
    const t = Math.max(0, Math.min(tol, Math.floor((end - start) / 2) - 1));
    return { item, start, end, sStart: start + t, sEnd: end - t };
  });
  const order = intervals.map((iv, i) => ({ iv, i })).sort((a, b) => a.iv.sStart - b.iv.sStart || a.i - b.i);

  interface Group {
    members: Interval[];
    maxShrunkEnd: number;
    start: number;
    end: number;
  }
  const groups: Group[] = [];
  for (const { iv } of order) {
    const g = groups[groups.length - 1];
    if (g && iv.sStart < g.maxShrunkEnd) {
      g.members.push(iv);
      g.maxShrunkEnd = Math.max(g.maxShrunkEnd, iv.sEnd);
      g.start = Math.min(g.start, iv.start);
      g.end = Math.max(g.end, iv.end);
    } else {
      groups.push({ members: [iv], maxShrunkEnd: iv.sEnd, start: iv.start, end: iv.end });
    }
  }

  const lead = groups[0].start - rStart;
  const trail = rEnd - groups[groups.length - 1].end;
  if (groups.length < 2 && lead < MINGAP && trail < MINGAP) return null;

  const runs: Run[] = [];
  let cursor = rStart;
  if (lead >= MINGAP) {
    runs.push({ start: rStart, end: groups[0].start, node: 'gap' });
    cursor = groups[0].start;
  }
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    let end: number;
    const next: Group | undefined = groups[i + 1];
    if (next) {
      const a = g.end;
      const b = next.start;
      if (b - a >= MINGAP) {
        end = a;
        runs.push({ start: cursor, end, node: g.members.map((m) => m.item) });
        runs.push({ start: a, end: b, node: 'gap' });
        cursor = b;
        continue;
      }
      end = Math.min(rEnd, Math.max(cursor, Math.round((a + b) / 2)));
      if (a - b > REAL_OVERLAP) state.approximate = true;
    } else if (trail >= MINGAP) {
      end = g.end;
    } else {
      end = rEnd;
    }
    runs.push({ start: cursor, end, node: g.members.map((m) => m.item) });
    cursor = end;
  }
  if (trail >= MINGAP) runs.push({ start: cursor, end: rEnd, node: 'gap' });
  return runs;
}

function cut(items: Item[], region: UnitRect, firstAxis: Axis, parent: { count: number; region: UnitRect } | null, state: FlowState): FlowNode {
  if (items.length === 0) return gapNode(region, 1);

  const sameAsParent =
    parent != null &&
    parent.count === items.length &&
    parent.region.x === region.x &&
    parent.region.y === region.y &&
    parent.region.w === region.w &&
    parent.region.h === region.h;

  if (!sameAsParent) {
    const other: Axis = firstAxis === 'rows' ? 'columns' : 'rows';
    for (const tol of TOLERANCES) {
      for (const axis of [firstAxis, other]) {
        const runs = trySplit(items, region, axis, tol, state);
        if (!runs) continue;
        const total = sizeOf(region, axis);
        const nextAxis: Axis = axis === 'rows' ? 'columns' : 'rows';
        const children: FlowNode[] = runs.map((run) => {
          const rect = withExtent(region, axis, run.start, run.end);
          const share = total > 0 ? (run.end - run.start) / total : 0;
          if (run.node === 'gap') return gapNode(rect, share);
          const child = cut(run.node, rect, nextAxis, { count: items.length, region }, state);
          child.share = share;
          return child;
        });
        const split: FlowSplit = { type: axis, rect: region, share: 1, children };
        return split;
      }
    }
  }

  if (items.length === 1) {
    return { type: 'slot', rect: region, share: 1, slot: items[0].slot, id: items[0].id };
  }
  state.unsplittable += items.length;
  const ordered = readingOrder(items.map((it) => ({ rect: it.rect, slot: it.slot }))).map((it) => it.slot);
  return { type: 'unsplittable', rect: region, share: 1, slots: ordered };
}

function columnDepthOf(node: FlowNode): number {
  if (node.type !== 'rows' && node.type !== 'columns') return 0;
  let deepest = 0;
  for (const c of node.children) deepest = Math.max(deepest, columnDepthOf(c));
  return deepest + (node.type === 'columns' ? 1 : 0);
}

/** The visible layout as nested rows and columns. */
export function buildFlow(variant: LayoutVariant): LayoutFlow {
  const backdrops = findBackdrops(variant);
  const visible = variant.objects.filter((o) => isVisible(o) && !backdrops.includes(o.slot));
  const tiled = visible.filter((o) => !o.floating);
  const floats = visible.filter((o) => o.floating);

  let source: 'tiled' | 'all' = 'tiled';
  if (tiled.length === 0) {
    source = floats.length > 0 ? 'all' : 'tiled';
  } else if (floats.length > 0) {
    const cov = coverage(tiled.map((o) => o.rect));
    // When coverage cannot be measured (too many boxes), trust the tiled layout.
    if (cov && cov.union * 2 < U * U) source = 'all';
  }

  const chosen = source === 'tiled' ? tiled : [...tiled, ...floats];
  const items: Item[] = chosen.map((o) => ({ slot: o.slot, id: o.id, rect: o.rect }));
  const state: FlowState = { approximate: false, unsplittable: 0 };
  const root = cut(items, { x: 0, y: 0, w: U, h: U }, 'rows', null, state);
  root.share = 1;

  const floating: FloatAnchor[] = [];
  if (source === 'tiled') {
    for (const f of floats) {
      const cx = f.rect.x + f.rect.w / 2;
      const cy = f.rect.y + f.rect.h / 2;
      let over: LayoutObject | null = null;
      for (const t of tiled) {
        if (cx < t.rect.x || cx > t.rect.x + t.rect.w || cy < t.rect.y || cy > t.rect.y + t.rect.h) continue;
        if (!over || rectArea(t.rect) < rectArea(over.rect)) over = t;
      }
      floating.push({ slot: f.slot, id: f.id, over: over ? over.slot : null });
    }
  }

  const notes: string[] = [];
  if (source === 'all') {
    notes.push('This dashboard is laid out mostly with floating objects, so the rows and columns were worked out from positions.');
  }
  if (state.approximate) notes.push('Boxes that overlap in the file were split at the middle of their overlap.');
  if (state.unsplittable > 0) {
    notes.push(`${state.unsplittable} objects could not be separated by a straight cut and are kept together.`);
  }
  if (backdrops.length > 0) {
    notes.push(
      backdrops.length === 1
        ? '1 background object sits behind others and is left out of the rows and columns.'
        : `${backdrops.length} background objects sit behind others and are left out of the rows and columns.`,
    );
  }

  return { root, source, floating, backdrops, columnDepth: columnDepthOf(root), approximate: state.approximate, notes };
}
