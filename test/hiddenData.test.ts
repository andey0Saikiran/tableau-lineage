// Hidden data (Tableau's Hide command): the file stores it as a filter element marked kind="hide". The members
// are left out of what the view shows and their rows still feed its table calculations, so it must never be
// read as a row filter. Every workbook here is written by hand for these tests.
import { describe, expect, it } from 'vitest';
import { extractFromXml } from '../src/lib/extractor';
import { extractFiltersFromXml, extractWorksheetsFromXml, HIDE_NOTE, summarizeFilter } from '../src/lib/filterExtractor';
import { extractWorksheetSpecsFromXml } from '../src/lib/worksheetSpec';
import { extractLayoutFromXml } from '../src/lib/layoutExtractor';
import { extractInteractionsFromXml } from '../src/lib/interactions';
import { diffWorkbooks, filterSignature, type WorkbookSnapshot } from '../src/lib/diff';
import { auditWorkbook } from '../src/lib/audit';
import { buildMarkdown } from '../src/lib/exports';
import { buildMigrationBrief, type BriefInput } from '../src/lib/migrationBrief';
import { extractDataModelFromXml } from '../src/lib/dataModel';

const FIELDS = ['month', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6'];
const caption = (f: string) => (f === 'month' ? 'Month' : f.toUpperCase());
const ref = (f: string) => `[ds1].[none:${f}:ok]`;

const dataSource =
  `<datasources><datasource caption='Shop' name='ds1'>` +
  FIELDS.map((f) => `<column caption='${caption(f)}' datatype='integer' name='[${f}]' role='dimension' type='ordinal'/>`).join('') +
  `<column caption='Order Date' datatype='date' name='[d]' role='dimension' type='ordinal'/>` +
  `</datasource></datasources>`;

const instances =
  `<datasource-dependencies datasource='ds1'>` +
  FIELDS.map((f) => `<column-instance column='[${f}]' derivation='None' name='[none:${f}:ok]' pivot='key' type='ordinal'/>`).join('') +
  `<column-instance column='[d]' derivation='Year' name='[yr:d:ok]' pivot='key' type='ordinal'/>` +
  `<column-instance column='[d]' derivation='Month' name='[mn:d:ok]' pivot='key' type='ordinal'/>` +
  `</datasource-dependencies>`;

const members = (ms: string[]) => ms.map((m) => `<groupfilter function='member' member='${m}'/>`).join('');
/** A filter that keeps the listed members. */
const keep = (column: string, ...ms: string[]) =>
  `<filter class='categorical' column='${column}'><groupfilter function='union' user:ui-enumeration='inclusive'>${members(ms)}</groupfilter></filter>`;
/** A filter that leaves the listed members out; `hide` marks it as hidden data. */
const leaveOut = (column: string, hide: boolean, ...ms: string[]) =>
  `<filter class='categorical' column='${column}'${hide ? " kind='hide'" : ''}><groupfilter function='except' user:ui-enumeration='exclusive'>` +
  `<groupfilter function='level-members'/>${members(ms)}</groupfilter></filter>`;

const sheet = (name: string, filters: string) =>
  `<worksheet name='${name}'><table><view><datasources><datasource caption='Shop' name='ds1'/></datasources>${instances}${filters}</view></table></worksheet>`;

const board =
  `<dashboards><dashboard name='Board'><size maxheight='600' maxwidth='800' minheight='600' minwidth='800'/><zones>` +
  `<zone h='100000' id='1' type-v2='layout-basic' w='100000' x='0' y='0'>` +
  `<zone h='50000' id='2' name='MoM' w='50000' x='0' y='0'/>` +
  `<zone h='50000' id='3' name='Only Hidden' w='50000' x='50000' y='0'/>` +
  `<zone h='50000' id='4' name='Plain' w='50000' x='0' y='50000'/>` +
  `<zone h='50000' id='5' name='MoM' param='${ref('month')}' type-v2='filter' w='50000' x='50000' y='50000'/>` +
  `</zone></zones></dashboard></dashboards>`;

const workbook = (sheets: string, dashboards = '') =>
  `<workbook xmlns:user='http://www.tableausoftware.com/xml/user'>${dataSource}<worksheets>${sheets}</worksheets>${dashboards}</workbook>`;

const MONTH = ref('month');
const xml = workbook(
  sheet('MoM', keep(MONTH, '11', '12') + leaveOut(MONTH, true, '11')) +
    sheet('Only Hidden', leaveOut(MONTH, true, '1')) +
    sheet('Plain', leaveOut(MONTH, false, '11')),
  board,
);

const HIDES_11 = `hides 1 member in the view: 11 (${HIDE_NOTE})`;

describe('hidden data in the workbook filter list', () => {
  const r = extractFiltersFromXml(xml);
  const rows = r.filters.map((f) => ({ sheets: f.worksheets, members: f.members, exclude: f.exclude, hide: f.hide, summary: f.summary }));

  it('lists a hide as an entry of its own, marked, next to the filter the same sheet stores on the field', () => {
    expect(rows).toContainEqual({ sheets: ['MoM'], members: ['11', '12'], exclude: false, hide: undefined, summary: 'keeps 2 members: 11, 12' });
    expect(rows).toContainEqual({ sheets: ['MoM'], members: ['11'], exclude: true, hide: true, summary: HIDES_11 });
    expect(rows).toContainEqual({ sheets: ['Only Hidden'], members: ['1'], exclude: true, hide: true, summary: `hides 1 member in the view: 1 (${HIDE_NOTE})` });
    expect(r.filters).toHaveLength(4);
  });

  it('counts hidden data on its own, not as a filter', () => {
    // Two entries filter rows (MoM keeps 11 and 12, Plain leaves 11 out); two store hidden data.
    expect(r.count).toBe(2);
    expect(r.hidden_data_count).toBe(2);
  });

  it('does not name a field as driving the filtering when all it stores is hidden data', () => {
    const only = extractFiltersFromXml(workbook(sheet('Only Hidden', leaveOut(MONTH, true, '1')), board));
    expect(only.filters).toHaveLength(1);
    expect(only.filters[0].hide).toBe(true);
    expect(only.count).toBe(0);
    expect(only.hidden_data_count).toBe(1);
    expect(only.fields_used).toEqual([]);
    expect(r.fields_used).toEqual([r.filters[0].field]);
  });

  it('never joins a hide with a filter that stores the same selection', () => {
    expect(rows).toContainEqual({ sheets: ['Plain'], members: ['11'], exclude: true, hide: undefined, summary: 'excludes 1 member: 11' });
    expect(r.filters.filter((f) => f.members.join() === '11')).toHaveLength(2);
  });

  it('groups the sheets that hide the same members', () => {
    const two = extractFiltersFromXml(workbook(sheet('A', leaveOut(MONTH, true, '3')) + sheet('B', leaveOut(MONTH, true, '3'))));
    expect(two.filters).toHaveLength(1);
    expect(two.filters[0]).toMatchObject({ worksheets: ['A', 'B'], hide: true, members: ['3'] });
  });

  it('says in the summary that it is not a row filter, whatever the element stores', () => {
    expect(HIDE_NOTE).toMatch(/not a row filter/);
    const base = { kind: 'categorical', members: ['a', 'b'], exclude: false, min: null, max: null };
    expect(summarizeFilter({ ...base, hide: true })).toBe(`shows only 2 members in the view: a, b (${HIDE_NOTE})`);
    expect(summarizeFilter({ ...base, members: [], hide: true, selection: 'all', selectionDetail: 'all members kept' })).toBe(`all members kept (${HIDE_NOTE})`);
    expect(summarizeFilter({ ...base, kind: 'other', members: [], hide: true })).toBe(HIDE_NOTE);
    expect(summarizeFilter({ ...base, hide: false })).toBe('keeps 2 members: a, b');
  });

  it('marks it in the per-worksheet usage list and nowhere else', () => {
    const usage = extractWorksheetsFromXml(xml);
    expect(usage.find((w) => w.name === 'MoM')?.filters).toEqual([
      { field: 'Month', kind: 'categorical', is_context: false },
      { field: 'Month', kind: 'categorical', is_context: false, hide: true },
    ]);
    expect(usage.find((w) => w.name === 'Plain')?.filters).toEqual([{ field: 'Month', kind: 'categorical', is_context: false }]);
  });
});

describe('hidden data in the worksheet specs', () => {
  const specs = extractWorksheetSpecsFromXml(xml);
  const of = (name: string) => specs.find((s) => s.name === name)?.filters.map((f) => ({ members: f.members, exclude: f.exclude, hide: f.hide, summary: f.summary }));

  it('reads each of two filters on one field from its own element', () => {
    expect(of('MoM')).toEqual([
      { members: ['11', '12'], exclude: false, hide: undefined, summary: 'keeps 2 members: 11, 12' },
      { members: ['11'], exclude: true, hide: true, summary: HIDES_11 },
    ]);
  });

  it('reads them from their own elements whichever comes first in the file', () => {
    const flipped = extractWorksheetSpecsFromXml(workbook(sheet('MoM', leaveOut(MONTH, true, '11') + keep(MONTH, '11', '12'))));
    const got = flipped[0].filters.map((f) => [f.members, f.exclude, f.hide === true]);
    expect(got).toContainEqual([['11', '12'], false, false]);
    expect(got).toContainEqual([['11'], true, true]);
    expect(got).toHaveLength(2);
  });

  it('keeps a hide that stands alone', () => {
    expect(of('Only Hidden')).toEqual([{ members: ['1'], exclude: true, hide: true, summary: `hides 1 member in the view: 1 (${HIDE_NOTE})` }]);
    expect(of('Plain')).toEqual([{ members: ['11'], exclude: true, hide: undefined, summary: 'excludes 1 member: 11' }]);
  });
});

describe('hidden data and filter cards', () => {
  it('does not count a sheet that only hides members as a sheet the card filters', () => {
    const scopes = extractInteractionsFromXml(xml, extractLayoutFromXml(xml)).filterScopes;
    expect(scopes).toHaveLength(1);
    expect(scopes[0]).toMatchObject({ dashboard: 'Board', field: 'Month', ownerSheet: 'MoM', appliesTo: ['MoM', 'Plain'], notAppliedTo: ['Only Hidden'] });
  });
});

function snapshot(text: string, label: string): WorkbookSnapshot {
  const result = extractFromXml(text, label);
  result.worksheets = extractWorksheetsFromXml(text, label);
  return { label, result, filters: extractFiltersFromXml(text, label) };
}

describe('what the version diff says about filters', () => {
  const filterDiff = (before: string, after: string) => diffWorkbooks(snapshot(before, 'before'), snapshot(after, 'after')).filters;

  it('reports a filter that went from keeping a member to excluding it', () => {
    const d = filterDiff(workbook(sheet('S', keep(MONTH, '11'))), workbook(sheet('S', leaveOut(MONTH, false, '11'))));
    expect(d.changed).toEqual([{ field: 'Month', worksheet: 'S', before: 'categorical · members: 11', after: 'categorical · excludes: 11' }]);
    expect(d.added).toEqual([]);
    expect(d.removed).toEqual([]);
  });

  it('reports a hide that was added as an added row and leaves the filter beside it alone', () => {
    const d = filterDiff(workbook(sheet('S', keep(MONTH, '11', '12'))), workbook(sheet('S', keep(MONTH, '11', '12') + leaveOut(MONTH, true, '11'))));
    expect(d.changed).toEqual([]);
    expect(d.removed).toEqual([]);
    expect(d.added).toEqual([{ field: 'Month', worksheet: 'S', before: null, after: 'categorical · hidden data · hides: 11' }]);
  });

  it('reports a filter that became a hide as one removed and one added', () => {
    const d = filterDiff(workbook(sheet('S', leaveOut(MONTH, false, '11'))), workbook(sheet('S', leaveOut(MONTH, true, '11'))));
    expect(d.removed.map((f) => f.before)).toEqual(['categorical · excludes: 11']);
    expect(d.added.map((f) => f.after)).toEqual(['categorical · hidden data · hides: 11']);
  });

  it('keeps the year and the month filter of one date apart', () => {
    const both = (month: string) => sheet('S', keep('[ds1].[yr:d:ok]', '2024') + keep('[ds1].[mn:d:ok]', month));
    const d = filterDiff(workbook(both('3')), workbook(both('4')));
    expect(d.changed).toEqual([{ field: 'Order Date', worksheet: 'S', before: 'categorical · Month · members: 3', after: 'categorical · Month · members: 4' }]);
    expect(d.added).toEqual([]);
    expect(d.removed).toEqual([]);
  });

  it('reports a selection that became the whole level', () => {
    const whole = `<filter class='categorical' column='${MONTH}'><groupfilter function='level-members'/></filter>`;
    const d = filterDiff(workbook(sheet('S', keep(MONTH, '11'))), workbook(sheet('S', whole)));
    expect(d.changed).toHaveLength(1);
    expect(d.changed[0].before).toBe('categorical · members: 11');
    expect(d.changed[0].after).toMatch(/^categorical · all members kept/);
  });

  it('reports a quantitative filter that starts to keep null values', () => {
    const range = (included: string) => `<filter class='quantitative' column='${MONTH}' included-values='${included}'><min>1</min><max>6</max></filter>`;
    const d = filterDiff(workbook(sheet('S', range('in-range'))), workbook(sheet('S', range('in-range-or-null'))));
    expect(d.changed).toEqual([{ field: 'Month', worksheet: 'S', before: 'quantitative · range 1 to 6', after: 'quantitative · range 1 to 6 · included values in-range-or-null' }]);
  });

  it('finds no filter change between a workbook and itself', () => {
    const d = filterDiff(xml, xml);
    expect([d.added, d.removed, d.changed]).toEqual([[], [], []]);
  });

  it('says how many members a cut list stands for', () => {
    const f = extractFiltersFromXml(workbook(sheet('S', keep(MONTH, '1', '2')))).filters[0];
    expect(filterSignature({ ...f, memberCount: 900 })).toBe('categorical · members: 1, 2 (900 stored)');
  });
});

describe('hidden data in the audit', () => {
  const six = (hide: boolean) => workbook(sheet('Busy', ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map((f) => leaveOut(ref(f), hide, '1')).join('')));
  const rules = (text: string) => auditWorkbook({ result: extractFromXml(text, 'w'), filters: extractFiltersFromXml(text, 'w') }).lint.map((l) => l.rule);

  it('counts six filters on one sheet', () => {
    expect(rules(six(false))).toEqual(expect.arrayContaining(['many-filters', 'no-context-filter']));
  });

  it('does not count six hides as filters', () => {
    const got = rules(six(true));
    expect(got).not.toContain('many-filters');
    expect(got).not.toContain('no-context-filter');
  });
});

describe('hidden and excluded members in the Markdown export', () => {
  it('says which members are excluded and which are hidden', () => {
    const md = buildMarkdown({ result: extractFromXml(xml, 'w'), filters: extractFiltersFromXml(xml, 'w') });
    const rowsOf = md.split('\n').filter((l) => l.startsWith('| Month |'));
    expect(rowsOf).toContain('| Month | categorical |  | MoM | 11, 12 |');
    expect(rowsOf).toContain('| Month | categorical |  | MoM | hides 11 |');
    expect(rowsOf).toContain('| Month | categorical |  | Plain | excludes 11 |');
  });
});

function briefInput(text: string): BriefInput {
  const layout = extractLayoutFromXml(text);
  return {
    fileLabel: 'w',
    layout,
    specs: extractWorksheetSpecsFromXml(text),
    interactions: extractInteractionsFromXml(text, layout),
    dataModel: extractDataModelFromXml(text),
    workbook: null,
    sql: null,
  };
}

describe('hidden data in the migration brief', () => {
  const brief = buildMigrationBrief(briefInput(xml), 'Board', { framework: 'streamlit' });
  const md = brief.markdown;
  const line = (start: string) => md.split('\n').filter((l) => l.startsWith(start));

  it('names it as hidden data, never as a filter', () => {
    expect(line('- Hidden data on `Month`:')).toEqual([
      `- Hidden data on \`Month\`: categorical; ${HIDES_11}`,
      `- Hidden data on \`Month\`: categorical; hides 1 member in the view: 1 (${HIDE_NOTE})`,
    ]);
    expect(md).not.toMatch(/Filter on `Month`: [^\n]*hides/);
  });

  it('keeps the filters beside it as filters', () => {
    expect(line('- Filter on `Month`:')).toEqual(['- Filter on `Month`: categorical; keeps 2 members: 11, 12', '- Filter on `Month`: categorical; excludes 1 member: 11']);
  });

  it('tells the reader to compute with the rows and then leave the members out', () => {
    const para = md.split('\n').find((l) => l.startsWith('Hidden data: '));
    expect(para).toBe(
      "Hidden data: 2 worksheets hide members with Tableau's Hide command (MoM, Only Hidden). It is not a row filter. " +
        'Compute the chart with those rows in the data, then leave the hidden members out of what is drawn. ' +
        'If the rows are filtered out of the query instead, a table calculation such as a running total, a difference from the previous value or a percent of total gives other numbers.',
    );
  });

  it('gives the filter card the selection of the filter and the sheets that filter the field', () => {
    const row = md.split('\n').find((l) => l.startsWith('| `filter-month` |'));
    expect(row).toBeDefined();
    const cells = (row as string).split('|').map((c) => c.trim());
    // id, field, control, applies to, saved selection, card from sheet
    expect(cells[4]).toBe('MoM, Plain');
    expect(cells[5]).toMatch(/keeps 2 members: 11, 12/);
    expect(cells[5]).not.toMatch(/hides/);
    expect(cells[6]).toBe('MoM');
  });

  it('says nothing about hidden data when no sheet stores any', () => {
    const plain = workbook(sheet('MoM', keep(MONTH, '11', '12')) + sheet('Only Hidden', '') + sheet('Plain', leaveOut(MONTH, false, '11')), board);
    const text = buildMigrationBrief(briefInput(plain), 'Board', { framework: 'none' }).markdown;
    expect(text).not.toMatch(/Hidden data/);
    expect(text).not.toMatch(/hidden data/);
  });
});
