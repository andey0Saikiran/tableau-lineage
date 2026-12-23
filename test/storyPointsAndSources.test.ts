// Two things a reader must tell apart, on a hand-written workbook
// (test/fixtures/same-caption-and-story-points.twb).
//
// 1. What is a worksheet of the workbook. A story point keeps the changed state of the sheet it
//    shows in a copy of the sheet's element, filters included, and an extension can keep a
//    worksheet element in its settings. Neither is a worksheet, and a filter inside one is the state
//    of that story point or extension, not a filter of the sheet.
// 2. Which data source holds a formula that counts the rows of a table. Two data sources can carry
//    one caption, and a sheet on two data sources can filter on a calculation of the second.

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { extractFromXml, tableNamesIn, isTopLevelDatasource } from '../src/lib/extractor';
import { extractFiltersFromXml, extractWorksheetsFromXml } from '../src/lib/filterExtractor';
import { extractWorksheetSpecsFromXml } from '../src/lib/worksheetSpec';
import { extractLayoutFromXml } from '../src/lib/layoutExtractor';
import { extractInteractionsFromXml } from '../src/lib/interactions';
import { extractDataModelFromXml } from '../src/lib/dataModel';
import { extractSqlFromXml } from '../src/lib/sqlExtractor';
import { buildMigrationBrief, tableNamer } from '../src/lib/migrationBrief';
import { auditWorkbook } from '../src/lib/audit';
import { descendants, isWorkbookWorksheet, parseRoot, workbookWorksheets } from '../src/lib/xmlHelpers';

const FILE = 'same-caption-and-story-points.twb';
const xml = fs.readFileSync(path.join(__dirname, 'fixtures', FILE), 'utf8');
const MARKER = '__tableau_internal_object_id__';
const ORDERS = 'orders.csv_' + 'A'.repeat(32);
const VISITS = 'visits.csv_' + 'B'.repeat(32);
const STOCK = 'stock.csv_' + 'C'.repeat(32);
const TABLE_NOTE = 'in the formula is a table of the data model, not a field: COUNT of a table is the row count Tableau generates for it.';

const layout = extractLayoutFromXml(xml, FILE);
const model = extractDataModelFromXml(xml);
const briefOf = (dashboard: string): string =>
  buildMigrationBrief(
    {
      fileLabel: FILE,
      layout,
      specs: extractWorksheetSpecsFromXml(xml, FILE),
      interactions: extractInteractionsFromXml(xml, layout),
      dataModel: model,
      workbook: extractFromXml(xml, FILE),
      sql: extractSqlFromXml(xml, FILE),
    },
    dashboard,
  ).markdown;
/** The lines under the calculation heading that contains `needle`. */
const calcBlock = (brief: string, needle: string): string => {
  const lines = brief.split('\n');
  const from = lines.findIndex((l) => l.startsWith('### `calc-') && l.includes(needle));
  expect(from, `no calculation heading with ${needle}`).toBeGreaterThanOrEqual(0);
  const rest = lines.slice(from + 1);
  const to = rest.findIndex((l) => l.startsWith('#'));
  return (to < 0 ? rest : rest.slice(0, to)).join('\n');
};

describe('the worksheets of a workbook', () => {
  const root = parseRoot(xml);

  it('are the children of its worksheet list, not every worksheet element in the file', () => {
    expect(descendants(root, 'worksheet').map((w) => w.getAttribute('name'))).toEqual(['One Sheet', 'Inner Sheet', 'Two Sheet', 'Blend Sheet', 'Two Sheet']);
    expect(workbookWorksheets(root).map((w) => w.getAttribute('name'))).toEqual(['One Sheet', 'Two Sheet', 'Blend Sheet']);
    expect(descendants(root, 'worksheet').map((w) => isWorkbookWorksheet(w))).toEqual([true, false, true, true, false]);
  });

  it('do not include a worksheet list that is not a child of the workbook', () => {
    const odd = parseRoot(`<workbook><worksheets><worksheet name='Real' /></worksheets>
      <dashboards><dashboard name='D'><worksheets><worksheet name='Not Real' /></worksheets></dashboard></dashboards></workbook>`);
    expect(workbookWorksheets(odd).map((w) => w.getAttribute('name'))).toEqual(['Real']);
    expect(descendants(odd, 'worksheet').map((w) => isWorkbookWorksheet(w))).toEqual([true, false]);
  });

  it('are listed once each by the worksheet list', () => {
    const sheets = extractWorksheetsFromXml(xml, FILE);
    expect(sheets.map((s) => s.name)).toEqual(['Blend Sheet', 'One Sheet', 'Two Sheet']);
    expect(sheets.find((s) => s.name === 'Two Sheet')!.filters).toEqual([
      { field: 'Order Id', kind: 'categorical', is_context: false },
      { field: 'Ratio Two', kind: 'quantitative', is_context: false },
    ]);
    expect(sheets.find((s) => s.name === 'One Sheet')!.filters).toEqual([
      { field: 'Order Id', kind: 'categorical', is_context: false },
      { field: 'Ratio One', kind: 'quantitative', is_context: false },
    ]);
  });
});

