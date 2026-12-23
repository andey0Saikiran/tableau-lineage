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
import { extractLayoutFromXml } from '../src/lib/layoutExtractor';
import { createRequire } from 'node:module';
import { demoDashboard, makeCanvas, makeVariant } from './helpers/layoutFactory';
import type { ObjectSpec } from './helpers/layoutFactory';
import type { BriefPlatform, FlowNode, LayoutVariant, ShownWhile, SkeletonFramework, SlotHint } from '../src/lib/layoutTypes';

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
    expect(code).toContain('with st.container(key="sheet-total-patients", height=96, border=False):');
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
    expect(code).toContain('st.container(height=16, border=False)');
    expect(code).not.toContain('st.container(height=8');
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
    expect(code).toContain(`# ${v.objects[2].slot}: left 10.00%, top 12.50%, width 20.00%, height 10.00% of the canvas.`);
    expect(code).toContain(`# It floats over ${v.objects[0].slot}.`);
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
    expect(code).toContain('Hidden in the saved file: nothing in the file shows these objects, so they can be left out.');
    expect(code).toMatch(/display"?: ?"?none"?/);
    const after = code.slice(code.indexOf('Hidden in the saved file'));
    expect(code).not.toContain('collapsed or switched off');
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
    ['range', 'st.slider("F", min_value=0, max_value=100, value=(0, 100), key="filter-f")', 'dcc.RangeSlider(id="filter-f-input", min=0, max=100)', '<input id="filter-f-input-max" type="range" min="0" max="100" value="100">', '<input id="filter-f-input-max" type="range" min={0} max={100} defaultValue={100} />'],
    ['datetime', 'st.date_input("F", value=[], key="filter-f")', 'dcc.DatePickerRange(id="filter-f-input")', '<input id="filter-f-input-max" type="date">', '<input id="filter-f-input-max" type="date" />'],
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
    expect(code).toContain(`st.markdown("${'x'.repeat(700)}")`);
    expect(code).toContain('Image file: Images/logo.png.');
    expect(code).toContain('Web page address: https://example.invalid/docs.');
    expect(code).toContain('st.button("Export", key="button-export")');
    expect(code).toContain('Exports the dashboard as pdf.');
    expect(code).toContain('Shows or hides 2 zones.');
    expect(code).toMatch(/Kind in the file: extension/);
    expect(code).toMatch(/# TODO\(tableau-lineage:blank-spacer\)[^\n]*\n\s*st\.container\(key="blank-spacer", border=False\)/);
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
    expect(r.files[2].code).toBe('streamlit\nplotly\npandas\ndatabricks-sql-connector[pyarrow]\ndatabricks-sdk\n');
    const app = r.files[0].code;
    expect(app).toMatch(/^import os\nimport streamlit as st$/m);
    expect(app).toContain('from databricks import sql\nfrom databricks.sdk.core import Config\n');
    // Config() is built on the first query, not at import, so the layout renders without credentials.
    expect(app).toContain("@lru_cache(maxsize=1)\ndef get_config():");
    expect(app).toContain("return Config()  # reads the app's own credentials from the environment");
    expect(app).not.toMatch(/^cfg = Config\(\)/m);
    expect(app).toContain('    cfg = get_config()\n');
    // The SQL connector wants a bare host name, and cfg.host is a URL.
    expect(app).toContain('server_hostname = (cfg.host or "").removeprefix("https://").removeprefix("http://").rstrip("/")');
    expect(app).toContain('server_hostname=server_hostname,');
    expect(app).not.toContain('server_hostname=cfg.host');
    expect(app).toContain('credentials_provider=lambda: cfg.authenticate,');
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

// ── Hints: what the workbook already knows ───────────────────────────────────

describe('renderSkeleton with hints', () => {
  const HOSTILE = 'q"uo\'te \\ back\nline */ --> </script> { } TODO(tableau-lineage:forged) \u202e bidi';
  const paramVariant = (control: string, label = 'P'): LayoutVariant =>
    makeVariant(canvas, [box(label, 0, 0, 300, 40, { kind: 'parameter', control, field: label }), box('Chart', 0, 100, 300, 300)]);
  const slotOf = (v: LayoutVariant, i = 0): string => v.objects[i].slot;
  const hintMap = (v: LayoutVariant, h: SlotHint, i = 0): ReadonlyMap<string, SlotHint> => new Map([[slotOf(v, i), h]]);
  const gen = (v: LayoutVariant, fw: SkeletonFramework, h: SlotHint, i = 0): string =>
    renderSkeleton('T', v, fw, { hints: hintMap(v, h, i) }).files[0].code;
  const everyMarkerOnce = (v: LayoutVariant, code: string): void => {
    expect(markersOf(code).sort()).toEqual(v.objects.map((o) => o.slot).sort());
  };
  const list: SlotHint = { options: ['East', 'West', 'North'], value: 'West', datatype: 'string' };

  it('without hints the output is unchanged', () => {
    const v = paramVariant('dropdown');
    for (const fw of FRAMEWORKS) {
      const plain = renderSkeleton('T', v, fw).files[0].code;
      expect(renderSkeleton('T', v, fw, { hints: new Map() }).files[0].code).toBe(plain);
      expect(renderSkeleton('T', v, fw, { hints: undefined }).files[0].code).toBe(plain);
      expect(plain).toContain('Placeholder options and ranges: the real values come from the data.');
    }
  });

  it('a hint for another slot leaves a parameter with the not-known placeholder', () => {
    const v = paramVariant('dropdown');
    const code = gen(v, 'streamlit', { summary: 'bar chart' }, 1);
    expect(code).toContain('# Placeholder: the allowed values of this parameter are not known here.');
    expect(code).toContain('options=[]');
  });

  it('a list parameter gets its options and saved value in every framework', () => {
    const v = paramVariant('dropdown');
    const st = gen(v, 'streamlit', list);
    expect(st).toContain('st.selectbox("P", options=["East", "West", "North"], index=1,');
    expect(st).toContain('# Allowed values and the saved value come from the workbook.');
    expect(st).not.toContain('come from the data');
    const dash = gen(v, 'dash', list);
    expect(dash).toContain('dcc.Dropdown(id="' + slotOf(v) + '-input", options=["East", "West", "North"], value="West"),');
    const html = gen(v, 'html', list);
    expect(html).toContain('<option value="East">East</option>');
    expect(html).toContain('<option value="West" selected>West</option>');
    const react = gen(v, 'react', list);
    expect(react).toContain('<select id="' + slotOf(v) + '-input" defaultValue={"West"}>');
    expect(react).toContain('<option value={"North"}>{"North"}</option>');
    for (const fw of FRAMEWORKS) everyMarkerOnce(v, gen(v, fw, list));
  });

  it('keeps each control type: multi, checklist and radio', () => {
    const multi = paramVariant('checkdropdown');
    expect(gen(multi, 'streamlit', list)).toContain('st.multiselect("P", options=["East", "West", "North"], default=["West"],');
    expect(gen(multi, 'dash', list)).toContain('multi=True');
    expect(gen(multi, 'html', list)).toContain(' multiple>');
    expect(gen(multi, 'react', list)).toContain('multiple defaultValue={["West"]}>');
    const radio = paramVariant('radiolist');
    expect(gen(radio, 'streamlit', list)).toContain('st.radio("P", options=["East", "West", "North"], index=1,');
    expect(gen(radio, 'dash', list)).toContain('dcc.RadioItems(id="' + slotOf(radio) + '-input", options=["East", "West", "North"], value="West")');
    expect(gen(radio, 'html', list)).toContain('value="West" checked>');
    expect(gen(radio, 'react', list)).toContain('value={"West"} defaultChecked />');
  });

  it('a saved value that is not in the list selects nothing, or index 0', () => {
    const v = paramVariant('dropdown');
    const h = { ...list, value: 'Mars' };
    expect(gen(v, 'streamlit', h)).toContain('index=0,');
    expect(gen(v, 'dash', h)).not.toContain('value="Mars"');
    expect(gen(v, 'html', h)).not.toContain('selected');
    expect(gen(v, 'react', h)).not.toContain('defaultValue');
  });

  it('keeps only 200 options and says the total', () => {
    const v = paramVariant('dropdown');
    const options = Array.from({ length: 250 }, (_, i) => `v${i}`);
    for (const fw of FRAMEWORKS) {
      const code = gen(v, fw, { options, value: 'v3' });
      expect(code).toContain('v199');
      expect(code).not.toContain('v200');
      expect(code).toMatch(/lists 250 allowed values; the first 200 are written here/);
    }
  });

  it('a range parameter with integer bounds writes integers everywhere', () => {
    const v = paramVariant('slider');
    const h: SlotHint = { min: '1', max: '10', step: '1', value: '4', datatype: 'integer' };
    expect(gen(v, 'streamlit', h)).toContain('st.slider("P", min_value=1, max_value=10, value=4, step=1,');
    expect(gen(v, 'dash', h)).toContain('dcc.Slider(id="' + slotOf(v) + '-input", min=1, max=10, value=4, step=1),');
    expect(gen(v, 'html', h)).toContain('type="range" min="1" max="10" value="4" step="1">');
    expect(gen(v, 'react', h)).toContain('min={1} max={10} defaultValue={4} step={1} />');
    expect(gen(v, 'streamlit', h)).toContain('# Allowed values and the saved value come from the workbook.');
  });

  it('real bounds make every Streamlit number a float', () => {
    const v = paramVariant('slider');
    const h: SlotHint = { min: '0', max: '12.5', step: '1', value: '3', datatype: 'real' };
    expect(gen(v, 'streamlit', h)).toContain('min_value=0.0, max_value=12.5, value=3.0, step=1.0,');
    const intType: SlotHint = { min: '0', max: '10', step: '0.5', datatype: 'integer' };
    expect(gen(v, 'streamlit', intType)).toContain('min_value=0.0, max_value=10.0, step=0.5,');
    const range = gen(paramVariant('range'), 'streamlit', { min: '0.5', max: '9', datatype: 'real' });
    expect(range).toContain('min_value=0.5, max_value=9.0, value=(0.5, 9.0),');
  });

  it('ignores a saved value outside the bounds and a step that is not above zero', () => {
    const v = paramVariant('slider');
    const code = gen(v, 'dash', { min: '0', max: '10', value: '99', step: '0', datatype: 'integer' });
    expect(code).toContain('dcc.Slider(id="' + slotOf(v) + '-input", min=0, max=10),');
  });

  it('bounds that are not numbers keep the placeholder', () => {
    const v = paramVariant('slider');
    for (const fw of FRAMEWORKS) {
      const code = gen(v, fw, { min: 'abc', max: '10', datatype: 'integer' });
      expect(code).toMatch(/max=100|max="100"|max=\{100\}|max_value=100/);
      expect(code).toContain('Placeholder: the allowed values of this parameter are not known here.');
    }
    for (const bad of ['1e9', '0x10', ' 5', '5;import os', '5\n', '-', '1.', '.5', 'Infinity', '9'.repeat(400)]) {
      const code = gen(v, 'streamlit', { min: bad, max: '100', datatype: 'integer' });
      expect(code).toContain('min_value=0, max_value=100, key=');
      expect(code).not.toContain('import os');
    }
    expect(gen(v, 'streamlit', { min: '5', max: '5', datatype: 'integer' })).toContain('min_value=0, max_value=100');
    expect(gen(v, 'streamlit', { min: '1', max: '9', datatype: 'string' })).toContain('min_value=0, max_value=100');
  });

  it('a date range keeps the placeholder and names the bounds in a comment', () => {
    const v = paramVariant('datetime');
    const h: SlotHint = { min: '2020-01-01', max: '2024-12-31', datatype: 'date' };
    expect(gen(v, 'streamlit', h)).toContain('st.date_input("P", key=');
    expect(gen(v, 'streamlit', h)).toContain('# Allowed range in the workbook: 2020-01-01 to 2024-12-31.');
    expect(gen(v, 'html', h)).toContain('type="date">');
    expect(gen(v, 'html', h)).toContain('<!-- Allowed range in the workbook: 2020-01-01 to 2024-12-31. -->');
    expect(gen(v, 'react', h)).toContain('{/* Allowed range in the workbook: 2020-01-01 to 2024-12-31. */}');
    expect(gen(v, 'dash', h)).toContain('dcc.DatePickerSingle');
  });

  it('a type-in parameter takes its saved value as the default', () => {
    const v = paramVariant('type_in');
    const h: SlotHint = { value: 'abc "d"', datatype: 'string' };
    expect(gen(v, 'streamlit', h)).toContain('st.text_input("P", value="abc \\"d\\"", key=');
    expect(gen(v, 'dash', h)).toContain('dcc.Input(id="' + slotOf(v) + '-input", type="text", value="abc \\"d\\""),');
    expect(gen(v, 'html', h)).toContain('type="text" value="abc &quot;d&quot;">');
    expect(gen(v, 'react', h)).toContain('defaultValue={"abc \\"d\\""} />');
  });

  it('filters keep their placeholder and sentence even with hints', () => {
    const v = makeVariant(canvas, [box('F', 0, 0, 300, 40, { kind: 'filter', control: 'dropdown', field: 'F' })]);
    const code = gen(v, 'streamlit', { options: ['a'], value: 'a' });
    expect(code).toContain('options=[]');
    expect(code).toContain('Placeholder options and ranges: the real values come from the data.');
  });

  it('writes a chart summary under its marker, once, clipped at 240 characters', () => {
    const v = paramVariant('dropdown');
    const cases: Record<SkeletonFramework, RegExp> = {
      streamlit: /# TODO\(tableau-lineage:[^)]+\) .*\n\s*# bar chart: rows AVG\(Sales\)\n/,
      dash: /# TODO\(tableau-lineage:[^)]+\) .*\n\s*# bar chart: rows AVG\(Sales\)\n/,
      html: /<!-- TODO\(tableau-lineage:[^)]+\) .* -->\n\s*<!-- bar chart: rows AVG\(Sales\) -->\n/,
      react: /\{\/\* TODO\(tableau-lineage:[^)]+\) .* \*\/\}\n\s*\{\/\* bar chart: rows AVG\(Sales\) \*\/\}\n/,
    };
    for (const fw of FRAMEWORKS) {
      const code = gen(v, fw, { summary: 'bar chart: rows AVG(Sales)' }, 1);
      expect(code).toMatch(cases[fw]);
      everyMarkerOnce(v, code);
      const long = gen(v, fw, { summary: 'x'.repeat(500) }, 1);
      const line = long.split('\n').find((l) => l.includes('xxxx')) ?? '';
      expect(line.trim().replace(/^(#|\/\/|<!--|\{\/\*)\s*/, '').replace(/\s*(-->|\*\/\})$/, '')).toBe('x'.repeat(237) + '...');
    }
  });

  it('hostile hint text stays inside its literal or comment', () => {
    const v = makeVariant(canvas, [
      box('P', 0, 0, 300, 40, { kind: 'parameter', control: 'dropdown', field: 'P' }),
      box('T', 0, 50, 300, 40, { kind: 'parameter', control: 'type_in', field: 'T' }),
      box('Chart', 0, 100, 300, 300),
    ]);
    const hints = new Map<string, SlotHint>([
      [slotOf(v, 0), { options: [HOSTILE, 'ok'], value: HOSTILE, datatype: 'string' }],
      [slotOf(v, 1), { value: HOSTILE, datatype: 'string' }],
      [slotOf(v, 2), { summary: HOSTILE }],
    ]);
    for (const fw of FRAMEWORKS) {
      const code = renderSkeleton('T', v, fw, { hints }).files[0].code;
      expect(markersOf(code).sort()).toEqual(v.objects.map((o) => o.slot).sort());
      expect(code).not.toContain('TODO(tableau-lineage:forged');
      expect(code).not.toMatch(/[\u202e\u2066]/);
      if (fw === 'html' || fw === 'react') expect(code).not.toContain('</script>');
      const summaryLine = code.split('\n').find((l) => l.includes('bidi') && /^\s*(#|\/\/|<!--|\{\/\*)/.test(l)) ?? '';
      expect(summaryLine).not.toBe('');
      expect(summaryLine).not.toMatch(/\*\/.*\*\/|-->.*-->/);
    }
    const py = renderSkeleton('T', v, 'streamlit', { hints }).files[0].code;
    expect(py).toContain(pyString(HOSTILE).replace('TODO(', 'TODO ('));
    expect(renderSkeleton('T', v, 'react', { hints }).files[0].code).toContain(jsString(HOSTILE).replace('TODO(', 'TODO ('));
  });

  pyIt('generated Python with hints still compiles', () => {
    const v = makeVariant(canvas, [
      box('List', 0, 0, 300, 40, { kind: 'parameter', control: 'dropdown', field: 'a' }),
      box('Multi', 0, 40, 300, 40, { kind: 'parameter', control: 'checkdropdown', field: 'b' }),
      box('Rad', 0, 80, 300, 40, { kind: 'parameter', control: 'radiolist', field: 'c' }),
      box('Int', 0, 120, 300, 40, { kind: 'parameter', control: 'slider', field: 'd' }),
      box('Real', 0, 160, 300, 40, { kind: 'parameter', control: 'range', field: 'e' }),
      box('Bad', 0, 200, 300, 40, { kind: 'parameter', control: 'slider', field: 'f' }),
      box('Date', 0, 240, 300, 40, { kind: 'parameter', control: 'datetime', field: 'g' }),
      box('Txt', 0, 280, 300, 40, { kind: 'parameter', control: 'type_in', field: 'h' }),
      box('Chart', 0, 320, 300, 300),
    ]);
    const hints = new Map<string, SlotHint>([
      [slotOf(v, 0), { options: [HOSTILE, 'b'], value: HOSTILE }],
      [slotOf(v, 1), { options: [HOSTILE, 'b'], value: 'b' }],
      [slotOf(v, 2), { options: Array.from({ length: 300 }, (_, i) => `o${i}`), value: 'o5' }],
      [slotOf(v, 3), { min: '0', max: '10', step: '2', value: '4', datatype: 'integer' }],
      [slotOf(v, 4), { min: '0.5', max: '9.5', datatype: 'real' }],
      [slotOf(v, 5), { min: '5;import os', max: '9', datatype: 'integer' }],
      [slotOf(v, 6), { min: HOSTILE, max: HOSTILE, datatype: 'date' }],
      [slotOf(v, 7), { value: HOSTILE }],
      [slotOf(v, 8), { summary: HOSTILE }],
    ]);
    for (const fw of ['streamlit', 'dash'] as const) {
      const code = renderSkeleton('T', v, fw, { hints }).files[0].code;
      expect(() => runPython(code, ['-m', 'py_compile'])).not.toThrow();
      expect(markersOf(code).sort()).toEqual(v.objects.map((o) => o.slot).sort());
      expect(code).not.toContain('import os\n    ');
    }
  });
});

// ── Filter controls, aliases, Streamlit layout, sizes, safety ────────────────

describe('filter hints', () => {
  const filterVariant = (control: string | null): LayoutVariant =>
    makeVariant(canvas, [box('Age', 0, 0, 300, 40, { kind: 'filter', control, field: 'Age' }), box('Chart', 0, 100, 300, 300)]);
  const gen = (v: LayoutVariant, fw: SkeletonFramework, h: SlotHint): string =>
    renderSkeleton('T', v, fw, { hints: new Map([[v.objects[0].slot, h]]) }).files[0].code;
  const range: SlotHint = { filterKind: 'quantitative', rangeLow: '30', rangeHigh: '60' };

  it('a quantitative slider filter is a two-ended control that starts at the saved range, in every framework', () => {
    const v = filterVariant('slider');
    expect(gen(v, 'streamlit', range)).toContain('st.slider("Age", min_value=30, max_value=60, value=(30, 60), key="filter-age")');
    expect(gen(v, 'dash', range)).toContain('dcc.RangeSlider(id="filter-age-input", min=30, max=60, value=[30, 60]),');
    const html = gen(v, 'html', range);
    expect(html).toContain('<input id="filter-age-input-min" type="range" min="30" max="60" value="30">');
    expect(html).toContain('<input id="filter-age-input-max" type="range" min="30" max="60" value="60">');
    const react = gen(v, 'react', range);
    expect(react).toContain('<input id="filter-age-input-min" type="range" min={30} max={60} defaultValue={30} />');
    expect(react).toContain('<input id="filter-age-input-max" type="range" min={30} max={60} defaultValue={60} />');
    for (const fw of FRAMEWORKS) expect(gen(v, fw, range)).toContain('Saved range of this filter in the workbook: 30 to 60.');
  });

  it('saved decimal bounds are written as decimals everywhere', () => {
    const v = filterVariant('slider');
    expect(gen(v, 'streamlit', { filterKind: 'quantitative', rangeLow: '0.5', rangeHigh: '9' })).toContain('min_value=0.5, max_value=9.0, value=(0.5, 9.0)');
  });

  it('bounds that are not stored keep placeholders and say so', () => {
    const v = filterVariant('slider');
    for (const h of [{ filterKind: 'quantitative' }, { filterKind: 'quantitative', rangeLow: '5' }, { filterKind: 'quantitative', rangeLow: '9', rangeHigh: '3' }]) {
      const st = gen(v, 'streamlit', h);
      expect(st).toContain('st.slider("Age", min_value=0, max_value=100, value=(0, 100), key="filter-age")');
      expect(st).toContain('The bounds 0 to 100 are placeholders.');
      expect(gen(v, 'dash', h)).toContain('dcc.RangeSlider(id="filter-age-input", min=0, max=100),');
    }
    expect(gen(v, 'html', { filterKind: 'quantitative' })).toContain('The file stores no range for this filter.');
  });

  it('a slider filter that is not quantitative, or has no hint, stays a single slider', () => {
    const v = filterVariant('slider');
    expect(gen(v, 'streamlit', { filterKind: 'categorical' })).toContain('st.slider("Age", min_value=0, max_value=100, key="filter-age")');
    expect(renderSkeleton('T', v, 'streamlit').files[0].code).toContain('st.slider("Age", min_value=0, max_value=100, key="filter-age")');
  });

  it('saved members are the options and the default, with the saved selection in a comment', () => {
    const v = filterVariant('checkdropdown');
    const h: SlotHint = { filterKind: 'categorical', members: ['East', 'West'] };
    expect(gen(v, 'streamlit', h)).toContain('st.multiselect("Age", options=["East", "West"], default=["East", "West"], key="filter-age")');
    expect(gen(v, 'dash', h)).toContain('dcc.Dropdown(id="filter-age-input", options=["East", "West"], value=["East", "West"], multi=True),');
    expect(gen(v, 'html', h)).toContain('<option value="East" selected>East</option>');
    expect(gen(v, 'react', h)).toContain('defaultValue={["East", "West"]}');
    for (const fw of FRAMEWORKS) expect(gen(v, fw, h)).toContain('Saved selection in the workbook: only "East", "West".');
  });

  it('excluded members are named in a comment and set no default', () => {
    const v = filterVariant('checkdropdown');
    const h: SlotHint = { filterKind: 'categorical', members: ['East'], excludeMembers: true };
    for (const fw of FRAMEWORKS) {
      const code = gen(v, fw, h);
      expect(code).toContain('Saved selection in the workbook: all values except "East".');
      expect(code).not.toContain('default=["East"]');
      expect(code).not.toContain('selected>East');
    }
    expect(gen(v, 'streamlit', h)).toContain('options=[], key="filter-age"');
  });

  it('a single-select filter takes a lone saved member as its value', () => {
    const v = filterVariant('dropdown');
    expect(gen(v, 'streamlit', { members: ['East'] })).toContain('st.selectbox("Age", options=["East"], index=0, key="filter-age")');
    expect(gen(v, 'dash', { members: ['East'] })).toContain('dcc.Dropdown(id="filter-age-input", options=["East"], value="East"),');
  });

  it('a date filter is a range in every framework, with saved dates when the file has them', () => {
    const v = filterVariant('datetime');
    expect(renderSkeleton('T', v, 'streamlit').files[0].code).toContain('st.date_input("Age", value=[], key="filter-age")');
    const h: SlotHint = { filterKind: 'quantitative', rangeLow: '2020-01-01', rangeHigh: '2020-12-31T00:00:00' };
    expect(gen(v, 'streamlit', h)).toContain('st.date_input("Age", value=("2020-01-01", "2020-12-31"), key="filter-age")');
    expect(gen(v, 'dash', h)).toContain('dcc.DatePickerRange(id="filter-age-input", start_date="2020-01-01", end_date="2020-12-31"),');
    expect(gen(v, 'html', h)).toContain('<input id="filter-age-input-max" type="date" value="2020-12-31">');
    expect(gen(v, 'react', h)).toContain('<input id="filter-age-input-min" type="date" defaultValue="2020-01-01" />');
    expect(gen(v, 'dash', { filterKind: 'relative-date' })).toContain('The file stores a relative date filter');
  });

  it('a date parameter stays a single date', () => {
    const v = makeVariant(canvas, [box('When', 0, 0, 300, 40, { kind: 'parameter', control: 'datetime', field: 'When' })]);
    expect(codeOf(v, 'streamlit')).toContain('st.date_input("When", key="param-when")');
    expect(codeOf(v, 'dash')).toContain('dcc.DatePickerSingle(id="param-when-input")');
    expect(codeOf(v, 'html')).toContain('<input id="param-when-input" type="date">');
  });

  it('hostile member text stays inside its literal or comment', () => {
    const v = filterVariant('checkdropdown');
    const hostile = 'q"uo\'te \\ */ --> </script> TODO(tableau-lineage:forged) \u202e';
    for (const fw of FRAMEWORKS) {
      const code = gen(v, fw, { members: [hostile, 'ok'] });
      expect(markersOf(code).sort()).toEqual(v.objects.map((o) => o.slot).sort());
      expect(code).not.toMatch(/\u202e/);
      if (fw === 'html' || fw === 'react') expect(code).not.toContain('</script>');
    }
  });

  pyIt('generated Python with range, members and dates still compiles', () => {
    const v = makeVariant(canvas, [
      box('R', 0, 0, 300, 40, { kind: 'filter', control: 'slider', field: 'r' }),
      box('M', 0, 40, 300, 40, { kind: 'filter', control: 'checkdropdown', field: 'm' }),
      box('D', 0, 80, 300, 40, { kind: 'filter', control: 'datetime', field: 'd' }),
      box('P', 0, 120, 300, 40, { kind: 'parameter', control: 'dropdown', field: 'p' }),
    ]);
    const hints = new Map<string, SlotHint>([
      [v.objects[0].slot, { filterKind: 'quantitative', rangeLow: '1', rangeHigh: '5' }],
      [v.objects[1].slot, { members: ['a"b', 'c\\'] }],
      [v.objects[2].slot, { rangeLow: '2020-01-01', rangeHigh: '2021-01-01' }],
      [v.objects[3].slot, { options: ['a', 'b'], optionLabels: ['Alpha', 'Beta'], value: 'a' }],
    ]);
    for (const fw of ['streamlit', 'dash'] as const) {
      const code = renderSkeleton('T', v, fw, { hints }).files[0].code;
      expect(() => runPython(code, ['-m', 'py_compile'])).not.toThrow();
    }
  });
});

describe('parameter aliases', () => {
  const v = makeVariant(canvas, [box('P', 0, 0, 300, 40, { kind: 'parameter', control: 'radiolist', field: 'P' }), box('Q', 0, 50, 300, 40, { kind: 'parameter', control: 'dropdown', field: 'Q' })]);
  const hint: SlotHint = { options: ['a', 'b'], optionLabels: ['Alpha', 'Beta'], value: 'b' };
  const gen = (fw: SkeletonFramework): string => renderSkeleton('T', v, fw, { hints: new Map([[v.objects[0].slot, hint], [v.objects[1].slot, hint]]) }).files[0].code;

  it('are the visible text, and the stored value stays the value', () => {
    expect(gen('streamlit')).toContain('st.radio("P", options=["a", "b"], format_func={"a": "Alpha", "b": "Beta"}.get, index=1, key="param-p")');
    expect(gen('dash')).toContain('dcc.RadioItems(id="param-p-input", options=[{"label": "Alpha", "value": "a"}, {"label": "Beta", "value": "b"}], value="b"),');
    expect(gen('html')).toContain('<option value="b" selected>Beta</option>');
    expect(gen('html')).toContain('value="a"> Alpha</label>');
    expect(gen('react')).toContain('<option value={"a"}>{"Alpha"}</option>');
  });

  it('are ignored when they do not match the options one to one or equal the values', () => {
    const code = renderSkeleton('T', v, 'streamlit', { hints: new Map([[v.objects[0].slot, { ...hint, optionLabels: ['Alpha'] }], [v.objects[1].slot, { ...hint, optionLabels: ['a', 'b'] }]]) }).files[0].code;
    expect(code).not.toContain('format_func');
  });
});

describe('Streamlit layout', () => {
  const demo2 = demoDashboard();
  it('holds the page to the canvas width, with no border on any container', () => {
    const code = codeOf(demo2, 'streamlit');
    expect(code).toContain('with st.container(width=1000, border=False):');
    for (const line of code.split('\n')) {
      if (/st\.container\(/.test(line) && !line.trim().startsWith('#')) expect(line, line).toContain('border=False');
    }
    expect(code).not.toMatch(/st\.container\([^)]*height=\d+\)(?!, border)/);
  });

  it('does not cap the width of a layout that is not fixed size', () => {
    const v = makeVariant(makeCanvas(null, null, 'automatic'), [box('A', 0, 0, 50000, 100000), box('B', 50000, 0, 50000, 100000)]);
    const r = renderSkeleton('T', v, 'streamlit');
    expect(r.files[0].code).not.toContain('st.container(width=');
    expect(r.notes.some((n) => n.includes('as wide as the canvas'))).toBe(false);
  });

  it('says what Streamlit keeps and what it does not', () => {
    const r = renderSkeleton('T', demo2, 'streamlit');
    expect(r.notes).toContain(
      'Streamlit keeps the order, the proportions and the sheet heights of this layout, but not pixel positions. Row heights, gaps and widths can differ from the Tableau dashboard.',
    );
    expect(renderSkeleton('T', demo2, 'dash').notes.join(' ')).not.toContain('pixel positions');
  });

  pyIt('the layout with the page width, spacers and floats compiles', () => {
    expect(() => runPython(codeOf(demo2, 'streamlit'), ['-m', 'py_compile'])).not.toThrow();
  });
});

describe('floating object comments', () => {
  const longTitle = 'A long dashboard title that is an ordinary sentence about the quarterly sales overview of every region';
  const v = makeVariant(canvas, [
    box(longTitle, 0, 0, 1000, 700, { kind: 'title', text: longTitle }),
    box('Go to details', 700, 20, 200, 48, { kind: 'button', floating: true }),
  ]);
  it('keep every number on a line of their own, and a clipped line ends in "..."', () => {
    const code = codeOf(v, 'streamlit');
    expect(code).toContain('left 70.00%, top 2.50%, width 20.00%, height 6.00% of the canvas.');
    const floatLines = code.split('\n').filter((l) => l.includes('floats over') || l.includes('button-go-to-details:'));
    expect(floatLines.length).toBe(2);
    for (const l of floatLines) expect(l.length).toBeLessThanOrEqual(122);
  });

  it('safeComment marks a clip', () => {
    const c = safeComment('word '.repeat(60));
    expect(c.length).toBeLessThanOrEqual(120);
    expect(c.endsWith('...')).toBe(true);
    expect(safeComment('short')).toBe('short');
  });
});

describe('deep nesting', () => {
  // Each level takes a strip off the left, then a strip off the top, so columns nest inside rows inside columns.
  const deep = (levels: number): LayoutVariant => {
    const W = 4000;
    const step = 60;
    const specs: ObjectSpec[] = [];
    let x = 0;
    let y = 0;
    let w = W;
    let h = W;
    for (let i = 0; i < levels; i++) {
      if (i % 2 === 0) {
        specs.push(box('S' + i, x, y, step, h));
        x += step;
        w -= step;
      } else {
        specs.push(box('S' + i, x, y, w, step));
        y += step;
        h -= step;
      }
    }
    specs.push(box('Last', x, y, w, h));
    return makeVariant(makeCanvas(W, W), specs);
  };

  it('is deeper than Python allows before it is flattened (precondition)', () => {
    expect(buildFlow(deep(50)).columnDepth).toBeGreaterThan(20);
  });

  it('streamlit flattens the inner columns in reading order, keeps every object and says so', () => {
    const v = deep(50);
    const r = renderSkeleton('T', v, 'streamlit');
    const code = r.files[0].code;
    expect(code).toContain('# Nesting is flattened here');
    expect(markersOf(code).sort()).toEqual(v.objects.map((o) => o.slot).sort());
    expect(r.notes.some((n) => n.includes('written one after the other in reading order'))).toBe(true);
    const maxIndent = Math.max(...code.split('\n').map((l) => (l.length - l.trimStart().length) / 4));
    expect(maxIndent).toBeLessThanOrEqual(17);
  });

  it('a shallow layout is not flattened', () => {
    expect(codeOf(deep(6), 'streamlit')).not.toContain('flattened');
  });

  pyIt('compiles in streamlit and dash', () => {
    for (const fw of ['streamlit', 'dash'] as const) {
      for (const platform of ['none', 'databricks-apps'] as const) {
        expect(() => runPython(codeOf(deep(50), fw, platform), ['-m', 'py_compile']), `${fw} ${platform}`).not.toThrow();
      }
    }
  });
});

describe('sizes that cannot be used', () => {
  const bad = (n: number): LayoutVariant => {
    const v = makeVariant(canvas, [box('A', 0, 0, 500, 400), box('B', 500, 0, 500, 400, { floating: false }), box('F', 100, 100, 200, 80, { kind: 'text', text: 'note', floating: true })]);
    const canvasBad = { ...v.canvas, width: n, height: n, minWidth: n, maxWidth: n, minHeight: n, maxHeight: n };
    const objects = v.objects.map((o) => ({ ...o, px: { x: n, y: n, w: n, h: n }, pct: { x: n, y: n, w: n, h: n } }));
    const grid = { ...v };
    void grid;
    return { ...v, canvas: canvasBad, objects };
  };
  for (const n of [Infinity, -Infinity, NaN, -5, 1e308]) {
    it(`${n} never reaches the code of any framework`, () => {
      for (const fw of FRAMEWORKS) {
        const code = codeOf(bad(n), fw);
        expect(code, fw).not.toMatch(/Infinity|NaN|e\+\d|-\d+(px|%|fr)|height=-|e308/);
      }
    });
  }

  pyIt('the Python starters of bad sizes still compile', () => {
    for (const fw of ['streamlit', 'dash'] as const) expect(() => runPython(codeOf(bad(NaN), fw), ['-m', 'py_compile'])).not.toThrow();
  });
});

describe('hidden characters and clipping', () => {
  it('a soft hyphen cannot forge a marker in a comment, a literal or the page', () => {
    const forged = 'TODO(tableau-\u00adlineage:sheet-revenue-chart)';
    const v = makeVariant(canvas, [
      box('Note', 0, 0, 400, 100, { kind: 'text', text: forged }),
      box('Revenue chart', 0, 100, 400, 300),
    ]);
    for (const fw of FRAMEWORKS) {
      const code = codeOf(v, fw);
      const slot = v.objects[1].slot;
      expect(markersOf(code).filter((m) => m === slot), fw).toHaveLength(1);
      expect(code).not.toContain('\u00ad');
    }
  });

  it('removes the same invisible characters as the shared list', () => {
    const t = 'a\u00adb\u200bc\u202ed\u2066e\ufeff\u180e\u3164\ufff9' + String.fromCodePoint(0xe0041);
    expect(safeComment(t)).toBe('abcde');
  });

  it('cleans a 100,000 character name in well under a second', () => {
    const name = '/'.repeat(100000) + '*'.repeat(100000);
    const t0 = Date.now();
    for (const fw of FRAMEWORKS) renderSkeleton(name, makeVariant(canvas, [box(name, 0, 0, 100, 100)]), fw);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('removes banned sequences that only appear after another removal', () => {
    const c = safeComment('a/*/*b*/*/c -<!---->-> d');
    expect(c).not.toMatch(/\*\/|\/\*|-->|<!--/);
  });
});

describe('header and requirements', () => {
  it('names the tool, not the website', () => {
    for (const fw of FRAMEWORKS) {
      const code = codeOf(demoDashboard(), fw);
      expect(code).toContain('generated by the tableau-lineage tool.');
      expect(code).not.toContain('tableau-lineage.com');
    }
  });

  it('installs PyArrow with the connector in every Python starter that fetches with Arrow', () => {
    for (const fw of ['streamlit', 'dash'] as const) {
      const r = renderSkeleton('T', demoDashboard(), fw, { platform: 'databricks-apps' });
      const req = r.files.find((f) => f.path === 'requirements.txt');
      expect(req?.code).toContain('databricks-sql-connector[pyarrow]\n');
      expect(r.files[0].code).toContain('fetchall_arrow().to_pandas()');
    }
  });

  it('builds the Databricks config on the first query, not on import', () => {
    for (const fw of ['streamlit', 'dash'] as const) {
      const code = codeOf(demoDashboard(), fw, 'databricks-apps');
      expect(code).not.toMatch(/^cfg = Config\(\)/m);
      expect(code.indexOf('def get_config')).toBeGreaterThan(-1);
      expect(code.indexOf('Config()')).toBeGreaterThan(code.indexOf('def get_config'));
      expect(code).toContain('http_path=f"/sql/1.0/warehouses/{os.getenv(\'DATABRICKS_WAREHOUSE_ID\')}",');
    }
  });
});

describe('whole text, date ranges, thumbs and cut marks', () => {
  const textVariant = (text: string, extra: Partial<ObjectSpec> = {}): LayoutVariant =>
    makeVariant(canvas, [box('Note', 0, 0, 300, 100, { kind: 'text', text, ...extra })]);
  const filterV = (control: string): LayoutVariant =>
    makeVariant(canvas, [box('Day', 0, 0, 300, 40, { kind: 'filter', control, field: 'Day' })]);
  const gen = (v: LayoutVariant, fw: SkeletonFramework, h: SlotHint): string =>
    renderSkeleton('T', v, fw, { hints: new Map([[v.objects[0].slot, h]]) }).files[0].code;

  it('writes a text of 900 characters whole in every framework, with no cut note', () => {
    const t = 'word '.repeat(180).trim();
    const v = textVariant(t);
    for (const fw of FRAMEWORKS) {
      const code = codeOf(v, fw);
      expect(code).toContain(t);
      expect(code).not.toContain('characters long');
    }
  });

  it('says how much of the text is here when the layout reader cut it', () => {
    const t = 'y'.repeat(5000);
    const v = textVariant(t, { textCutAt: 5000, textLength: 7300 });
    for (const fw of FRAMEWORKS) {
      const code = codeOf(v, fw);
      expect(code).toContain("The workbook's text is 7300 characters long; the first 5000 are written here.");
      expect(code).toContain(t);
    }
  });

  it('says so when only the cut size is known, and when the starter has to cut', () => {
    const v = textVariant('z'.repeat(5000), { textCutAt: 5000 });
    expect(codeOf(v, 'html')).toContain("The workbook's text is longer than the 5000 characters written here.");
    const big = textVariant('q'.repeat(6000));
    const code = codeOf(big, 'streamlit');
    expect(code).toContain('The text is 6000 characters long; the first 5000 are written here.');
    expect(code).not.toContain('q'.repeat(5001));
  });

  it('a long text keeps its escapes and never ends inside one', () => {
    const t = '"\\'.repeat(2600) + '\ud83d\ude00'.repeat(10);
    const v = textVariant(t);
    const py = codeOf(v, 'streamlit');
    const line = py.split('\n').find((l) => l.includes('st.markdown('));
    expect(line).toBeDefined();
    expect(line as string).toMatch(/^\s*st\.markdown\("(?:[^"\\]|\\.)*"\)$/);
    expect(codeOf(v, 'react')).not.toMatch(/\\"[^\\]*"\}<\/div>/);
  });

  it('a quantitative filter stored as dates is a date range in every framework', () => {
    const h: SlotHint = { filterKind: 'quantitative', rangeLow: '2017-07-05', rangeHigh: '2018-09-23' };
    for (const control of ['range', 'slider']) {
      const v = filterV(control);
      expect(gen(v, 'streamlit', h)).toContain('st.date_input("Day", value=("2017-07-05", "2018-09-23"), key="filter-day")');
      expect(gen(v, 'dash', h)).toContain('dcc.DatePickerRange(id="filter-day-input", start_date="2017-07-05", end_date="2018-09-23"),');
      expect(gen(v, 'html', h)).toContain('<input id="filter-day-input-min" type="date" value="2017-07-05">');
      expect(gen(v, 'react', h)).toContain('<input id="filter-day-input-max" type="date" defaultValue="2018-09-23" />');
      for (const fw of FRAMEWORKS) {
        const code = gen(v, fw, h);
        expect(code).toContain('The file stores this filter as a range of dates.');
        expect(code).toContain('Saved range in the workbook: 2017-07-05 to 2018-09-23.');
        expect(code).not.toContain('no usable range');
        expect(code).not.toContain('placeholders');
      }
    }
  });

  it('a date range with one missing end still draws the date control', () => {
    const v = filterV('range');
    const low: SlotHint = { filterKind: 'quantitative', rangeLow: '2020-01-01' };
    const high: SlotHint = { filterKind: 'quantitative', rangeHigh: '2021-02-03' };
    expect(gen(v, 'streamlit', low)).toContain('st.date_input("Day", value=["2020-01-01"], key="filter-day")');
    expect(gen(v, 'dash', low)).toContain('dcc.DatePickerRange(id="filter-day-input", start_date="2020-01-01"),');
    expect(gen(v, 'html', low)).toContain('<input id="filter-day-input-max" type="date">');
    expect(gen(v, 'react', high)).toContain('<input id="filter-day-input-max" type="date" defaultValue="2021-02-03" />');
    expect(gen(v, 'streamlit', high)).toContain('st.date_input("Day", value=[], key="filter-day")');
    for (const fw of FRAMEWORKS) {
      expect(gen(v, fw, low)).toContain('Saved range in the workbook: from 2020-01-01, no high end stored.');
      expect(gen(v, fw, high)).toContain('Saved range in the workbook: up to 2021-02-03, no low end stored.');
    }
  });

  it('a date end with a number end is not a date range', () => {
    const v = filterV('range');
    const st = gen(v, 'streamlit', { filterKind: 'quantitative', rangeLow: '2020-01-01', rangeHigh: '5' });
    expect(st).toContain('The file stores no usable range for this filter');
    expect(st).toContain('st.slider("Day", min_value=0, max_value=100');
  });

  it('a range input with no stored limits starts the low thumb at the minimum and the high thumb at the maximum', () => {
    const v = filterV('range');
    const html = codeOf(v, 'html');
    expect(html).toContain('<input id="filter-day-input-min" type="range" min="0" max="100" value="0">');
    expect(html).toContain('<input id="filter-day-input-max" type="range" min="0" max="100" value="100">');
    const react = codeOf(v, 'react');
    expect(react).toContain('<input id="filter-day-input-min" type="range" min={0} max={100} defaultValue={0} />');
    expect(react).toContain('<input id="filter-day-input-max" type="range" min={0} max={100} defaultValue={100} />');
  });

  it('says how many members the workbook stores when the list is shorter', () => {
    const v = filterV('checkdropdown');
    const h: SlotHint = { filterKind: 'categorical', members: ['East', 'West'], membersTotal: 700 };
    for (const fw of FRAMEWORKS) {
      const code = gen(v, fw, h);
      expect(code).toContain('The workbook stores 700 members here; 2 are listed, so this list is not complete.');
    }
    const whole: SlotHint = { filterKind: 'categorical', members: ['East', 'West'] };
    expect(gen(v, 'html', whole)).not.toContain('not complete');
  });

  it('notes more than 200 listed members cut to options', () => {
    const v = filterV('checkdropdown');
    const members = Array.from({ length: 250 }, (_, i) => `M${i}`);
    const code = gen(v, 'streamlit', { filterKind: 'categorical', members });
    expect(code).toContain('Only the first 200 of the 250 listed members are written as options.');
  });

  it('writes the saved selection of a filter with no member list', () => {
    const v = filterV('checkdropdown');
    for (const fw of FRAMEWORKS) {
      expect(gen(v, fw, { filterKind: 'categorical', selection: 'all' })).toContain('Saved selection in the workbook: all members.');
      expect(gen(v, fw, { filterKind: 'categorical', selection: 'empty' })).toContain('The workbook stores an empty selection for this filter.');
      const mixed = gen(v, fw, { filterKind: 'categorical', selection: 'mixed' });
      expect(mixed).toContain('The sheets store different selections for this filter. The brief lists them per sheet.');
      expect(gen(v, fw, { filterKind: 'categorical', selection: 'listed' })).not.toContain('Saved selection');
      expect(gen(v, fw, { filterKind: 'categorical' })).not.toContain('Saved selection');
    }
  });

  it('cuts a comment with a visible mark even when the cleaned text is short', () => {
    // 600 spaces then text: the source is cut at 480 characters, and nothing of it is left but spaces.
    const c = safeComment(' '.repeat(600) + 'tail');
    expect(c.endsWith('...')).toBe(true);
    expect(safeComment('a'.repeat(300))).toMatch(/^a{117}\.\.\.$/);
    expect(safeComment('short')).toBe('short');
  });

  it('never splits a surrogate pair when it cuts a comment', () => {
    const c = safeComment('\ud83d\ude00'.repeat(200));
    expect(c.endsWith('...')).toBe(true);
    expect(c).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
    expect(Array.from(c).length).toBeLessThanOrEqual(120);
  });

  it('a hint summary that is cut ends in a mark', () => {
    const v = makeVariant(canvas, [box('Chart', 0, 0, 300, 300)]);
    for (const fw of FRAMEWORKS) {
      const code = renderSkeleton('T', v, fw, { hints: new Map([[v.objects[0].slot, { summary: 'word '.repeat(300) }]]) }).files[0].code;
      expect(code.split('\n').some((l) => l.includes('word word') && /\.\.\.( -->| \*\/\})?$/.test(l))).toBe(true);
    }
  });
});

// ── Show and hide rules ──────────────────────────────────────────────────────

describe('objects with a show and hide rule', () => {
  const rule = (field: string, over: Partial<ShownWhile> = {}): ShownWhile => ({
    field,
    kind: 'parameter',
    datasource: null,
    own: true,
    zoneId: '9',
    ...over,
  });
  const v = makeVariant(canvas, [
    box('Main chart', 0, 0, 1000, 500),
    box('Detail chart', 0, 500, 500, 300, { hidden: true, shownWhile: rule('Show detail') }),
    box('Plain hidden', 500, 500, 500, 300, { hidden: true }),
  ]);
  const detail = v.objects[1].slot;
  const plain = v.objects[2].slot;
  const alt = makeVariant(canvas, [
    box('Chart A', 0, 0, 1000, 800, { shownWhile: rule('Swap') }),
    box('Chart B', 0, 0, 1000, 800, { hidden: true, shownWhile: rule('Swap inverse', { kind: 'calculation' }) }),
    box('Panel', 100, 100, 600, 500, { floating: true, hidden: true, shownWhile: rule('Open panel') }),
  ]);
  const sentence = 'Shown only while "Show detail" is true in the workbook (parameter). The saved file stores it hidden. Wrap this block in that condition.';

  it.each(FRAMEWORKS)('%s: places a hidden object that has a rule, comments it, and keeps the plain hidden one apart', (fw) => {
    const code = codeOf(v, fw);
    expect(code).toContain(sentence);
    const hiddenAt = code.indexOf('Hidden in the saved file');
    expect(hiddenAt).toBeGreaterThan(-1);
    expect(code.indexOf(detail + ')')).toBeGreaterThan(-1);
    // The rule object sits before the hidden section, the plain hidden object after it.
    expect(code.indexOf(sentence)).toBeLessThan(hiddenAt);
    expect(code.slice(hiddenAt)).toContain(plain);
    expect(code.slice(hiddenAt)).not.toContain(detail);
    expect(code.slice(hiddenAt)).not.toContain('Shown only while');
    expect(markersOf(code).sort()).toEqual(v.objects.map((o) => o.slot).sort());
    // The marker stays directly above the rule comment.
    const lines = code.split('\n');
    const at = lines.findIndex((l) => l.includes(sentence));
    expect(lines[at - 1]).toContain(todoMarker(detail));
  });

  it.each(['html', 'react', 'dash'] as const)('%s: the object has a real grid box, not display none', (fw) => {
    const code = codeOf(v, fw);
    const line = code.split('\n').find((l) => l.includes(`id="${detail}"`) && !l.includes('<!--'));
    expect(line).toBeDefined();
    expect(line).toMatch(/grid-?[cC]olumn/);
    expect(line).not.toContain('none');
  });

  it('streamlit: the object is in the main layout, not in the expander', () => {
    const code = codeOf(v, 'streamlit');
    expect(code.indexOf(`key="${detail}"`)).toBeLessThan(code.indexOf('with st.expander'));
    expect(code.slice(code.indexOf('with st.expander'))).toContain(`key="${plain}"`);
  });

  it('a visible object with a rule says nothing about the saved state', () => {
    const w = makeVariant(canvas, [box('Chart', 0, 0, 1000, 800, { shownWhile: rule('Flag', { kind: 'calculation' }) })]);
    for (const fw of FRAMEWORKS) {
      const code = codeOf(w, fw);
      expect(code, fw).toContain('Shown only while "Flag" is true in the workbook (calculation). Wrap this block in that condition.');
      expect(code, fw).not.toContain('stores it hidden');
    }
  });

  it('says when the rule is set on the enclosing container', () => {
    const w = makeVariant(canvas, [
      box('Chart', 0, 0, 1000, 800, { hidden: true, shownWhile: rule('Page two', { kind: 'calculation', own: false, zoneId: '5' }) }),
    ]);
    for (const fw of FRAMEWORKS) {
      expect(codeOf(w, fw), fw).toContain(
        'Shown only while "Page two" is true in the workbook (calculation). The saved file stores it hidden. The rule is set on the enclosing container. Wrap this block in that condition.',
      );
    }
  });

  it('an object with a rule and no size follows the no-size handling, with its comment', () => {
    const w = makeVariant(canvas, [box('Real', 0, 0, 1000, 800), box('Flat', 0, 0, 0, 100, { hidden: true, shownWhile: rule('Flag') })]);
    for (const fw of FRAMEWORKS) {
      const code = codeOf(w, fw);
      expect(code, fw).toContain('No size in the saved file');
      expect(code.slice(code.indexOf('No size in the saved file')), fw).toContain('Shown only while "Flag"');
      expect(code, fw).not.toContain('Hidden in the saved file');
    }
  });

  it('counts the objects with a rule in the notes and the header, and marks none when there are none', () => {
    for (const fw of FRAMEWORKS) {
      const r = renderSkeleton('d', v, fw);
      expect(r.notes, fw).toContain('1 object has a show and hide rule in the workbook (shown only while a field is true). Each is marked at its slot.');
      expect(r.files[0].code, fw).toContain('1 object has a show and hide rule (shown only while a field is true). Each is marked at its slot.');
      const plainRender = renderSkeleton('d', makeVariant(canvas, [box('A', 0, 0, 1000, 800, { hidden: true })]), fw);
      expect(plainRender.notes.join(' '), fw).not.toContain('show and hide rule');
      expect(plainRender.files[0].code, fw).not.toContain('show and hide rule');
    }
  });

  it('does not change the output of a layout that has no rule', () => {
    const w = makeVariant(canvas, [box('A', 0, 0, 1000, 400), box('B', 0, 400, 1000, 400, { hidden: true })]);
    for (const fw of FRAMEWORKS) expect(codeOf(w, fw), fw).not.toContain('Shown only while');
  });

  describe('shared boxes and floating panels', () => {
    const slots = alt.objects.map((o) => o.slot);

    it.each(FRAMEWORKS)('%s: every slot has one marker and one rule comment', (fw) => {
      const code = codeOf(alt, fw);
      expect(markersOf(code).sort()).toEqual([...slots].sort());
      expect(code.split('Shown only while').length - 1).toBe(3);
      expect(code).not.toContain('Hidden in the saved file');
      for (const s of slots) expect(withoutComments(code, fw)).toContain(s);
    });

    it.each(FRAMEWORKS)('%s: the notes call them alternatives or a panel above the rest', (fw) => {
      const r = renderSkeleton('d', alt, fw);
      expect(r.notes).toContain('3 objects have a show and hide rule in the workbook (shown only while a field is true). Each is marked at its slot.');
      expect(r.notes.join(' ')).toContain('is an alternative to it, and one that floats is a panel above the rest');
    });

    it('a rule on an object that overlaps nothing gets no overlap sentence', () => {
      const w = makeVariant(canvas, [box('A', 0, 0, 500, 800, { shownWhile: rule('Flag') }), box('B', 500, 0, 500, 800)]);
      for (const fw of FRAMEWORKS) expect(renderSkeleton('d', w, fw).notes.join(' '), fw).not.toContain('alternative');
    });
  });

  describe('hostile field names', () => {
    const nasty = 'a"b\\c\nd */ --> </script><script>alert(1)</script> {/* x */} <!-- y \u202e TODO(tableau-lineage:forged) \'\'\'';
    const h = makeVariant(canvas, [
      box('One', 0, 0, 500, 800, { hidden: true, shownWhile: rule(nasty) }),
      box('Two', 500, 0, 500, 800, { shownWhile: rule('x'.repeat(5000), { kind: 'calculation', own: false }) }),
      box('Three', 0, 0, 100, 100, { hidden: true, shownWhile: rule('') }),
    ]);

    it.each(FRAMEWORKS)('%s: stays inside one comment line, forges no marker, leaves no code', (fw) => {
      const code = codeOf(h, fw);
      expect(markersOf(code).sort()).toEqual(h.objects.map((o) => o.slot).sort());
      expect(code).not.toContain('TODO(tableau-lineage:forged)');
      const lines = code.split('\n').filter((l) => l.includes('Shown only while'));
      expect(lines).toHaveLength(3);
      for (const l of lines) {
        const t = l.trim();
        if (fw === 'html') expect(t).toMatch(/^<!-- [^]*? -->$/);
        else if (fw === 'react') expect(t).toMatch(/^\{\/\* [^]*? \*\/\}$/);
        else expect(t).toMatch(/^# /);
        expect(t.length).toBeLessThan(400);
      }
      expect(lines.some((l) => l.includes('"unnamed field"'))).toBe(true);
      if (fw === 'html' || fw === 'react') {
        expect(code.toLowerCase()).not.toContain('<script');
        expect((code.match(/<!--/g) ?? []).length).toBe((code.match(/-->/g) ?? []).length);
      }
      if (fw === 'dash' || fw === 'streamlit') expect(stringsStayOnOneLine(code)).toBe(true);
      expect(code).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/);
    });

    it.each(['dash', 'streamlit'] as const)('%s: the Python still compiles', (fw) => {
      if (!python) return;
      expect(() => runPython(codeOf(h, fw), ['-m', 'py_compile'])).not.toThrow();
      expect(() => runPython(codeOf(v, fw, 'databricks-apps'), ['-m', 'py_compile'])).not.toThrow();
      expect(() => runPython(codeOf(alt, fw), ['-m', 'py_compile'])).not.toThrow();
    });

    it('the JSX still parses', () => {
      let esbuild: { transformSync: (code: string, o: object) => unknown } | null = null;
      try {
        esbuild = createRequire(import.meta.url)('esbuild');
      } catch {
        return;
      }
      for (const variant of [h, v, alt]) {
        expect(() => esbuild?.transformSync(codeOf(variant, 'react'), { loader: 'jsx', logLevel: 'silent' })).not.toThrow();
      }
    });
  });

  describe('a rule read from a workbook file', () => {
    const xml = `<workbook>
      <datasources>
        <datasource name="Parameters"><column caption="Show detail" name="[Parameter 3]" datatype="boolean" param-domain-type="list" value="false" /></datasource>
      </datasources>
      <worksheets><worksheet name="Main" /><worksheet name="Detail" /></worksheets>
      <dashboards>
        <dashboard name="Board">
          <size maxheight="800" maxwidth="1000" minheight="800" minwidth="1000" sizing-mode="fixed" />
          <zones>
            <zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic">
              <zone id="2" x="0" y="0" w="100000" h="100000" name="Main" />
            </zone>
            <zone id="3" x="10000" y="10000" w="80000" h="80000" name="Detail" hidden-by-user="true" />
          </zones>
          <simple-id uuid="{11111111-AAAA-0000-0000-000000000001}" />
        </dashboard>
      </dashboards>
      <datagraph><graph>
        <nodes>
          <dashboard-zone-visibility-node dashboard-identifier="{11111111-AAAA-0000-0000-000000000001}" node-guid="n1" visibility-input-guid="in-3" zone-id="3" />
          <single-value-field-node fieldname="[Parameters].[Parameter 3]" fieldname-input-guid="f1" node-guid="n3" value-output-guid="out-p" />
        </nodes>
        <edges><edge from="out-p" to="in-3" /></edges>
      </graph></datagraph>
    </workbook>`;
    const board = extractLayoutFromXml(xml).dashboards[0];

    it.each(FRAMEWORKS)('%s: the stored hidden detail sheet is placed and commented', (fw) => {
      const code = codeOf(board, fw);
      expect(code).toContain('Shown only while "Show detail" is true in the workbook (parameter). The saved file stores it hidden. Wrap this block in that condition.');
      expect(code).not.toContain('Hidden in the saved file');
      expect(markersOf(code).sort()).toEqual(['sheet-detail', 'sheet-main']);
    });
  });
});

// ── Objects behind a show/hide button ────────────────────────────────────────

describe('objects behind a show/hide button', () => {
  const rule = (field: string): ShownWhile => ({ field, kind: 'parameter', datasource: null, own: true, zoneId: '9' });
  const v = makeVariant(canvas, [
    box('Main chart', 0, 0, 800, 800),
    box('Menu', 800, 0, 200, 50, { kind: 'button', button: { action: 'toggle', target: null, toggles: ['5'], toggleTargets: [] } as never }),
    box('Region', 800, 100, 200, 60, { hidden: true, kind: 'filter', control: 'dropdown', field: 'Region', toggledBy: ['button-menu'] }),
    box('Year', 800, 200, 200, 60, { hidden: true, kind: 'parameter', control: 'dropdown', field: 'Year', toggledBy: ['button-menu'] }),
    box('Spare', 800, 300, 200, 60, { hidden: true }),
  ]);
  const slotOf = (label: string): string => (v.objects.find((o) => o.label === label) as { slot: string }).slot;

  it.each(FRAMEWORKS)('%s: the panel has its own section with real controls, box comments and the button named', (fw) => {
    const code = codeOf(v, fw);
    const at = code.indexOf('Panel that the show/hide button button-menu opens');
    expect(at).toBeGreaterThan(0);
    const spare = code.indexOf('Hidden in the saved file: nothing in the file shows');
    expect(spare).toBeGreaterThan(at);
    const panel = code.slice(at, spare);
    expect(panel).toContain(slotOf('Region'));
    expect(panel).toContain(slotOf('Year'));
    expect(panel).not.toContain(slotOf('Spare'));
    expect(code.slice(spare)).toContain(slotOf('Spare'));
    expect(panel.match(/Stored box in the file: left 80\.00%, top 12\.50%, width 20\.00%, height 7\.50% of the canvas \(800, 100 px, 200 x 60 px\)\./g)).toHaveLength(1);
    expect(panel.match(/shown and hidden by `button-menu`/g)).toHaveLength(2);
    // The controls are code, not only comments.
    const real = withoutComments(panel, fw);
    expect(real).toContain(slotOf('Region'));
    expect(real).toContain(slotOf('Year'));
    expect(real).toMatch(fw === 'streamlit' ? /st\.(multiselect|selectbox)\(/ : /<select|dcc\.Dropdown|select/);
    expect(markersOf(code).sort()).toEqual(v.objects.map((o) => o.slot).sort());
    // The button names the section it opens.
    const buttonPart = code.slice(code.indexOf(`TODO(tableau-lineage:${slotOf('Menu')})`));
    expect(buttonPart.slice(0, 400)).toContain('Shows and hides');
    expect(buttonPart.slice(0, 400)).toContain(fw === 'streamlit' ? 'the expander "Panel shown by button-menu"' : 'the block "tl-panel-1"');
  });

  it('streamlit: the panel is a closed expander', () => {
    const code = codeOf(v, 'streamlit');
    expect(code).toContain('with st.expander("Panel shown by button-menu", expanded=False):');
    expect(code).toContain('with st.expander("Hidden by default", expanded=False):');
  });

  it.each(['dash', 'html', 'react'] as const)('%s: the panel block is not displayed', (fw) => {
    const code = codeOf(v, fw);
    expect(code).toMatch(/id="tl-panel-1"[^\n]*display"?: ?"?none/);
  });

  it.each(FRAMEWORKS)('%s: the header and the notes count what sits behind a button and what nothing shows', (fw) => {
    const r = renderSkeleton('d', v, fw);
    const head = r.files[0].code.slice(0, 1200);
    expect(head).toContain('2 objects sit behind a show/hide button. They are part of the dashboard');
    expect(head).toContain('1 object is stored as hidden and nothing in the file shows it. It can be left out.');
    expect(r.notes.join(' ')).toContain('2 objects sit behind a show/hide button, in 1 closed section');
    expect(r.notes.join(' ')).toContain('1 object is stored as hidden and nothing in the file shows it.');
  });

  it('two buttons give two sections, in file order', () => {
    const w = makeVariant(canvas, [
      box('A', 0, 0, 100, 100, { hidden: true, toggledBy: ['button-one'] }),
      box('B', 0, 100, 100, 100, { hidden: true, toggledBy: ['button-two'] }),
      box('C', 0, 200, 100, 100, { hidden: true, toggledBy: ['button-one', 'button-three'] }),
    ]);
    for (const fw of FRAMEWORKS) {
      const code = codeOf(w, fw);
      const one = code.indexOf('Panel that the show/hide button button-one opens');
      const two = code.indexOf('Panel that the show/hide button button-two opens');
      expect(one, fw).toBeGreaterThan(0);
      expect(two, fw).toBeGreaterThan(one);
      const first = code.slice(one, two);
      expect(first).toContain(w.objects[0].slot);
      expect(first).toContain(w.objects[2].slot);
      expect(first).not.toContain(w.objects[1].slot);
      expect(first).toContain('`button-one`, `button-three`');
      expect(code.slice(two)).toContain(w.objects[1].slot);
    }
  });

  it('an object with a rule and a button follows the rule handling and names the button', () => {
    const w = makeVariant(canvas, [
      box('Main', 0, 0, 1000, 500),
      box('Detail', 0, 500, 1000, 300, { hidden: true, shownWhile: rule('Show detail'), toggledBy: ['button-detail'] }),
    ]);
    for (const fw of FRAMEWORKS) {
      const code = codeOf(w, fw);
      expect(code, fw).toContain('Shown only while "Show detail" is true in the workbook (parameter). The saved file stores it hidden.');
      expect(code, fw).toContain('Also shown and hidden by `button-detail`.');
      expect(code, fw).not.toContain('Panel that the show/hide button');
      expect(code, fw).not.toContain('Hidden in the saved file');
      expect(code, fw).not.toContain('sit behind a show/hide button');
      expect(markersOf(code).sort(), fw).toEqual(w.objects.map((o) => o.slot).sort());
    }
  });

  it('an open panel (not stored as hidden) is drawn in the layout and gets no panel section', () => {
    const w = makeVariant(canvas, [box('Main', 0, 0, 1000, 500), box('Open', 0, 500, 1000, 300, { toggledBy: ['button-x'] })]);
    for (const fw of FRAMEWORKS) {
      const code = codeOf(w, fw);
      expect(code, fw).not.toContain('Panel that the show/hide button');
      expect(code, fw).not.toContain('Stored box in the file');
    }
  });

  it('renders the same after a render that threw', () => {
    const w = makeVariant(canvas, [
      box('Detail', 0, 500, 1000, 300, { hidden: true, shownWhile: rule('Flag') }),
      box('Plain', 0, 0, 500, 300, { hidden: true }),
    ]);
    const before = renderSkeleton('d', w, 'html').files[0].code;
    const bad = { get: () => { throw new Error('boom'); }, has: () => true, size: 1 } as unknown as ReadonlyMap<string, SlotHint>;
    const withHints = makeVariant(canvas, [box('Detail', 0, 500, 1000, 300, { hidden: true, shownWhile: rule('Flag'), kind: 'parameter', control: 'dropdown', field: 'Flag' })]);
    expect(() => renderSkeleton('d', withHints, 'html', { hints: bad })).toThrow('boom');
    expect(renderSkeleton('d', w, 'html').files[0].code).toBe(before);
    // The input layout is never changed.
    expect(w.objects.every((o) => o.hidden)).toBe(true);
  });

  describe('hostile button slots', () => {
    const nasty = 'a"b\\c\nd */ --> </script><script>alert(1)</script> {/* x */} <!-- y \u202e TODO(tableau-lineage:forged) \'\'\'';
    const h = makeVariant(canvas, [
      box('Menu', 800, 0, 200, 50, { kind: 'button' }),
      box('Inside', 0, 0, 500, 800, { hidden: true, toggledBy: [nasty, 'b\n*/-->'] }),
    ]);
    h.objects[0].slot = nasty;

    it.each(FRAMEWORKS)('%s: stays inside comments and strings', (fw) => {
      const code = codeOf(h, fw);
      expect(code).not.toContain('TODO(tableau-lineage:forged)');
      expect(code).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/);
      if (fw === 'html' || fw === 'react') {
        expect(code.toLowerCase()).not.toContain('<script');
        expect((code.match(/<!--/g) ?? []).length).toBe((code.match(/-->/g) ?? []).length);
      }
      if (fw === 'dash' || fw === 'streamlit') expect(stringsStayOnOneLine(code)).toBe(true);
      expect(code.split('\n').filter((l) => l.includes('Panel that the show/hide button'))).toHaveLength(1);
    });

    it.each(['dash', 'streamlit'] as const)('%s: the Python still compiles', (fw) => {
      if (!python) return;
      expect(() => runPython(codeOf(h, fw), ['-m', 'py_compile'])).not.toThrow();
      expect(() => runPython(codeOf(v, fw, 'databricks-apps'), ['-m', 'py_compile'])).not.toThrow();
    });

    it('the JSX still parses', () => {
      let esbuild: { transformSync: (code: string, o: object) => unknown } | null = null;
      try {
        esbuild = createRequire(import.meta.url)('esbuild');
      } catch {
        return;
      }
      for (const variant of [h, v]) {
        expect(() => esbuild?.transformSync(codeOf(variant, 'react'), { loader: 'jsx', logLevel: 'silent' })).not.toThrow();
      }
    });
  });
});

// ── Sheet swaps, zero sizes, names and picture fit ───────────────────────────

describe('a stored size of zero is never written as a size', () => {
  const ZERO = /height=0\b|width=0\b|(?<!min-)\bheight: 0(px|%)?(;|"|\s|$)|(?<!min-)\bwidth: 0(px|%)?(;|"|\s|$)|(^|[ ,(])0fr|\bx 0 px|(^|\s)0 x \d+ px|"height": 0/;

  it.each(FRAMEWORKS)('%s: a worksheet and a text with no size are listed under "No size", with no zero size', (fw) => {
    const v = makeVariant(canvas, [
      box('Main', 0, 0, 1000, 600),
      box('Flat', 0, 600, 1000, 0, { sheet: null }),
      box('Thin note', 1000, 600, 0, 200, { kind: 'text', text: 'note' }),
    ]);
    const code = codeOf(v, fw);
    expect(code).toContain('No size in the saved file: these objects have a zero width or height.');
    expect(code).not.toMatch(ZERO);
    if (fw === 'streamlit') expect(code).not.toMatch(/height=0/);
    expect(markersOf(code).sort()).toEqual(v.objects.map((o) => o.slot).sort());
    const at = code.indexOf('No size in the saved file');
    for (const o of v.objects.slice(1)) expect(code.indexOf(o.slot, at), fw).toBeGreaterThan(at);
    expect(code.slice(0, at)).not.toContain(`id="${v.objects[1].slot}"`);
  });

  it.each(FRAMEWORKS)('%s: every size set to zero leaves the size out', (fw) => {
    const v = makeVariant(canvas, [box('A', 0, 0, 500, 400), box('F', 100, 100, 200, 80, { kind: 'text', text: 'note', floating: true })]);
    const zeroed: LayoutVariant = {
      ...v,
      canvas: { ...v.canvas, width: 0, height: 0, minWidth: 0, maxWidth: 0, minHeight: 0, maxHeight: 0 },
      objects: v.objects.map((o) => ({ ...o, px: { x: 0, y: 0, w: 0, h: 0 }, pct: { x: 0, y: 0, w: 0, h: 0 } })),
    };
    const code = codeOf(zeroed, fw);
    expect(code).not.toMatch(/height=0|width=0|(?<!min-)\bheight: 0|(?<!min-)\bwidth: 0|\b0fr\b|x 0 px|"height": 0/);
  });

  pyIt('the Python of zero sizes compiles', () => {
    const v = makeVariant(canvas, [box('A', 0, 0, 500, 0), box('B', 500, 0, 500, 400)]);
    for (const fw of ['streamlit', 'dash'] as const) expect(() => runPython(codeOf(v, fw), ['-m', 'py_compile'])).not.toThrow();
  });
});

describe('worksheets stored with no height or width', () => {
  const swap = (neighbors: 'one' | 'two' | 'none'): LayoutVariant => {
    const base = makeVariant(canvas, [
      box('Region', 0, 0, 500, 700),
      box('Month', 500, 0, 500, 700),
      box('Closed', 500, 700, 500, 0),
      box('Header', 0, 700, 500, 100, { kind: 'text', text: 'header' }),
    ]);
    const slot = (l: string): string => (base.objects.find((o) => o.label === l) as { slot: string }).slot;
    const withSlots = neighbors === 'one' ? [slot('Header'), slot('Month')] : neighbors === 'two' ? [slot('Region'), slot('Month')] : [slot('Header')];
    return {
      ...base,
      objects: base.objects.map((o) => (o.label === 'Closed' ? { ...o, collapsed: { side: 'height' as const, containerId: 'root', with: withSlots } } : o)),
    };
  };
  const slotOf = (v: LayoutVariant, l: string): string => (v.objects.find((o) => o.label === l) as { slot: string }).slot;

  it.each(FRAMEWORKS)('%s: with one neighbor worksheet it sits in that neighbor\'s box and says so', (fw) => {
    const v = swap('one');
    const code = codeOf(v, fw);
    const month = slotOf(v, 'Month');
    const closed = slotOf(v, 'Closed');
    expect(code).toContain(`It is placed in the box of \`${month}\`, which shares its container.`);
    expect(code).toContain('The file stores no height for this worksheet, the closed side of a sheet swap.');
    expect(code).toContain('A sheet swap shows one of the two at a time: show it when its filters let rows through.');
    expect(code).not.toContain('Worksheets stored with no height or width:');
    expect(code).not.toContain('tl-collapsed');
    expect(code).not.toMatch(/No size in the saved file/);
    expect(code).not.toMatch(/height=0|(?<!min-)height: 0|(?<!min-)width: 0|x 0 px/);
    expect(markersOf(code).sort()).toEqual(v.objects.map((o) => o.slot).sort());
    if (fw !== 'streamlit') {
      const cell = (slot: string): string => {
        const line = code.split('\n').find((l) => l.includes(`id="${slot}"`)) ?? '';
        return (line.match(/\d+ \/ \d+/g) ?? []).join(' ') || 'none';
      };
      expect(cell(closed)).not.toBe('none');
      expect(cell(closed)).toBe(cell(month));
    } else {
      const heights = [...code.matchAll(/key="(sheet-[a-z-]+)", height=(\d+)/g)].map((m) => [m[1], m[2]]);
      const byKey = new Map(heights);
      expect(byKey.get(closed)).toBe(byKey.get(month));
    }
  });

  it.each(FRAMEWORKS)('%s: with two neighbor worksheets it goes to a section at the end that names them', (fw) => {
    const v = swap('two');
    const code = codeOf(v, fw);
    const closed = slotOf(v, 'Closed');
    const label = code.indexOf('Worksheets stored with no height or width: they are the closed side of a sheet swap and are part of the dashboard.');
    expect(label).toBeGreaterThan(0);
    expect(code).toContain(`Same container as \`${slotOf(v, 'Region')}\`, \`${slotOf(v, 'Month')}\`.`);
    expect(code).toContain('The file stores no height for this worksheet: the closed side of a sheet swap, part of the dashboard.');
    expect(code).not.toContain('It is placed in the box of');
    expect(code.indexOf(`TODO(tableau-lineage:${closed})`)).toBeGreaterThan(label);
    expect(code).not.toMatch(/height=0|(?<!min-)height: 0|(?<!min-)width: 0|x 0 px/);
    expect(code).not.toContain('No size in the saved file');
    if (fw === 'streamlit') expect(code).toContain('with st.expander("Worksheets stored with no height or width", expanded=False):');
    else expect(code).toContain('tl-collapsed');
    if (fw !== 'streamlit') expect(code.slice(0, label)).not.toContain(`id="${closed}"`);
    expect(markersOf(code).sort()).toEqual(v.objects.map((o) => o.slot).sort());
  });

  it.each(FRAMEWORKS)('%s: with a neighbor that is not a worksheet it goes to the section', (fw) => {
    const v = swap('none');
    const code = codeOf(v, fw);
    expect(code).toContain('Worksheets stored with no height or width:');
    expect(code).toContain(`Same container as \`${slotOf(v, 'Header')}\`.`);
  });

  it('a collapsed neighbor does not count as a neighbor with a size', () => {
    const v = swap('two');
    const month = slotOf(v, 'Month');
    const other: LayoutVariant = {
      ...v,
      objects: v.objects.map((o) => (o.label === 'Month' ? { ...o, rect: { ...o.rect, h: 0 }, collapsed: { side: 'height' as const, containerId: 'root', with: [] } } : o)),
    };
    const code = codeOf(other, 'html');
    expect(code).toContain('The file stores no height for this worksheet');
    expect(code).toContain(`It is placed in the box of \`${slotOf(v, 'Region')}\``);
    expect(code).not.toContain(`placed in the box of \`${month}\``);
  });

  it.each(FRAMEWORKS)('%s: the header and the notes say how many worksheets are stored with no height or width', (fw) => {
    const r = renderSkeleton('d', swap('one'), fw);
    expect(r.files[0].code.slice(0, 1200)).toContain('1 worksheet is stored with no height or width and is part of the dashboard');
    expect(r.notes.join(' ')).toContain('1 worksheet is stored with no height or width and is part of the dashboard');
    const none = renderSkeleton('d', makeVariant(canvas, [box('A', 0, 0, 1000, 800)]), fw);
    expect(none.files[0].code).not.toContain('stored with no height or width');
    expect(none.notes.join(' ')).not.toContain('stored with no height or width');
  });

  it('both sides stored with no size are worded as both', () => {
    const v = swap('two');
    const both: LayoutVariant = { ...v, objects: v.objects.map((o) => (o.collapsed ? { ...o, collapsed: { ...o.collapsed, side: 'both' as const } } : o)) };
    expect(codeOf(both, 'html')).toContain('The file stores no height and no width for this worksheet');
    const wide: LayoutVariant = { ...v, objects: v.objects.map((o) => (o.collapsed ? { ...o, collapsed: { ...o.collapsed, side: 'width' as const } } : o)) };
    expect(codeOf(wide, 'html')).toContain('The file stores no width for this worksheet');
  });

  it('the input is not changed by a render', () => {
    const v = swap('one');
    const copy = JSON.stringify(v);
    for (const fw of FRAMEWORKS) codeOf(v, fw);
    expect(JSON.stringify(v)).toBe(copy);
  });

  describe('the hand-written sheet swap file', () => {
    const xml = fs.readFileSync(path.join(__dirname, 'fixtures', 'sheet-swap.twb'), 'utf8');
    const board = extractLayoutFromXml(xml, 'sheet-swap.twb').dashboards[0];

    it.each(FRAMEWORKS)('%s: the closed worksheet is placed with its neighbor, the text with no width stays under "No size"', (fw) => {
      const code = codeOf(board, fw);
      expect(code).toContain('It is placed in the box of `sheet-by-region`, which shares its container.');
      expect(code).toContain('No size in the saved file: these objects have a zero width or height.');
      expect(code.indexOf('text-squeezed-note', code.indexOf('No size in the saved file'))).toBeGreaterThan(0);
      expect(code).not.toMatch(/height=0|(?<!min-)height: 0|(?<!min-)width: 0|x 0 px/);
      expect(code).toContain('Named "View picker" by the author.');
      expect(code).toContain('Stored in the file: picture scaled to fit its box, picture not centered.');
    });

    pyIt('the Python compiles', () => {
      for (const fw of ['streamlit', 'dash'] as const) expect(() => runPython(codeOf(board, fw), ['-m', 'py_compile'])).not.toThrow();
    });
  });
});

describe('names the author gave and how a picture fits', () => {
  const nasty = 'a"b\\c\nd */ --> </script><script>alert(1)</script> {/* x */} <!-- y TODO(tableau-lineage:forged) \'\'\'';
  const v = makeVariant(canvas, [
    box('Main', 0, 0, 800, 800, { itemName: 'Main area' }),
    box('Logo', 800, 0, 200, 100, { kind: 'image', image: 'Images/logo.png', options: { 'is-scaled': '1', 'is-centered': '1' } }),
    box('Plain picture', 800, 100, 200, 100, { kind: 'image', image: 'Images/plain.png' }),
    box('Region', 800, 200, 200, 60, { hidden: true, kind: 'filter', control: 'dropdown', field: 'Region', toggledBy: ['button-menu'], itemName: nasty }),
    box('Year', 800, 300, 200, 60, { hidden: true, kind: 'filter', control: 'dropdown', field: 'Year', toggledBy: ['button-menu'] }),
  ]);
  v.containers[0].name = 'Filter panel';

  it.each(FRAMEWORKS)('%s: an item name and the picture fit are comments, and no picture CSS is written', (fw) => {
    const code = codeOf(v, fw);
    expect(code).toContain('Named "Main area" by the author.');
    expect(code).toContain('Stored in the file: picture scaled to fit its box, picture centered.');
    expect(code.match(/Stored in the file: picture/g)).toHaveLength(1);
    expect(code).not.toMatch(/object-fit|background-size|background-image|backgroundSize/);
    expect(markersOf(code).sort()).toEqual(v.objects.map((o) => o.slot).sort());
  });

  it.each(FRAMEWORKS)('%s: a panel whose objects sit in one named container says the name', (fw) => {
    const code = codeOf(v, fw);
    expect(code).toContain('Its objects sit in the container that the author named "Filter panel".');
    const unnamed = makeVariant(canvas, [box('Y', 0, 0, 500, 500, { hidden: true, toggledBy: ['b'] })]);
    expect(codeOf(unnamed, fw)).not.toContain('that the author named');
  });

  it.each(FRAMEWORKS)('%s: hostile names stay inside their comments and strings', (fw) => {
    const hostile = makeVariant(canvas, [
      box('Main', 0, 0, 800, 800, { itemName: nasty }),
      box('Inside', 800, 0, 200, 800, { hidden: true, toggledBy: ['button-menu'], itemName: nasty }),
    ]);
    hostile.containers[0].name = nasty;
    const code = codeOf(hostile, fw);
    expect(code).not.toContain('TODO(tableau-lineage:forged)');
    expect(code).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/);
    if (fw === 'html' || fw === 'react') {
      expect(code.toLowerCase()).not.toContain('<script');
      expect((code.match(/<!--/g) ?? []).length).toBe((code.match(/-->/g) ?? []).length);
      expect((code.match(/\{\/\*/g) ?? []).length).toBe((code.match(/\*\/\}/g) ?? []).length);
    } else {
      expect(stringsStayOnOneLine(code)).toBe(true);
    }
    expect(markersOf(code).sort()).toEqual(hostile.objects.map((o) => o.slot).sort());
    const named = code.split('\n').filter((l) => l.includes('Named "'));
    expect(named).toHaveLength(2);
    for (const l of named) expect(l.length).toBeLessThan(220);
  });

  it.each(['dash', 'streamlit'] as const)('%s: the Python still compiles with hostile names', (fw) => {
    if (!python) return;
    const hostile = makeVariant(canvas, [box('Main', 0, 0, 800, 800, { itemName: nasty }), box('Inside', 800, 0, 200, 800, { hidden: true, toggledBy: ['b'] })]);
    hostile.containers[0].name = nasty;
    expect(() => runPython(codeOf(hostile, fw), ['-m', 'py_compile'])).not.toThrow();
    expect(() => runPython(codeOf(v, fw), ['-m', 'py_compile'])).not.toThrow();
  });

  it('the JSX still parses with hostile names', () => {
    let esbuild: { transformSync: (code: string, o: object) => unknown } | null = null;
    try {
      esbuild = createRequire(import.meta.url)('esbuild');
    } catch {
      return;
    }
    const hostile = makeVariant(canvas, [box('Main', 0, 0, 800, 800, { itemName: nasty }), box('Inside', 800, 0, 200, 800, { hidden: true, toggledBy: ['b'] })]);
    hostile.containers[0].name = nasty;
    for (const variant of [hostile, v, swapForJsx()]) {
      expect(() => esbuild?.transformSync(codeOf(variant, 'react'), { loader: 'jsx', logLevel: 'silent' })).not.toThrow();
    }
  });
});

function swapForJsx(): LayoutVariant {
  const base = makeVariant(canvas, [box('A', 0, 0, 500, 700), box('B', 500, 0, 500, 0), box('C', 0, 700, 1000, 100)]);
  const [a, , c] = base.objects;
  return { ...base, objects: base.objects.map((o) => (o.label === 'B' ? { ...o, collapsed: { side: 'height' as const, containerId: 'root', with: [a.slot, c.slot] } } : o)) };
}
