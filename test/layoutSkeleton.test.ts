import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  TODO_MARKER_PATTERN,
  jsString,
  pyString,
  renderSkeleton,
  safeComment,
  todoMarker,
} from '../src/lib/layoutSkeleton';
import { buildFlow, findBackdrops } from '../src/lib/layoutGeometry';
import { demoDashboard, makeCanvas, makeVariant } from './helpers/layoutFactory';
import type { ObjectSpec } from './helpers/layoutFactory';
import type { BriefPlatform, FlowNode, LayoutVariant, SkeletonFramework } from '../src/lib/layoutTypes';

const FRAMEWORKS: SkeletonFramework[] = ['html', 'react', 'dash', 'streamlit'];
const canvas = makeCanvas(1000, 800);

const codeOf = (v: LayoutVariant, fw: SkeletonFramework, platform?: BriefPlatform): string =>
  renderSkeleton('Test dashboard', v, fw, { platform }).files[0].code;

const markersOf = (code: string): string[] =>
  [...code.matchAll(new RegExp(TODO_MARKER_PATTERN, 'g'))].map((m) => m[1]);

/** The code with comments removed, to prove a slot id sits in real code and not only in a comment. */
function withoutComments(code: string, fw: SkeletonFramework): string {
  if (fw === 'html') return code.replace(/<!--[\s\S]*?-->/g, '');
  if (fw === 'react') return code.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/^\s*\/\/.*$/gm, '');
  return code.replace(/^\s*#.*$/gm, '');
}

const box = (label: string, x: number, y: number, w: number, h: number, extra: Partial<ObjectSpec> = {}): ObjectSpec => ({
  label,
  x,
  y,
  w,
  h,
  ...extra,
});

function countColumns(node: FlowNode): number {
  if (node.type !== 'rows' && node.type !== 'columns') return 0;
  return (node.type === 'columns' ? 1 : 0) + node.children.reduce((n, c) => n + countColumns(c), 0);
}

function gridSum(code: string, prop: string): number {
  const m = code.match(new RegExp(`${prop}: ([0-9fr ]+);`));
  expect(m).not.toBeNull();
  return (m ? m[1] : '')
    .trim()
    .split(' ')
    .reduce((sum, t) => sum + Number(t.replace('fr', '')), 0);
}

const python = (() => {
  try {
    return spawnSync('python3', ['-I', '-c', 'import sys'], { encoding: 'utf8' }).status === 0;
  } catch {
    return false;
  }
})();
const pyIt = python ? it : it.skip;

