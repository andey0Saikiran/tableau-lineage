import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  controlLabel,
  extractLayoutFromTwbx,
  extractLayoutFromXml,
  extractThumbnailsFromTwbx,
  extractThumbnailsFromXml,
} from '../src/lib/layoutExtractor';
import { TableauExtractionError } from '../src/lib/extractor';
import type { DashboardLayout, LayoutObject, WorkbookLayout } from '../src/lib/layoutTypes';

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
    expect(d.diagnostics.warnings.some((w) => w.includes('2 objects are hidden'))).toBe(true);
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

  it('caps text at 2000 characters and style at 24 pairs', () => {
    const long = 'x'.repeat(5000);
    const fmts = Array.from({ length: 40 }, (_, i) => `<format attr="a${i}" value="v"/>`).join('');
    const d = inline(
      `<zone id="1" x="0" y="0" w="100000" h="100000" type-v2="layout-basic"><zone id="2" x="0" y="0" w="1000" h="1000" type-v2="text"><formatted-text><run>${long}</run></formatted-text><zone-style>${fmts}</zone-style></zone></zone>`,
    );
    expect(byId(d, '2').text).toHaveLength(2000);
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
