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
    expect(f?.calculation).toEqual({ name: 'Order Year', internalName: 'Order Year', formula: 'YEAR([order_dt])', datasourceInternalName: 'federated.shop01' });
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

// ── What the file stores about a member list and a selection (fixture prefix w1-) ──

const w1 = extractWorksheetSpecsFromXml(fs.readFileSync(path.join(FIXTURES, 'w1-filters.twb'), 'utf8'), 'w1-filters');
function w1Filter(sheet: string, field: string): WorksheetFilterSpec {
  const f = w1.find((s) => s.name === sheet)?.filters.find((x) => x.field === field);
  if (!f) throw new Error(`no filter ${field} on ${sheet}`);
  return f;
}

/** A workbook with one sheet and one filter that lists `n` distinct members. */
function manyMembers(n: number, repeat = 0): string {
  const nodes: string[] = [];
  for (let i = 0; i < n + repeat; i++) nodes.push(`<groupfilter function="member" level="[none:city:nk]" member="&quot;C${i % n}&quot;"/>`);
  return `<?xml version="1.0"?><workbook xmlns:user="http://www.tableausoftware.com/xml/user">
<datasources><datasource caption="Shop" name="ds1"><column caption="City" datatype="string" name="[city]" role="dimension" type="nominal"/></datasource></datasources>
<worksheets><worksheet name="S"><table><view><datasources><datasource caption="Shop" name="ds1"/></datasources>
<datasource-dependencies datasource="ds1"><column-instance column="[city]" derivation="None" name="[none:city:nk]" pivot="key" type="nominal"/></datasource-dependencies>
<filter class="categorical" column="[ds1].[none:city:nk]"><groupfilter function="union">${nodes.join('')}</groupfilter></filter>
</view><panes><pane><mark class="Bar"/></pane></panes><rows></rows><cols>[ds1].[none:city:nk]</cols></table></worksheet></worksheets></workbook>`;
}

describe('a member list longer than the five shown', () => {
  it('counts what the file stores and says so in the summary', () => {
    const f = extractWorksheetSpecsFromXml(manyMembers(121), 'm')[0].filters[0];
    expect(f.members).toHaveLength(121);
    expect(f.memberCount).toBe(121);
    expect(f.membersCut).toBe(false);
    expect(f.summary).toBe('keeps 121 members: C0, C1, C2, C3, C4, and 116 more');
  });

  it('counts a member once however often the file repeats it', () => {
    const f = extractWorksheetSpecsFromXml(manyMembers(60, 40), 'm')[0].filters[0];
    expect(f.memberCount).toBe(60);
    expect(f.members).toHaveLength(60);
  });

  it('cuts the list at 500, keeps the stored count and marks the cut', () => {
    const f = extractWorksheetSpecsFromXml(manyMembers(620), 'm')[0].filters[0];
    expect(f.members).toHaveLength(500);
    expect(f.memberCount).toBe(620);
    expect(f.membersCut).toBe(true);
    expect(f.summary).toBe('keeps 620 members: C0, C1, C2, C3, C4, and 615 more');
  });

  it('lists exactly 500 members without calling it a cut', () => {
    const f = extractWorksheetSpecsFromXml(manyMembers(500), 'm')[0].filters[0];
    expect([f.members.length, f.memberCount, f.membersCut]).toEqual([500, 500, false]);
  });
});

