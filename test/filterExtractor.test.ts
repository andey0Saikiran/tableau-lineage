import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  extractFiltersFromTwbx,
  extractFiltersFromXml,
  extractWorksheetsFromXml,
  summarizeFilter,
  type WorkbookFilter,
} from '../src/lib/filterExtractor';
import { extractInteractionsFromXml } from '../src/lib/interactions';
import { makeCanvas, makeDashboard, makeVariant, makeWorkbookLayout } from './helpers/layoutFactory';

const FIXTURES = path.join(__dirname, 'fixtures');
const DEMO = path.join(__dirname, '..', 'public', 'demo.twbx');
const shared = fs.readFileSync(path.join(FIXTURES, 'filters-shared.twb'), 'utf8');
const all = extractFiltersFromXml(shared).filters;

function find(pred: (f: WorkbookFilter) => boolean): WorkbookFilter {
  const f = all.find(pred);
  if (!f) throw new Error('no such filter in the fixture');
  return f;
}

describe('filters set to all sheets using a data source', () => {
  const region = find((f) => f.field === 'Region' && f.scope === 'datasource' && f.datasource === 'Shop Data');

  it('puts the filter on every sheet whose slices name its column', () => {
    expect([...region.worksheets].sort()).toEqual(['Returns', 'Sales Detail', 'Sales Overview']);
    expect(region.scope).toBe('datasource');
    expect(region.scopeDatasource).toBe('Shop Data');
  });

  it('keeps the saved members', () => {
    expect(region.members).toEqual(['West', 'East']);
    expect(region.exclude).toBe(false);
    expect(region.summary).toBe('keeps 2 members: West, East');
  });

  it('leaves out a sheet whose slices do not name the column, and a sheet on another data source', () => {
    expect(region.worksheets).not.toContain('Unrelated');
    expect(region.worksheets).not.toContain('Elsewhere');
    const other = find((f) => f.field === 'Region' && f.datasource === 'Other Data');
    expect(other.worksheets).toEqual(['Elsewhere']);
    expect(other.members).toEqual(['North']);
  });

  it('does not report a shared filter that no sheet lists', () => {
    expect(all.some((f) => f.range?.min === '1' && f.datasource === 'Other Data')).toBe(false);
  });

  it('exposes the calculation behind a filtered calculated field', () => {
    const year = find((f) => f.field === 'Order Year');
    expect(year.scope).toBe('datasource');
    expect(year.worksheets).toEqual(['Sales Detail']);
    expect(year.calculation).toEqual({ name: 'Order Year', internalName: 'Order Year', formula: 'YEAR([order_dt])' });
  });

  it('makes a dashboard filter card list every sheet it reaches', () => {
    const dash = makeDashboard(
      'Overview',
      makeVariant(makeCanvas(1000, 800), [
        ...['Sales Overview', 'Sales Detail', 'Returns', 'Unrelated'].map((label, i) => ({ label, x: i * 100, y: 0, w: 100, h: 100 })),
        { kind: 'filter', label: 'Region', field: 'Region', sheet: 'Sales Overview', x: 0, y: 100, w: 100, h: 50 },
      ]),
    );
    const scope = extractInteractionsFromXml(shared, makeWorkbookLayout([dash])).filterScopes[0];
    expect([...scope.appliesTo].sort()).toEqual(['Returns', 'Sales Detail', 'Sales Overview']);
    expect(scope.notAppliedTo).toEqual(['Unrelated']);
  });
});

