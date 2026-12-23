import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  controlLabel,
  extractLayoutFromTwbx,
  extractLayoutFromXml,
  extractThumbnailsFromTwbx,
  extractThumbnailsFromXml,
  readThumbnailsFromXml,
} from '../src/lib/layoutExtractor';
import { TableauExtractionError } from '../src/lib/extractor';
import type { DashboardLayout, LayoutObject, WorkbookLayout } from '../src/lib/layoutTypes';
import { isPartOfDashboard } from '../src/lib/layoutTypes';
import { imageFitWords, zoneCss, zoneIsDrawn, zoneLookWords } from '../src/lib/layoutCore';

const ROOT = path.join(__dirname, '..');
const FIXTURES = path.join(__dirname, 'fixtures');
const DEMO = path.join(ROOT, 'public', 'demo.twbx');

const xmlOf = (file: string) => fs.readFileSync(path.join(FIXTURES, file), 'utf8');
const layoutOf = (file: string): WorkbookLayout => extractLayoutFromXml(xmlOf(file), file);
const arrayBuffer = (abs: string): ArrayBuffer => {
  const b = fs.readFileSync(abs);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
const dash = (l: WorkbookLayout, name: string): DashboardLayout => {
  const d = l.dashboards.find((x) => x.name === name);
  if (!d) throw new Error(`no dashboard ${name}`);
  return d;
};
const byId = (d: { objects: LayoutObject[] }, id: string): LayoutObject => {
  const o = d.objects.find((x) => x.id === id);
  if (!o) throw new Error(`no object ${id}`);
  return o;
};

/** A one-dashboard workbook around the given zones, for small edge-case tests. */
function inline(zones: string, opts: { size?: string; zonesAttrs?: string; sheets?: string[] } = {}): DashboardLayout {
  const sheets = (opts.sheets ?? ['Sheet One', 'Sheet Two']).map((n) => `<worksheet name="${n}"/>`).join('');
  const size = opts.size ?? '<size maxheight="800" maxwidth="1000" minheight="800" minwidth="1000" sizing-mode="fixed" />';
  const xml = `<?xml version="1.0"?><workbook><worksheets>${sheets}</worksheets><dashboards><dashboard name="D">${size}<zones ${opts.zonesAttrs ?? ''}>${zones}</zones></dashboard></dashboards></workbook>`;
  return extractLayoutFromXml(xml).dashboards[0];
}

describe('the demo workbook', () => {
  const layout = extractLayoutFromTwbx(arrayBuffer(DEMO), 'demo.twbx');
  const d = layout.dashboards[0];

  it('reads one fixed 1000 x 800 dashboard with 12 sheets, 7 filters and 4 parameters', () => {
    expect(layout.dashboards).toHaveLength(1);
    expect(d.name).toBe('Dashboard');
    expect(d.canvas.sizing).toBe('fixed');
    expect([d.canvas.width, d.canvas.height]).toEqual([1000, 800]);
    expect(d.diagnostics.counts).toEqual({ sheet: 12, filter: 7, parameter: 4 });
    expect(d.containers).toHaveLength(1);
    expect(d.worksheets).toHaveLength(12);
  });

  it('reproduces the reference coverage numbers', () => {
    expect(d.diagnostics.tiledCoveragePct).toBe(96.4);
    expect(d.diagnostics.tiledOverlapPct).toBe(0);
  });

  it('places a sheet, a filter and a parameter at their exact pixel boxes', () => {
    const total = d.objects.find((o) => o.label === 'Total Patients');
    expect(total?.px).toEqual({ x: 0, y: 176, w: 175, h: 96 });
    expect(total?.slot).toBe('sheet-total-patients');
    const date = d.objects.find((o) => o.label === 'diagnosis_date');
    expect(date?.px).toEqual({ x: 600, y: 0, w: 200, h: 56 });
    expect(date?.control).toBe('datetime');
    expect(date?.controlLabel).toBe('date picker');
    const cost = d.objects.find((o) => o.label === 'Cost Alert Threshold');
    expect(cost?.kind).toBe('parameter');
    expect(cost?.px).toEqual({ x: 0, y: 48 + 64, w: 1000, h: 48 });
    expect(cost?.control).toBe('slider');
  });

  it('starts the reading order with the cancer_type filter', () => {
    const first = d.objects.find((o) => o.order === 1);
    expect(first?.kind).toBe('filter');
    expect(first?.label).toBe('cancer_type');
  });
});

describe('nested containers, floating zones and controls', () => {
  const layout = layoutOf('layout-main.twb');
  const d = dash(layout, 'Main');

  it('keeps dashboards in file order', () => {
    expect(layout.dashboards.map((x) => x.name)).toEqual(['Main', 'Details']);
  });

  it('reads a horizontal container holding a vertical one with a fixed-size zone', () => {
    const flows = Object.fromEntries(d.containers.map((c) => [c.id, c.flow]));
    expect(flows['1']).toBe('tiled');
    expect(flows['3']).toBe('horizontal');
    expect(flows['4']).toBe('vertical');
    const c4 = d.containers.find((c) => c.id === '4');
    expect(c4?.fixedSize).toBe(300);
    expect(c4?.parentId).toBe('3');
    expect(c4?.depth).toBe(2);
    expect(d.containers.find((c) => c.id === '3')?.distributeEvenly).toBe(true);
    expect(d.containers.find((c) => c.id === '9')?.distributeEvenly).toBe(false);
    expect(byId(d, '8').path).toEqual(['tiled', 'horizontal', 'vertical']);
    expect(d.tree[0].id).toBe('1');
    expect(d.tree[0].children[1].children[0].children.map((n) => n.id)).toEqual(['5', '6', '7', '8']);
  });

  it('treats zones after the root as floating, including a floating container and its children', () => {
    expect(byId(d, '2').floating).toBe(false);
    expect(byId(d, '20').floating).toBe(true);
    expect(d.containers.find((c) => c.id === '23')?.floating).toBe(true);
    expect(byId(d, '24').floating).toBe(true);
    expect(byId(d, '24').parentId).toBe('23');
    expect(byId(d, '24').path).toEqual(['vertical']);
    expect(d.tree.map((n) => n.id)).toEqual(['1', '20', '21', '22', '23', '26', '27', '28', '29', '30', '31']);
    expect(d.diagnostics.tiledOverlapPct).toBe(0);
  });

  it('ties a colour legend to its sheet', () => {
    const legend = byId(d, '7');
    expect(legend.kind).toBe('legend');
    expect(legend.legend).toBe('color');
    expect(legend.sheet).toBe('Revenue Chart');
    expect(legend.slot).toBe('legend-color-revenue-chart');
  });

  it('resolves a filter and a parameter to their captions and plain-word controls', () => {
    const f = byId(d, '5');
    expect(f.field).toBe('Region');
    expect(f.label).toBe('Region');
    expect(f.fieldRef).toBe('[federated.src1].[region_code]');
    expect(f.sheet).toBe('Revenue Chart');
    expect(f.control).toBe('checkdropdown');
    expect(f.controlLabel).toBe('multi-select dropdown');
    expect(f.options).toEqual({ values: 'relevant', 'show-apply': 'true' });
    expect(f.style).toEqual({ margin: '4', 'background-color': '#ffffff' });
    const p = byId(d, '6');
    expect(p.field).toBe('Top N');
    expect(p.sheet).toBeNull();
    expect(p.controlLabel).toBe('slider');
    expect(byId(d, '26').field).toBe('Is Large Order');
  });

  it('gives two objects with the same label distinct slots', () => {
    expect(['5', '27', '28'].map((id) => byId(d, id).slot)).toEqual(['filter-region', 'filter-region-2', 'filter-region-3']);
    expect(new Set(d.objects.map((o) => o.slot)).size).toBe(d.objects.length);
  });

  it('reads sheet flags and the zoom type the dashboard window gives each sheet', () => {
    const s = byId(d, '10');
    expect([s.showTitle, s.showCaption]).toEqual([false, true]);
    expect(s.fit).toBe('entire-view');
    expect(byId(d, '11').fit).toBe('fit-width');
    expect(byId(d, '12').fit).toBeNull();
    expect(byId(d, '12').showTitle).toBeNull();
  });

  it('reads the title, text with run separators, image, web and blank zones', () => {
    expect(byId(d, '2').text).toBe('Sales Overview');
    expect(byId(d, '8').text).toBe('Notes\nhere and more');
    expect(byId(d, '8').label).toBe('Notes here and more');
    const img = byId(d, '29');
    expect(img.image).toBe('C:\\pics\\logo.png');
    expect(img.label).toBe('logo.png');
    expect(img.url).toBe('https://example.com/home');
    expect(byId(d, '30').url).toBe('https://example.com/embed');
    expect(byId(d, '30').label).toBe('https://example.com/embed');
    expect(byId(d, '31').kind).toBe('blank');
    expect(byId(d, '31').label).toBe('');
  });

  it('reads navigate, export and toggle buttons', () => {
    const nav = byId(d, '20');
    expect(nav.kind).toBe('button');
    expect(nav.button).toEqual({
      action: 'navigate',
      target: 'Details',
      caption: 'Go to details',
      tooltip: 'Open the second dashboard',
      image: null,
      toggles: [],
    });
    expect(nav.label).toBe('Go to details');
    const exp = byId(d, '21');
    expect(exp.button?.action).toBe('export');
    expect(exp.button?.target).toBe('pdf');
    expect(exp.label).toBe('Download PDF');
    const tog = byId(d, '22');
    expect(tog.button?.action).toBe('toggle');
    expect(tog.button?.toggles).toEqual(['23', '24']);
    expect(tog.button?.image).toBe('icons/panel.png');
    expect(tog.label).toBe('toggle button');
  });

  it('marks a hidden-by-user container and everything inside it as hidden', () => {
    expect(d.containers.find((c) => c.id === '23')?.hidden).toBe(true);
    expect(byId(d, '24').hidden).toBe(true);
    expect(byId(d, '25').hidden).toBe(true);
    expect(d.objects.filter((o) => o.hidden).map((o) => o.id)).toEqual(['24', '25']);
    // A button shows and hides that container, so the two objects are collapsed, not removed.
    expect(byId(d, '24').toggledBy).toEqual([byId(d, '22').slot]);
    expect(byId(d, '25').toggledBy).toEqual([byId(d, '22').slot]);
    expect(byId(d, '22').toggledBy).toBeUndefined();
    expect(d.diagnostics.warnings).toContain(
      '2 objects are stored as hidden behind a show/hide button, which is the state the file was saved in. They are part of the dashboard.',
    );
    expect(d.diagnostics.warnings.some((w) => w.includes('holds nothing that shows'))).toBe(false);
  });

  it('says so when nothing in the file can show a hidden object', () => {
    const one = extractLayoutFromXml(
      '<workbook><worksheets><worksheet name="A"/><worksheet name="B"/></worksheets><dashboards><dashboard name="D">' +
        '<size maxheight="600" maxwidth="800" minheight="600" minwidth="800" sizing-mode="fixed"/><zones>' +
        '<zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic">' +
        '<zone id="2" x="0" y="0" w="100000" h="50000" name="A"/>' +
        '<zone id="3" x="0" y="50000" w="100000" h="50000" name="B" hidden-by-user="true"/>' +
        '</zone></zones></dashboard></dashboards></workbook>',
    ).dashboards[0];
    expect(byId(one, '3').hidden).toBe(true);
    expect(byId(one, '3').toggledBy).toBeUndefined();
    expect(one.diagnostics.warnings).toContain('1 object is hidden in the saved file, and the file holds nothing that shows it.');
  });

  it('ties a zone to the field that shows and hides it, on the right dashboard only', () => {
    const details = dash(layout, 'Details');
    expect(byId(details, '3').visibleWhen).toBe('Is Large Order');
    expect(byId(details, '2').visibleWhen).toBeNull();
    expect(d.objects.concat().every((o) => o.visibleWhen === null)).toBe(true);
    expect(d.containers.every((c) => c.visibleWhen === null)).toBe(true);
  });

  it('keeps each sheet once in reading order and lists sheets on no dashboard', () => {
    // The hidden floating copy of Detail Table sits higher up than Order Map.
    expect(d.worksheets).toEqual(['Revenue Chart', 'Detail Table', 'Order Map']);
    expect(layout.worksheetNames).toEqual(['Revenue Chart', 'Order Map', 'Detail Table', 'Unused Sheet']);
    expect(layout.orphanWorksheets).toEqual(['Unused Sheet']);
  });

  it('reads a phone layout with vscroll sizing as its own variant', () => {
    expect(d.devices).toHaveLength(1);
    const phone = d.devices[0];
    expect(phone.name).toBe('Phone');
    expect(phone.autoGenerated).toBe(true);
    expect(phone.canvas.sizing).toBe('vscroll');
    expect(phone.canvas.declaredSizing).toBe('vscroll');
    expect(phone.canvas.height).toBe(1400);
    expect(phone.canvas.width).toBeNull();
    expect(phone.objects.map((o) => o.slot)).toEqual(['sheet-revenue-chart', 'sheet-order-map']);
    expect(phone.objects.every((o) => o.px === null)).toBe(true);
    expect(phone.objects[1].pct.y).toBe(50);
  });

  it('reports an automatic phone layout as a stack, never as boxes', () => {
    expect(d.devices[0].arrangement).toBe('stack');
    expect(d.devices[0].stack.map((x) => x.slot)).toEqual(['sheet-revenue-chart', 'sheet-order-map']);
  });

  it('keeps device zones out of the default layout', () => {
    expect(d.objects.filter((o) => o.kind === 'sheet' && o.label === 'Revenue Chart')).toHaveLength(1);
  });
});

describe('file-format variations', () => {
  it('reads a 2018-style file that uses type and no type-v2', () => {
    const d = dash(layoutOf('layout-2018.twb'), 'Old Style');
    expect(d.containers[0].rawType).toBe('layout-basic');
    expect(d.objects.map((o) => o.kind)).toEqual(['sheet', 'sheet', 'filter']);
    const f = byId(d, '4');
    expect(f.rawType).toBe('filter');
    expect(f.controlLabel).toBe('type-in list');
    expect(f.field).toBe('Region');
    expect(byId(d, '2').rawType).toBeNull();
  });

  it('finds a type-v2 that sits behind a feature-flag prefix', () => {
    const d = dash(layoutOf('layout-fcp.twb'), 'Flagged');
    expect(d.tree[0].kind).toBe('container');
    expect(d.containers[0].floating).toBe(false);
    const p = byId(d, '3');
    expect(p.kind).toBe('parameter');
    expect(p.rawType).toBe('paramctrl');
    expect(p.controlLabel).toBe('type-in box');
  });

  it('keeps percentages and no pixels under automatic sizing', () => {
    const l = layoutOf('layout-auto.twb');
    expect(l.dashboards.map((x) => x.name)).toEqual(['Zeta Automatic', 'Alpha No Size', 'Range Guess']);
    const d = dash(l, 'Zeta Automatic');
    expect(d.canvas.sizing).toBe('automatic');
    expect(d.canvas.declaredSizing).toBe('automatic');
    expect(d.canvas.width).toBeNull();
    expect(d.objects.every((o) => o.px === null)).toBe(true);
    expect(d.objects[0].pct).toEqual({ x: 0, y: 0, w: 33.33, h: 100 });
  });

  it('says so when a dashboard has no size element', () => {
    const d = dash(layoutOf('layout-auto.twb'), 'Alpha No Size');
    expect(d.canvas).toEqual({
      sizing: 'automatic',
      declaredSizing: null,
      minWidth: null,
      minHeight: null,
      maxWidth: null,
      maxHeight: null,
      width: null,
      height: null,
    });
    expect(d.diagnostics.warnings).toContain('The file gives no size for this dashboard.');
  });

  it('treats an undeclared size with unequal limits as a range, using the largest size', () => {
    const d = dash(layoutOf('layout-auto.twb'), 'Range Guess');
    expect(d.canvas.sizing).toBe('range');
    expect(d.canvas.declaredSizing).toBeNull();
    expect([d.canvas.width, d.canvas.height]).toEqual([1000, 900]);
  });

  it('treats an undeclared size with equal limits as fixed', () => {
    const d = inline('<zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic"/>', {
      size: '<size maxheight="300" maxwidth="400" minheight="300" minwidth="400" />',
    });
    expect(d.canvas.sizing).toBe('fixed');
    expect(d.canvas.declaredSizing).toBeNull();
  });

  it('converts is-pixels boxes to proportions using the canvas', () => {
    const d = dash(layoutOf('layout-pixels.twb'), 'Pixel Dashboard');
    expect(byId(d, '2').rect).toEqual({ x: 50000, y: 0, w: 50000, h: 100000 });
    expect(byId(d, '2').px).toEqual({ x: 500, y: 0, w: 500, h: 800 });
    expect(d.diagnostics.warnings).toContain(
      'This file stores zone boxes in pixels (is-pixels). They were converted to proportions.',
    );
  });

  it('uses the largest zone edge as the canvas when is-pixels has no canvas size', () => {
    const d = inline(
      '<zone id="1" x="0" y="0" w="500" h="800" name="Sheet One"/><zone id="2" x="500" y="0" w="500" h="400" name="Sheet Two"/>',
      { size: '', zonesAttrs: 'is-pixels="true"' },
    );
    expect(byId(d, '1').rect).toEqual({ x: 0, y: 0, w: 50000, h: 100000 });
    expect(byId(d, '2').rect).toEqual({ x: 50000, y: 0, w: 50000, h: 50000 });
  });

  it('floats everything and warns when no top-level container covers the canvas', () => {
    const d = dash(layoutOf('layout-noroot.twb'), 'No Root');
    expect(d.objects.every((o) => o.floating)).toBe(true);
    expect(d.diagnostics.warnings).toContain(
      'This layout has no tiled root container. Every top-level object is positioned on its own.',
    );
    expect(d.tree).toHaveLength(4);
  });

  it('gives repeated or missing zone ids synthetic auto ids', () => {
    const d = dash(layoutOf('layout-noroot.twb'), 'No Root');
    expect(d.objects.map((o) => o.id)).toEqual(['1', '2', 'auto-1', 'auto-2']);
    expect(d.objects.map((o) => o.slot).slice(2)).toEqual(['blank', 'blank-2']);
  });

  it('does not take a small container as the tiled root', () => {
    const d = inline(
      '<zone id="1" x="0" y="0" w="50000" h="100000" type-v2="layout-basic"><zone id="2" x="0" y="0" w="50000" h="100000" name="Sheet One"/></zone>',
    );
    expect(d.containers[0].floating).toBe(true);
    expect(byId(d, '2').floating).toBe(true);
  });

  it('flows a layout-flow container with no param by its children boxes', () => {
    const d = inline(
      '<zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic">' +
        '<zone id="2" x="0" y="0" w="100000" h="50000" type-v2="layout-flow"><zone id="3" x="0" y="0" w="50000" h="50000" name="Sheet One"/><zone id="4" x="50000" y="0" w="50000" h="50000" name="Sheet Two"/></zone>' +
        '<zone id="5" x="0" y="50000" w="100000" h="50000" type-v2="layout-flow"><zone id="6" x="0" y="50000" w="100000" h="25000" type-v2="empty"/><zone id="7" x="0" y="75000" w="100000" h="25000" type-v2="empty"/></zone>' +
        '</zone>',
    );
    expect(d.containers.find((c) => c.id === '2')?.flow).toBe('horizontal');
    expect(d.containers.find((c) => c.id === '5')?.flow).toBe('vertical');
  });

  it('turns a negative width or height into zero and a missing box into zero', () => {
    const d = inline(
      '<zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic"><zone id="2" w="-5" h="-9" type-v2="empty"/></zone>',
    );
    expect(byId(d, '2').rect).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });

  it('classifies untyped and unfamiliar zones', () => {
    const d = inline(
      '<zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic">' +
        '<zone id="2" x="0" y="0" w="1000" h="1000" name="Sheet One" type-v2="something-new"/>' +
        '<zone id="3" x="0" y="0" w="1000" h="1000" name="Not A Sheet" type-v2="something-new"/>' +
        '<zone id="4" x="0" y="0" w="1000" h="1000" type-v2="dashboard-object"/>' +
        '<zone id="5" x="0" y="0" w="1000" h="1000"><zone id="6" x="0" y="0" w="500" h="500" type-v2="empty"/></zone>' +
        '<zone id="7" x="0" y="0" w="1000" h="1000" type-v2="add-in" name="My Add In"/>' +
        '</zone>',
    );
    expect(byId(d, '2').kind).toBe('sheet');
    expect(byId(d, '3').kind).toBe('unknown');
    expect(byId(d, '3').label).toBe('Not A Sheet');
    expect(byId(d, '4').kind).toBe('unknown');
    expect(byId(d, '4').label).toBe('dashboard-object');
    const c5 = d.containers.find((c) => c.id === '5');
    expect(c5?.flow).toBe('tiled');
    expect(c5?.childIds).toEqual(['6']);
    expect(byId(d, '7').kind).toBe('extension');
    expect(byId(d, '7').label).toBe('My Add In');
  });

  it('keeps children under a non-container zone in the tree', () => {
    const d = inline(
      '<zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic"><zone id="2" x="0" y="0" w="1000" h="1000" name="Sheet One"><zone id="3" x="0" y="0" w="500" h="500" type-v2="empty"/></zone></zone>',
    );
    const sheet = d.tree[0].children[0];
    expect(sheet.id).toBe('2');
    expect(sheet.children.map((n) => n.id)).toEqual(['3']);
    expect(byId(d, '3').parentId).toBe('2');
  });

  it('caps text at 5000 characters, records the cut, and caps style at 24 pairs', () => {
    const long = 'x'.repeat(6200);
    const fmts = Array.from({ length: 40 }, (_, i) => `<format attr="a${i}" value="v"/>`).join('');
    const d = inline(
      `<zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic"><zone id="2" x="0" y="0" w="1000" h="1000" type-v2="text"><formatted-text><run>${long}</run></formatted-text><zone-style>${fmts}</zone-style></zone></zone>`,
    );
    expect(byId(d, '2').text).toHaveLength(5000);
    expect(byId(d, '2').textCutAt).toBe(5000);
    expect(byId(d, '2').textLength).toBe(6200);
    expect(byId(d, '2').label).toHaveLength(60);
    expect(Object.keys(byId(d, '2').style)).toHaveLength(24);
  });

  it('gives a workbook with no dashboards an empty result', () => {
    const l = extractLayoutFromXml('<workbook><worksheets><worksheet name="A"/></worksheets></workbook>');
    expect(l.dashboards).toEqual([]);
    expect(l.worksheetNames).toEqual(['A']);
    expect(l.orphanWorksheets).toEqual(['A']);
  });

  it('warns about a dashboard with no zones instead of throwing', () => {
    const d = inline('', { zonesAttrs: '' });
    expect(d.objects).toEqual([]);
    expect(d.diagnostics.warnings.some((w) => w.includes('no layout zones'))).toBe(true);
  });

  it('throws only the extraction error for XML that does not parse', () => {
    expect(() => extractLayoutFromXml('<workbook><dashboards></workbook>')).toThrow(TableauExtractionError);
  });
});

describe('stories', () => {
  const l = layoutOf('layout-story.twb');
  const story = dash(l, 'My Story');

  it('flags a storyboard and reads its story points', () => {
    expect(story.isStory).toBe(true);
    expect(dash(l, 'Plain Board').isStory).toBe(false);
    expect(story.storyPoints).toEqual([
      { caption: 'First look', sheet: 'Sales B' },
      { caption: 'Second look', sheet: 'Plain Board' },
    ]);
    expect(story.objects.map((o) => [o.kind, o.label])).toEqual([
      ['story', 'story'],
      ['story-nav', 'story navigation'],
    ]);
  });

  it('does not call a sheet an orphan when a story point captures it', () => {
    expect(l.orphanWorksheets).toEqual(['Never Shown']);
  });
});

describe('thumbnails', () => {
  it('keeps a valid PNG and drops one that is not a PNG or not base64', () => {
    const thumbs = extractThumbnailsFromXml(xmlOf('layout-thumbs.twb'));
    expect(thumbs).toHaveLength(1);
    expect(thumbs[0].name).toBe('Good One');
    expect(thumbs[0].width).toBe(1);
    expect(thumbs[0].height).toBe(1);
    expect(thumbs[0].mimeType).toBe('image/png');
    expect(thumbs[0].base64).not.toMatch(/\s/);
    expect(thumbs[0].base64.startsWith('iVBORw0KGgo')).toBe(true);
  });

  const png = (opts: { w?: number; h?: number; iend?: boolean } = {}): string => {
    const b = (n: number[]): number[] => n;
    const be = (n: number): number[] => [(n / 16777216) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
    const bytes = [
      ...b([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]),
      ...be(opts.w ?? 2),
      ...be(opts.h ?? 2),
      ...b([8, 6, 0, 0, 0, 1, 2, 3, 4, 9, 9, 9, 9]),
      ...(opts.iend === false ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] : [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]),
    ];
    return Buffer.from(bytes).toString('base64');
  };
  const withThumb = (data: string) => `<workbook><thumbnails><thumbnail name="T" width="2" height="2">${data}</thumbnail></thumbnails></workbook>`;

  it('keeps a PNG with a good signature, header size and end chunk', () => {
    expect(extractThumbnailsFromXml(withThumb(png()))).toHaveLength(1);
  });

  it('leaves out a PNG start followed by something else, with a note', () => {
    const html = Buffer.from('\x89PNG\r\n\x1a\n<html><script>alert(1)</script></html>', 'latin1').toString('base64');
    const read = readThumbnailsFromXml(withThumb(html));
    expect(read.thumbnails).toEqual([]);
    expect(read.omitted).toHaveLength(1);
    expect(read.omitted[0]).toContain('PNG');
  });

  it('leaves out an image whose header claims more than 4000 x 4000 pixels, or none', () => {
    expect(extractThumbnailsFromXml(withThumb(png({ w: 60000, h: 60000 })))).toEqual([]);
    expect(extractThumbnailsFromXml(withThumb(png({ w: 4001, h: 10 })))).toEqual([]);
    expect(extractThumbnailsFromXml(withThumb(png({ w: 4000, h: 4000 })))).toHaveLength(1);
    expect(extractThumbnailsFromXml(withThumb(png({ w: 0, h: 5 })))).toEqual([]);
  });

  it('leaves out an image that does not end with an end chunk', () => {
    const read = readThumbnailsFromXml(withThumb(png({ iend: false })));
    expect(read.thumbnails).toEqual([]);
    expect(read.omitted[0]).toContain('end chunk');
  });

  it('drops a thumbnail over 2,000,000 characters', () => {
    const big = `iVBORw0KGgo${'A'.repeat(2_000_000)}`;
    const xml = `<workbook><thumbnails><thumbnail name="Big" width="1" height="1">${big}</thumbnail></thumbnails></workbook>`;
    expect(extractThumbnailsFromXml(xml)).toEqual([]);
  });

  it('returns nothing for a workbook with no thumbnails', () => {
    expect(extractThumbnailsFromXml('<workbook/>')).toEqual([]);
    expect(extractThumbnailsFromTwbx(arrayBuffer(DEMO))).toBeInstanceOf(Array);
  });
});

describe('text objects and titles', () => {
  const layout = layoutOf('layout-inserts.twb');
  const d = dash(layout, 'Overview');

  it('resolves inserts to field and parameter captions and keeps them visibly inserts', () => {
    expect(byId(d, '2').text).toBe('Sales for <Sales> in <Page Name>');
    expect(byId(d, '2').textInserts).toEqual(['Sales']);
    expect(byId(d, '3').text).toBe('Showing top <Top N> by <Region> and <Top N>, then <Unknown Thing>.');
    expect(byId(d, '3').textInserts).toEqual(['Top N', 'Region', 'Unknown Thing']);
  });

  it('sets no insert list and no cut marker on plain text that fits', () => {
    const plain = inline(
      '<zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic"><zone id="2" x="0" y="0" w="1000" h="1000" type-v2="text"><formatted-text><run>Hello &lt;Page Name&gt; and 1 &lt; 2</run></formatted-text></zone></zone>',
    );
    expect(byId(plain, '2').text).toBe('Hello <Page Name> and 1 < 2');
    expect(byId(plain, '2').textInserts).toBeUndefined();
    expect(byId(plain, '2').textCutAt).toBeUndefined();
    expect(byId(plain, '2').textLength).toBeUndefined();
  });

  it('does not copy the letter the file stores in front of a whitespace-only run into the text, label or id', () => {
    const d = inline(
      '<zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic"><zone id="2" x="0" y="0" w="1000" h="1000" type-v2="text"><formatted-text><run bold="true">| Sales Dashboard |</run><run>\u00c6 </run></formatted-text></zone><zone id="3" x="0" y="1000" w="1000" h="1000" type-v2="text"><formatted-text><run>Line one</run><run>\u00c6&#10;</run><run>Line two</run><run>\u00c6&#9;</run><run>end</run></formatted-text></zone></zone>',
    );
    // The text keeps the stored space; the label is tidied.
    expect(byId(d, '2').text).toBe('| Sales Dashboard | ');
    expect(byId(d, '2').label).toBe('| Sales Dashboard |');
    expect(byId(d, '2').slot).toBe('text-sales-dashboard');
    expect(byId(d, '3').text).toBe('Line one\nLine two\tend');
    expect(JSON.stringify(d)).not.toContain('\u00c6');
  });

  it('leaves an unclosed or non-field insert as written', () => {
    const odd = inline(
      '<zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic"><zone id="2" x="0" y="0" w="1000" h="1000" type-v2="text"><formatted-text><run>a &lt;[x].[y] b &lt;[ never closed</run></formatted-text></zone></zone>',
    );
    expect(byId(odd, '2').text).toBe('a <[x].[y] b <[ never closed');
    expect(byId(odd, '2').textInserts).toBeUndefined();
  });

  it('counts the cut against the text after inserts are resolved, and removes invisible characters', () => {
    const run = `<[federated.shop1].[none:Region Code:nk]>${'y'.repeat(5100)}\u202Ez`;
    const xml = xmlOf('layout-inserts.twb').replace("Showing top &lt;[Parameters].[Parameter 3]&gt;", run.replace(/</g, '&lt;').replace(/>/g, '&gt;'));
    const o = byId(dash(extractLayoutFromXml(xml), 'Overview'), '3');
    expect(o.text?.startsWith('<Region>yyy')).toBe(true);
    expect(o.textCutAt).toBe(5000);
    expect(o.textLength).toBeGreaterThan(5100);
    expect(o.text).not.toContain('\u202E');
  });
});

describe('show and hide buttons', () => {
  const d = dash(layoutOf('layout-inserts.twb'), 'Overview');

  it('lists the slots inside the target zone and says when the zone is gone', () => {
    const b = d.objects.find((o) => o.id === '7')?.button;
    expect(b?.toggles).toEqual(['4', '9']);
    expect(b?.toggleTargets).toEqual([
      { zoneId: '4', found: true, slots: ['sheet-revenue', 'sheet-trend'] },
      { zoneId: '9', found: false, slots: [] },
    ]);
  });

  it('points a button at a single object by its slot', () => {
    expect(d.objects.find((o) => o.id === '8')?.button?.toggleTargets).toEqual([
      { zoneId: '5', found: true, slots: ['sheet-revenue'] },
    ]);
  });

  it('caps the slots listed for a big target zone', () => {
    const kids = Array.from({ length: 30 }, (_, i) => `<zone id="${i + 10}" name="Sheet One" x="0" y="${i * 100}" w="1000" h="100"/>`).join('');
    const big = inline(
      `<zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic"><zone id="2" x="0" y="0" w="100000" h="50000" type-v2="layout-flow" param="vert">${kids}</zone><zone id="3" type-v2="dashboard-object" x="0" y="60000" w="1000" h="1000"><button action="tsc:toggle"><toggle-action>zone-ids=[2]</toggle-action></button></zone></zone>`,
    );
    const t = big.objects.find((o) => o.id === '3')?.button?.toggleTargets?.[0];
    expect(t?.slots).toHaveLength(20);
    expect(t?.slotsCut).toBe(true);
  });

  it('reads button text in linear time, even when the text is huge', () => {
    const junk = '{'.repeat(400000);
    const xml = `<workbook><worksheets><worksheet name="A"/></worksheets><dashboards><dashboard name="D"><zones><zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic"><zone id="2" type-v2="dashboard-object" x="0" y="0" w="1000" h="1000"><button action="tsc:goto-sheet window-id=&quot;${junk}"/></zone><zone id="3" type-v2="dashboard-object" x="0" y="0" w="1000" h="1000"><button action="tsc:toggle"><toggle-action>zone-ids=[${'1,'.repeat(200000)}</toggle-action></button></zone></zone></zones></dashboard></dashboards></workbook>`;
    const started = Date.now();
    const l = extractLayoutFromXml(xml);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(l.dashboards[0].objects).toHaveLength(2);
  });
});

describe('show and hide rules as real workbooks store them', () => {
  // Shape taken from real files: the visibility node names the dashboard by the <simple-id> inside
  // <dashboard>, the window carries a different uuid, and a zone whose field was false is stored hidden.
  const xml = `<workbook>
    <datasources>
      <datasource name="Parameters"><column caption="Show detail" name="[Parameter 3]" datatype="boolean" param-domain-type="list" value="false" /></datasource>
      <datasource caption="Orders" name="federated.x1">
        <column caption="Page two" name="[Calculation_22]" datatype="boolean"><calculation class="tableau" formula="[Parameters].[Parameter 3]" /></column>
      </datasource>
    </datasources>
    <worksheets><worksheet name="Main" /><worksheet name="Detail" /><worksheet name="Extra" /></worksheets>
    <dashboards>
      <dashboard name="Board">
        <size maxheight="800" maxwidth="1000" minheight="800" minwidth="1000" sizing-mode="fixed" />
        <zones>
          <zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic">
            <zone id="2" x="0" y="0" w="100000" h="50000" name="Main" />
            <zone id="5" x="0" y="50000" w="100000" h="50000" type-v2="layout-flow" param="horz">
              <zone id="6" x="0" y="50000" w="50000" h="50000" name="Extra" />
              <zone id="7" x="50000" y="50000" w="50000" h="50000" type-v2="text"><formatted-text><run>Note</run></formatted-text></zone>
            </zone>
          </zone>
          <zone id="3" x="10000" y="10000" w="80000" h="80000" name="Detail" hidden-by-user="true" />
        </zones>
        <devicelayouts>
          <devicelayout auto-generated="true" name="Phone">
            <size maxheight="1400" minheight="800" sizing-mode="vscroll" />
            <zones>
              <zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic">
                <zone id="2" x="0" y="0" w="100000" h="50000" name="Main" />
                <zone id="3" x="10000" y="10000" w="80000" h="80000" name="Detail" hidden-by-user="true" />
              </zone>
            </zones>
          </devicelayout>
        </devicelayouts>
        <simple-id uuid="{11111111-AAAA-0000-0000-000000000001}" />
      </dashboard>
      <dashboard name="Other">
        <zones><zone id="3" x="0" y="0" w="100000" h="100000" name="Main" /></zones>
        <simple-id uuid="{22222222-AAAA-0000-0000-000000000002}" />
      </dashboard>
    </dashboards>
    <windows>
      <window class="dashboard" name="Board"><simple-id uuid="{99999999-BBBB-0000-0000-000000000009}" /></window>
      <window class="dashboard" name="Other"><simple-id uuid="{88888888-BBBB-0000-0000-000000000008}" /></window>
    </windows>
    <datagraph><graph>
      <nodes>
        <dashboard-zone-visibility-node dashboard-identifier="{11111111-AAAA-0000-0000-000000000001}" node-guid="n1" visibility-input-guid="in-3" zone-id="3" />
        <dashboard-zone-visibility-node dashboard-identifier="{11111111-AAAA-0000-0000-000000000001}" node-guid="n2" visibility-input-guid="in-5" zone-id="5" />
        <single-value-field-node fieldname="[Parameters].[Parameter 3]" fieldname-input-guid="f1" node-guid="n3" value-output-guid="out-p" />
        <single-value-field-node fieldname="[federated.x1].[Calculation_22]" fieldname-input-guid="f2" node-guid="n4" value-output-guid="out-c" />
      </nodes>
      <edges><edge from="out-p" to="in-3" /><edge from="out-c" to="in-5" /></edges>
    </graph></datagraph>
  </workbook>`;
  const l = extractLayoutFromXml(xml);
  const board = dash(l, 'Board');

  it('finds the rules through the id inside the dashboard element', () => {
    const detail = byId(board, '3');
    expect(detail.visibleWhen).toBe('Show detail');
    expect(detail.shownWhile).toEqual({ field: 'Show detail', kind: 'parameter', datasource: 'Parameters', own: true, zoneId: '3' });
    // Stored as hidden because the parameter was false: the flag stays, the rule says why.
    expect(detail.hidden).toBe(true);
    const box = board.containers.find((c) => c.id === '5');
    expect(box?.visibleWhen).toBe('Page two');
    expect(box?.shownWhile).toEqual({ field: 'Page two', kind: 'calculation', datasource: 'Orders', own: true, zoneId: '5' });
  });

  it('gives an object inside a container the rule of that container', () => {
    for (const id of ['6', '7']) {
      const o = byId(board, id);
      expect(o.visibleWhen).toBeNull();
      expect(o.shownWhile).toEqual({ field: 'Page two', kind: 'calculation', datasource: 'Orders', own: false, zoneId: '5' });
    }
    expect(byId(board, '2').shownWhile).toBeUndefined();
  });

  it('does not give the rule to the same zone id on another dashboard', () => {
    const other = dash(l, 'Other');
    expect(other.objects.every((o) => o.visibleWhen === null && o.shownWhile === undefined)).toBe(true);
  });

  it('keeps an object that is hidden only by its rule in the phone stack, and says so', () => {
    const phone = board.devices[0];
    expect(phone.arrangement).toBe('stack');
    expect(phone.stack.map((x) => x.slot)).toEqual(['sheet-main', 'sheet-detail']);
    expect(phone.diagnostics.warnings.join(' ')).toContain('stored as hidden because the field that shows it was false');
    expect(phone.diagnostics.warnings.join(' ')).not.toContain('holds nothing that shows');
  });
});

describe('sizes that are not usable numbers', () => {
  it('treats infinite, negative and absurd sizes and positions as missing', () => {
    const d = inline(
      '<zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic"><zone id="2" x="-5" y="1e308" w="Infinity" h="-30" type-v2="text" is-fixed="true" fixed-size="1e308"><formatted-text><run>x</run></formatted-text></zone><zone id="3" x="0" y="0" w="1000" h="1000" name="Sheet One"/></zone>',
      { size: '<size maxheight="1e308" maxwidth="-10" minheight="NaN" minwidth="1000" sizing-mode="range"/>' },
    );
    const o = byId(d, '2');
    expect(o.rect).toEqual({ x: 0, y: 0, w: 0, h: 0 });
    expect(o.fixedSize).toBeNull();
    expect(d.canvas.maxHeight).toBeNull();
    expect(d.canvas.maxWidth).toBeNull();
    expect(d.canvas.minHeight).toBeNull();
    expect(d.canvas.width).toBe(1000);
    const everyNumber = JSON.stringify(d);
    expect(everyNumber).not.toMatch(/Infinity|NaN|1e\+?308/);
  });
});

describe('long strings', () => {
  it('clips control mode, raw type and fit values, but not zone ids or sheet names', () => {
    const long = 'm'.repeat(1000);
    const d = inline(
      `<zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic"><zone id="2" x="0" y="0" w="1000" h="1000" type-v2="filter" param="[ds].[Region]" mode="${long}" name="Sheet One"/><zone id="3" x="0" y="1000" w="1000" h="1000" type-v2="${long}"/></zone>`,
    );
    const f = byId(d, '2');
    expect(f.control).toHaveLength(80);
    expect(f.controlLabel).toHaveLength(80);
    expect(byId(d, '3').rawType).toHaveLength(80);
    expect(f.sheet).toBe('Sheet One');
  });
});

describe('controlLabel', () => {
  it('names filter and parameter controls in plain words', () => {
    expect(controlLabel('filter', 'checkdropdown')).toBe('multi-select dropdown');
    expect(controlLabel('filter', 'radiolist')).toBe('single-select list (radio buttons)');
    expect(controlLabel('parameter', 'compact')).toBe('dropdown');
    expect(controlLabel('parameter', 'type_in')).toBe('type-in box');
  });

  it('keeps the same mode meaning different things for filters and parameters', () => {
    expect(controlLabel('filter', 'list')).toBe('single-select list');
    expect(controlLabel('parameter', 'list')).toBe('radio-button list');
  });

  it('returns an unknown mode as written and null for no mode', () => {
    expect(controlLabel('filter', 'brand-new-mode')).toBe('brand-new-mode');
    expect(controlLabel('filter', 'constructor')).toBe('constructor');
    expect(controlLabel('parameter', null)).toBeNull();
  });
});

describe('every workbook in the repo', () => {
  const files = [
    ...fs.readdirSync(FIXTURES).filter((f) => /\.twbx?$/.test(f)).map((f) => path.join(FIXTURES, f)),
    DEMO,
  ];

  it.each(files.map((f) => [path.basename(f), f]))('reads %s without throwing', (_name, abs) => {
    const l = abs.endsWith('.twbx')
      ? extractLayoutFromTwbx(arrayBuffer(abs), path.basename(abs))
      : extractLayoutFromXml(fs.readFileSync(abs, 'utf8'), path.basename(abs));
    expect(Array.isArray(l.dashboards)).toBe(true);
    for (const d of l.dashboards) {
      expect(new Set(d.objects.map((o) => o.slot)).size).toBe(d.objects.length);
      expect(d.diagnostics.tiledOverlapPct).toBeGreaterThanOrEqual(0);
    }
    if (abs.endsWith('.twbx')) expect(extractThumbnailsFromTwbx(arrayBuffer(abs))).toBeInstanceOf(Array);
  });
});

describe('device layouts as real workbooks store them', () => {
  const layout = layoutOf('layout-devices.twb');

  it('reads an automatic phone layout as an ordered stack with its fixed heights', () => {
    const phone = dash(layout, 'Auto Phone').devices[0];
    expect(phone.autoGenerated).toBe(true);
    expect(phone.arrangement).toBe('stack');
    // Stacking order is the order of the zones in the phone layout. The hidden zone is left out.
    expect(phone.stack).toEqual([
      { slot: 'sheet-region-map', heightPx: 280 },
      { slot: 'sheet-city-detail', heightPx: null },
    ]);
  });

  it('does not pass the copied desktop boxes off as geometry', () => {
    const phone = dash(layout, 'Auto Phone').devices[0];
    // Read as positions, the stored boxes run past the right edge and overlap.
    expect(byId(phone, '10').rect.x + byId(phone, '10').rect.w).toBeGreaterThan(100000);
    expect(phone.diagnostics.tiledOverlapPct).toBe(0);
    expect(phone.diagnostics.tiledCoveragePct).toBe(0);
    expect(phone.diagnostics.warnings.some((w) => /overlap/i.test(w))).toBe(false);
    expect(phone.diagnostics.warnings[0]).toContain('stacked top to bottom');
    expect(phone.diagnostics.warnings.some((w) => w.startsWith('1 object is hidden'))).toBe(true);
  });

  it('keeps the boxes of a phone layout the author arranged', () => {
    const phone = dash(layout, 'Arranged').devices[0];
    expect(phone.autoGenerated).toBe(false);
    expect(phone.arrangement).toBe('boxes');
    expect(phone.stack).toEqual([]);
    expect(byId(phone, '5').pct).toEqual({ x: 0, y: 60, w: 100, h: 40 });
  });

  it('treats a layout whose boxes all copy the desktop ones as a stack, even when not marked automatic', () => {
    const tablet = dash(layout, 'Arranged').devices[1];
    expect(tablet.name).toBe('Tablet');
    expect(tablet.autoGenerated).toBe(false);
    expect(tablet.arrangement).toBe('stack');
    expect(tablet.stack.map((x) => x.slot)).toEqual(['sheet-region-map', 'sheet-trend']);
    expect(tablet.diagnostics.warnings[0]).toContain('copy of the desktop one');
  });

  it('leaves the default layout of the same dashboard untouched', () => {
    const d = dash(layout, 'Auto Phone');
    expect(byId(d, '10').floating).toBe(true);
    expect(byId(d, '3').floating).toBe(false);
  });
});

describe('a sheet swap as real workbooks store it', () => {
  // Two worksheets in one vertical container; the one whose filter left it empty is stored with h='0'.
  const layout = extractLayoutFromXml(xmlOf('sheet-swap.twb'), 'sheet-swap.twb');
  const dash = layout.dashboards[0];
  const bySlot = (slot: string) => {
    const o = dash.objects.find((x) => x.slot === slot);
    if (!o) throw new Error(`no object ${slot}`);
    return o;
  };

  it('marks the worksheet with no height as the closed side of a swap and names what shares its container', () => {
    const closed = bySlot('sheet-by-month');
    expect(closed.hidden).toBe(false);
    expect(closed.rect.h).toBe(0);
    expect(closed.collapsed).toEqual({ side: 'height', containerId: closed.parentId, with: ['text-pick-a-view', 'sheet-by-region'] });
    expect(isPartOfDashboard(closed)).toBe(true);
    expect(bySlot('sheet-by-region').collapsed).toBeUndefined();
  });

  it('does not mark an object with no size that is not a worksheet', () => {
    const note = bySlot('text-squeezed-note');
    expect(note.rect.w).toBe(0);
    expect(note.collapsed).toBeUndefined();
    expect(isPartOfDashboard(note)).toBe(false);
  });

  it('says in the warnings that the worksheet is part of the dashboard', () => {
    const w = dash.diagnostics.warnings.filter((x) => x.includes('no height or no width'));
    expect(w).toEqual([
      '1 worksheet is stored with no height or no width. Tableau gives a worksheet in a container no space while its filters leave it nothing to show, which is how one sheet is swapped for another. It is part of the dashboard.',
    ]);
  });

  it('keeps the closed worksheet in an automatic phone stack', () => {
    const phone = dash.devices.find((d) => d.name === 'Phone');
    expect(phone?.arrangement).toBe('stack');
    expect(phone?.stack.map((x) => x.slot)).toEqual(['sheet-by-region', 'sheet-by-month']);
    expect(phone?.diagnostics.warnings.some((x) => x.endsWith('It is part of the stack.'))).toBe(true);
  });

  it('reads the names the author gave a container and an object', () => {
    const container = dash.containers.find((c) => c.id === bySlot('sheet-by-month').parentId);
    expect(container?.name).toBe('Swap container');
    expect(bySlot('param-view').itemName).toBe('View picker');
    expect(bySlot('sheet-by-region').itemName).toBeUndefined();
  });

  it('reads how a picture sits in its box', () => {
    const logo = bySlot('image-logo-png');
    expect(logo.options).toEqual({ 'is-scaled': '1', 'is-centered': '0' });
    expect(imageFitWords(logo)).toEqual(['picture scaled to fit its box', 'picture not centered']);
    expect(imageFitWords(bySlot('sheet-by-region'))).toEqual([]);
  });

  it('does not mark a worksheet with no size that sits in no container', () => {
    const xml = `<workbook><worksheets><worksheet name="A" /><worksheet name="B" /></worksheets><dashboards><dashboard name="D">
      <size maxheight="800" maxwidth="1000" minheight="800" minwidth="1000" sizing-mode="fixed" />
      <zones>
        <zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic"><zone id="2" x="0" y="0" w="100000" h="100000" name="A" /></zone>
        <zone id="3" x="1000" y="1000" w="0" h="0" name="B" />
      </zones></dashboard></dashboards></workbook>`;
    const b = extractLayoutFromXml(xml, 'x').dashboards[0].objects.find((o) => o.sheet === 'B');
    expect(b?.collapsed).toBeUndefined();
    expect(b ? isPartOfDashboard(b) : null).toBe(false);
  });
});

describe('stored styling', () => {
  const styled = (rule: string, value: string, zones = '<zone h="100000" id="1" name="Sheet One" w="100000" x="0" y="0"/>') =>
    extractLayoutFromXml(
      `<?xml version="1.0"?><workbook><worksheets><worksheet name="Sheet One"/></worksheets><dashboards><dashboard name="D">` +
        `<style><style-rule element="dash-title"><format attr="background-color" value="#ff0000"/></style-rule>` +
        `<style-rule element="${rule}"><format attr="color" value="#00ff00"/><format attr="background-color" value="${value}"/></style-rule></style>` +
        `<size maxheight="800" maxwidth="1000" minheight="800" minwidth="1000"/><zones>${zones}</zones></dashboard></dashboards></workbook>`,
    ).dashboards[0];

  it('reads the background color of the dashboard from its own style rules, with the rule that holds it', () => {
    expect(styled('table', '#1b1b1b').background).toEqual({ color: '#1b1b1b', rule: 'table' });
    expect(styled('dashboard', '#f5f5f580').background).toEqual({ color: '#f5f5f580', rule: 'dashboard' });
  });

  it('reports no background when the file stores none, a transparent one, or something that is not a color', () => {
    expect(inline('<zone h="100000" id="1" name="Sheet One" w="100000" x="0" y="0"/>').background).toBeUndefined();
    expect(styled('table', '#ffffff00').background).toBeUndefined();
    expect(styled('table', 'red; x').background).toBeUndefined();
    expect(styled('dash-text', '#1b1b1b').background).toBeUndefined();
  });

  it('keeps the stored style of an object and of a container', () => {
    const d = inline(
      '<zone h="100000" id="1" type-v2="layout-flow" param="vert" w="100000" x="0" y="0">' +
        '<zone h="50000" id="2" name="Sheet One" w="100000" x="0" y="0"><zone-style><format attr="border-color" value="#4e79a7"/><format attr="border-style" value="solid"/><format attr="border-width" value="1"/><format attr="margin" value="4"/><format attr="background-color" value="#f3faf9"/></zone-style></zone>' +
        '<zone h="50000" id="3" type-v2="empty" w="100000" x="0" y="50000"><zone-style><format attr="border-style" value="none"/><format attr="border-width" value="0"/><format attr="background-color" value="#ff0000"/></zone-style></zone>' +
        '<zone-style><format attr="background-color" value="#ffffff"/><format attr="padding" value="6"/></zone-style></zone>',
    );
    expect(zoneCss(byId(d, '2').style)).toEqual([
      ['background-color', '#f3faf9'],
      ['border', '1px solid #4e79a7'],
      ['margin', '4px'],
    ]);
    const blank = byId(d, '3');
    expect([blank.kind, zoneIsDrawn(blank.style), zoneLookWords(blank.style)]).toEqual(['blank', true, 'fill #ff0000']);
    expect(zoneCss(d.containers[0].style)).toEqual([
      ['background-color', '#ffffff'],
      ['padding', '6px'],
    ]);
  });
});
