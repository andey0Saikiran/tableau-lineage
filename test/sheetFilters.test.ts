import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { extractWorksheetSpecsFromXml, extractWorksheetSpecsFromTwbx } from '../src/lib/worksheetSpec';
import type { WorksheetFilterSpec, WorksheetSpec } from '../src/lib/layoutTypes';

const FIXTURES = path.join(__dirname, 'fixtures');
const specs: WorksheetSpec[] = extractWorksheetSpecsFromXml(fs.readFileSync(path.join(FIXTURES, 'filters-shared.twb'), 'utf8'), 'filters-shared');

function filtersOf(sheet: string): WorksheetFilterSpec[] {
  const s = specs.find((x) => x.name === sheet);
  if (!s) throw new Error(`no sheet ${sheet}`);
  return s.filters;
}

describe('sheet filters from a shared view', () => {
  it('lists the data-source-wide filter on each sheet whose slices name it, with the saved members', () => {
    for (const sheet of ['Sales Overview', 'Sales Detail', 'Returns']) {
      const f = filtersOf(sheet).find((x) => x.field === 'Region');
      expect(f, sheet).toMatchObject({ scope: 'datasource', scopeDatasource: 'Shop Data', members: ['West', 'East'], exclude: false });
    }
  });

  it('lists nothing on a sheet that does not name the column', () => {
    expect(filtersOf('Unrelated')).toEqual([]);
    expect(filtersOf('Elsewhere').map((f) => [f.field, f.members, f.scopeDatasource])).toEqual([['Region', ['North'], 'Other Data']]);
  });

  it('says which other sheets carry the same shared filter', () => {
    const f = filtersOf('Returns').find((x) => x.field === 'Region');
    expect([...(f?.sharedWith ?? [])].sort()).toEqual(['Sales Detail', 'Sales Overview']);
  });

  it('carries the calculation behind a shared filter on a calculated field', () => {
    const f = filtersOf('Sales Detail').find((x) => x.field === 'Order Year');
    expect(f?.calculation).toEqual({ name: 'Order Year', internalName: 'Order Year', formula: 'YEAR([order_dt])' });
    expect(f?.members).toEqual(['2015']);
  });
});

describe('sheet filters carry what the file stores', () => {
  it('reads Top N, with the by-expression and its direction', () => {
    const f = filtersOf('Sales Overview').find((x) => x.topN);
    expect(f?.topN).toMatchObject({ end: 'top', count: '10', by: 'SUM([sales])', byNamed: 'SUM([Sales])', direction: 'DESC' });
    expect(f?.summary).toBe('keeps the top 10 by SUM([Sales]), order DESC');
    expect(f?.scope).toBe('worksheet');
  });

  it('reads a Top N that follows a parameter', () => {
    const f = filtersOf('Param Top')[0];
    expect(f.topN).toMatchObject({ end: 'bottom', count: null, countParameter: 'How many' });
  });

  it('shows the derivation and keeps one filter per derivation', () => {
    const dates = filtersOf('Sales Detail').filter((x) => x.field === 'Order Date' && x.kind === 'categorical' && x.members.length > 0);
    expect(dates.map((d) => [d.derivation, d.members]).sort()).toEqual([
      ['Month', ['5']],
      ['Year', ['2015', '2016']],
    ]);
  });

  it('reads condition, categorical range and relative date', () => {
    const list = filtersOf('Sales Detail');
    expect(list.find((x) => x.condition)?.summary).toBe('keeps members where SUM([Sales]) > 100');
    const range = list.find((x) => x.rangeFrom);
    expect([range?.rangeFrom, range?.rangeTo]).toEqual(['2010', '2020']);
    expect(list.find((x) => x.kind === 'relative-date')?.relativeDate).toMatchObject({ period: 'year', firstPeriod: '-2', lastPeriod: '0' });
  });

  it('resolves a quantitative filter whose instance name ends in a number', () => {
    const f = filtersOf('Sales Overview').find((x) => x.kind === 'quantitative');
    expect(f).toMatchObject({ field: 'Profit Rank', derivation: 'User', min: '1', max: '5', includedValues: 'in-range' });
    expect(f?.calculation?.name).toBe('Profit Rank');
  });
});

describe('the demo workbook', () => {
  it('keeps the filters it had, as worksheet-scope filters', () => {
    const b = fs.readFileSync(path.join(__dirname, '..', 'public', 'demo.twbx'));
    const demo = extractWorksheetSpecsFromTwbx(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
    const all = demo.flatMap((s) => s.filters);
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((f) => f.scope === 'worksheet')).toBe(true);
    expect(all.find((f) => f.field === 'cancer_type')?.sharedWith.length).toBeGreaterThan(5);
  });
});
