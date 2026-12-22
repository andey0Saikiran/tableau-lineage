import { describe, expect, it } from 'vitest';
import { buildFlow, buildGrid, findBackdrops } from '../src/lib/layoutGeometry';
import { LAYOUT_UNITS } from '../src/lib/layoutTypes';
import type { FlowNode, LayoutFlow, LayoutGrid, LayoutVariant } from '../src/lib/layoutTypes';
import { demoDashboard, makeCanvas, makeVariant } from './helpers/layoutFactory';
import type { ObjectSpec } from './helpers/layoutFactory';

const U = LAYOUT_UNITS;
const SNAP = 120;
const MINGAP = 300;

// Property helpers

function expectContiguous(tracks: { start: number; end: number; share: number }[]) {
  expect(tracks[0].start).toBe(0);
  expect(tracks[tracks.length - 1].end).toBe(U);
  for (let i = 1; i < tracks.length; i++) expect(tracks[i].start).toBe(tracks[i - 1].end);
  expect(tracks.reduce((s, t) => s + t.share, 0)).toBeCloseTo(1, 9);
}

/** Property 1 and 2: tracks tile the canvas, and each placement lands within SNAP of the real box. */
function checkGrid(variant: LayoutVariant, grid: LayoutGrid) {
  expectContiguous(grid.cols);
  expectContiguous(grid.rows);
  for (const p of grid.placements) {
    const o = variant.objects.find((x) => x.id === p.id);
    if (!o) throw new Error('placement without object');
    const x0 = grid.cols[p.colStart - 1].start;
    const x1 = grid.cols[p.colEnd - 2].end;
    const y0 = grid.rows[p.rowStart - 1].start;
    const y1 = grid.rows[p.rowEnd - 2].end;
    expect(Math.abs(x0 - o.rect.x)).toBeLessThanOrEqual(SNAP);
    expect(Math.abs(x1 - (o.rect.x + o.rect.w))).toBeLessThanOrEqual(SNAP);
    expect(Math.abs(y0 - o.rect.y)).toBeLessThanOrEqual(SNAP);
    expect(Math.abs(y1 - (o.rect.y + o.rect.h))).toBeLessThanOrEqual(SNAP);
  }
}

function walk(node: FlowNode, fn: (n: FlowNode) => void) {
  fn(node);
  if (node.type === 'rows' || node.type === 'columns') node.children.forEach((c) => walk(c, fn));
}

/** Property 3: children of every split are contiguous, fill the rect, and their shares add to 1. */
function checkFlowSplits(flow: LayoutFlow) {
  walk(flow.root, (n) => {
    if (n.type !== 'rows' && n.type !== 'columns') return;
    const rows = n.type === 'rows';
    let cursor = rows ? n.rect.y : n.rect.x;
    let total = 0;
    for (const c of n.children) {
      expect(rows ? c.rect.y : c.rect.x).toBe(cursor);
      cursor += rows ? c.rect.h : c.rect.w;
      expect(rows ? c.rect.x : c.rect.y).toBe(rows ? n.rect.x : n.rect.y);
      expect(rows ? c.rect.w : c.rect.h).toBe(rows ? n.rect.w : n.rect.h);
      total += c.share;
    }
    expect(cursor).toBe(rows ? n.rect.y + n.rect.h : n.rect.x + n.rect.w);
    expect(Math.abs(total - 1)).toBeLessThan(1e-9);
  });
}

/** Property 4: when nothing was approximate, a slot's cell is within MINGAP of its real box. */
function checkSlotRects(variant: LayoutVariant, flow: LayoutFlow) {
  if (flow.approximate) return;
  walk(flow.root, (n) => {
    if (n.type !== 'slot') return;
    const o = variant.objects.find((x) => x.slot === n.slot);
    if (!o) throw new Error('slot without object');
    expect(Math.abs(n.rect.x - o.rect.x)).toBeLessThanOrEqual(MINGAP);
    expect(Math.abs(n.rect.y - o.rect.y)).toBeLessThanOrEqual(MINGAP);
    expect(Math.abs(n.rect.x + n.rect.w - (o.rect.x + o.rect.w))).toBeLessThanOrEqual(MINGAP);
    expect(Math.abs(n.rect.y + n.rect.h - (o.rect.y + o.rect.h))).toBeLessThanOrEqual(MINGAP);
  });
}

/** Property 5: every input item appears exactly once, as a slot or inside an unsplittable node. */
function checkEveryItemOnce(flow: LayoutFlow, expected: string[]) {
  const seen: string[] = [];
  walk(flow.root, (n) => {
    if (n.type === 'slot') seen.push(n.slot);
    if (n.type === 'unsplittable') seen.push(...n.slots);
  });
  expect(seen.sort()).toEqual([...expected].sort());
}