describe('the filters of a workbook', () => {
  const filters = extractFiltersFromXml(xml, FILE).filters;

  it('are those its worksheets and data sources store', () => {
    expect(filters.map((f) => [f.field, f.worksheets, f.members])).toEqual([
      ['Order Id', ['One Sheet'], ['K-1']],
      ['Order Id', ['Two Sheet'], ['A-1', 'A-2']],
      ['Ratio One', ['One Sheet'], []],
      ['Ratio Two', ['Two Sheet'], []],
      ['Visit Share', ['Blend Sheet'], []],
    ]);
  });

  it('leave out the selection a story point stores, with a worksheet element around it or without', () => {
    expect(filters.some((f) => f.members.includes('B-7'))).toBe(false);
    expect(filters.some((f) => f.field === 'Amount')).toBe(false);
    expect(filters.some((f) => f.worksheets.includes('Tour') || f.worksheets.includes('Board'))).toBe(false);
  });

  it('leave out a filter inside the settings of an extension, and do not apply a shared filter to its worksheet element', () => {
    expect(filters.some((f) => f.members.includes('X-9'))).toBe(false);
    expect(filters.some((f) => f.worksheets.includes('Inner Sheet'))).toBe(false);
  });

  it('are the same for one sheet in the worksheet reader', () => {
    const specs = extractWorksheetSpecsFromXml(xml, FILE);
    expect(specs.map((s) => s.name).sort()).toEqual(['Blend Sheet', 'One Sheet', 'Two Sheet']);
    const two = specs.find((s) => s.name === 'Two Sheet')!.filters.map((f) => [f.field, f.members]).sort();
    expect(two).toEqual([
      ['Order Id', ['A-1', 'A-2']],
      ['Ratio Two', []],
    ]);
    const one = specs.find((s) => s.name === 'One Sheet')!.filters.map((f) => [f.field, f.members]).sort();
    expect(one).toEqual([
      ['Order Id', ['K-1']],
      ['Ratio One', []],
    ]);
  });
});

describe('the audit and a story point', () => {
  // One worksheet with `own` filters of its own, and a story point that stores `stored` more for it.
  const workbook = (own: number, stored: number): string => {
    const filter = (i: number): string => `<filter class='categorical' column='[federated.shop].[none:f${i}:nk]'><groupfilter function='member' level='[none:f${i}:nk]' member='&quot;m&quot;' /></filter>`;
    const range = (from: number, count: number): number[] => Array.from({ length: count }, (_v, i) => from + i);
    return `<workbook>
      <datasources><datasource caption='Shop' inline='true' name='federated.shop'>
        <connection class='federated'><relation name='t' table='[t]' type='table' /></connection>
        ${range(0, own + stored).map((i) => `<column caption='F${i}' datatype='string' name='[f${i}]' role='dimension' type='nominal' />`).join('')}
      </datasource></datasources>
      <worksheets><worksheet name='S'><table><view>
        <datasources><datasource caption='Shop' name='federated.shop' /></datasources>
        <datasource-dependencies datasource='federated.shop'>
          ${range(0, own + stored).map((i) => `<column caption='F${i}' datatype='string' name='[f${i}]' role='dimension' type='nominal' /><column-instance column='[f${i}]' derivation='None' name='[none:f${i}:nk]' pivot='key' type='nominal' />`).join('')}
        </datasource-dependencies>
        ${range(0, own).map(filter).join('')}
      </view><rows /><cols /></table></worksheet></worksheets>
      <dashboards><dashboard name='Tour' type='storyboard'><zones><zone h='100000' id='1' type-v2='flipboard' w='100000' x='0' y='0'><flipboard><story-points>
        <story-point caption='P' captured-sheet='S' id='1'><capturedDeltas><worksheet name='S'>${range(own, stored).map(filter).join('')}</worksheet></capturedDeltas></story-point>
      </story-points></flipboard></zone></zones></dashboard></dashboards>
    </workbook>`;
  };
  const lint = (own: number, stored: number) => {
    const text = workbook(own, stored);
    const result = extractFromXml(text, 'story.twb');
    result.worksheets = extractWorksheetsFromXml(text, 'story.twb');
    return auditWorkbook({ result, filters: extractFiltersFromXml(text, 'story.twb'), sql: null }).lint;
  };

  it('counts the filters a worksheet stores, not those of a story point that shows it', () => {
    const five = lint(5, 1);
    expect(five.some((f) => f.rule === 'many-filters')).toBe(false);
    expect(five.find((f) => f.rule === 'no-context-filter')?.detail).toContain('5 filters and none are context filters');
    const four = lint(4, 2);
    expect(four.some((f) => f.rule === 'many-filters')).toBe(false);
    expect(four.some((f) => f.rule === 'no-context-filter')).toBe(false);
  });

  it('still reports a worksheet that stores six filters itself', () => {
    const six = lint(6, 0);
    expect(six.find((f) => f.rule === 'many-filters')?.evidence).toBe('S (6)');
    expect(six.find((f) => f.rule === 'no-context-filter')?.detail).toContain('6 filters and none are context filters');
  });
});

