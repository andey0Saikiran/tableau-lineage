import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  expressionReferences,
  extractFiltersFromTwbx,
  extractFiltersFromXml,
  extractWorksheetsFromXml,
  summarizeFilter,
  unescapeMemberRef,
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

// ── Counts, selections and references (fixture prefix w1-) ──

const w1 = extractFiltersFromXml(fs.readFileSync(path.join(FIXTURES, 'w1-filters.twb'), 'utf8'), 'w1-filters').filters;
const w1Field = (field: string) => w1.find((f) => f.field === field);

/** One sheet per entry of `sheets`; each entry is the group filter text of a filter on the same column. */
function twoSheets(first: string, second: string): string {
  const sheet = (name: string, gf: string) =>
    `<worksheet name='${name}'><table><view><datasources><datasource caption='Shop' name='ds1'/></datasources>` +
    `<datasource-dependencies datasource='ds1'><column-instance column='[city]' derivation='None' name='[none:city:nk]' pivot='key' type='nominal'/></datasource-dependencies>` +
    `<filter class='categorical' column='[ds1].[none:city:nk]'>${gf}</filter></view></table></worksheet>`;
  return (
    `<workbook xmlns:user='http://www.tableausoftware.com/xml/user'><datasources><datasource caption='Shop' name='ds1'><column caption='City' datatype='string' name='[city]' role='dimension' type='nominal'/></datasource></datasources>` +
    `<worksheets>${sheet('A', first)}${sheet('B', second)}</worksheets></workbook>`
  );
}

describe('the member count of a workbook filter', () => {
  it('counts the stored members across the sheets that share the filter, once each', () => {
    const member = (m: string) => `<groupfilter function='member' member='"${m}"'/>`;
    const r = extractFiltersFromXml(twoSheets(`<groupfilter function='union'>${member('a')}${member('b')}</groupfilter>`, `<groupfilter function='union'>${member('b')}${member('c')}</groupfilter>`));
    expect(r.filters).toHaveLength(1);
    expect(r.filters[0]).toMatchObject({ members: ['a', 'b', 'c'], memberCount: 3, membersCut: false, selection: 'listed' });
    expect(r.filters[0].summary).toBe('keeps 3 members: a, b, c');
  });

  it('keeps the stored count when a sheet lists more than the ceiling', () => {
    const many = Array.from({ length: 700 }, (_, i) => `<groupfilter function='member' member='"m${i}"'/>`).join('');
    const f = extractFiltersFromXml(twoSheets(`<groupfilter function='union'>${many}</groupfilter>`, `<groupfilter function='union'><groupfilter function='member' member='"m0"'/></groupfilter>`)).filters[0];
    expect(f.members).toHaveLength(500);
    expect(f.memberCount).toBe(700);
    expect(f.membersCut).toBe(true);
    expect(f.summary).toBe('keeps 700 members: m0, m1, m2, m3, m4, and 695 more');
  });

  it('sets no count on a filter that lists no member', () => {
    expect(w1Field('Region')?.memberCount).toBeUndefined();
    expect(w1Field('Region')?.membersCut).toBeUndefined();
  });
});

describe('the selection of a workbook filter', () => {
  it('carries what the file stores when no member is listed', () => {
    expect(w1Field('Region')?.selection).toBe('all');
    expect(w1Field('State')).toMatchObject({ selection: 'empty', summary: 'empty selection stored: no member is kept, set by a dashboard action' });
    expect(w1Field('Plain')?.selection).toBeUndefined();
  });

  it('marks sheets that store different selections as mixed', () => {
    const all = `<groupfilter function='level-members' level='[none:city:nk]'/>`;
    const empty = `<groupfilter function='empty-level' member='[none:city:nk]'/>`;
    const f = extractFiltersFromXml(twoSheets(all, empty)).filters;
    // The shapes differ only in what they select, so they merge into one entry.
    expect(f).toHaveLength(1);
    expect(f[0].selection).toBe('mixed');
    expect(f[0].summary).toBe('the sheets that carry this filter store different selections');
  });

  it('lets a listed member win over an empty selection on another sheet', () => {
    const empty = `<groupfilter function='empty-level' member='[none:city:nk]'/>`;
    const one = `<groupfilter function='member' member='"a"'/>`;
    const f = extractFiltersFromXml(twoSheets(empty, one)).filters[0];
    expect([f.selection, f.members, f.selectionDetail]).toEqual(['listed', ['a'], undefined]);
  });
});

describe('summarizeFilter with a stored count', () => {
  it('prints the count the file stores and not the length of the list it was given', () => {
    const s = summarizeFilter({ kind: 'categorical', members: ['a', 'b', 'c', 'd', 'e', 'f'], memberCount: 90, exclude: true, min: null, max: null });
    expect(s).toBe('excludes 90 members: a, b, c, d, e, and 85 more');
  });
});

describe('references in an expression', () => {
  it('lists each reference once, as stored, with up to three groups', () => {
    expect(expressionReferences('SUM([a]) + SUM([ds].[b]) / COUNT([ds].[__tableau_internal_object_id__].[T_1]) - [a]')).toEqual([
      '[a]',
      '[ds].[b]',
      '[ds].[__tableau_internal_object_id__].[T_1]',
    ]);
  });

  it('stops at an unclosed bracket, and caps a very long run of brackets', () => {
    expect(expressionReferences('[a] + [unclosed')).toEqual(['[a]']);
    expect(expressionReferences(Array.from({ length: 5000 }, (_, i) => `[x${i}]`).join(' + ')).length).toBe(50);
    const t0 = Date.now();
    expressionReferences('['.repeat(200000));
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

describe('unescapeMemberRef', () => {
  it('removes the file escape of a percent sign and a hash, and nothing else', () => {
    expect(unescapeMemberRef('[ds].[sum:Discount \\% (copy):qk]')).toBe('[ds].[sum:Discount % (copy):qk]');
    expect(unescapeMemberRef('a\\#b \\n')).toBe('a#b \\n');
    expect(unescapeMemberRef('plain')).toBe('plain');
  });
});

describe('the escapes of a stored member', () => {
  it('prints a percent sign, a hash and a quote as the value holds them', () => {
    const gf =
      "<groupfilter function='union' user:ui-domain='database' user:ui-enumeration='inclusive' user:ui-marker='enumerate'>" +
      "<groupfilter function='member' level='[none:city:nk]' member='&quot;growth (annual \\%)&quot;'/>" +
      "<groupfilter function='member' level='[none:city:nk]' member='&quot;Nagaland\\#&quot;'/>" +
      "<groupfilter function='member' level='[none:city:nk]' member='&quot;the \\&quot;old\\&quot; town&quot;'/>" +
      "<groupfilter function='member' level='[none:city:nk]' member='%null%'/></groupfilter>";
    const f = extractFiltersFromXml(twoSheets(gf, gf)).filters.find((x) => x.field === 'City');
    expect(f?.members).toEqual(['growth (annual %)', 'Nagaland#', 'the "old" town', '%null%']);
  });
});
