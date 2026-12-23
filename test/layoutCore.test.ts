import { describe, expect, it } from 'vitest';
import { baseSlot, col12Span, coverage, readingOrder, slugify, storedColor, toPxRect, zoneCss, zoneIsDrawn, zoneLookWords, zoneMargins } from '../src/lib/layoutCore';
import { demoDashboard, makeCanvas, makeVariant } from './helpers/layoutFactory';

describe('slot ids', () => {
  it('slugifies labels, folding accents and keeping other scripts', () => {
    expect(slugify('Sales by Region (2024)')).toBe('sales-by-region-2024');
    expect(slugify('Région / Évolution')).toBe('region-evolution');
    expect(slugify('売上 ダッシュボード')).toBe('売上-ダッシュボード');
    expect(slugify('  --  ')).toBe('');
    expect(slugify('x'.repeat(60))).toHaveLength(40);
    expect(slugify('a'.repeat(39) + ' b')).toBe('a'.repeat(39));
  });

  it('prefixes by kind and keeps the legend type', () => {
    expect(baseSlot('sheet', 'Total Patients', null)).toBe('sheet-total-patients');
    expect(baseSlot('parameter', 'Top N', null)).toBe('param-top-n');
    expect(baseSlot('legend', 'Sales Map', 'color')).toBe('legend-color-sales-map');
    expect(baseSlot('blank', '', null)).toBe('blank');
  });

  it('de-duplicates in document order without colliding with a real label', () => {
    const v = makeVariant(makeCanvas(1000, 800), [
      { label: 'A', x: 0, y: 0, w: 100, h: 100 },
      { label: 'A', x: 100, y: 0, w: 100, h: 100 },
      { label: 'A 2', x: 200, y: 0, w: 100, h: 100 },
      { label: 'A', x: 300, y: 0, w: 100, h: 100 },
      { kind: 'blank', label: '', x: 400, y: 0, w: 100, h: 100 },
      { kind: 'blank', label: '', x: 500, y: 0, w: 100, h: 100 },
    ]);
    expect(v.objects.map((o) => o.slot)).toEqual(['sheet-a', 'sheet-a-2', 'sheet-a-2-2', 'sheet-a-3', 'blank', 'blank-2']);
    expect(new Set(v.objects.map((o) => o.slot)).size).toBe(v.objects.length);
  });
});

describe('boxes', () => {
  it('rounds edges so neighbours still share them in pixels', () => {
    const canvas = makeCanvas(1255, 705);
    const left = toPxRect({ x: 0, y: 0, w: 33333, h: 100000 }, canvas)!;
    const right = toPxRect({ x: 33333, y: 0, w: 66667, h: 100000 }, canvas)!;
    expect(left.x + left.w).toBe(right.x);
    expect(right.x + right.w).toBe(1255);
    expect(toPxRect({ x: 0, y: 0, w: 17131, h: 100000 }, canvas)!.w).toBe(215);
    expect(toPxRect({ x: 0, y: 0, w: 1, h: 1 }, makeCanvas(null, null, 'automatic'))).toBeNull();
  });

  it('gives every object at least one of 12 columns', () => {
    expect(col12Span({ x: 0, y: 0, w: 100000, h: 1 })).toEqual({ start: 1, end: 12 });
    expect(col12Span({ x: 17500, y: 0, w: 15000, h: 1 })).toEqual({ start: 3, end: 4 });
    expect(col12Span({ x: 99000, y: 0, w: 1000, h: 1 })).toEqual({ start: 12, end: 12 });
    expect(col12Span({ x: 0, y: 0, w: 100, h: 1 })).toEqual({ start: 1, end: 1 });
  });
});

