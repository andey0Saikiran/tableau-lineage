import { describe, expect, it } from 'vitest';
import { renderWireframeSvg, renderWireframeText } from '../src/lib/layoutWireframe';
import { demoDashboard, makeCanvas, makeVariant } from './helpers/layoutFactory';
import type { ObjectSpec } from './helpers/layoutFactory';

const canvas = makeCanvas(1000, 800);
const box = (label: string, x: number, y: number, w: number, h: number, extra: Partial<ObjectSpec> = {}): ObjectSpec => ({
  label,
  x,
  y,
  w,
  h,
  ...extra,
});

function parseSvg(svg: string): Document {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  return doc as unknown as Document;
}

describe('renderWireframeText', () => {
  const demo = demoDashboard();

  it('starts with the title and the canvas size', () => {
    const lines = renderWireframeText(demo, { title: 'Oncology overview' }).split('\n');
    expect(lines[0]).toBe('Oncology overview');
    expect(lines[1]).toBe('1000 x 800 px, fixed');
    expect(renderWireframeText(demo).split('\n')[0]).toBe('Dashboard');
  });

  it('says so when the file has no pixel size', () => {
    const v = makeVariant(makeCanvas(null, null, 'automatic'), [{ label: 'Only', x: 0, y: 0, w: 100000, h: 100000 }]);
    const out = renderWireframeText(v);
    expect(out.split('\n')[1]).toBe('no pixel size, automatic');
    expect(out).toContain('at 0%,0% size 100%x100%');
    expect(out).not.toContain(' px size');
  });

  it('draws at the width asked for, clamped to 40 to 160, with a 4:3 height when unknown', () => {
    const v = makeVariant(makeCanvas(null, null, 'automatic'), [{ label: 'Only', x: 0, y: 0, w: 100000, h: 100000 }]);
    const drawing = (w?: number) => renderWireframeText(v, { width: w }).split('\n').slice(2).filter((l) => /^[+|]/.test(l));
    expect(drawing(100)).toHaveLength(38);
    expect(Math.max(...drawing(100).map((l) => l.length))).toBe(100);
    expect(Math.max(...drawing(10).map((l) => l.length))).toBe(40);
    expect(Math.max(...drawing(500).map((l) => l.length))).toBe(160);
    expect(drawing(40)).toHaveLength(15);
  });

  it('puts the label and the kind with pixel size inside a box', () => {
    const v = makeVariant(canvas, [box('Region', 0, 0, 1000, 800, { kind: 'filter' })]);
    const out = renderWireframeText(v);
    expect(out).toMatch(/\| Region +\|/);
    expect(out).toContain('| filter 1000x800');
  });

  it('writes the label into the top edge of a box too short to have a row inside', () => {
    // 48 px on an 800 px canvas is two text rows: a top and a bottom edge and nothing between.
    const v = makeVariant(canvas, [
      box('Select Measure', 0, 0, 500, 48, { kind: 'parameter' }),
      box('Trend', 0, 48, 1000, 752),
    ]);
    const lines = renderWireframeText(v).split('\n');
    expect(lines[2]).toMatch(/^\+-Select Measure-+\+$/);
    expect(lines[3]).toMatch(/^\+-+\+$/);
    expect(lines.slice(2, 42).join('\n')).toContain('| Trend');
  });

  it('draws floating objects with = and : and paints them on top of tiled ones', () => {
    const v = makeVariant(canvas, [
      box('Base', 0, 0, 1000, 800),
      box('Float', 100, 100, 400, 300, { floating: true }),
    ]);
    const out = renderWireframeText(v);
    expect(out).toContain('+====');
    expect(out).toMatch(/: Float/);
    expect(out).toContain('+----');
  });

  it('lists every visible object in reading order with box, control and flags', () => {
    const out = renderWireframeText(demo);
    const lines = out.split('\n');
    const first = lines.find((l) => l.startsWith('1. '));
    expect(first).toBe('1. filter-cancer-type | filter | cancer_type | at 0,0 size 200x56');
    expect(lines.filter((l) => /^\d+\. /.test(l))).toHaveLength(23);
  });

  it('flags floating and fixed-size objects and lists hidden ones last', () => {
    const v = makeVariant(canvas, [
      box('Pinned', 0, 0, 200, 56, { kind: 'filter', fixedSize: 56, floating: true, controlLabel: 'slider' }),
      box('Body', 0, 100, 1000, 700),
      box('Secret', 0, 0, 100, 100, { hidden: true }),
    ]);
    const out = renderWireframeText(v);
    expect(out).toContain('| slider | floating | fixed size 56px');
    const lines = out.split('\n');
    expect(lines[lines.length - 1]).toBe('Hidden in the saved file: sheet-secret');
    expect(lines.filter((l) => /^\d+\. /.test(l))).toHaveLength(2);
  });

  it('turns newlines and control characters in labels into spaces and is deterministic', () => {
    const v = makeVariant(canvas, [box('Line one\nline\ttwo\u0007', 0, 0, 1000, 800)]);
    const out = renderWireframeText(v);
    expect(out).not.toMatch(/[\u0000-\u0009\u000b-\u001f]/);
    expect(out).toContain('Line one line two');
    expect(renderWireframeText(v)).toBe(out);
  });

  it('uses only ASCII for the frame', () => {
    const out = renderWireframeText(demo);
    const drawing = out.split('\n').slice(2, 2 + 40).join('');
    expect(drawing).toMatch(/^[\x20-\x7e]*$/);
  });

  it('cuts a long label to fit a narrow box and puts the list number in front of it', () => {
    const v = makeVariant(canvas, [box('A very long sheet name indeed', 0, 0, 100, 800), box('Rest', 100, 0, 900, 800)]);
    const out = renderWireframeText(v);
    const first = out.split('\n')[3];
    expect(first.startsWith('| 1 A v..|')).toBe(true);
    expect(out).toContain('1. sheet-a-very-long-sheet-name-indeed | sheet | A very long sheet name indeed');
  });

  it('prints only the list number in a box that has room for little else', () => {
    const v = makeVariant(canvas, [box('Total sales', 0, 0, 40, 800), box('Rest', 40, 0, 960, 800)]);
    const row = renderWireframeText(v).split('\n')[3];
    expect(row.startsWith('|1 |')).toBe(true);
  });

  it('keeps a long label whole in a wide box and adds no number', () => {
    const v = makeVariant(canvas, [box('A fairly long but readable sheet name', 0, 0, 1000, 800)]);
    expect(renderWireframeText(v).split('\n')[3]).toMatch(/^\| A fairly long but readable sheet name +\|$/);
  });

  it('paints a floating object stored before the tiled layout underneath it', () => {
    const v = makeVariant(canvas, [
      box('Backdrop', 0, 0, 1000, 800, { floating: true, kind: 'image' }),
      box('Sales', 0, 0, 1000, 400),
      box('Orders', 0, 400, 1000, 400),
    ]);
    const out = renderWireframeText(v);
    expect(out).toMatch(/\| Sales/);
    expect(out).toMatch(/\| Orders/);
    expect(out).not.toMatch(/: Backdrop/);
  });

  it('never lets a picture on top wipe out the label of the sheet under it', () => {
    const v = makeVariant(canvas, [
      box('Sales', 0, 0, 1000, 800),
      box('Logo', 0, 0, 1000, 800, { floating: true, kind: 'image' }),
    ]);
    expect(renderWireframeText(v)).toMatch(/Sales/);
  });

  it('drops invisible and direction-changing characters from every label', () => {
    const v = makeVariant(canvas, [box('Sa\u202Eles\u200B\u{E0069}x', 0, 0, 1000, 800)]);
    const out = renderWireframeText(v, { title: 'Ti\u2066tle' });
    expect(out).not.toMatch(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u);
    expect(out).not.toMatch(/[\u{E0000}-\u{E007F}]/u);
    expect(out).toContain('Salesx');
    expect(renderWireframeSvg(v, { title: 'Ti\u2066tle' })).not.toMatch(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u);
  });
});