/** Runs a Python snippet on a temp copy of the code. Returns stdout, or throws with stderr. */
function runPython(code: string, args: string[], script?: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-skeleton-'));
  try {
    const file = path.join(dir, 'app.py');
    fs.writeFileSync(file, code, 'utf8');
    const argv = script ? ['-I', '-c', script, file] : ['-I', ...args, file];
    const r = spawnSync('python3', argv, { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr || 'python failed');
    return r.stdout;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const demo = demoDashboard();
const demoSlots = demo.objects.map((o) => o.slot);

describe('text safety helpers', () => {
  it('builds a marker that the published pattern captures', () => {
    expect(todoMarker('sheet-a')).toBe('TODO(tableau-lineage:sheet-a)');
    const m = todoMarker('sheet-a').match(new RegExp(TODO_MARKER_PATTERN));
    expect(m?.[1]).toBe('sheet-a');
  });

  it('writes a Python literal that is one ASCII line whatever the text holds', () => {
    const lit = pyString('a"b\\c\nd\te\u0000f \u00e9 \u6771 \u{1F600}');
    expect(lit).toBe('"a\\"b\\\\c\\nd\\te\\u0000f \\u00e9 \\u6771 \\U0001f600"');
    expect(lit).not.toMatch(/[^\x20-\x7e]/);
    expect(pyString('"""x"""')).toBe('"\\"\\"\\"x\\"\\"\\""');
  });

  it('writes a JavaScript literal that can never close a script tag', () => {
    const lit = jsString('</script><b>"x"\\ \u{1F600}\u2028');
    expect(lit).not.toContain('<');
    expect(lit).toContain('\\u003c/script>');
    expect(lit).toContain('\\ud83d\\ude00');
    expect(lit).not.toMatch(/[^\x20-\x7e]/);
  });

  it('makes a comment safe: one line, no comment closers, at most 120 characters', () => {
    expect(safeComment('a\n  b\t\tc')).toBe('a b c');
    expect(safeComment('x */ y /* z --> w <!-- v {/* u')).not.toMatch(/\*\/|\/\*|-->|<!--/);
    expect(safeComment('*' + '*/' + '/')).not.toContain('*/');
    expect(safeComment('a'.repeat(300)).length).toBe(120);
    expect(safeComment('<script>x</script>').toLowerCase()).not.toContain('<script');
    expect(safeComment('  padded  ')).toBe('padded');
  });

  it('never lets workbook text forge a marker', () => {
    const forged = 'TODO(tableau-lineage:evil)';
    for (const out of [safeComment(forged), pyString(forged), jsString(forged)]) {
      expect(out).not.toContain('TODO(tableau-lineage:');
    }
    // Removing a comment closer from inside the text must not rebuild the marker either.
    expect(safeComment('TODO(tableau-lineage*/:evil)')).not.toContain('TODO(tableau-lineage:');
  });
});

describe.each(FRAMEWORKS)('%s skeleton of the demo dashboard', (fw) => {
  const code = codeOf(demo, fw);

  it('has exactly one real element and one marker for each of the 23 objects', () => {
    expect(demoSlots).toHaveLength(23);
    const real = withoutComments(code, fw);
    const found = markersOf(code);
    for (const slot of demoSlots) {
      expect(real, slot).toContain(slot);
      expect(found.filter((s) => s === slot), slot).toHaveLength(1);
    }
    expect(found).toHaveLength(23);
  });

  it('tells the reader to keep the slot ids and delete each marker line', () => {
    expect(code).toContain('Keep the slot ids');
    expect(code).toContain('Delete each marker line');
  });
});

describe('known lines of the demo dashboard', () => {
  it('streamlit: a sheet container, a multi-select and a slider', () => {
    const code = codeOf(demo, 'streamlit');
    expect(code).toContain('with st.container(key="sheet-total-patients", height=96):');
    expect(code).toContain('st.multiselect("cancer_type", options=[], key="filter-cancer-type")');
    expect(code).toContain(
      'st.slider("Survival Target (Months)", min_value=0, max_value=100, key="param-survival-target-months")',
    );
  });

  it('dash: a graph, a multi dropdown and a slider', () => {
    const code = codeOf(demo, 'dash');
    expect(code).toContain(
      'dcc.Graph(id="sheet-total-patients-graph", responsive=True, style={"width": "100%", "height": "100%"}),',
    );
    expect(code).toContain('dcc.Dropdown(id="filter-cancer-type-input", options=[], multi=True),');
    expect(code).toContain('dcc.Slider(id="param-survival-target-months-input", min=0, max=100),');
    expect(code).toContain('html.Div(id="filter-cancer-type", style={"gridColumn": "1 / 3", "gridRow": "1 / 2"}');
  });

  it('html: an empty sheet div, a multiple select and a range input', () => {
    const code = codeOf(demo, 'html');
    expect(code).toContain('<div id="sheet-total-patients" class="tile" style="grid-column: 1 / 2; grid-row: 6 / 7"></div>');
    expect(code).toContain('<select id="filter-cancer-type-input" multiple></select>');
    expect(code).toContain('<input id="param-survival-target-months-input" type="range" min="0" max="100">');
    expect(code).toContain('.tile { min-width: 0; min-height: 0; overflow: hidden; }');
  });

  it('react: a div with id and data-slot, a multiple select and a range input', () => {
    const code = codeOf(demo, 'react');
    expect(code).toContain('<div id="sheet-total-patients" data-slot="sheet-total-patients" style={{ gridColumn: "1 / 2", gridRow: "6 / 7" }} />');
    expect(code).toContain('<select id="filter-cancer-type-input" multiple />');
    expect(code).toContain('<input id="param-survival-target-months-input" type="range" min={0} max={100} />');
    expect(code).toContain('export default function Dashboard() {');
    expect(code).not.toMatch(/^import /m);
  });

  it('streamlit: one st.columns per columns node, the first row is five columns of 200', () => {
    const code = codeOf(demo, 'streamlit');
    const calls = code.match(/st\.columns\(/g) ?? [];
    expect(calls.length).toBe(countColumns(buildFlow(demo).root));
    expect(calls.length).toBeGreaterThan(0);
    expect(code.match(/st\.columns\(\[[^\]]*\]\)/)?.[0]).toBe('st.columns([200, 200, 200, 200, 200])');
    const vars = [...code.matchAll(/^(\s*)(cols_\w+) = st\.columns/gm)].map((m) => m[2]);
    expect(new Set(vars).size).toBe(vars.length);
  });

  it('streamlit: a 16 px gap becomes a spacer and an 8 px gap becomes nothing', () => {
    const code = codeOf(demo, 'streamlit');
    expect(code).toContain('st.container(height=16)');
    expect(code).not.toContain('st.container(height=8)');
    expect(code).toContain('Gap of 16 px');
  });

  it('html: the grid tracks add up to the canvas, 1000 wide and 800 high', () => {
    const code = codeOf(demo, 'html');
    expect(gridSum(code, 'grid-template-columns')).toBe(1000);
    expect(gridSum(code, 'grid-template-rows')).toBe(800);
    expect(code).toContain('width: 1000px; height: 800px');
  });
});

describe('canvas sizing and a layout with no pixel size', () => {
  const two = (c: ReturnType<typeof makeCanvas>, unitScale: boolean): LayoutVariant =>
    makeVariant(c, [
      box('Left', 0, 0, unitScale ? 50000 : 500, unitScale ? 100000 : 800),
      box('Right', unitScale ? 50000 : 500, 0, unitScale ? 50000 : 500, unitScale ? 100000 : 800),
    ]);

  it('automatic sizing uses 100% width, 100vh and fr shares of 1000', () => {
    const v = two(makeCanvas(null, null, 'automatic'), true);
    const html = codeOf(v, 'html');
    expect(html).toContain('width: 100%; height: 100vh');
    expect(html).toContain('grid-template-columns: 500fr 500fr');
    expect(html).toContain('grid-template-rows: 1000fr');
    expect(codeOf(v, 'react')).toContain('gridTemplateColumns: "500fr 500fr"');
    expect(codeOf(v, 'dash')).toContain('"height": "100vh"');
    const st = codeOf(v, 'streamlit');
    expect(st).toContain('st.columns([500, 500])');
    expect(st).not.toMatch(/height=\d/);
  });

  it('fixed sizing writes pixels, range writes min and max, vscroll writes a height only when known', () => {
    const range = { ...makeCanvas(1000, 800, 'range'), minWidth: 600, minHeight: 400, maxWidth: 1000, maxHeight: 800 };
    const html = codeOf(two(range, false), 'html');
    expect(html).toContain('width: 100%; min-width: 600px; max-width: 1000px; min-height: 400px; max-height: 800px');
    const vscroll = codeOf(two(makeCanvas(1000, 800, 'vscroll'), false), 'html');
    expect(vscroll).toContain('width: 100%; height: 800px');
    const vNoHeight = codeOf(two({ ...makeCanvas(1000, null, 'vscroll'), height: null }, false), 'html');
    expect(vNoHeight).toContain('width: 100%; grid-template-columns');
  });

  it('writes a zero pixel track as 0fr', () => {
    const v = makeVariant(canvas, [box('Edge', 0, 0, 500, 800), box('Sliver', 500, 0, 500, 800)]);
    const code = codeOf(v, 'html');
    expect(code).not.toMatch(/ -\d/);
    expect(gridSum(code, 'grid-template-columns')).toBe(1000);
  });
});

describe('floating objects', () => {
  const v = makeVariant(canvas, [
    box('Left chart', 0, 0, 500, 800),
    box('Right chart', 500, 0, 500, 800),
    box('Note', 100, 100, 200, 80, { kind: 'text', text: 'Floating note', floating: true }),
  ]);
  const slots = v.objects.map((o) => o.slot);

  it.each(['html', 'react', 'dash'] as const)('%s: positions it absolutely in percent, after the tiled objects', (fw) => {
    const code = codeOf(v, fw);
    const note = v.objects[2];
    expect(note.pct).toEqual({ x: 10, y: 12.5, w: 20, h: 10 });
    expect(code).toMatch(/position"?: ?"?absolute/);
    expect(code).toContain('10.00%');
    expect(code).toContain('12.50%');
    expect(code.indexOf(note.slot)).toBeGreaterThan(code.indexOf(v.objects[1].slot));
    expect(renderSkeleton('d', v, fw).notes).toContain('1 floating object is positioned absolutely, in percent of the canvas.');
    for (const s of slots) expect(markersOf(code).filter((m) => m === s)).toHaveLength(1);
  });

  it('streamlit: puts it after the main layout with a note on what it sits over', () => {
    const code = codeOf(v, 'streamlit');
    expect(code).toContain('Streamlit cannot overlay objects');
    expect(code).toContain(`${v.objects[2].slot} floats over ${v.objects[0].slot}`);
    expect(code).toContain('left 10.00%, top 12.50%, width 20.00%, height 10.00%');
    expect(code.indexOf('Streamlit cannot overlay')).toBeGreaterThan(code.indexOf(v.objects[1].slot));
    expect(markersOf(code).sort()).toEqual([...slots].sort());
  });

  it('a layout of only floating objects still places every one', () => {
    const only = makeVariant(canvas, [
      box('One', 0, 0, 400, 400, { floating: true }),
      box('Two', 400, 400, 400, 400, { floating: true }),
    ]);
    for (const fw of FRAMEWORKS) {
      const code = codeOf(only, fw);
      expect(markersOf(code).sort()).toEqual(only.objects.map((o) => o.slot).sort());
      expect(withoutComments(code, fw)).toContain('sheet-two');
    }
  });
});

describe('hidden objects', () => {
  const v = makeVariant(canvas, [
    box('Visible chart', 0, 0, 1000, 800),
    box('Secret chart', 0, 0, 500, 400, { hidden: true }),
    box('Secret filter', 500, 0, 200, 50, { hidden: true, kind: 'filter', control: 'dropdown', field: 'Secret filter' }),
  ]);

  it.each(['html', 'react', 'dash'] as const)('%s: a hidden container at the end holds them', (fw) => {
    const code = codeOf(v, fw);
    expect(code).toContain('Hidden in the saved file: collapsed or switched off by a show/hide control');
    expect(code).toMatch(/display"?: ?"?none"?/);
    const after = code.slice(code.indexOf('Hidden in the saved file'));
    expect(after).toContain('sheet-secret-chart');
    expect(after).toContain('filter-secret-filter');
    expect(after).not.toContain('sheet-visible-chart');
    expect(markersOf(code)).toHaveLength(3);
  });

  it('streamlit: an expander that is closed by default', () => {
    const code = codeOf(v, 'streamlit');
    expect(code).toContain('with st.expander("Hidden by default", expanded=False):');
    const after = code.slice(code.indexOf('with st.expander'));
    expect(after).toContain('key="sheet-secret-chart"');
    expect(after).toContain('key="filter-secret-filter"');
    expect(markersOf(code)).toHaveLength(3);
  });

  it('an object with no width is listed in its own section instead of vanishing', () => {
    const z = makeVariant(canvas, [box('Real', 0, 0, 1000, 800), box('Flat', 0, 0, 0, 100)]);
    for (const fw of FRAMEWORKS) {
      const code = codeOf(z, fw);
      expect(code, fw).toContain('No size in the saved file');
      expect(markersOf(code).sort(), fw).toEqual(z.objects.map((o) => o.slot).sort());
    }
  });
});

describe('backdrops', () => {
  const v = makeVariant(canvas, [
    box('Wallpaper', 0, 0, 1000, 800, { kind: 'image', image: 'bg/wall.png' }),
    box('Front A', 0, 0, 500, 800),
    box('Front B', 500, 0, 500, 800),
  ]);
  const wall = v.objects[0].slot;

  it('are found by the geometry (precondition)', () => {
    expect(findBackdrops(v)).toEqual([wall]);
  });

  it.each(['html', 'react', 'dash'] as const)('%s: the backdrop element comes first so it sits underneath', (fw) => {
    const code = withoutComments(codeOf(v, fw), fw);
    expect(code.indexOf(wall)).toBeGreaterThan(-1);
    expect(code.indexOf(wall)).toBeLessThan(code.indexOf('sheet-front-a'));
    expect(markersOf(codeOf(v, fw))).toHaveLength(3);
  });

  it('streamlit: says it cannot draw one object behind another, and still has the element and marker', () => {
    const code = codeOf(v, 'streamlit');
    expect(code).toContain('Streamlit cannot draw one object behind another');
    expect(code).toContain(`key="${wall}"`);
    expect(markersOf(code).filter((s) => s === wall)).toHaveLength(1);
    expect(markersOf(code)).toHaveLength(3);
  });
});

describe('an unsplittable group', () => {
  // A pinwheel: no straight cut separates the boxes.
  const v = makeVariant(canvas, [
    box('Top', 0, 0, 600, 300),
    box('Right', 600, 0, 400, 500),
    box('Bottom', 400, 500, 600, 300),
    box('Left', 0, 300, 400, 500),
    box('Middle', 400, 300, 200, 200),
  ]);

  it('is really unsplittable (precondition)', () => {
    const flow = buildFlow(v);
    const hasUnsplittable = (n: FlowNode): boolean =>
      n.type === 'unsplittable' || ((n.type === 'rows' || n.type === 'columns') && n.children.some(hasUnsplittable));
    expect(hasUnsplittable(flow.root)).toBe(true);
  });

  it.each(FRAMEWORKS)('%s: every object of the group appears once', (fw) => {
    const code = codeOf(v, fw);
    expect(markersOf(code).sort()).toEqual(v.objects.map((o) => o.slot).sort());
    for (const o of v.objects) expect(withoutComments(code, fw)).toContain(o.slot);
  });

  it('streamlit: says the objects overlap or interlock and are stacked', () => {
    expect(codeOf(v, 'streamlit')).toContain('overlap or interlock in the original, so they are stacked here');
    expect(renderSkeleton('d', v, 'streamlit').notes.join(' ')).toContain('could not be separated');
  });

  it('the grid frameworks keep the exact boxes', () => {
    const code = codeOf(v, 'html');
    expect(code).toContain('grid-column');
    expect(code).not.toContain('overlap or interlock');
  });

  it('boxes that overlap in the file get a note in the grid frameworks', () => {
    const overlap = makeVariant(canvas, [box('A', 0, 0, 700, 800), box('B', 300, 0, 700, 800)]);
    for (const fw of ['html', 'react', 'dash'] as const) {
      expect(renderSkeleton('d', overlap, fw).notes.join(' ')).toContain('overlap');
    }
  });
});

describe('nested columns', () => {
  const v = makeVariant(canvas, [
    box('Left', 0, 0, 500, 800),
    box('Top A', 500, 0, 250, 400),
    box('Top B', 750, 0, 250, 400),
    box('Bottom', 500, 400, 500, 400),
  ]);

  it('streamlit notes the nesting depth and names the inner columns by their path', () => {
    const r = renderSkeleton('d', v, 'streamlit');
    expect(buildFlow(v).columnDepth).toBe(2);
    expect(r.notes).toContain(
      'This layout nests columns 2 levels deep. Older Streamlit versions allowed only one level of nesting; if yours refuses, upgrade Streamlit or flatten the inner columns.',
    );
    const names = [...r.files[0].code.matchAll(/(cols_\w+) = st\.columns/g)].map((m) => m[1]);
    expect(names.length).toBe(2);
    expect(new Set(names).size).toBe(2);
    expect(r.files[0].code).toContain('st.columns([500, 500])');
  });

  it('the demo, which nests columns one level, gets no such note', () => {
    expect(renderSkeleton('d', demo, 'streamlit').notes.join(' ')).not.toContain('levels deep');
  });
});

describe('controls', () => {
  const modes: Array<[string | null, string, string, string, string]> = [
    // mode, streamlit, dash, html, react
    ['checkdropdown', 'st.multiselect("F", options=[], key="filter-f")', 'dcc.Dropdown(id="filter-f-input", options=[], multi=True)', '<select id="filter-f-input" multiple>', '<select id="filter-f-input" multiple />'],
    ['typeinlist', 'st.multiselect("F", options=[], key="filter-f")', 'dcc.Dropdown(id="filter-f-input", options=[], multi=True)', '<select id="filter-f-input" multiple>', '<select id="filter-f-input" multiple />'],
    ['checklist', 'st.multiselect("F", options=[], key="filter-f")', 'dcc.Checklist(id="filter-f-input", options=[])', '<select id="filter-f-input" multiple>', '<select id="filter-f-input" multiple />'],
    ['dropdown', 'st.selectbox("F", options=[], key="filter-f")', 'dcc.Dropdown(id="filter-f-input", options=[])', '<select id="filter-f-input"></select>', '<select id="filter-f-input" />'],
    ['compact', 'st.selectbox("F", options=[], key="filter-f")', 'dcc.Dropdown(id="filter-f-input", options=[])', '<select id="filter-f-input"></select>', '<select id="filter-f-input" />'],
    ['radiolist', 'st.radio("F", options=[], key="filter-f")', 'dcc.RadioItems(id="filter-f-input", options=[])', '<fieldset id="filter-f-input">', '<fieldset id="filter-f-input">'],
    ['list', 'st.radio("F", options=[], key="filter-f")', 'dcc.RadioItems(id="filter-f-input", options=[])', '<fieldset id="filter-f-input">', '<fieldset id="filter-f-input">'],
    ['slider', 'st.slider("F", min_value=0, max_value=100, key="filter-f")', 'dcc.Slider(id="filter-f-input", min=0, max=100)', '<input id="filter-f-input" type="range" min="0" max="100">', '<input id="filter-f-input" type="range" min={0} max={100} />'],
    ['range', 'st.slider("F", min_value=0, max_value=100, value=(0, 100), key="filter-f")', 'dcc.RangeSlider(id="filter-f-input", min=0, max=100)', '<input id="filter-f-input-max" type="range" min="0" max="100">', '<input id="filter-f-input-max" type="range" min={0} max={100} />'],
    ['datetime', 'st.date_input("F", key="filter-f")', 'dcc.DatePickerRange(id="filter-f-input")', '<input id="filter-f-input" type="date">', '<input id="filter-f-input" type="date" />'],
    ['type_in', 'st.text_input("F", key="filter-f")', 'dcc.Input(id="filter-f-input", type="text")', '<input id="filter-f-input" type="text">', '<input id="filter-f-input" type="text" />'],
    [null, 'st.selectbox("F", options=[], key="filter-f")', 'dcc.Dropdown(id="filter-f-input", options=[])', '<select id="filter-f-input"></select>', '<select id="filter-f-input" />'],
    ['somethingnew', 'st.selectbox("F", options=[], key="filter-f")', 'dcc.Dropdown(id="filter-f-input", options=[])', '<select id="filter-f-input"></select>', '<select id="filter-f-input" />'],
  ];

  it.each(modes)('mode %s maps to the right control in every framework', (mode, st, dash, html, react) => {
    const v = makeVariant(canvas, [box('F', 0, 0, 300, 40, { kind: 'filter', control: mode, field: 'F' })]);
    expect(codeOf(v, 'streamlit')).toContain(st);
    expect(codeOf(v, 'dash')).toContain(dash);
    expect(codeOf(v, 'html')).toContain(html);
    expect(codeOf(v, 'react')).toContain(react);
  });

  it('says so when the file names no control type, and that the options are placeholders', () => {
    const v = makeVariant(canvas, [box('F', 0, 0, 300, 40, { kind: 'filter', control: null, field: 'F' })]);
    for (const fw of FRAMEWORKS) {
      const code = codeOf(v, fw);
      expect(code, fw).toContain('The file names no control type, so a single-select dropdown is used.');
      expect(code, fw).toContain('the real values come from the data');
    }
  });

  it('a parameter date uses the single date picker in Dash, a filter date uses the range picker', () => {
    const v = makeVariant(canvas, [
      box('When', 0, 0, 300, 40, { kind: 'parameter', control: 'datetime', field: 'When' }),
      box('Between', 300, 0, 300, 40, { kind: 'filter', control: 'datetime', field: 'Between' }),
    ]);
    const code = codeOf(v, 'dash');
    expect(code).toContain('dcc.DatePickerSingle(id="param-when-input")');
    expect(code).toContain('dcc.DatePickerRange(id="filter-between-input")');
  });
});

describe('other kinds of object', () => {
  const long = 'x'.repeat(700);
  const v = makeVariant(canvas, [
    box('Chart legend', 0, 0, 100, 100, { kind: 'legend', legend: 'color', sheet: 'Chart' }),
    box('Heading', 100, 0, 100, 100, { kind: 'title', text: 'Sales overview' }),
    box('Long text', 200, 0, 100, 100, { kind: 'text', text: long }),
    box('logo.png', 300, 0, 100, 100, { kind: 'image', image: 'Images/logo.png' }),
    box('Docs', 400, 0, 100, 100, { kind: 'web', url: 'https://example.invalid/docs' }),
    box('Export', 500, 0, 100, 100, { kind: 'button', button: { action: 'export', target: 'pdf', caption: 'Export', tooltip: null, image: null, toggles: [] } }),
    box('Spacer', 600, 0, 100, 100, { kind: 'blank' }),
    box('Widget', 700, 0, 100, 100, { kind: 'extension', rawType: 'extension' }),
    box('Show it', 800, 0, 100, 100, { kind: 'button', button: { action: 'toggle', target: null, caption: null, tooltip: null, image: null, toggles: ['9', '10'] } }),
  ]);

  it('streamlit', () => {
    const code = codeOf(v, 'streamlit');
    expect(code).toContain('with st.container(key="legend-color-chart-legend"');
    expect(code).toContain('Most chart libraries draw the legend inside the chart, so this block can be deleted if yours does.');
    expect(code).toContain('st.markdown("Sales overview")');
    expect(code).toContain(`st.markdown("${'x'.repeat(500)}")`);
    expect(code).not.toContain('x'.repeat(501));
    expect(code).toContain('Image file: Images/logo.png.');
    expect(code).toContain('Web page address: https://example.invalid/docs.');
    expect(code).toContain('st.button("Export", key="button-export")');
    expect(code).toContain('Exports the dashboard as pdf.');
    expect(code).toContain('Shows or hides 2 zones.');
    expect(code).toMatch(/Kind in the file: extension/);
    expect(code).toMatch(/# TODO\(tableau-lineage:blank-spacer\)[^\n]*\n\s*st\.container\(key="blank-spacer"\)/);
    expect(code).not.toContain('<img');
    expect(code).not.toContain('iframe');
    expect(markersOf(code)).toHaveLength(9);
  });

  it('dash, html and react never point an image or frame at a workbook address', () => {
    for (const fw of ['dash', 'html', 'react'] as const) {
      const code = codeOf(v, fw);
      expect(code, fw).not.toMatch(/<img|<iframe|src=|Iframe|html\.Img/i);
      expect(code, fw).toContain('Image file: Images/logo.png.');
      expect(markersOf(code), fw).toHaveLength(9);
    }
    expect(codeOf(v, 'dash')).toContain('html.Button("Export", id="button-export"');
    expect(codeOf(v, 'html')).toContain('<button id="button-export"');
    expect(codeOf(v, 'react')).toContain('<button type="button">{"Export"}</button>');
    expect(codeOf(v, 'dash')).toContain('html.Div(id="title-heading"');
    expect(codeOf(v, 'html')).toContain('>Sales overview</div>');
    expect(codeOf(v, 'react')).toContain('>{"Sales overview"}</div>');
  });
});

const HOSTILE = [
  'evil"\nevil_call(); import evil_module',
  `'''triple''' \\ back\\slash */ --> </script><script>alert(1)</script> {braces} {/* c */} <!-- x`,
  'caf\u00e9 \u6771\u4eac \u{1F600} TODO(tableau-lineage:forged)',
  'line one\r\nline two\u2028\u2029 \u202e rtl',
];

function hostileVariant(labels: string[]): LayoutVariant {
  const specs: ObjectSpec[] = [];
  let y = 0;
  const add = (spec: Omit<ObjectSpec, 'x' | 'y' | 'w' | 'h'>): void => {
    specs.push({ ...spec, x: 0, y, w: 1000, h: 100 });
    y += 100;
  };
  labels.forEach((l, i) => {
    add({ label: `S${i} ${l}`, kind: 'sheet' });
    add({ label: `F${i} ${l}`, kind: 'filter', control: 'checkdropdown', field: l });
    add({ label: `P${i} ${l}`, kind: 'parameter', control: 'slider', field: l });
    add({ label: `T${i} ${l}`, kind: 'text', text: l });
    add({ label: `H${i} ${l}`, kind: 'title', text: l });
    add({ label: `I${i} ${l}`, kind: 'image', image: l, url: l });
    add({ label: `W${i} ${l}`, kind: 'web', url: l });
    add({ label: `B${i} ${l}`, kind: 'button', button: { action: 'navigate', target: l, caption: l, tooltip: l, image: l, toggles: [] } });
  });
  const tall = makeCanvas(1000, y);
  return makeVariant(tall, specs);
}

/** True when no line leaves a double-quoted string open, which is how a newline in a label would break the file. */
function stringsStayOnOneLine(code: string): boolean {
  for (const line of code.split('\n')) {
    let inString = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (inString) {
        if (c === '\\') i++;
        else if (c === '"') inString = false;
      } else if (c === '#') break;
      else if (c === '"') inString = true;
    }
    if (inString) return false;
  }
  return true;
}

/** Remove string literals and comments, to see what real code is left. */
function bareCode(code: string, fw: SkeletonFramework): string {
  return withoutComments(code, fw).replace(/"(?:[^"\\\n]|\\.)*"/g, '""');
}

describe.each(FRAMEWORKS)('hostile workbook text in %s', (fw) => {
  const v = hostileVariant(HOSTILE);
  const code = codeOf(v, fw);

  it('keeps exactly one real marker per object and invents none', () => {
    expect(markersOf(code).sort()).toEqual(v.objects.map((o) => o.slot).sort());
    expect(code).not.toContain('TODO(tableau-lineage:forged)');
  });

  it('leaves no code that came from a label', () => {
    // In HTML the label text is escaped element text, so only the tag check applies there.
    if (fw !== 'html') expect(bareCode(code, fw)).not.toMatch(/evil_call|evil_module|alert\(1\)/);
    if (fw === 'html' || fw === 'react') {
      expect(code.toLowerCase()).not.toContain('<script');
      expect(code.toLowerCase()).not.toContain('</script');
    }
  });

  it('keeps the comment syntax intact', () => {
    const lines = code.split('\n');
    if (fw === 'react') {
      for (const l of lines.filter((x) => x.trim().startsWith('{/*'))) expect(l.trim()).toMatch(/^\{\/\* .* \*\/\}$/);
    }
    if (fw === 'html') {
      expect((code.match(/<!--/g) ?? []).length).toBe((code.match(/-->/g) ?? []).length);
    }
    if (fw === 'dash' || fw === 'streamlit') {
      // Every line that holds text from a label is either a comment or inside a one-line string.
      expect(stringsStayOnOneLine(code)).toBe(true);
      const colZero = lines.filter((l) => l !== '' && !/^\s/.test(l));
      for (const l of colZero) expect(l, l).toMatch(/^(#|import |from |cfg|def |st\.|with |cols_|app|if __name__|\)|\])/);
    }
  });

  it('has no control, line-break or direction characters anywhere in the file', () => {
    // Slots may hold letters of any script, so plain non-ASCII is allowed; invisible characters never are.
    expect(code).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/);
  });
});

describe('hostile text and real Python', () => {
  pyIt('parses to the same number of nodes as the same dashboard with plain labels', () => {
    const plain = hostileVariant(['plain one', 'plain two', 'plain three', 'plain four']);
    const hostile = hostileVariant(HOSTILE);
    const script =
      'import ast, sys; t = ast.parse(open(sys.argv[1], encoding="utf-8").read()); print(len(t.body), sum(1 for _ in ast.walk(t)))';
    for (const fw of ['dash', 'streamlit'] as const) {
      expect(runPython(codeOf(hostile, fw), [], script), fw).toBe(runPython(codeOf(plain, fw), [], script));
    }
  });

  pyIt('has no string token that spans two lines', () => {
    const script =
      'import sys, tokenize\n' +
      'bad = [t for t in tokenize.generate_tokens(open(sys.argv[1], encoding="utf-8").readline) if t.type == tokenize.STRING and t.start[0] != t.end[0]]\n' +
      'print(len(bad))';
    for (const fw of ['dash', 'streamlit'] as const) {
      expect(runPython(codeOf(hostileVariant(HOSTILE), fw), [], script).trim(), fw).toBe('0');
    }
  });
});

describe('Databricks Apps', () => {
  const yamlStreamlit = `command: ['streamlit', 'run', 'app.py']
env:
  - name: 'DATABRICKS_WAREHOUSE_ID'
    valueFrom: 'sql-warehouse'
`;

  it('streamlit: app.yaml, requirements.txt, the data helper and three notes', () => {
    const r = renderSkeleton('d', demo, 'streamlit', { platform: 'databricks-apps' });
    expect(r.files.map((f) => f.path)).toEqual(['app.py', 'app.yaml', 'requirements.txt']);
    expect(r.files[1].code).toBe(yamlStreamlit);
    expect(r.files[2].code).toBe('streamlit\nplotly\npandas\ndatabricks-sql-connector\ndatabricks-sdk\n');
    const app = r.files[0].code;
    expect(app).toMatch(/^import os\nimport streamlit as st$/m);
    expect(app).toContain('from databricks import sql\nfrom databricks.sdk.core import Config\n\ncfg = Config()  # reads the app\'s own credentials from the environment\n');
    // The SQL connector wants a bare host name, and cfg.host is a URL.
    expect(app).toContain('SERVER_HOSTNAME = (cfg.host or "").removeprefix("https://").removeprefix("http://").rstrip("/")\n\n\ndef run_query(query: str):');
    expect(app).toContain('server_hostname=SERVER_HOSTNAME,');
    expect(app).not.toContain('server_hostname=cfg.host');
    expect(app).toContain('http_path=f"/sql/1.0/warehouses/{os.getenv(\'DATABRICKS_WAREHOUSE_ID\')}",');
    expect(app).toContain('return cursor.fetchall_arrow().to_pandas()');
    expect(app.indexOf('import streamlit as st')).toBeLessThan(app.indexOf('def run_query'));
    expect(app.indexOf('def run_query')).toBeLessThan(app.indexOf('st.set_page_config'));
    expect(r.notes).toContain('app.yaml expects a SQL warehouse added to the app as a resource with the key sql-warehouse.');
    expect(r.notes).toContain(
      "The app runs as its own service principal. Grant that principal access to the tables, or switch to user authorization, where Databricks passes the user's token in the x-forwarded-access-token header.",
    );
    expect(r.notes).toContain(
      'Pin the dependency versions you test with in requirements.txt. The versions preinstalled on Databricks Apps are deprecated.',
    );
  });

  it('dash: python command, dash in requirements, port from the environment', () => {
    const r = renderSkeleton('d', demo, 'dash', { platform: 'databricks-apps' });
    expect(r.files[1].code).toBe(yamlStreamlit.replace("['streamlit', 'run', 'app.py']", "['python', 'app.py']"));
    expect(r.files[2].code.split('\n')[0]).toBe('dash');
    expect(r.files[0].code).toContain('app.run(host="0.0.0.0", port=int(os.environ.get("DATABRICKS_APP_PORT", "8050")))');
    expect(r.files[0].code).toContain('def run_query(query: str):');
    expect(r.notes).toHaveLength(3);
  });

  it('dash outside Databricks runs in debug mode and has no helper or extra files', () => {
    const r = renderSkeleton('d', demo, 'dash');
    expect(r.files).toHaveLength(1);
    expect(r.files[0].code).toContain('    app.run(debug=True)');
    expect(r.files[0].code).toContain('if __name__ == "__main__":');
    expect(r.files[0].code).not.toContain('databricks');
    expect(r.files[0].code).toContain('import os\n\nfrom dash import Dash, dcc, html');
  });

  it('react: no extra files, one note about the build step', () => {
    const r = renderSkeleton('d', demo, 'react', { platform: 'databricks-apps' });
    expect(r.files).toHaveLength(1);
    expect(r.notes).toEqual([
      'Databricks Apps runs a Node app with npm run start. Serving this component needs a build step and a small server, which this skeleton does not generate.',
    ]);
  });

  it('html: no extra files and no note', () => {
    const r = renderSkeleton('d', demo, 'html', { platform: 'databricks-apps' });
    expect(r.files).toHaveLength(1);
    expect(r.files[0].path).toBe('index.html');
    expect(r.notes).toEqual([]);
  });

  it('streamlit outside Databricks has one file and no databricks code', () => {
    const r = renderSkeleton('d', demo, 'streamlit');
    expect(r.files).toHaveLength(1);
    expect(r.files[0].code).not.toContain('databricks');
    expect(r.files[0].code).not.toContain('import os');
  });
});

describe('result shape', () => {
  it('names the files and languages', () => {
    const lang = (fw: SkeletonFramework) => renderSkeleton('d', demo, fw).files[0];
    expect(lang('html')).toMatchObject({ path: 'index.html', language: 'html' });
    expect(lang('react')).toMatchObject({ path: 'Dashboard.jsx', language: 'jsx' });
    expect(lang('dash')).toMatchObject({ path: 'app.py', language: 'python' });
    expect(lang('streamlit')).toMatchObject({ path: 'app.py', language: 'python' });
    expect(renderSkeleton('d', demo, 'react').framework).toBe('react');
  });

  it('writes the dashboard name once, escaped, as the HTML title and the page title', () => {
    const name = 'Q&A <b>"Sales"</b>';
    const html = renderSkeleton(name, demo, 'html').files[0].code;
    expect(html).toContain('<title>Q&amp;A &lt;b&gt;&quot;Sales&quot;&lt;/b&gt;</title>');
    expect(html).toMatch(/^<!DOCTYPE html>/);
    expect(html).toContain('<meta charset="utf-8">');
    expect(renderSkeleton(name, demo, 'streamlit').files[0].code).toContain(`page_title=${pyString(name)}, layout="wide"`);
  });

  it('an empty dashboard still gives a valid file in every framework', () => {
    const empty = makeVariant(canvas, []);
    for (const fw of FRAMEWORKS) {
      const r = renderSkeleton('Empty', empty, fw);
      expect(r.files[0].code.length).toBeGreaterThan(50);
      expect(markersOf(r.files[0].code)).toEqual([]);
    }
  });
});

describe('generated Python compiles', () => {
  const floats = makeVariant(canvas, [
    box('Left chart', 0, 0, 500, 800),
    box('Right chart', 500, 0, 500, 800),
    box('Note', 100, 100, 200, 80, { kind: 'text', text: 'Floating note', floating: true }),
    box('Hidden one', 0, 0, 100, 100, { hidden: true }),
  ]);
  const cases: Array<[string, LayoutVariant]> = [
    ['demo', demo],
    ['floats and hidden', floats],
    ['hostile', hostileVariant(HOSTILE)],
    ['empty', makeVariant(canvas, [])],
    ['pinwheel', makeVariant(canvas, [
      box('Top', 0, 0, 600, 300), box('Right', 600, 0, 400, 500), box('Bottom', 400, 500, 600, 300),
      box('Left', 0, 300, 400, 500), box('Middle', 400, 300, 200, 200),
    ])],
  ];
  for (const [name, v] of cases) {
    for (const fw of ['dash', 'streamlit'] as const) {
      for (const platform of ['none', 'databricks-apps'] as const) {
        pyIt(`${name}, ${fw}, ${platform}`, () => {
          expect(() => runPython(codeOf(v, fw, platform), ['-m', 'py_compile'])).not.toThrow();
        });
      }
    }
  }
});