describe('reading order', () => {
  it('reads the demo dashboard top to bottom, left to right', () => {
    const v = demoDashboard();
    const ordered = [...v.objects].sort((a, b) => a.order - b.order).map((o) => o.label);
    expect(ordered.slice(0, 5)).toEqual(['cancer_type', 'treatment_type', 'hospital', 'diagnosis_date', 'stage']);
    expect(ordered[10]).toBe('Cost Alert Threshold');
    expect(ordered[11]).toBe('Total Patients');
    expect(ordered[ordered.length - 1]).toBe('Hospital Performance Metrics');
    expect(v.objects.map((o) => o.order).sort((a, b) => a - b)).toEqual(v.objects.map((_, i) => i + 1));
  });

  it('does not let a tall side panel swallow the rows beside it', () => {
    const r = (name: string, x: number, y: number, w: number, h: number) => ({ name, rect: { x, y, w, h } });
    const items = [
      r('D', 60000, 50000, 40000, 50000),
      r('B', 60000, 0, 40000, 50000),
      r('panel', 0, 0, 20000, 100000),
      r('C', 20000, 50000, 40000, 50000),
      r('A', 20000, 0, 40000, 50000),
    ];
    expect(readingOrder(items).map((i) => i.name)).toEqual(['panel', 'A', 'B', 'C', 'D']);
  });
});

describe('diagnostics', () => {
  it('measures the demo dashboard as the file has it: 96.4% covered, nothing overlapping', () => {
    const d = demoDashboard().diagnostics;
    expect(d.tiledCoveragePct).toBe(96.4);
    expect(d.tiledOverlapPct).toBe(0);
    expect(d.counts).toEqual({ sheet: 12, filter: 7, parameter: 4 });
    expect(d.warnings).toEqual([]);
  });

  it('counts an overlap once and says so', () => {
    const v = makeVariant(makeCanvas(1000, 1000), [
      { label: 'A', x: 0, y: 0, w: 1000, h: 600 },
      { label: 'B', x: 0, y: 500, w: 1000, h: 500 },
    ]);
    expect(v.diagnostics.tiledCoveragePct).toBe(100);
    expect(v.diagnostics.tiledOverlapPct).toBe(10);
    expect(v.diagnostics.warnings.join(' ')).toMatch(/overlap on 10% of the canvas/);
    expect(coverage([])).toEqual({ union: 0, overlap: 0 });
  });

  it('describes floating-only, hidden and unsized layouts in plain words', () => {
    const floatOnly = makeVariant(makeCanvas(null, null, 'automatic'), [
      { kind: 'text', label: 'Title', x: 1000, y: 1000, w: 50000, h: 8000, floating: true },
      { kind: 'image', label: 'logo.png', x: 80000, y: 1000, w: 10000, h: 8000, floating: true, hidden: true },
    ]);
    const w = floatOnly.diagnostics.warnings.join(' | ');
    expect(w).toMatch(/Every object on this layout floats/);
    expect(w).toMatch(/1 object is hidden/);
    expect(w).toMatch(/Automatic sizing/);
    expect(floatOnly.objects[0].px).toBeNull();
    expect(floatOnly.objects[0].pct).toEqual({ x: 1, y: 1, w: 50, h: 8 });
  });
});