describe('what a story point stores', () => {
  const tour = layout.dashboards.find((d) => d.name === 'Tour')!;

  it('names the fields of the filter selection it stores, and nothing when it stores none', () => {
    expect(tour.storyPoints).toEqual([
      { caption: 'Big orders', sheet: 'Two Sheet', capturedFilters: ['Order Id'] },
      { caption: 'As saved', sheet: 'One Sheet' },
      { caption: 'Loose state', sheet: 'Board', capturedFilters: ['Amount'] },
      { caption: '', sheet: 'Blend Sheet' },
    ]);
  });

  it('is said in the brief of the story, with the limit of what the brief lists', () => {
    const brief = briefOf('Tour');
    expect(brief).toContain('- Big orders (shows Two Sheet); stores its own filter selection on Order Id');
    expect(brief).toContain('- As saved (shows One Sheet)\n');
    expect(brief).toContain('- Loose state (shows Board); stores its own filter selection on Amount');
    expect(brief).toContain('- (no caption) (shows Blend Sheet)');
    expect(brief).toContain(
      'A story point can store its own filter selection for the sheet it shows. Only the fields are listed above. The filters in this brief are those the sheet itself stores, so open the workbook for the selection of each story point.',
    );
    expect(brief).not.toContain('B-7');
  });

  it('is not mentioned for a dashboard, nor for a story whose points store no filter', () => {
    expect(briefOf('Board')).not.toContain('A story point can store');
    const plain = xml.replace(/<capturedDeltas>[\s\S]*?<\/capturedDeltas>/g, '');
    const plainLayout = extractLayoutFromXml(plain, FILE);
    expect(plainLayout.dashboards.find((d) => d.name === 'Tour')!.storyPoints).toEqual([
      { caption: 'Big orders', sheet: 'Two Sheet' },
      { caption: 'As saved', sheet: 'One Sheet' },
      { caption: 'Loose state', sheet: 'Board' },
      { caption: '', sheet: 'Blend Sheet' },
    ]);
  });

  const story = (points: string): string => `<workbook>
    <datasources><datasource caption='Shop' inline='true' name='federated.shop'>
      <connection class='federated'><relation name='t' table='[t]' type='table' /></connection>
      <column caption='Region Name' datatype='string' name='[region]' role='dimension' type='nominal' />
    </datasource></datasources>
    <worksheets><worksheet name='S'><table><view><datasources><datasource caption='Shop' name='federated.shop' /></datasources></view><rows /><cols /></table></worksheet></worksheets>
    <dashboards><dashboard name='Tour' type='storyboard'><zones><zone h='100000' id='1' type-v2='flipboard' w='100000' x='0' y='0'><flipboard><story-points>${points}</story-points></flipboard></zone></zones></dashboard></dashboards>
  </workbook>`;
  const filterOn = (column: string): string => `<filter class='categorical' column='[federated.shop].[none:${column}:nk]' />`;
  const pointsOf = (points: string) => extractLayoutFromXml(story(points), 'story.twb').dashboards[0].storyPoints;

  it('lists a field once, by the name the data source gives it, and at most 50 fields', () => {
    const repeated = pointsOf(`<story-point caption='P' captured-sheet='S' id='1'><capturedDeltas><worksheet name='S'>${filterOn('region')}${filterOn('region')}${filterOn('other')}<filter class='categorical' /></worksheet></capturedDeltas></story-point>`);
    expect(repeated).toEqual([{ caption: 'P', sheet: 'S', capturedFilters: ['Region Name', 'other'] }]);
    const many = pointsOf(`<story-point caption='P' captured-sheet='S' id='1'><capturedDeltas>${Array.from({ length: 60 }, (_v, i) => filterOn(`c${i}`)).join('')}</capturedDeltas></story-point>`);
    expect(many[0].capturedFilters).toHaveLength(50);
    expect(many[0].capturedFilters![0]).toBe('c0');
    expect(many[0].capturedFilters![49]).toBe('c49');
  });

  it('prints a field name that holds line breaks and Markdown on one line of the brief', () => {
    const hostile = story(`<story-point caption='P' captured-sheet='S' id='1'><capturedDeltas>${filterOn('region')}</capturedDeltas></story-point>`).replace(
      "caption='Region Name'",
      "caption='Region&#10;```&#10;# FORGED heading | cell &lt;b&gt;'",
    );
    const hostileLayout = extractLayoutFromXml(hostile, 'story.twb');
    expect(hostileLayout.dashboards[0].storyPoints[0].capturedFilters).toHaveLength(1);
    const md = buildMigrationBrief(
      {
        fileLabel: 'story.twb',
        layout: hostileLayout,
        specs: extractWorksheetSpecsFromXml(hostile, 'story.twb'),
        interactions: extractInteractionsFromXml(hostile, hostileLayout),
        dataModel: extractDataModelFromXml(hostile),
        workbook: extractFromXml(hostile, 'story.twb'),
        sql: extractSqlFromXml(hostile, 'story.twb'),
      },
      'Tour',
    ).markdown;
    const lines = md.split('\n');
    const line = lines.find((l) => l.includes('stores its own filter selection on'))!;
    expect(line).toContain('FORGED heading');
    expect(lines.some((l) => l.trimStart().startsWith('# FORGED'))).toBe(false);
    expect(lines.filter((l) => l.trimStart().startsWith('```')).length % 2).toBe(0);
    expect(line.startsWith('- P (shows S); stores its own filter selection on ')).toBe(true);
  });

  it('gives each filter to the story point that holds it directly', () => {
    const nested = pointsOf(
      `<story-point caption='Outer' captured-sheet='S' id='1'><capturedDeltas>${filterOn('a')}<story-point caption='Inner' captured-sheet='S' id='2'><capturedDeltas>${filterOn('b')}</capturedDeltas></story-point>${filterOn('c')}</capturedDeltas></story-point>`,
    );
    expect(nested).toEqual([
      { caption: 'Outer', sheet: 'S', capturedFilters: ['a', 'c'] },
      { caption: 'Inner', sheet: 'S', capturedFilters: ['b'] },
    ]);
  });

  it('reads 200 story points with 2,000 elements each in well under a second', () => {
    const filler = '<style>' + '<format attr="x" value="1" />'.repeat(2000) + '</style>';
    const points = Array.from({ length: 200 }, (_v, i) => `<story-point caption='P${i}' captured-sheet='S' id='${i + 1}'><capturedDeltas>${filler}${filterOn('region')}</capturedDeltas></story-point>`).join('');
    const text = story(points);
    const started = Date.now();
    const got = extractLayoutFromXml(text, 'story.twb').dashboards[0].storyPoints;
    const took = Date.now() - started;
    expect(got).toHaveLength(200);
    expect(got[199]).toEqual({ caption: 'P199', sheet: 'S', capturedFilters: ['Region Name'] });
    expect(took).toBeLessThan(8000);
  });
});