describe('renderWireframeSvg', () => {
  const demo = demoDashboard();

  it('parses as XML with the canvas as viewBox, role img and a title', () => {
    const svg = renderWireframeSvg(demo, { title: 'Oncology' });
    const doc = parseSvg(svg);
    const root = doc.documentElement;
    expect(root.getAttribute('viewBox')).toBe('0 0 1000 800');
    expect(root.getAttribute('role')).toBe('img');
    expect(root.getElementsByTagName('title')[0].textContent).toBe('Oncology');
    expect(root.getElementsByTagName('g')).toHaveLength(23);
  });

  it('falls back to 1000 x 750 with no size, and derives the other side from 4:3 when one is known', () => {
    const none = makeVariant(makeCanvas(null, null, 'automatic'), [{ label: 'A', x: 0, y: 0, w: 100000, h: 100000 }]);
    expect(renderWireframeSvg(none)).toContain('viewBox="0 0 1000 750"');
    const half = makeVariant(makeCanvas(1200, null, 'range'), [{ label: 'A', x: 0, y: 0, w: 100000, h: 100000 }]);
    expect(renderWireframeSvg(half)).toContain('viewBox="0 0 1200 900"');
  });

  it('puts floating objects last, dashed, and tags every group with its slot and kind', () => {
    const v = makeVariant(canvas, [box('Base', 0, 0, 1000, 800), box('Float', 0, 0, 200, 100, { floating: true })]);
    const doc = parseSvg(renderWireframeSvg(v));
    const groups = Array.from(doc.documentElement.getElementsByTagName('g'));
    expect(groups.map((g) => g.getAttribute('data-slot'))).toEqual(['sheet-base', 'sheet-float']);
    expect(groups.map((g) => g.getAttribute('data-kind'))).toEqual(['sheet', 'sheet']);
    expect(groups[0].getElementsByTagName('rect')[0].getAttribute('stroke-dasharray')).toBeNull();
    expect(groups[1].getElementsByTagName('rect')[0].getAttribute('stroke-dasharray')).toBeTruthy();
  });

  it('leaves text off tiny boxes and the kind line off short ones', () => {
    const v = makeVariant(canvas, [
      box('Tiny', 0, 0, 20, 100),
      box('Flat', 100, 0, 300, 20),
      box('Full', 100, 100, 300, 100),
    ]);
    const doc = parseSvg(renderWireframeSvg(v));
    const g = Array.from(doc.documentElement.getElementsByTagName('g'));
    expect(g[0].getElementsByTagName('text')).toHaveLength(0);
    expect(g[1].getElementsByTagName('text')).toHaveLength(1);
    expect(g[2].getElementsByTagName('text')).toHaveLength(2);
  });

  it('escapes hostile workbook text and stays well-formed', () => {
    const evil = ` <script>alert(1)</script> & "x" 'y' `;
    const v = makeVariant(canvas, [box(evil, 0, 0, 1000, 800, { kind: 'text', text: evil })]);
    const svg = renderWireframeSvg(v, { title: evil });
    expect(svg).not.toContain('<script');
    expect(svg).toContain('&lt;script&gt;');
    expect(svg).toContain('&amp;');
    expect(svg).toContain('&quot;x&quot;');
    expect(svg).toContain('&#39;y&#39;');
    const doc = parseSvg(svg);
    expect(doc.documentElement.getElementsByTagName('title')[0].textContent).toBe(evil);
    expect(doc.documentElement.getElementsByTagName('script')).toHaveLength(0);
  });

  it('escapes slots in attributes and removes control characters', () => {
    const v = makeVariant(canvas, [box('Plain', 0, 0, 1000, 800)]);
    v.objects[0].slot = 'a"b<c>&\u0001d';
    const svg = renderWireframeSvg(v, { title: 'T\u0000x' });
    expect(svg).toContain('data-slot="a&quot;b&lt;c&gt;&amp;d"');
    expect(svg).toContain('<title>Tx</title>');
    expect(parseSvg(svg).documentElement.getAttribute('role')).toBe('img');
  });

  it('has no script, style, foreignObject, external reference or event attribute', () => {
    const svg = renderWireframeSvg(demo);
    expect(svg).not.toMatch(/<script|<style|foreignObject|href=|xlink|url\(|\son[a-z]+=/i);
    expect(svg.match(/https?:\/\/[^"']*/g)).toEqual(['http://www.w3.org/2000/svg']);
  });

  it('draws nothing for hidden objects', () => {
    const v = makeVariant(canvas, [box('Shown', 0, 0, 500, 800), box('Gone', 500, 0, 500, 800, { hidden: true })]);
    expect(renderWireframeSvg(v)).not.toContain('sheet-gone');
  });
});