describe('what the stored style of a zone draws', () => {
  const full = { 'border-color': '#000000', 'border-style': 'solid', 'border-width': '2', margin: '4', 'margin-top': '8', padding: '6', 'background-color': '#e6e6e6' };

  it('gives the margin of each side in pixels, a side winning over the value for all sides', () => {
    expect(zoneMargins(full)).toEqual({ top: 8, right: 4, bottom: 4, left: 4 });
    expect(zoneMargins({ 'margin-left': '3' })).toEqual({ top: 0, right: 0, bottom: 0, left: 3 });
    expect(zoneMargins({ margin: '4', 'margin-right': '0' })).toEqual({ top: 4, right: 0, bottom: 4, left: 4 });
    expect(zoneMargins({})).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });

  it('reads no margin from a value that is not a whole number of pixels', () => {
    for (const bad of ['4px', '-4', '1e3', '4;color:red', ' 4', '99999', '']) expect(zoneMargins({ margin: bad, 'margin-top': bad })).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    const inherited = Object.create({ margin: '9' }) as Record<string, string>;
    expect(zoneMargins(inherited)).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });

  it('writes the fill, a drawn border and the stored spacing as CSS in a fixed order', () => {
    expect(zoneCss(full)).toEqual([
      ['background-color', '#e6e6e6'],
      ['border', '2px solid #000000'],
      ['margin', '4px'],
      ['margin-top', '8px'],
      ['padding', '6px'],
    ]);
    expect(zoneCss({ 'border-style': 'dashed', 'border-width': '1' })).toEqual([['border', '1px dashed']]);
    expect(zoneCss({ margin: '0' })).toEqual([['margin', '0px']]);
  });

  it('leaves out a border that draws nothing and a fill that is fully transparent', () => {
    expect(zoneCss({ 'border-style': 'none', 'border-width': '0', 'border-color': '#000000', 'background-color': '#ffffff00' })).toEqual([]);
    expect(zoneCss({ 'border-style': 'solid', 'border-width': '0' })).toEqual([]);
    expect(zoneCss({ 'border-style': 'none', 'border-width': '3' })).toEqual([]);
    expect(zoneCss({})).toEqual([]);
  });

  it('keeps a color with transparency as the file writes it', () => {
    expect(storedColor('#4998946d')).toBe('#4998946d');
    expect(storedColor('#ECECEC')).toBe('#ECECEC');
    expect(storedColor('#00000000')).toBeNull();
    expect(storedColor(null)).toBeNull();
  });

  it('refuses anything that is not a color, a known border style or a whole number of pixels', () => {
    const hostile = {
      'background-color': 'red; } body { display: none',
      'border-style': 'solid; background: url(x)',
      'border-width': '1; x',
      'border-color': 'javascript:alert(1)',
      margin: '4px',
      padding: '-3',
      'margin-left': '1e3',
      'padding-top': '12345',
    };
    expect(zoneCss(hostile)).toEqual([]);
    expect(zoneLookWords(hostile)).toBe('');
    for (const v of ['#fff', '#12345', '#1234567', '#gggggg', 'rgb(0,0,0)', ' #ffffff', '#ffffff\n', '']) expect(storedColor(v), JSON.stringify(v)).toBeNull();
    expect(zoneCss({ 'border-style': 'solid', 'border-width': '1', 'border-color': 'red' })).toEqual([['border', '1px solid']]);
  });

  it('reads only its own keys, so a style named like an Object property changes nothing', () => {
    const odd = Object.create({ 'background-color': '#ff0000' }) as Record<string, string>;
    expect(zoneCss(odd)).toEqual([]);
    expect(zoneCss({ constructor: '#ff0000', toString: '4' } as unknown as Record<string, string>)).toEqual([]);
  });

  it('calls a zone drawn when it has a fill or a border, not for spacing alone', () => {
    expect(zoneIsDrawn(full)).toBe(true);
    expect(zoneIsDrawn({ 'background-color': '#ff0000' })).toBe(true);
    expect(zoneIsDrawn({ 'border-style': 'dotted', 'border-width': '1' })).toBe(true);
    expect(zoneIsDrawn({ margin: '4', padding: '6' })).toBe(false);
    expect(zoneIsDrawn({ 'border-style': 'none', 'border-width': '0', 'border-color': '#000000' })).toBe(false);
  });

  it('says the same in words', () => {
    expect(zoneLookWords(full)).toBe('fill #e6e6e6; border 2px solid #000000; margin 4px (top 8px); padding 6px');
    expect(zoneLookWords({ 'margin-top': '8', 'margin-left': '2' })).toBe('margin top 8px, left 2px');
    expect(zoneLookWords({ 'border-style': 'none', 'border-width': '0' })).toBe('');
  });
});