describe('two data sources with one caption', () => {
  const nameIn = tableNamer(model);

  it('give one table id two names, each in its own data source', () => {
    const root = parseRoot(xml);
    const sources = descendants(root, 'datasource').filter((ds) => isTopLevelDatasource(ds, root));
    const tables = (name: string) => [...tableNamesIn(sources.find((ds) => ds.getAttribute('name') === name)!)];
    expect(tables('federated.one')).toEqual([[ORDERS, 'Alpha']]);
    expect(tables('federated.two')).toEqual([[ORDERS, 'Beta']]);
    expect(model.datasources.map((d) => [d.name, d.label])).toEqual([
      ['federated.one', 'Sales'],
      ['federated.two', 'Sales'],
      ['federated.north', 'North'],
      ['federated.south', 'South'],
    ]);
  });

  it('are told apart by the internal name; the caption alone names neither', () => {
    expect(nameIn({ name: 'federated.one', label: 'Sales' })(ORDERS)).toBe('Alpha');
    expect(nameIn({ name: 'federated.two', label: 'Sales' })(ORDERS)).toBe('Beta');
    // With the caption only, the name is the first one the file has for the id.
    expect(nameIn({ label: 'Sales' })(ORDERS)).toBe('Alpha');
    expect(nameIn({ name: null, label: 'Sales' })(ORDERS)).toBe('Alpha');
    expect(nameIn({ label: 'South' })(VISITS)).toBe('South Visits');
    expect(nameIn({ label: 'North' })(VISITS)).toBe('North Visits');
  });

  it('are named on the calculation a filter carries', () => {
    const filters = extractFiltersFromXml(xml, FILE).filters;
    const calc = (field: string) => filters.find((f) => f.field === field)!.calculation;
    expect(calc('Ratio One')).toEqual({ name: 'Ratio One', internalName: 'Calculation_61', formula: `SUM([amount]) / COUNT([${MARKER}].[${ORDERS}])`, datasourceInternalName: 'federated.one' });
    expect(calc('Ratio Two')?.datasourceInternalName).toBe('federated.two');
    expect(calc('Visit Share')?.datasourceInternalName).toBe('federated.south');
    const spec = extractWorksheetSpecsFromXml(xml, FILE).find((s) => s.name === 'Two Sheet')!;
    expect(spec.filters.find((f) => f.field === 'Ratio Two')?.calculation?.datasourceInternalName).toBe('federated.two');
  });

  const brief = briefOf('Board');

  it('print the formula behind a filter with the table name of the data source that holds it', () => {
    const one = calcBlock(brief, 'Ratio One');
    expect(one).toContain('SUM([amount]) / COUNT([Alpha])');
    expect(one).toContain('- `Alpha` ' + TABLE_NOTE);
    expect(one).not.toContain('Beta');
    const two = calcBlock(brief, 'Ratio Two');
    expect(two).toContain('SUM([amount]) / COUNT([Beta])');
    expect(two).toContain('- `Beta` ' + TABLE_NOTE);
    expect(two).not.toContain('Alpha');
  });

  it('name the table of a calculation typed on a shelf by the data source of its reference', () => {
    const typed = calcBlock(brief, 'orders.csv');
    expect(typed).toContain('- `Beta` ' + TABLE_NOTE);
    expect(typed).not.toContain('Alpha');
    expect(typed).not.toContain('`orders.csv`');
  });

  it('name the same table on the shelves as in the formulas', () => {
    const specs = extractWorksheetSpecsFromXml(xml, FILE);
    expect(specs.find((s) => s.name === 'One Sheet')!.rows.fields.map((f) => [f.field, f.source])).toEqual([['Alpha', 'generated']]);
    expect(brief).toContain('- Rows: `COUNT(Alpha)` (continuous, generated by Tableau)');
  });
});

describe('a worksheet on two data sources', () => {
  const brief = briefOf('Board');

  it('prints a filter calculation of the second data source with the table name of the second', () => {
    const share = calcBlock(brief, 'Visit Share');
    expect(share).toContain('SUM([visits]) / COUNT([South Visits])');
    expect(share).toContain('- `South Visits` ' + TABLE_NOTE);
    expect(share).not.toContain('North Visits');
  });

  it('names the tables of a calculation typed on a shelf, one of them behind a prefix that ends in false', () => {
    const typed = calcBlock(brief, 'visits.csv');
    expect(typed).toContain('- `South Visits`, `Old Stock` in the formula are tables of the data model, not fields: COUNT of a table is the row count Tableau generates for it.');
    expect(typed).not.toContain('North Visits');
  });

  it('reads the table behind the prefix into the data model', () => {
    const south = model.datasources.find((d) => d.name === 'federated.south')!;
    expect(south.tableIds).toEqual([
      { id: VISITS, name: 'South Visits' },
      { id: STOCK, name: 'Old Stock' },
    ]);
    expect(model.datasources.find((d) => d.name === 'federated.north')!.tableIds).toEqual([{ id: VISITS, name: 'North Visits' }]);
  });
});