function checkAll(variant: LayoutVariant, expectedFlowSlots: string[]) {
  const grid = buildGrid(variant);
  const flow = buildFlow(variant);
  checkGrid(variant, grid);
  checkFlowSplits(flow);
  checkSlotRects(variant, flow);
  checkEveryItemOnce(flow, expectedFlowSlots);
  return { grid, flow };
}

const canvas = makeCanvas(1000, 800);
const box = (label: string, x: number, y: number, w: number, h: number, extra: Partial<ObjectSpec> = {}): ObjectSpec => ({
  label,
  x,
  y,
  w,
  h,
  ...extra,
});
const slots = (v: LayoutVariant) => v.objects.map((o) => o.slot);

const classic = () =>
  makeVariant(canvas, [
    box('Header', 0, 0, 1000, 80, { kind: 'title' }),
    box('Sidebar', 0, 80, 200, 720, { kind: 'filter' }),
    box('Top Left', 200, 80, 400, 360),
    box('Top Right', 600, 80, 400, 360),
    box('Bottom Left', 200, 440, 400, 360),
    box('Bottom Right', 600, 440, 400, 360),
  ]);

const pinwheel = () =>
  makeVariant(canvas, [
    box('North', 0, 0, 600, 300),
    box('East', 600, 0, 400, 500),
    box('South', 400, 500, 600, 300),
    box('West', 0, 300, 400, 500),
    box('Centre', 400, 300, 200, 200),
  ]);