describe('what a filter stores', () => {
  it('reads Top N with its count, direction and by-expression', () => {
    const f = find((x) => x.topN?.end === 'top');
    expect(f.field).toBe('Category');
    expect(f.topN).toMatchObject({ count: '10', countParameter: null, units: 'records', by: 'SUM([sales])', direction: 'DESC' });
    expect(f.topN?.byNamed).toBe('SUM([Sales])');
    expect(f.summary).toBe('keeps the top 10 by SUM([Sales]), order DESC');
  });

  it('reads a Top N that takes its count from a parameter', () => {
    const f = find((x) => x.topN?.end === 'bottom');
    expect(f.topN).toMatchObject({ count: null, countParameter: 'How many', direction: 'ASC' });
    expect(f.summary).toContain('bottom N');
    expect(f.summary).toContain('"How many"');
  });

  it('reads a condition filter', () => {
    const f = find((x) => x.condition !== undefined);
    expect(f.condition).toBe('SUM([sales]) > 100');
    expect(f.conditionNamed).toBe('SUM([Sales]) > 100');
    expect(f.summary).toBe('keeps members where SUM([Sales]) > 100');
  });

  it('reads a categorical range', () => {
    const f = find((x) => x.rangeFrom !== undefined);
    expect([f.rangeFrom, f.rangeTo, f.derivation]).toEqual(['2010', '2020', 'Year']);
    expect(f.summary).toBe('keeps members in the range 2010 to 2020');
  });

  it('reads a relative date with the stored words', () => {
    const f = find((x) => x.kind === 'relative-date');
    expect(f.relativeDate).toEqual({
      period: 'year',
      firstPeriod: '-2',
      lastPeriod: '0',
      includeFuture: 'true',
      includeNull: 'false',
      anchor: null,
    });
  });

  it('reads the included-values of a quantitative filter', () => {
    const f = find((x) => x.kind === 'quantitative');
    expect(f.includedValues).toBe('in-range');
    expect(f.range).toEqual({ included_values: 'in-range', min: '1', max: '5' });
  });

  it('keeps two filters on one field apart when their derivations differ', () => {
    const dates = all.filter((x) => x.field === 'Order Date' && x.kind === 'categorical' && x.members.length > 0);
    expect(dates.map((d) => [d.derivation, d.members]).sort()).toEqual([
      ['Month', ['5']],
      ['Year', ['2015', '2016']],
    ]);
  });

  it('keeps two Top N filters with different counts apart', () => {
    const tops = all.filter((x) => x.topN);
    expect(tops).toHaveLength(2);
  });
});

describe('a filter column whose instance name ends in a number', () => {
  it('resolves to the caption of the field', () => {
    const f = find((x) => x.kind === 'quantitative');
    expect(f.field).toBe('Profit Rank');
    expect(f.derivation).toBe('User');
    expect(f.calculation?.formula).toBe("RANK(SUM([sales]),'desc')");
    expect(all.some((x) => x.field.includes(':qk'))).toBe(false);
  });

  it('also resolves in the per-sheet field list', () => {
    const sheet = extractWorksheetsFromXml(shared).find((s) => s.name === 'Sales Overview');
    expect(sheet?.fields).toContain('Profit Rank');
    expect(sheet?.filters.map((f) => f.field)).toEqual(expect.arrayContaining(['Profit Rank', 'Category', 'Region']));
  });
});

describe('Measure Names filters', () => {
  it('list their members by caption and derivation, and keep a reference that does not resolve as stored', () => {
    const f = find((x) => x.field === 'Measure Names');
    expect(f.members).toEqual(['Sales (Sum)', '[federated.shop01].[none:gone:qk]']);
  });
});

describe('summaries', () => {
  it('say so when nothing is stored, and cap the member list', () => {
    const base = { kind: 'categorical', members: [] as string[], exclude: false, min: null, max: null };
    expect(summarizeFilter(base)).toBe('no member selection stored');
    const many = Array.from({ length: 9 }, (_, i) => `m${i}`);
    expect(summarizeFilter({ ...base, members: many, exclude: true })).toBe('excludes 9 members: m0, m1, m2, m3, m4, and 4 more');
  });

  it('does not call a quantitative filter a range when the file stores no limits', () => {
    const base = { kind: 'quantitative', members: [] as string[], exclude: false, min: null as string | null, max: null as string | null };
    expect(summarizeFilter(base)).toBe('quantitative filter with no limits stored');
    expect(summarizeFilter({ ...base, includedValues: 'in-range' })).toBe(
      'quantitative filter with no limits stored (included values in-range)',
    );
    expect(summarizeFilter({ ...base, min: '1', max: '5', includedValues: 'in-range' })).toBe(
      'quantitative range: min 1, max 5, included values in-range',
    );
    expect(summarizeFilter({ ...base, max: '5' })).toBe('quantitative range: max 5');
  });
});