describe('a categorical filter that lists no member', () => {
  it('says that the whole level is kept, and that the file stores no list', () => {
    expect(w1Filter('Shapes', 'Region')).toMatchObject({
      selection: 'all',
      summary: 'all members kept (the file stores the whole level, not a list)',
    });
  });

  it('reads an except of the whole level and an empty set as nothing removed, never printing the level name', () => {
    expect(w1Filter('Shapes', 'Category')).toMatchObject({ selection: 'all', members: [], summary: 'exclude mode with no member listed, so every member is kept' });
    const inclusive = w1Filter('Shapes', 'Segment');
    expect(inclusive.selection).toBe('all');
    expect(inclusive.summary).toBe('all members kept (the file stores the whole level minus an empty set, so nothing is removed)');
  });

  it('reads a bare empty level as an empty selection, set by a dashboard action', () => {
    expect(w1Filter('Shapes', 'State')).toMatchObject({
      selection: 'empty',
      members: [],
      summary: 'empty selection stored: no member is kept, set by a dashboard action',
    });
  });

  it('reads a manual selection stored as empty, with or without all-when-empty', () => {
    expect(w1Filter('Shapes', 'Channel')).toMatchObject({
      selection: 'empty',
      allWhenEmpty: true,
      summary: 'manual selection stored as empty; the file says all members are shown when it is empty',
    });
    expect(w1Filter('Shapes', 'Channel Two')).toMatchObject({
      selection: 'empty',
      allWhenEmpty: false,
      summary: 'manual selection stored as empty; the file does not say that all members are shown when it is empty',
    });
  });

  it('keeps "no member selection stored" for a filter with no group filter at all', () => {
    const f = w1Filter('Shapes', 'Plain');
    expect(f.selection).toBeUndefined();
    expect(f.summary).toBe('no member selection stored');
  });

  it('never prints an empty-level node as a member or as a raw id', () => {
    for (const f of w1.find((s) => s.name === 'Shapes')?.filters ?? []) {
      expect(f.members, f.field).toEqual([]);
      expect(f.summary ?? '', f.field).not.toContain('none:');
    }
  });
});

describe('fields a filter reads besides its own', () => {
  it('lists the fields inside a Top N by-expression, resolved and with the filter data source for a bare name', () => {
    const f = w1Filter('ByExpr', 'Category');
    expect(f.usesFields?.map((u) => [u.raw, u.field, u.datasource, u.source])).toEqual([
      ['[units]', 'Units', 'Shop Data', 'field'],
      ['[federated.shop01].[sales]', 'Sales', 'Shop Data', 'field'],
    ]);
  });

  it('lists the fields, the parameter and the generated row count inside a condition', () => {
    const f = w1Filter('ByExpr', 'Region');
    expect(f.usesFields?.map((u) => [u.field, u.source])).toEqual([
      ['Sales', 'field'],
      ['Limit', 'parameter'],
      ['Orders', 'generated'],
    ]);
  });

  it('lists the fields named by the members of a Measure Names filter, with the stored escape of a percent sign undone', () => {
    const f = w1Filter('Measures', 'Measure Names');
    expect(f.members).toEqual(['Sales (Sum)', 'Orders (Count)', 'Discount (row) (Sum)']);
    expect(f.usesFields?.map((u) => [u.field, u.derivation])).toEqual([
      ['Sales', 'Sum'],
      ['Orders', 'Count'],
      ['Discount (row)', 'Sum'],
    ]);
  });

  it('adds nothing for a filter on a plain member list', () => {
    expect(w1Filter('Shapes', 'Region').usesFields).toBeUndefined();
  });
});

describe('a filter on very many sheets', () => {
  it('lists at most 200 other sheets and gives the true count', () => {
    const sheets: string[] = [];
    for (let i = 0; i < 260; i++) {
      sheets.push(
        `<worksheet name="T${i}"><table><view><datasources><datasource caption="Shop" name="ds1"/></datasources><datasource-dependencies datasource="ds1"><column-instance column="[city]" derivation="None" name="[none:city:nk]" pivot="key" type="nominal"/></datasource-dependencies><filter class="categorical" column="[ds1].[none:city:nk]"><groupfilter function="member" level="[none:city:nk]" member="&quot;A&quot;"/></filter></view><panes><pane><mark class="Bar"/></pane></panes><rows></rows><cols>[ds1].[none:city:nk]</cols></table></worksheet>`,
      );
    }
    const doc = `<?xml version="1.0"?><workbook xmlns:user="http://www.tableausoftware.com/xml/user"><datasources><datasource caption="Shop" name="ds1"><column caption="City" datatype="string" name="[city]" role="dimension" type="nominal"/></datasource></datasources><worksheets>${sheets.join('')}</worksheets></workbook>`;
    const out = extractWorksheetSpecsFromXml(doc, 'many');
    const f = out[0].filters[0];
    expect(out).toHaveLength(260);
    expect(f.sharedWith).toHaveLength(200);
    expect(f.sharedWithCount).toBe(259);
  });

  it('sets no count when every other sheet is listed', () => {
    expect(w1Filter('ByExpr', 'Region').sharedWithCount).toBeUndefined();
  });
});