describe('demo dashboard', () => {
  const demo = demoDashboard();
  const { grid, flow } = checkAll(demo, slots(demo));

  it('reads as eight bands, top to bottom, with the parameters padded by a gap', () => {
    expect(flow.source).toBe('tiled');
    expect(flow.approximate).toBe(false);
    expect(flow.columnDepth).toBe(1);
    expect(flow.floating).toEqual([]);
    expect(flow.root.type).toBe('rows');
    if (flow.root.type !== 'rows') return;
    expect(flow.root.share).toBe(1);
    expect(flow.root.children.map((c) => c.type)).toEqual([
      'columns', 'columns', 'slot', 'gap', 'columns', 'gap', 'columns', 'columns',
    ]);
    expect(flow.root.children.map((c) => (c.type === 'rows' || c.type === 'columns' ? c.children.length : 0))).toEqual([
      5, 5, 0, 0, 6, 0, 3, 3,
    ]);
    const cost = flow.root.children[2];
    expect(cost.type === 'slot' && cost.slot).toBe('param-cost-alert-threshold');
    expect(flow.root.children[3].rect.h).toBe(2000);
    expect(flow.root.children[5].rect.h).toBe(1000);
    const paramRow = flow.root.children[1];
    if (paramRow.type !== 'columns') throw new Error('expected columns');
    for (const p of paramRow.children.slice(2)) {
      expect(p.type).toBe('rows');
      expect(p.type === 'rows' && p.children.map((c) => c.type)).toEqual(['slot', 'gap']);
    }
  });

  it('gives a grid that adds up to the 1000 x 800 canvas with nothing moved', () => {
    expect(grid.rows.reduce((s, t) => s + (t.px ?? 0), 0)).toBe(800);
    expect(grid.cols.reduce((s, t) => s + (t.px ?? 0), 0)).toBe(1000);
    expect(grid.maxSnap).toBe(0);
    expect(grid.overlapping).toEqual([]);
    expect(grid.placements).toHaveLength(23);
  });

  it('puts every object back on its own pixel box when you add up the tracks it spans', () => {
    for (const p of grid.placements) {
      const o = demo.objects.find((x) => x.id === p.id);
      if (!o || !o.px) throw new Error('missing px');
      const w = grid.cols.slice(p.colStart - 1, p.colEnd - 1).reduce((s, t) => s + (t.px ?? 0), 0);
      const h = grid.rows.slice(p.rowStart - 1, p.rowEnd - 1).reduce((s, t) => s + (t.px ?? 0), 0);
      const x = grid.cols.slice(0, p.colStart - 1).reduce((s, t) => s + (t.px ?? 0), 0);
      const y = grid.rows.slice(0, p.rowStart - 1).reduce((s, t) => s + (t.px ?? 0), 0);
      expect({ x, y, w, h }).toEqual(o.px);
    }
  });

  it('marks the 8 px and 16 px gaps between bands as empty rows', () => {
    const empties = grid.rows.filter((r) => r.empty).map((r) => r.px);
    expect(empties.sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([8, 16]);
  });
});

describe('classic header, sidebar and 2x2 grid', () => {
  it('is a header row over a sidebar and a 2x2 block, with exact grid lines', () => {
    const v = classic();
    const { grid, flow } = checkAll(v, slots(v));
    expect(flow.root.type).toBe('rows');
    if (flow.root.type !== 'rows') return;
    expect(flow.root.children.map((c) => c.type)).toEqual(['slot', 'columns']);
    expect(grid.cols).toHaveLength(3);
    expect(grid.rows).toHaveLength(3);
    expect(grid.maxSnap).toBe(0);
    expect(flow.notes).toEqual([]);
  });
});

describe('a pinwheel of five boxes', () => {
  it('is kept together as one unsplittable node and the note says how many', () => {
    const v = pinwheel();
    const { flow, grid } = checkAll(v, slots(v));
    expect(flow.root.type).toBe('unsplittable');
    expect(flow.root.type === 'unsplittable' && flow.root.slots).toHaveLength(5);
    expect(flow.notes).toContain('5 objects could not be separated by a straight cut and are kept together.');
    expect(grid.overlapping).toEqual([]);
    expect(grid.cols.map((c) => c.start)).toEqual([0, 40000, 60000]);
  });
});

describe('rows that overlap by 2.5 percent of the height', () => {
  it('splits at the middle of the overlap and says the result is approximate', () => {
    const v = makeVariant(canvas, [box('Upper', 0, 0, 1000, 420), box('Lower', 0, 400, 1000, 400)]);
    const { flow, grid } = checkAll(v, slots(v));
    expect(flow.approximate).toBe(true);
    expect(flow.notes).toContain('Boxes that overlap in the file were split at the middle of their overlap.');
    expect(flow.root.type).toBe('rows');
    if (flow.root.type !== 'rows') return;
    expect(flow.root.children).toHaveLength(2);
    const [a, b] = flow.root.children;
    expect(a.rect.y + a.rect.h).toBe(b.rect.y);
    expect(a.rect.y + a.rect.h).toBe(Math.round((50000 + 52500) / 2));
    expect(grid.overlapping).toEqual(['sheet-upper', 'sheet-lower']);
  });
});

describe('edges that differ by a few units', () => {
  it('snaps near-equal edges onto one line, never moving the canvas edges', () => {
    const v = makeVariant(makeCanvas(null, null, 'automatic'), [
      { label: 'Left', x: 0, y: 0, w: 50040, h: 100000 },
      { label: 'Right', x: 49990, y: 0, w: 50010, h: 99950 },
    ]);
    const { grid, flow } = checkAll(v, slots(v));
    expect(grid.cols.map((c) => [c.start, c.end])).toEqual([
      [0, 49990],
      [49990, 100000],
    ]);
    expect(grid.rows).toHaveLength(1);
    expect(grid.rows[0].end).toBe(U);
    expect(grid.maxSnap).toBe(50);
    expect(grid.cols[0].px).toBeNull();
    expect(flow.approximate).toBe(false);
  });

  it('picks the line most edges already share', () => {
    const v = makeVariant(makeCanvas(null, null, 'automatic'), [
      { label: 'A', x: 0, y: 0, w: 30000, h: 50000 },
      { label: 'B', x: 0, y: 50000, w: 30050, h: 50000 },
      { label: 'C', x: 30000, y: 0, w: 70000, h: 50000 },
      { label: 'D', x: 30050, y: 50000, w: 69950, h: 50000 },
    ]);
    const grid = buildGrid(v);
    expect(grid.cols.map((c) => c.start)).toEqual([0, 30000]);
    expect(grid.maxSnap).toBe(50);
  });

  it('gives a sliver thinner than the snap distance one track', () => {
    const v = makeVariant(makeCanvas(null, null, 'automatic'), [
      { label: 'Rule', x: 0, y: 0, w: 100000, h: 60 },
      { label: 'Body', x: 0, y: 60, w: 100000, h: 99940 },
    ]);
    const grid = buildGrid(v);
    expect(grid.rows).toHaveLength(1);
    expect(grid.placements.map((p) => [p.rowStart, p.rowEnd])).toEqual([
      [1, 2],
      [1, 2],
    ]);
  });
});

describe('floating objects over a background picture', () => {
  const v = () =>
    makeVariant(canvas, [
      box('Backdrop', 0, 0, 1000, 800, { kind: 'image', image: 'bg.png' }),
      box('Revenue', 50, 50, 400, 300, { floating: true }),
      box('Costs', 500, 50, 400, 300, { floating: true }),
      box('Region', 50, 400, 200, 56, { kind: 'filter', floating: true }),
    ]);

  it('leaves the picture out of the flow and builds the rows from the floating objects', () => {
    const variant = v();
    expect(findBackdrops(variant)).toEqual(['image-backdrop']);
    const { flow } = checkAll(variant, ['sheet-revenue', 'sheet-costs', 'filter-region']);
    expect(flow.source).toBe('all');
    expect(flow.backdrops).toEqual(['image-backdrop']);
    expect(flow.floating).toEqual([]);
    expect(flow.notes).toEqual([
      'This dashboard is laid out mostly with floating objects, so the rows and columns were worked out from positions.',
      '1 background object sits behind others and is left out of the rows and columns.',
    ]);
  });
});

describe('a single object smaller than the canvas', () => {
  it('is surrounded by gaps on all four sides', () => {
    const v = makeVariant(canvas, [box('Lonely', 300, 200, 400, 400)]);
    const { flow, grid } = checkAll(v, ['sheet-lonely']);
    expect(flow.root.type).toBe('rows');
    if (flow.root.type !== 'rows') return;
    expect(flow.root.children.map((c) => c.type)).toEqual(['gap', 'columns', 'gap']);
    const middle = flow.root.children[1];
    expect(middle.type === 'columns' && middle.children.map((c) => c.type)).toEqual(['gap', 'slot', 'gap']);
    expect(grid.cols.map((c) => c.empty)).toEqual([true, false, true]);
    expect(grid.rows.map((r) => r.empty)).toEqual([true, false, true]);
  });
});

describe('an empty layout', () => {
  it('has one empty track per axis and a single gap', () => {
    const v = makeVariant(canvas, []);
    const { grid, flow } = checkAll(v, []);
    expect(grid.cols).toHaveLength(1);
    expect(grid.rows).toHaveLength(1);
    expect(grid.cols[0].empty).toBe(true);
    expect(grid.placements).toEqual([]);
    expect(flow.root.type).toBe('gap');
    expect(flow.source).toBe('tiled');
    expect(flow.columnDepth).toBe(0);
  });
});

describe('floating objects over a tiled layout', () => {
  it('reports what each float sits over', () => {
    const v = makeVariant(canvas, [
      box('Left', 0, 0, 500, 800),
      box('Right', 500, 0, 500, 800),
      box('Tip', 100, 100, 80, 40, { kind: 'text', text: 'tip', floating: true }),
      box('Far', 700, 300, 40, 40, { kind: 'text', text: 'x', floating: true }),
    ]);
    const flow = buildFlow(v);
    expect(flow.source).toBe('tiled');
    expect(flow.floating.map((f) => f.over)).toEqual(['sheet-left', 'sheet-right']);
  });

  it('says null when a float sits over a gap', () => {
    const v = makeVariant(canvas, [
      box('Body', 0, 0, 1000, 400),
      box('Badge', 450, 600, 100, 50, { kind: 'text', text: 'new', floating: true }),
    ]);
    const flow = buildFlow(v);
    expect(flow.floating[0].over).toBeNull();
  });
});

describe('hidden and zero-size objects', () => {
  it('ignores them in both the grid and the flow', () => {
    const v = makeVariant(canvas, [
      box('Shown', 0, 0, 1000, 800),
      box('Gone', 0, 0, 500, 400, { hidden: true }),
      box('Flat', 0, 0, 0, 400),
    ]);
    expect(buildGrid(v).placements.map((p) => p.slot)).toEqual(['sheet-shown']);
    expect(buildFlow(v).root.type).toBe('slot');
  });
});

describe('findBackdrops', () => {
  it('counts an empty text box like a blank panel, and needs two objects under it', () => {
    const v = makeVariant(canvas, [
      box('Panel', 0, 0, 1000, 800, { kind: 'text', text: '  ' }),
      box('One', 100, 100, 100, 100),
      box('Small', 300, 300, 100, 100, { kind: 'blank' }),
      box('Two', 500, 500, 100, 100),
    ]);
    expect(findBackdrops(v)).toEqual(['text-panel']);
  });

  it('does not treat a worksheet or a one-object panel as a backdrop', () => {
    const v = makeVariant(canvas, [box('Big', 0, 0, 1000, 800), box('In', 100, 100, 100, 100, { kind: 'blank' })]);
    expect(findBackdrops(v)).toEqual([]);
  });
});

describe('termination', () => {
  it('finishes on identical boxes stacked on each other', () => {
    const v = makeVariant(canvas, [box('A', 0, 0, 1000, 800), box('B', 0, 0, 1000, 800), box('C', 0, 0, 1000, 800)]);
    expect(buildFlow(v).root.type).toBe('unsplittable');
    expect(buildGrid(v).overlapping).toHaveLength(3);
  });

  it('finishes on a mesh of 200 overlapping boxes and still places each one once', () => {
    const specs: ObjectSpec[] = [];
    for (let i = 0; i < 200; i++) specs.push(box(`Cell ${i}`, (i % 20) * 40, Math.floor(i / 20) * 70, 70, 120));
    const v = makeVariant(canvas, specs);
    const flow = buildFlow(v);
    checkEveryItemOnce(flow, slots(v));
    checkFlowSplits(flow);
  });
});