describe('hostile input', () => {
  const wrap = (body: string) =>
    `<workbook><datasources><datasource name='federated.x' caption='X'>${body}</datasource></datasources>` +
    `<worksheets><worksheet name='S'><table><view><datasource-dependencies datasource='federated.x'>` +
    `<column-instance column='[constructor]' derivation='None' name='[none:constructor:nk]' type='nominal'/>` +
    `<column-instance column='[__proto__]' derivation='None' name='[none:__proto__:nk]' type='nominal'/>` +
    `</datasource-dependencies>FILTERS<slices><column>[federated.x].[none:constructor:nk]</column></slices></view></table></worksheet></worksheets>` +
    `<shared-views><shared-view name='federated.x'>SHARED</shared-view></shared-views></workbook>`;

  it('treats columns called constructor and __proto__ like any other name', () => {
    const xml = wrap(`<column name='[constructor]' caption='constructor'/><column name='[__proto__]'/>`)
      .replace(
        'FILTERS',
        `<filter class='categorical' column='[federated.x].[none:__proto__:nk]'><groupfilter function='member' member='"a"'/></filter>`,
      )
      .replace(
        'SHARED',
        `<filter class='categorical' column='[federated.x].[none:constructor:nk]'><groupfilter function='member' member='"b"'/></filter>`,
      );
    const r = extractFiltersFromXml(xml);
    expect(r.filters.map((f) => [f.field, f.scope, f.members, f.worksheets])).toEqual([
      ['__proto__', 'worksheet', ['a'], ['S']],
      ['constructor', 'datasource', ['b'], ['S']],
    ]);
  });

  it('cleans invisible characters and caps long text in the new fields', () => {
    const long = 'x'.repeat(10000);
    const xml = wrap(
      `<column name='[calc]' caption='C'><calculation formula='${long}'/></column>`,
    )
      .replace(
        'FILTERS',
        `<filter class='categorical' column='[federated.x].[none:calc:nk]'>` +
          `<groupfilter count='3' end='top' function='end'><groupfilter direction='DESC' expression='SUM([a\u200Bb]) [unclosed ${long}' function='order'/></groupfilter></filter>`,
      )
      .replace('SHARED', '');
    const f = extractFiltersFromXml(xml).filters[0];
    expect(f.topN?.by).not.toContain('\u200B');
    expect((f.topN?.by ?? '').length).toBeLessThanOrEqual(2000);
    expect((f.summary ?? '').length).toBeLessThanOrEqual(500);
    expect(f.calculation?.formula.length).toBe(4000);
  });

  it('stays fast with thousands of sheets that all list one shared column', () => {
    const sheets = Array.from(
      { length: 4000 },
      (_, i) => `<worksheet name='W${i}'><table><view><slices><column>[federated.x].[none:r:nk]</column></slices></view></table></worksheet>`,
    ).join('');
    const xml =
      `<workbook><datasources><datasource name='federated.x' caption='X'/></datasources><worksheets>${sheets}</worksheets>` +
      `<shared-views><shared-view name='federated.x'><filter class='categorical' column='[federated.x].[none:r:nk]'>` +
      `<groupfilter function='member' member='"a"'/></filter></shared-view></shared-views></workbook>`;
    const t0 = Date.now();
    const r = extractFiltersFromXml(xml);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(r.filters[0].worksheets).toHaveLength(2000);
  });
});

describe('the demo workbook', () => {
  it('keeps its filters', () => {
    const buf = fs.readFileSync(DEMO);
    const r = extractFiltersFromTwbx(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, 'demo.twbx');
    expect(r.count).toBeGreaterThan(0);
    expect(r.filters.every((f) => f.scope === 'worksheet')).toBe(true);
    expect(r.filters.every((f) => f.worksheets.length > 0)).toBe(true);
  });
});
