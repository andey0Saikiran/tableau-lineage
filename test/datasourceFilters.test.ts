// Filters a data source stores itself: data source filters and extract filters
// (test/fixtures/datasource-filters.twb).
//
// No worksheet carries such a filter, and it limits the data of every worksheet of the data source. The
// filter list names the data source that stores it, the worksheet spec says so in a note, and the brief
// lists it under the data source, with its column and with the calculation behind it.

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { auditWorkbook } from '../src/lib/audit';
import { extractDataModelFromXml } from '../src/lib/dataModel';
import { extractFromXml } from '../src/lib/extractor';
import { extractFiltersFromXml, extractWorksheetsFromXml, filterFieldKey } from '../src/lib/filterExtractor';
import { extractInteractionsFromXml } from '../src/lib/interactions';
import { extractLayoutFromXml } from '../src/lib/layoutExtractor';
import { buildMigrationBrief } from '../src/lib/migrationBrief';
import { extractSqlFromXml } from '../src/lib/sqlExtractor';
import { extractWorksheetSpecsFromXml } from '../src/lib/worksheetSpec';

const FILE = 'datasource-filters.twb';
const xml = fs.readFileSync(path.join(__dirname, 'fixtures', FILE), 'utf8');

const WHERE = 'See the filter list of the workbook, or the data source in a migration brief.';
const THEY = `They limit the data of this sheet as well and are not among the filters of the sheet. ${WHERE}`;
const IT = `It limits the data of this sheet as well and is not among the filters of the sheet. ${WHERE}`;
const ON_SOURCE = '- The file stores a data source filter on the data source and not on a worksheet, so it is not among the filters of any chart above. Apply it to every query that reads this data source.';
const IN_EXTRACT = '- The file stores an extract filter inside the extract of the data source: it limits the rows the extract holds. Apply it as well when the app reads the table and not the extract.';

const briefOf = (text: string, withList = true, modelWithout: string | null = null, withSql = false): string => {
  const layout = extractLayoutFromXml(text, FILE);
  return buildMigrationBrief(
    {
      fileLabel: FILE,
      layout,
      specs: extractWorksheetSpecsFromXml(text, FILE),
      interactions: extractInteractionsFromXml(text, layout),
      dataModel: { datasources: extractDataModelFromXml(text).datasources.filter((d) => d.name !== modelWithout) },
      workbook: extractFromXml(text, FILE),
      sql: withSql ? extractSqlFromXml(text, FILE) : null,
      ...(withList ? { filters: extractFiltersFromXml(text, FILE).filters } : {}),
    },
    'Board',
  ).markdown;
};
/** The lines of the brief under the heading of one data source. */
const dataBlock = (brief: string, id: string): string[] => {
  const lines = brief.split('\n');
  const from = lines.findIndex((l) => l.startsWith(`### \`${id}\``));
  expect(from, `no data source heading ${id}`).toBeGreaterThanOrEqual(0);
  const rest = lines.slice(from + 1);
  const to = rest.findIndex((l) => l.startsWith('#'));
  return to < 0 ? rest : rest.slice(0, to);
};

/** The lines of a data source block about the filters it stores. */
const storedLines = (block: string[]): string[] => block.filter((l) => l.startsWith('- Data source filter on') || l.startsWith('- Extract filter on') || l.startsWith('- The file stores'));

/** The same workbook with the sheet Visits By Site on the other data source called Visits, which the file declares later. */
const sheetsAt = xml.indexOf('<worksheets>');
const readsOther = xml.slice(0, sheetsAt) + xml.slice(sheetsAt).split('federated.north').join('federated.other');
/** The same workbook with one more sheet on the dashboard, Old Visits, on that other data source: the dashboard reads both. */
const oldVisits =
  "<worksheet name='Old Visits'><table><view><datasources><datasource caption='Visits' name='federated.other' /></datasources>" +
  "<datasource-dependencies datasource='federated.other'><column caption='Location' datatype='string' name='[site]' role='dimension' type='nominal' />" +
  "<column-instance column='[site]' derivation='None' name='[none:site:nk]' pivot='key' type='nominal' /></datasource-dependencies><aggregation value='true' /></view>" +
  "<panes><pane><mark class='Bar' /></pane></panes><rows>[federated.other].[none:site:nk]</rows><cols /></table></worksheet>";
const readsBoth = xml
  .replace('</worksheets>', `${oldVisits}</worksheets>`)
  .replace(
    "<zone h='100000' id='3' name='Stock By Shelf' w='50000' x='50000' y='0' />",
    "<zone h='50000' id='3' name='Stock By Shelf' w='50000' x='50000' y='0' /><zone h='50000' id='4' name='Old Visits' w='50000' x='50000' y='50000' />",
  );
const TWIN = 'Another data source of this dashboard carries the same caption.';
const EITHER = 'Custom SQL and calculations are matched by caption, so they can belong to either: a query is printed under each, and a column that a calculation reads is listed under each that has it.';
/** The end of the list of data sources, where a variant adds one more. */
const SOURCES_END = '  </datasources>\n  <worksheets>';

/** Changes the one place where `from` stands. */
const swap = (text: string, from: string, to: string): string => {
  expect(text.split(from).length - 1, `places that read ${from.slice(0, 70)}`).toBe(1);
  return text.replace(from, to);
};
const EXTRA = "<column caption='Extra' datatype='integer' name='[extra]' role='measure' type='quantitative' />";
/** The first data source called Visits gets a column Extra. Its calculation Busy reads that column and no other, and no sheet and no filter reads it. */
const busyReadsExtra = (text: string): string =>
  swap(swap(text, "\n      <column caption='Busy' datatype='boolean' name='[Calculation_9]'", `\n      ${EXTRA}\n      <column caption='Busy' datatype='boolean' name='[Calculation_9]'`), "formula='[count] &gt; 10'", "formula='[extra] &gt; 10'");
/** Stock gets a column Extra as well. */
const stockHasExtra = (text: string): string =>
  swap(text, "<column caption='Units' datatype='integer' name='[units]' role='measure' type='quantitative' />\n      <column-instance", `<column caption='Units' datatype='integer' name='[units]' role='measure' type='quantitative' />\n      ${EXTRA}\n      <column-instance`);
/** The second data source called Visits gets a column Extra as well. */
const otherHasExtra = (text: string): string =>
  swap(text, "<column caption='Location' datatype='string' name='[site]' role='dimension' type='nominal' />\n      <filter class='categorical' column='[site]'>", `<column caption='Location' datatype='string' name='[site]' role='dimension' type='nominal' />\n      ${EXTRA}\n      <filter class='categorical' column='[site]'>`);
/** The sheet that reads the data source shows it under another caption. The file still calls it what it did. */
const shownAs = (text: string, name: string, caption: string): string => swap(text, `<datasource caption='Visits' name='${name}' />`, `<datasource caption='${caption}' name='${name}' />`);
/** The sheet that reads the data source shows it under the caption Footfall. The file still calls it Visits. */
const shownAsFootfall = (text: string, name: string): string => shownAs(text, name, 'Footfall');
/** The file gives the data source another caption. A sheet that reads it shows it as before. */
const filedAs = (text: string, name: string, caption: string): string =>
  swap(text, `<datasource caption='Visits' inline='true' name='${name}'>`, `<datasource caption='${caption}' inline='true' name='${name}'>`);
/** Busy reads another calculation of its data source, Base, and no column. Base reads the column Count. */
const busyReadsBase = (text: string): string =>
  swap(
    swap(
      text,
      "\n      <column caption='Busy' datatype='boolean' name='[Calculation_9]'",
      "\n      <column caption='Base' datatype='integer' name='[Calculation_8]' role='measure' type='quantitative'>\n        <calculation class='tableau' formula='[count] * 2' />\n      </column>" +
        "\n      <column caption='Busy' datatype='boolean' name='[Calculation_9]'",
    ),
    "formula='[count] &gt; 10'",
    "formula='[Calculation_8] &gt; 10'",
  );
/** The second data source called Visits gets a column of the data that is called Base. */
const otherHasBase = (text: string): string =>
  swap(
    text,
    "<column caption='Location' datatype='string' name='[site]' role='dimension' type='nominal' />\n      <filter class='categorical' column='[site]'>",
    "<column caption='Location' datatype='string' name='[site]' role='dimension' type='nominal' />\n      <column caption='Base' datatype='integer' name='[base]' role='measure' type='quantitative' />\n      <filter class='categorical' column='[site]'>",
  );
/** The file lists the second data source called Visits before the first. Nothing else changes. */
const otherFiledFirst = (text: string): string => {
  const block = (name: string): string => {
    const from = text.indexOf(`    <datasource caption='Visits' inline='true' name='${name}'>`);
    expect(from, `no data source ${name}`).toBeGreaterThan(0);
    return text.slice(from, text.indexOf('    </datasource>\n', from) + '    </datasource>\n'.length);
  };
  const north = block('federated.north');
  const other = block('federated.other');
  expect(text.indexOf(north)).toBeLessThan(text.indexOf(other));
  return swap(swap(swap(text, north, '<held />'), other, north), '<held />', other);
};
/** In the workbook that reads both, the sheets Visits By Site and Old Visits change places on the dashboard: Old Visits comes first. */
const oldVisitsFirst = (text: string): string =>
  swap(swap(swap(text, "id='2' name='Visits By Site'", "id='2' name='?'"), "id='4' name='Old Visits'", "id='4' name='Visits By Site'"), "id='2' name='?'", "id='2' name='Old Visits'");
/** The data source that reads through the given connection reads a custom SQL query in place of its file. */
const withQuery = (text: string, connection: string, query: string): string => {
  const from = text.indexOf(`<relation connection='${connection}'`);
  expect(from).toBeGreaterThan(0);
  const to = text.indexOf('</relation>', from) + '</relation>'.length;
  return `${text.slice(0, from)}<relation connection='${connection}' name='Custom SQL Query' type='text'>${query}</relation>${text.slice(to)}`;
};
/** The first cell of each row of the column table of one data source. */
const columnsOf = (brief: string, id: string): string[] => dataBlock(brief, id).filter((l) => l.startsWith('| `')).map((l) => l.split(' | ')[0]);
/** The data sources of a brief, in the order it lists them. */
const dataIds = (brief: string): string[] => brief.split('\n').filter((l) => l.startsWith('### `data-')).map((l) => l.slice(5, l.indexOf('`', 5)));
/**
 * The workbook that reads both data sources called Visits, both showing their column [site] as Site. Visits By Site
 * filters it on the first and keeps station. Old Visits filters it on the second and keeps `member`.
 */
const bothFilterSite = (member: string): string =>
  swap(
    readsBoth.split("caption='Location'").join("caption='Site'"),
    "<aggregation value='true' /></view><panes><pane><mark class='Bar' /></pane></panes><rows>[federated.other].[none:site:nk]</rows>",
    `<filter class='categorical' column='[federated.other].[none:site:nk]'><groupfilter function='member' level='[none:site:nk]' member='&quot;${member}&quot;' user:ui-domain='relevant' user:ui-enumeration='inclusive' user:ui-marker='enumerate' /></filter>` +
      "<aggregation value='true' /></view><panes><pane><mark class='Bar' /></pane></panes><rows>[federated.other].[none:site:nk]</rows>",
  );

describe('the filter list', () => {
  const list = extractFiltersFromXml(xml, FILE).filters;

  it('names the data source that stores a filter, by caption and by internal name', () => {
    // The list is in the order of data source caption, then field.
    expect(list.map((f) => [f.field, f.datasource, f.worksheets, f.storedOn ?? null])).toEqual([
      ['Shelf', 'Stock', ['(data source filter)'], { datasource: 'federated.south', extract: true }],
      ['Busy', 'Visits', ['(data source filter)'], { datasource: 'federated.north', extract: false }],
      ['Count', 'Visits', ['(data source filter)'], { datasource: 'federated.north', extract: false }],
      ['Kind', 'Visits', ['(data source filter)'], { datasource: 'federated.north', extract: false }],
      ['Location', 'Visits', ['(data source filter)'], { datasource: 'federated.other', extract: false }],
      ['Site', 'Visits', ['Visits By Site'], null],
    ]);
  });

  it('gives such a filter no worksheet scope, and keeps the scope of the filters a worksheet stores', () => {
    expect(list.filter((f) => f.storedOn).map((f) => f.scope)).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(list.filter((f) => !f.storedOn).map((f) => [f.field, f.scope])).toEqual([['Site', 'worksheet']]);
    for (const f of list.filter((x) => x.storedOn)) expect(Object.keys(f)).not.toContain('scope');
  });

  it('never names the file as the data source of such a filter', () => {
    expect(list.some((f) => f.datasource === FILE || f.datasource === 'datasource-filters')).toBe(false);
  });

  it('looks the column up in the data source that stores the filter', () => {
    // Both data sources called Visits have a column [site]. One shows it as Site, the other as Location.
    expect(list.filter((f) => f.storedOn?.datasource === 'federated.other').map((f) => f.field)).toEqual(['Location']);
    expect(list.filter((f) => f.field === 'Site').map((f) => f.storedOn ?? null)).toEqual([null]);
  });

  it('gives what each stored filter keeps', () => {
    const say = (field: string) => list.find((f) => f.field === field)?.summary;
    expect(say('Kind')).toBe('keeps 2 members: walk-in, booked');
    expect(say('Count')).toBe('quantitative range: min 1, max 500, included values in-range');
    expect(say('Shelf')).toBe('keeps 1 member: top');
    expect(list.find((f) => f.field === 'Busy')?.calculation).toEqual({
      name: 'Busy',
      internalName: 'Calculation_9',
      formula: '[count] > 10',
      datasourceInternalName: 'federated.north',
    });
  });

  it('keeps the same filter of two data sources with one caption apart', () => {
    const twin = xml.replace("column='[site]'>\n        <groupfilter function='member' level='[site]' member='&quot;harbour&quot;'", "column='[kind]'>\n        <groupfilter function='member' level='[kind]' member='&quot;harbour&quot;'").replace(
      "<column caption='Location' datatype='string' name='[site]' role='dimension' type='nominal' />",
      "<column caption='Kind' datatype='string' name='[kind]' role='dimension' type='nominal' />",
    );
    expect(twin).not.toBe(xml);
    const kinds = extractFiltersFromXml(twin, FILE).filters.filter((f) => f.field === 'Kind');
    expect(kinds.map((f) => [f.datasource, f.storedOn?.datasource])).toEqual([
      ['Visits', 'federated.north'],
      ['Visits', 'federated.other'],
    ]);
  });

  it('keeps two data sources of one caption apart when they store the very same filter', () => {
    // The second data source called Visits stores the filter on Kind that the first one stores, member for member.
    const cut = (from: string): string => xml.slice(xml.indexOf(from), xml.indexOf('</filter>', xml.indexOf(from)) + '</filter>'.length);
    const same = xml
      .replace(cut("<filter class='categorical' column='[site]'>"), cut("<filter class='categorical' column='[kind]'>"))
      .replace("<column caption='Location' datatype='string' name='[site]' role='dimension' type='nominal' />", "<column caption='Kind' datatype='string' name='[kind]' role='dimension' type='nominal' />");
    expect(same).not.toBe(xml);
    const kinds = extractFiltersFromXml(same, FILE).filters.filter((f) => f.field === 'Kind');
    expect(kinds.map((f) => [f.storedOn?.datasource, f.members])).toEqual([
      ['federated.north', ['walk-in', 'booked']],
      ['federated.other', ['walk-in', 'booked']],
    ]);
  });

  it('names a stored filter by the data source that stores it, also when its column names another data source', () => {
    const odd = xml.replace("<filter class='categorical' column='[kind]'>", "<filter class='categorical' column='[federated.south].[kind]'>");
    expect(odd).not.toBe(xml);
    const kind = extractFiltersFromXml(odd, FILE).filters.filter((f) => f.members.includes('walk-in'));
    expect(kind.map((f) => [f.field, f.datasource, f.storedOn])).toEqual([['Kind', 'Visits', { datasource: 'federated.north', extract: false }]]);
  });

  it('names a column that the storing data source does not list as the file names it elsewhere', () => {
    // The first data source called Visits has no column [shelf]. Stock has one, shown as Shelf. Every reference
    // is named this way when its own data source does not list the column, and a stored filter is no exception.
    const odd = xml.replace("<filter class='categorical' column='[kind]'>", "<filter class='categorical' column='[federated.south].[shelf]'>");
    expect(odd).not.toBe(xml);
    const stored = extractFiltersFromXml(odd, FILE).filters.filter((f) => f.members.includes('walk-in'));
    expect(stored.map((f) => [f.field, f.datasource, f.storedOn])).toEqual([['Shelf', 'Visits', { datasource: 'federated.north', extract: false }]]);
  });

  it('does not tell the filters that sheets store on two data sources of one caption apart, a known limit', () => {
    // Both data sources called Visits show their column [site] as Site. Visits By Site filters it on the first and keeps
    // station. Old Visits filters it on the second.
    const sheetFilters = (member: string) => extractFiltersFromXml(bothFilterSite(member), FILE).filters.filter((f) => f.field === 'Site' && !f.storedOn);
    // A sheet filter carries the caption of its data source and no internal name. With the same selection the two
    // are one entry of the list, as the filters of two sheets on one data source are.
    expect(sheetFilters('station').map((f) => [f.datasource, [...f.worksheets].sort(), f.members])).toEqual([['Visits', ['Old Visits', 'Visits By Site'], ['station']]]);
    // With another selection they are two entries with one grouping key. What the audit makes of that is in its own tests.
    const apart = sheetFilters('quay');
    expect(apart.map((f) => [f.datasource, f.worksheets, f.members])).toEqual([
      ['Visits', ['Visits By Site'], ['station']],
      ['Visits', ['Old Visits'], ['quay']],
    ]);
    expect(new Set(apart.map(filterFieldKey)).size).toBe(1);
  });
});

describe('the audit', () => {
  const lintOf = (text: string) => {
    const result = extractFromXml(text, FILE);
    result.worksheets = extractWorksheetsFromXml(text, FILE);
    return auditWorkbook({ result, filters: extractFiltersFromXml(text, FILE), sql: null }).lint;
  };
  /** One more filter on the sheet Visits By Site, on a column the data source gets as well. */
  const sheetFilterOn = (name: string): string =>
    `<filter class='categorical' column='[federated.north].[none:${name}:nk]'><groupfilter function='member' level='[none:${name}:nk]' member='&quot;x&quot;' /></filter>`;
  const withSheetFilters = (names: string[], base: string = xml): string => {
    const columns = names.map((n) => `<column datatype='string' name='[${n}]' role='dimension' type='nominal' />`).join('');
    const out = base
      .replace("<column caption='Busy' datatype='boolean' name='[Calculation_9]'", `${columns}<column caption='Busy' datatype='boolean' name='[Calculation_9]'`)
      .replace("<filter class='categorical' column='[federated.north].[none:site:nk]'>", `${names.map(sheetFilterOn).join('')}<filter class='categorical' column='[federated.north].[none:site:nk]'>`);
    expect(out.length).toBe(base.length + columns.length + names.map(sheetFilterOn).join('').length);
    return out;
  };

  it('keeps a filter the data source stores apart in the list from a sheet filter on the same field', () => {
    // The sheet filters Site, and the data source of the sheet stores a filter on Site as well.
    const both = xml.replace("<filter class='categorical' column='[kind]'>", "<filter class='categorical' column='[site]'><groupfilter function='member' level='[site]' member='&quot;station&quot;' /></filter><filter class='categorical' column='[kind]'>");
    const onSite = extractFiltersFromXml(both, FILE).filters.filter((f) => f.field === 'Site');
    expect(onSite.map((f) => [f.worksheets, f.storedOn?.datasource ?? null])).toEqual([
      [['(data source filter)'], 'federated.north'],
      [['Visits By Site'], null],
    ]);
  });

  it('does not count the filters a data source stores as filters without a context filter', () => {
    // Six entries in the list, one of them on a sheet: nothing to report.
    expect(extractFiltersFromXml(xml, FILE).filters).toHaveLength(6);
    expect(lintOf(xml).find((l) => l.rule === 'no-context-filter')).toBeUndefined();
    // Five filters on the sheet are reported as five, with five more stored on data sources.
    const five = withSheetFilters(['a1', 'a2', 'a3', 'a4']);
    const list = extractFiltersFromXml(five, FILE).filters;
    expect(list).toHaveLength(10);
    expect(new Set(list.filter((f) => !f.storedOn).map(filterFieldKey)).size).toBe(5);
    expect(lintOf(five).find((l) => l.rule === 'no-context-filter')?.detail).toContain('5 filters and none are context filters');
  });

  it('does not report the filters a data source stores as many filters on a worksheet', () => {
    expect(lintOf(xml).find((l) => l.rule === 'many-filters')).toBeUndefined();
    const more = xml.replace(
      "<filter class='categorical' column='[kind]'>",
      ['site', 'count', 'kind'].map((n) => `<filter class='quantitative' column='[${n}]' included-values='in-range'><min>2</min></filter>`).join('') + "<filter class='categorical' column='[kind]'>",
    );
    expect(extractFiltersFromXml(more, FILE).filters.filter((f) => f.storedOn?.datasource === 'federated.north')).toHaveLength(6);
    expect(lintOf(more).find((l) => l.rule === 'many-filters')).toBeUndefined();
    // Six filters on the sheet itself are reported, and the evidence names the sheet only.
    const many = lintOf(withSheetFilters(['a1', 'a2', 'a3', 'a4', 'a5'])).find((l) => l.rule === 'many-filters');
    expect(many?.evidence).toBe('Visits By Site (6)');
  });

  it('counts a field that two sheets filter on two data sources of one caption once, a known limit', () => {
    // Visits By Site filters Site and three more columns of the first data source called Visits. Old Visits filters Site
    // of the second one, with another selection: five filters on the sheets, and four filtered fields for the audit.
    const four = withSheetFilters(['a1', 'a2', 'a3'], bothFilterSite('quay'));
    const onSheets = extractFiltersFromXml(four, FILE).filters.filter((f) => !f.storedOn);
    expect(onSheets).toHaveLength(5);
    expect(new Set(onSheets.map(filterFieldKey)).size).toBe(4);
    expect(lintOf(four).find((l) => l.rule === 'no-context-filter')).toBeUndefined();
    // Under a caption of its own the second data source is a fifth filtered field, and the audit reports it.
    const apart = swap(
      swap(four, "<datasource caption='Visits' inline='true' name='federated.other'>", "<datasource caption='Archive' inline='true' name='federated.other'>"),
      "<datasource caption='Visits' name='federated.other' />",
      "<datasource caption='Archive' name='federated.other' />",
    );
    expect(lintOf(apart).find((l) => l.rule === 'no-context-filter')?.detail).toContain('5 filters and none are context filters');
  });
});

describe('the worksheet spec', () => {
  const specs = extractWorksheetSpecsFromXml(xml, FILE);
  const notes = (sheet: string): string[] => specs.find((s) => s.name === sheet)!.notes;

  it('says in a note that the data source of the sheet stores filters of its own', () => {
    expect(notes('Visits By Site')).toEqual([`The data source Visits stores 3 data source filters of its own. ${THEY} Filtered there: Busy, Count, Kind.`]);
    expect(notes('Stock By Shelf')).toEqual([`The data source Stock stores 1 extract filter of its own. ${IT} Filtered there: Shelf.`]);
  });

  it('keeps such a filter out of the filters of the sheet', () => {
    expect(specs.map((s) => [s.name, s.filters.map((f) => f.field)])).toEqual([
      ['Visits By Site', ['Site']],
      ['Stock By Shelf', []],
    ]);
  });

  it('lists the data sources of a sheet by internal name as well as by caption', () => {
    expect(specs.map((s) => [s.datasources, s.datasourceInternalNames])).toEqual([
      [['Visits'], [{ name: 'federated.north', caption: 'Visits' }]],
      [['Stock'], [{ name: 'federated.south', caption: 'Stock' }]],
    ]);
  });

  const visitsLine = "<datasource caption='Visits' name='federated.north' />";
  const visitsSpec = (replacement: string) => {
    const text = xml.replace(visitsLine, replacement);
    expect(text).not.toBe(xml);
    return extractWorksheetSpecsFromXml(text, FILE).find((s) => s.name === 'Visits By Site')!;
  };

  it('lists a data source once that the sheet lists twice, and writes one note for it', () => {
    const spec = visitsSpec(visitsLine + visitsLine);
    expect([spec.datasources, spec.datasourceInternalNames]).toEqual([['Visits'], [{ name: 'federated.north', caption: 'Visits' }]]);
    expect(spec.notes).toEqual([`The data source Visits stores 3 data source filters of its own. ${THEY} Filtered there: Busy, Count, Kind.`]);
  });

  it('keeps two data sources of one caption apart by name, and gives each its own note', () => {
    const spec = visitsSpec(`${visitsLine}<datasource caption='Visits' name='federated.other' />`);
    expect(spec.datasources).toEqual(['Visits']);
    expect(spec.datasourceInternalNames).toEqual([
      { name: 'federated.north', caption: 'Visits' },
      { name: 'federated.other', caption: 'Visits' },
    ]);
    expect(spec.notes).toEqual([
      `The data source Visits stores 3 data source filters of its own. ${THEY} Filtered there: Busy, Count, Kind.`,
      `The data source Visits stores 1 data source filter of its own. ${IT} Filtered there: Location.`,
    ]);
  });

  it('names a data source as the sheet names it, in the list and in the note', () => {
    const spec = visitsSpec("<datasource caption='Footfall' name='federated.north' />");
    expect([spec.datasources, spec.datasourceInternalNames]).toEqual([['Footfall'], [{ name: 'federated.north', caption: 'Footfall' }]]);
    expect(spec.notes).toEqual([`The data source Footfall stores 3 data source filters of its own. ${THEY} Filtered there: Busy, Count, Kind.`]);
  });

  it('leaves a data source that the sheet lists without a name out of the names', () => {
    const spec = visitsSpec("<datasource caption='Visits' />");
    expect([spec.datasources, spec.datasourceInternalNames]).toEqual([['Visits'], []]);
  });

  it('counts two extract filters of one data source', () => {
    const second = "<filter class='quantitative' column='[units]' included-values='in-range'><min>3</min></filter>";
    const text = xml.replace("<connection class='hyper' />", `<connection class='hyper' />${second}`);
    expect(text).not.toBe(xml);
    expect(extractWorksheetSpecsFromXml(text, FILE).find((s) => s.name === 'Stock By Shelf')!.notes).toEqual([`The data source Stock stores 2 extract filters of its own. ${THEY} Filtered there: Shelf, Units.`]);
    expect(briefOf(text)).toContain('- [ ] `data-stock` (datasource): Stock, with its 2 extract filters\n');
  });

  it('has no such note when the data source stores no filter', () => {
    const bare = xml.replace(/<filter class='(?:categorical|quantitative)' column='\[(?:kind|count|Calculation_9|none:shelf:nk|site)\]'[\s\S]*?<\/filter>/g, '');
    expect(extractFiltersFromXml(bare, FILE).filters.map((f) => f.field)).toEqual(['Site']);
    for (const s of extractWorksheetSpecsFromXml(bare, FILE)) expect(s.notes.join(' ')).not.toContain('of its own');
  });

  it('counts data source filters and extract filters of one data source apart, and cuts a long list of fields', () => {
    const many = Array.from({ length: 11 }, (_v, i) => `<column caption='F${i}' datatype='string' name='[f${i}]' role='dimension' type='nominal' /><filter class='categorical' column='[f${i}]'><groupfilter function='member' level='[f${i}]' member='&quot;x&quot;' /></filter>`).join('');
    const text = xml.replace("<extract count='-1' enabled='true' units='records'>", `${many}<extract count='-1' enabled='true' units='records'>`);
    const note = extractWorksheetSpecsFromXml(text, FILE).find((s) => s.name === 'Stock By Shelf')!.notes[0];
    expect(note).toBe(`The data source Stock stores 11 data source filters and 1 extract filter of its own. ${THEY} Filtered there: F0, F1, F10, F2, F3, F4, F5, F6 and 4 more.`);
  });

  it('names a field once when the data source and its extract both filter it', () => {
    const both = "<filter class='categorical' column='[shelf]'><groupfilter function='member' level='[shelf]' member='&quot;low&quot;' /></filter>";
    const text = xml.replace("<extract count='-1' enabled='true' units='records'>", `${both}<extract count='-1' enabled='true' units='records'>`);
    expect(extractFiltersFromXml(text, FILE).filters.filter((f) => f.storedOn?.datasource === 'federated.south').map((f) => [f.field, f.storedOn?.extract])).toEqual([
      ['Shelf', false],
      ['Shelf', true],
    ]);
    const note = extractWorksheetSpecsFromXml(text, FILE).find((s) => s.name === 'Stock By Shelf')!.notes[0];
    expect(note).toBe(`The data source Stock stores 1 data source filter and 1 extract filter of its own. ${THEY} Filtered there: Shelf.`);
  });

  // A sheet that blends several data sources, each of which stores a filter.
  const blend = (sources: number): string => {
    const ds = Array.from(
      { length: sources },
      (_v, i) =>
        `<datasource caption='D${i}' inline='true' name='federated.d${i}'><connection class='federated' /><column caption='C' datatype='string' name='[c]' role='dimension' type='nominal' />` +
        `<filter class='categorical' column='[c]' filter-group='2'><groupfilter function='member' level='[c]' member='&quot;x&quot;' /></filter></datasource>`,
    ).join('');
    const used = Array.from({ length: sources }, (_v, i) => `<datasource caption='D${i}' name='federated.d${i}' />`).join('');
    return (
      `<?xml version='1.0' encoding='utf-8' ?><workbook><datasources>${ds}</datasources><worksheets><worksheet name='Blend'><table><view><datasources>${used}</datasources>` +
      `<datasource-dependencies datasource='federated.d0'><column caption='C' datatype='string' name='[c]' role='dimension' type='nominal' />` +
      `<column-instance column='[c]' derivation='None' name='[none:c:nk]' pivot='key' type='nominal' /></datasource-dependencies><aggregation value='true' /></view>` +
      `<panes><pane><mark class='Bar' /></pane></panes><rows>[federated.d0].[none:c:nk]</rows><cols /></table></worksheet></worksheets></workbook>`
    );
  };
  const blendNotes = (sources: number): string[] => extractWorksheetSpecsFromXml(blend(sources), 'blend.twb').find((s) => s.name === 'Blend')!.notes;
  const noteOf = (i: number): string => `The data source D${i} stores 1 data source filter of its own. ${IT} Filtered there: C.`;

  it('gives each data source of a sheet its own note, up to four', () => {
    expect(blendNotes(2)).toEqual([noteOf(0), noteOf(1)]);
    expect(blendNotes(4)).toEqual([noteOf(0), noteOf(1), noteOf(2), noteOf(3)]);
  });

  it('gives a data source that the sheet lists twice one of the four places, not two', () => {
    const first = "<datasource caption='D0' name='federated.d0' />";
    const twice = blend(4).replace(`<view><datasources>${first}`, `<view><datasources>${first}${first}`);
    expect(twice).not.toBe(blend(4));
    const notes = extractWorksheetSpecsFromXml(twice, 'blend.twb').find((s) => s.name === 'Blend')!.notes;
    expect(notes).toEqual([noteOf(0), noteOf(1), noteOf(2), noteOf(3)]);
  });

  it('finds the stored filters of a data source whose name holds an invisible character', () => {
    const odd = blend(2).split('federated.d1').join('federated.d\u200B1');
    expect(odd).not.toBe(blend(2));
    const spec = extractWorksheetSpecsFromXml(odd, 'blend.twb').find((s) => s.name === 'Blend')!;
    expect(spec.notes).toEqual([noteOf(0), noteOf(1)]);
    expect(spec.datasourceInternalNames).toEqual([
      { name: 'federated.d0', caption: 'D0' },
      { name: 'federated.d1', caption: 'D1' },
    ]);
  });

  it('lists at most fifty data sources of a sheet, by caption and by name', () => {
    const spec = extractWorksheetSpecsFromXml(blend(53), 'blend.twb').find((s) => s.name === 'Blend')!;
    expect([spec.datasources.length, spec.datasourceInternalNames.length]).toEqual([50, 50]);
    expect(spec.datasourceInternalNames[49]).toEqual({ name: 'federated.d49', caption: 'D49' });
  });

  it('says how many more data sources of the sheet store filters when there are more than four', () => {
    expect(blendNotes(5)).toEqual([noteOf(0), noteOf(1), noteOf(2), noteOf(3), `1 more data source of this sheet stores filters of its own. ${WHERE}`]);
    expect(blendNotes(7)).toEqual([noteOf(0), noteOf(1), noteOf(2), noteOf(3), `3 more data sources of this sheet store filters of their own. ${WHERE}`]);
  });

  it('reads the notes of a workbook with thousands of stored filters and hundreds of sheets in seconds', () => {
    // Measured on this size, 6,000 filters stored on one data source and 800 worksheets that read it (1.8 MB):
    // 0.2 to 0.5 s. A version that walked the stored filters of the data source for every sheet, comparing each
    // field name with the names before it, took 57 s. The bound is far above the first and a seventh of the second.
    // It does not tell a plain walk per sheet apart (about 1.3 s): test/storedFilterCost.test.ts counts that.
    const filters = 6000;
    const sheets = 800;
    const cols = Array.from(
      { length: filters },
      (_v, i) =>
        `<column caption='Field ${i}' datatype='string' name='[f${i}]' role='dimension' type='nominal' />` +
        `<filter class='categorical' column='[f${i}]' filter-group='2'><groupfilter function='member' level='[f${i}]' member='&quot;x&quot;' /></filter>`,
    ).join('');
    const ws = Array.from(
      { length: sheets },
      (_v, i) =>
        `<worksheet name='S${i}'><table><view><datasources><datasource caption='Big' name='federated.big' /></datasources><datasource-dependencies datasource='federated.big'>` +
        `<column caption='Field 0' datatype='string' name='[f0]' role='dimension' type='nominal' /><column-instance column='[f0]' derivation='None' name='[none:f0:nk]' pivot='key' type='nominal' />` +
        `</datasource-dependencies><aggregation value='true' /></view><panes><pane><mark class='Bar' /></pane></panes><rows>[federated.big].[none:f0:nk]</rows><cols /></table></worksheet>`,
    ).join('');
    const text = `<?xml version='1.0' encoding='utf-8' ?><workbook><datasources><datasource caption='Big' inline='true' name='federated.big'><connection class='federated' />${cols}</datasource></datasources><worksheets>${ws}</worksheets></workbook>`;
    const started = performance.now();
    const read = extractWorksheetSpecsFromXml(text, 'big.twb');
    const took = performance.now() - started;
    expect(read).toHaveLength(sheets);
    for (const s of [read[0], read[sheets - 1]]) {
      expect(s.notes).toHaveLength(1);
      expect(s.notes[0].startsWith(`The data source Big stores ${filters} data source filters of its own. ${THEY} Filtered there: Field 0, Field 1, Field 10, `)).toBe(true);
      expect(s.notes[0].endsWith(` and ${filters - 8} more.`)).toBe(true);
    }
    expect(took).toBeLessThan(8000);
  }, 60000);
});

describe('the brief', () => {
  const brief = briefOf(xml);

  it('lists the filters a data source stores under that data source, and says to apply them', () => {
    const visits = dataBlock(brief, 'data-visits');
    expect(visits.filter((l) => l.startsWith('- Data source filter on') || l.startsWith('- Extract filter on') || l.startsWith('- The file stores'))).toEqual([
      '- Data source filter on `Busy`: categorical; keeps 1 member: true',
      '- Data source filter on `Count`: quantitative range: min 1, max 500, included values in-range',
      '- Data source filter on `Kind`: categorical; keeps 2 members: walk-in, booked',
      ON_SOURCE,
    ]);
    const stock = dataBlock(brief, 'data-stock');
    expect(stock.filter((l) => l.startsWith('- Data source filter on') || l.startsWith('- Extract filter on') || l.startsWith('- The file stores'))).toEqual([
      '- Extract filter on `Shelf`: categorical; keeps 1 member: top',
      IN_EXTRACT,
    ]);
  });

  it('does not list the filter of another data source that carries the same caption', () => {
    expect(brief).not.toContain('Location');
    expect(brief).not.toContain('harbour');
  });

  it('names no internal name where each caption is one data source', () => {
    expect(brief).not.toContain('Internal name');
    expect(brief).not.toContain('- Data source: ');
  });

  it('describes the data source a sheet reads, and not another one of the same caption that the file declares before it', () => {
    const text = briefOf(readsOther);
    const visits = dataBlock(text, 'data-visits');
    expect(visits).toContain('- Tables: `old_visits.csv` = `[old_visits#csv]`');
    expect(storedLines(visits)).toEqual(['- Data source filter on `Location`: categorical; keeps 1 member: harbour', ON_SOURCE]);
    // The three filters of the data source that no sheet reads are nowhere in the brief, and the note of the chart agrees with the Data section.
    expect(text).not.toContain('walk-in');
    expect(text).not.toContain('calc-busy');
    expect(text).toContain(`- Note: The data source Visits stores 1 data source filter of its own. It limits the data of this sheet as well and is not among the filters of the sheet. The Data section of this brief lists them. Filtered there: Location.`);
    expect(text).toContain('- [ ] `data-visits` (datasource): Visits, with its 1 data source filter\n');
    // One data source called Visits is on the dashboard, so nothing has to tell two apart.
    expect(text).not.toContain('Internal name');
    expect(text).not.toContain('- Data source: ');
  });

  it('gives two data sources of one caption an entry each when the dashboard reads both', () => {
    const text = briefOf(readsBoth);
    const north = dataBlock(text, 'data-visits');
    const other = dataBlock(text, 'data-visits-2');
    expect(north).toContain(`- Internal name: \`federated.north\`. ${TWIN} ${EITHER}`);
    expect(other).toContain(`- Internal name: \`federated.other\`. ${TWIN} ${EITHER}`);
    expect(north).toContain('- Tables: `visits.csv` = `[visits#csv]`');
    expect(other).toContain('- Tables: `old_visits.csv` = `[old_visits#csv]`');
    expect(storedLines(north)).toEqual([
      '- Data source filter on `Busy`: categorical; keeps 1 member: true',
      '- Data source filter on `Count`: quantitative range: min 1, max 500, included values in-range',
      '- Data source filter on `Kind`: categorical; keeps 2 members: walk-in, booked',
      ON_SOURCE,
    ]);
    expect(storedLines(other)).toEqual(['- Data source filter on `Location`: categorical; keeps 1 member: harbour', ON_SOURCE]);
    // Each column stands under the data source that its sheet names.
    const columns = (block: string[]): string[] => block.filter((l) => l.startsWith('| `')).map((l) => l.split(' | ')[0]);
    expect(columns(north)).toEqual(['| `Site`', '| `Count`', '| `Kind`']);
    expect(columns(other)).toEqual(['| `Location`']);
    // Each chart on a data source called Visits says which of the two it reads. The chart on Stock says nothing.
    expect(text.split('\n').filter((l) => l.startsWith('- Data source: '))).toEqual([
      `- Data source: \`data-visits\` (internal name \`federated.north\`). ${TWIN}`,
      `- Data source: \`data-visits-2\` (internal name \`federated.other\`). ${TWIN}`,
    ]);
    expect(dataBlock(text, 'data-stock').join('\n')).not.toContain('Internal name');
    expect(text).toContain('- [ ] `data-visits` (datasource): Visits, with its 3 data source filters\n');
    expect(text).toContain('- [ ] `data-visits-2` (datasource): Visits, with its 1 data source filter\n');
  });

  it('keeps the columns of two data sources of one caption apart on a sheet that reads both', () => {
    // Visits By Site lists both data sources called Visits: Site of the first on rows, Location of the second on columns.
    const blended = xml
      .replace("<datasource caption='Visits' name='federated.north' />", "<datasource caption='Visits' name='federated.north' /><datasource caption='Visits' name='federated.other' />")
      .replace(
        "<filter class='categorical' column='[federated.north].[none:site:nk]'>",
        "<datasource-dependencies datasource='federated.other'><column caption='Location' datatype='string' name='[site]' role='dimension' type='nominal' />" +
          "<column-instance column='[site]' derivation='None' name='[none:site:nk]' pivot='key' type='nominal' /></datasource-dependencies>" +
          "<filter class='categorical' column='[federated.north].[none:site:nk]'>",
      )
      .replace('<cols>[federated.north].[sum:count:qk]</cols>', '<cols>[federated.other].[none:site:nk]</cols>');
    const text = briefOf(blended);
    const columns = (id: string): string[] => dataBlock(text, id).filter((l) => l.startsWith('| `')).map((l) => l.split(' | ')[0]);
    // Count and Kind are there for the filters the first data source stores.
    expect(columns('data-visits')).toEqual(['| `Site`', '| `Count`', '| `Kind`']);
    expect(columns('data-visits-2')).toEqual(['| `Location`']);
    expect(text.split('\n').filter((l) => l.startsWith('- Data source: '))).toEqual([
      `- Data source: \`data-visits\` (internal name \`federated.north\`), \`data-visits-2\` (internal name \`federated.other\`). ${TWIN}`,
    ]);
  });

  it('gives a data source that a sheet lists by name alone the caption it has in the workbook', () => {
    const bare = readsOther.replace("<datasource caption='Visits' name='federated.other' />", "<datasource name='federated.other' />");
    expect(bare).not.toBe(readsOther);
    const spec = extractWorksheetSpecsFromXml(bare, FILE).find((s) => s.name === 'Visits By Site')!;
    expect(spec.datasources).toEqual(['Visits']);
    expect(spec.datasourceInternalNames).toEqual([{ name: 'federated.other', caption: 'Visits' }]);
    // So the brief finds that data source, and not the first one called Visits.
    const visits = dataBlock(briefOf(bare), 'data-visits');
    expect(visits).toContain('- Tables: `old_visits.csv` = `[old_visits#csv]`');
    expect(storedLines(visits)).toEqual(['- Data source filter on `Location`: categorical; keeps 1 member: harbour', ON_SOURCE]);
  });

  it('lists the data sources of a sheet caption by caption, in the order the sheet gives the captions', () => {
    // Visits By Site lists the first Visits, then Stock, then the second Visits.
    const three = xml.replace(
      "<datasource caption='Visits' name='federated.north' />",
      "<datasource caption='Visits' name='federated.north' /><datasource caption='Stock' name='federated.south' /><datasource caption='Visits' name='federated.other' />",
    );
    expect(three).not.toBe(xml);
    expect(briefOf(three).split('\n').filter((l) => l.startsWith('### `data-'))).toEqual(['### `data-visits`: Visits', '### `data-visits-2`: Visits', '### `data-stock`: Stock']);
  });

  it('puts a field that names a data source no sheet lists under the data source of its own sheet', () => {
    // Old Visits reads the second data source called Visits. Its columns shelf names a third one of that caption, which no sheet lists.
    const third = readsBoth
      .replace(SOURCES_END, `    <datasource caption='Visits' inline='true' name='federated.third'><column caption='Zone' datatype='string' name='[zone]' role='dimension' type='nominal' /></datasource>\n${SOURCES_END}`)
      .replace(
        "<aggregation value='true' /></view><panes><pane><mark class='Bar' /></pane></panes><rows>[federated.other].[none:site:nk]</rows><cols />",
        "<datasource-dependencies datasource='federated.third'><column caption='Zone' datatype='string' name='[zone]' role='dimension' type='nominal' />" +
          "<column-instance column='[zone]' derivation='None' name='[none:zone:nk]' pivot='key' type='nominal' /></datasource-dependencies>" +
          "<aggregation value='true' /></view><panes><pane><mark class='Bar' /></pane></panes><rows>[federated.other].[none:site:nk]</rows><cols>[federated.third].[none:zone:nk]</cols>",
      );
    expect(third).not.toBe(readsBoth);
    expect(third).toContain('federated.third].[none:zone:nk]');
    const text = briefOf(third);
    const rows = (id: string): string[] => dataBlock(text, id).filter((l) => l.startsWith('| ') && l.includes('Zone'));
    expect(rows('data-visits')).toEqual([]);
    // The data source of the sheet does not list the column, so the row keeps what the shelf says.
    expect(rows('data-visits-2')).toEqual(['| `Zone` | `Zone` (local) | - | string | dimension |']);
  });

  it('puts a field that only a stored sort order uses under the data source its reference names', () => {
    // Visits By Site lists both data sources called Visits. Its manual order of Measure Names holds Footfall of the second.
    const sorted = xml
      .replace(
        "<column caption='Location' datatype='string' name='[site]' role='dimension' type='nominal' />",
        "<column caption='Location' datatype='string' name='[site]' role='dimension' type='nominal' /><column caption='Footfall' datatype='integer' name='[footfall]' role='measure' type='quantitative' />",
      )
      .replace("<datasource caption='Visits' name='federated.north' />", "<datasource caption='Visits' name='federated.north' /><datasource caption='Visits' name='federated.other' />")
      .replace(
        "<filter class='categorical' column='[federated.north].[none:site:nk]'>",
        "<datasource-dependencies datasource='federated.other'><column caption='Footfall' datatype='integer' name='[footfall]' role='measure' type='quantitative' />" +
          "<column-instance column='[footfall]' derivation='Sum' name='[sum:footfall:qk]' pivot='key' type='quantitative' /></datasource-dependencies>" +
          "<manual-sort column='[federated.north].[:Measure Names]' direction='ASC'><dictionary><bucket>&quot;[federated.other].[sum:footfall:qk]&quot;</bucket></dictionary></manual-sort>" +
          "<filter class='categorical' column='[federated.north].[none:site:nk]'>",
      );
    const text = briefOf(sorted);
    const rows = (id: string): string[] => dataBlock(text, id).filter((l) => l.startsWith('| ') && l.includes('Footfall'));
    expect(rows('data-visits')).toEqual([]);
    expect(rows('data-visits-2')).toEqual(['| `Footfall` | `footfall` (local) | - | integer | measure |']);
  });

  it('takes the first of two data sources whose names differ by an invisible character alone', () => {
    const ghost = xml.replace(
      SOURCES_END,
      "    <datasource caption='Visits' inline='true' name='federated.no\u200Brth'><connection class='federated'><named-connections><named-connection caption='ghost files' name='textscan.g1'>" +
        "<connection class='textscan' /></named-connection></named-connections><relation connection='textscan.g1' name='ghost.csv' table='[ghost#csv]' type='table' /></connection></datasource>\n" +
        SOURCES_END,
    );
    expect(ghost).not.toBe(xml);
    expect(extractDataModelFromXml(ghost).datasources.map((d) => d.name)).toEqual(['federated.north', 'federated.south', 'federated.other', 'federated.no\u200Brth']);
    const visits = dataBlock(briefOf(ghost), 'data-visits');
    expect(visits).toContain('- Tables: `visits.csv` = `[visits#csv]`');
    expect(visits.join('\n')).not.toContain('ghost');
  });

  it('lists the stored filters of the first data source of a caption alone when no sheet names a data source of that caption', () => {
    const bare = xml.replace("<datasource caption='Visits' name='federated.north' />", "<datasource caption='Visits' />");
    expect(bare).not.toBe(xml);
    const text = briefOf(bare);
    expect(storedLines(dataBlock(text, 'data-visits'))).toEqual([
      '- Data source filter on `Busy`: categorical; keeps 1 member: true',
      '- Data source filter on `Count`: quantitative range: min 1, max 500, included values in-range',
      '- Data source filter on `Kind`: categorical; keeps 2 members: walk-in, booked',
      ON_SOURCE,
    ]);
    // The filter of the other data source of that caption is not merged in.
    expect(text).not.toContain('harbour');
  });

  it('lists a column that a calculation reads under each data source of its caption that has the column', () => {
    // Two data sources called Sales. One Sheet reads the first through the calculation Ratio One, Two Sheet the second through Ratio Two.
    // Both calculations read [amount], and a calculation is known by the caption of its data source alone.
    const sales = fs.readFileSync(path.join(__dirname, 'fixtures', 'same-caption-and-story-points.twb'), 'utf8');
    const text = briefOf(sales);
    const columns = (id: string): string[] => dataBlock(text, id).filter((l) => l.startsWith('| `')).map((l) => l.split(' | ')[0]);
    expect(columns('data-sales')).toEqual(['| `Order Id`', '| `Amount`']);
    expect(columns('data-sales-2')).toEqual(['| `Order Id`', '| `Amount`']);
    expect(dataBlock(text, 'data-sales')).toContain(`- Internal name: \`federated.one\`. ${TWIN} ${EITHER}`);
    expect(dataBlock(text, 'data-sales-2')).toContain(`- Internal name: \`federated.two\`. ${TWIN} ${EITHER}`);
  });

  it('prints a custom SQL query under each data source of its caption', () => {
    // The second data source called Visits reads a query. A query is known by the caption of its data source alone.
    const queried = withQuery(readsBoth, 'textscan.o1', 'SELECT site FROM old_visits');
    expect(extractSqlFromXml(queried, FILE).custom_sql.map((q) => [q.datasource, q.sql])).toEqual([['Visits', 'SELECT site FROM old_visits']]);
    const text = briefOf(queried, true, null, true);
    expect(dataBlock(text, 'data-visits').join('\n')).toContain('SELECT site FROM old_visits');
    expect(dataBlock(text, 'data-visits-2').join('\n')).toContain('SELECT site FROM old_visits');
    expect(dataBlock(text, 'data-stock').join('\n')).not.toContain('SELECT');
    // The same when the data model does not have the second data source: the caption its sheet shows is all there is.
    const bare = dataBlock(briefOf(queried, true, 'federated.other', true), 'data-visits-2');
    expect(bare).toContain('- No model details were read for this data source.');
    expect(bare.join('\n')).toContain('SELECT site FROM old_visits');
  });

  it('prints a custom SQL query under a data source that its sheet shows under another caption', () => {
    // The file calls the data source Visits, and so does the query. The sheet shows it as Footfall.
    const renamed = shownAsFootfall(withQuery(xml, 'textscan.n1', 'SELECT site, kind, count FROM visits'), 'federated.north');
    expect(extractSqlFromXml(renamed, FILE).custom_sql.map((q) => [q.datasource, q.sql])).toEqual([['Visits', 'SELECT site, kind, count FROM visits']]);
    const text = briefOf(renamed, true, null, true);
    expect(dataBlock(text, 'data-footfall').join('\n')).toContain('SELECT site, kind, count FROM visits');
    expect(dataBlock(text, 'data-stock').join('\n')).not.toContain('SELECT');
  });

  it('prints a custom SQL query under a data source that only the file gives its caption as well, a known limit', () => {
    // The file calls both data sources Visits, and the query is the one of the first. The sheet Old Visits shows the second one as Footfall.
    const shown = shownAsFootfall(withQuery(readsBoth, 'textscan.n1', 'SELECT site, kind, count FROM visits'), 'federated.other');
    const text = briefOf(shown, true, null, true);
    expect(dataBlock(text, 'data-visits').join('\n')).toContain('SELECT site, kind, count FROM visits');
    // A query carries the caption of its data source and no internal name, so the second one prints it too, without a note.
    expect(dataBlock(text, 'data-footfall').join('\n')).toContain('SELECT site, kind, count FROM visits');
    expect(text).not.toContain(TWIN);
  });

  describe('a column that only a calculation reads', () => {
    // A calculation is known by the caption of its data source alone. Busy is a calculation of the first data source
    // called Visits and reads its column Extra.
    const VISITS = ['| `Site`', '| `Count`', '| `Kind`', '| `Extra`'];

    it('is listed under the data source of the calculation, and not under another one that has a column of that name', () => {
      const text = briefOf(stockHasExtra(busyReadsExtra(xml)));
      expect(columnsOf(text, 'data-visits')).toEqual(VISITS);
      expect(columnsOf(text, 'data-stock')).toEqual(['| `Shelf`', '| `Units`']);
    });

    it('is listed under each of two data sources shown under the caption that has it, and each of them says so', () => {
      const text = briefOf(otherHasExtra(busyReadsExtra(readsBoth)));
      expect(columnsOf(text, 'data-visits')).toEqual(VISITS);
      expect(columnsOf(text, 'data-visits-2')).toEqual(['| `Location`', '| `Extra`']);
      expect(dataBlock(text, 'data-visits')).toContain(`- Internal name: \`federated.north\`. ${TWIN} ${EITHER}`);
      expect(dataBlock(text, 'data-visits-2')).toContain(`- Internal name: \`federated.other\`. ${TWIN} ${EITHER}`);
      // The second one is not given a column it does not have.
      expect(columnsOf(briefOf(busyReadsExtra(readsBoth)), 'data-visits-2')).toEqual(['| `Location`']);
    });

    it('is listed under the data source shown under the caption alone when the file gives another one that caption and its sheet shows it under another, whatever the order of the sheets', () => {
      // The file calls both data sources Visits. The sheet Old Visits shows the second one as Footfall, and it has a column Extra too.
      // The caption of the calculation, Visits, fits both in the file. The data source shown as Visits takes the column. The other
      // one carries no note about a shared caption, so nothing is listed under it that it may not read.
      const shown = shownAsFootfall(otherHasExtra(busyReadsExtra(readsBoth)), 'federated.other');
      const inOrder = briefOf(shown);
      const turned = briefOf(oldVisitsFirst(shown));
      expect(dataIds(inOrder)).toEqual(['data-visits', 'data-stock', 'data-footfall']);
      expect(dataIds(turned)).toEqual(['data-footfall', 'data-stock', 'data-visits']);
      for (const text of [inOrder, turned]) {
        expect(columnsOf(text, 'data-visits')).toEqual(VISITS);
        expect(columnsOf(text, 'data-footfall')).toEqual(['| `Location`']);
        expect(text).not.toContain(TWIN);
      }
    });

    it('is listed under the data source the file gives the caption of the calculation when its sheet shows it under another', () => {
      // The sheet shows the data source of the calculation as Footfall. Stock has a column Extra as well.
      const text = briefOf(shownAsFootfall(stockHasExtra(busyReadsExtra(xml)), 'federated.north'));
      expect(columnsOf(text, 'data-footfall')).toEqual(VISITS);
      expect(columnsOf(text, 'data-stock')).toEqual(['| `Shelf`', '| `Units`']);
    });

    it('is listed under the data source that has it when the one shown under the caption has no such column, whatever the order of the sheets', () => {
      // The file calls both data sources Visits. The first one holds the calculation and the column, and its sheet shows it as
      // Footfall. The second one is shown as Visits and has no column Extra.
      const shown = shownAsFootfall(busyReadsExtra(readsBoth), 'federated.north');
      const inOrder = briefOf(shown);
      const turned = briefOf(oldVisitsFirst(shown));
      expect(dataIds(inOrder)).toEqual(['data-footfall', 'data-stock', 'data-visits']);
      expect(dataIds(turned)).toEqual(['data-visits', 'data-stock', 'data-footfall']);
      for (const text of [inOrder, turned]) {
        expect(columnsOf(text, 'data-footfall')).toEqual(VISITS);
        expect(columnsOf(text, 'data-visits')).toEqual(['| `Location`']);
        expect(text).not.toContain(TWIN);
      }
    });

    it('is listed under each of two data sources the file gives the caption that has it, when the dashboard shows both under one other caption', () => {
      // The file calls both data sources Visits, and the sheets show both as Footfall. Each of them says that another one
      // carries its caption, and that a column a calculation reads is listed under each that has it.
      const both = shownAs(shownAsFootfall(busyReadsExtra(readsBoth), 'federated.north'), 'federated.other', 'Footfall');
      for (const turned of [false, true]) {
        const first = turned ? 'data-footfall-2' : 'data-footfall';
        const second = turned ? 'data-footfall' : 'data-footfall-2';
        // Only the first one has the column.
        const one = briefOf(turned ? oldVisitsFirst(both) : both);
        expect(dataBlock(one, first)).toContain(`- Internal name: \`federated.north\`. ${TWIN} ${EITHER}`);
        expect(dataBlock(one, second)).toContain(`- Internal name: \`federated.other\`. ${TWIN} ${EITHER}`);
        expect(columnsOf(one, first)).toEqual(VISITS);
        expect(columnsOf(one, second)).toEqual(['| `Location`']);
        // Both have it.
        const two = briefOf(turned ? oldVisitsFirst(otherHasExtra(both)) : otherHasExtra(both));
        expect(columnsOf(two, first)).toEqual(VISITS);
        expect(columnsOf(two, second)).toEqual(['| `Location`', '| `Extra`']);
      }
    });

    it('is listed under the first data source in the reading order of the sheets that has it, among those the file gives the caption, when none is shown under the caption', () => {
      // The file calls both data sources Visits. Their sheets show the first as Footfall and the second as Depot: under two
      // captions, so neither says that it shares one.
      const neither = shownAs(shownAsFootfall(busyReadsExtra(readsBoth), 'federated.north'), 'federated.other', 'Depot');
      // Only the first one has the column: it takes it in either order of the sheets.
      for (const text of [briefOf(neither), briefOf(oldVisitsFirst(neither))]) {
        expect(columnsOf(text, 'data-footfall')).toEqual(VISITS);
        expect(columnsOf(text, 'data-depot')).toEqual(['| `Location`']);
      }
      // Both have it, and neither prints a note about a shared caption: one of them takes it, the first in the reading order of the sheets.
      // That is the order of the Data section. In the file the data source shown as Footfall comes first in both cases.
      const both = otherHasExtra(neither);
      expect(briefOf(both)).not.toContain(TWIN);
      expect(columnsOf(briefOf(both), 'data-footfall')).toEqual(VISITS);
      expect(columnsOf(briefOf(both), 'data-depot')).toEqual(['| `Location`']);
      expect(columnsOf(briefOf(oldVisitsFirst(both)), 'data-depot')).toEqual(['| `Location`', '| `Extra`']);
      expect(columnsOf(briefOf(oldVisitsFirst(both)), 'data-footfall')).toEqual(['| `Site`', '| `Count`', '| `Kind`']);
    });

    it('takes the order of the data sources from where the sheets stand on the dashboard and from the list each sheet keeps, not from the order of the zones, the worksheets or the data sources in the file', () => {
      // The file calls both data sources Visits, their sheets show them as Footfall and Depot, and both have the column: the
      // first of the two in the Data section takes it.
      const both = otherHasExtra(shownAs(shownAsFootfall(busyReadsExtra(readsBoth), 'federated.north'), 'federated.other', 'Depot'));
      const footfallFirst = (text: string): void => {
        const brief = briefOf(text);
        expect(dataIds(brief)).toEqual(['data-footfall', 'data-stock', 'data-depot']);
        expect(columnsOf(brief, 'data-footfall')).toEqual(VISITS);
        expect(columnsOf(brief, 'data-depot')).toEqual(['| `Location`']);
      };
      const depotFirst = (text: string): void => {
        const brief = briefOf(text);
        expect(dataIds(brief)).toEqual(['data-depot', 'data-stock', 'data-footfall']);
        expect(columnsOf(brief, 'data-depot')).toEqual(['| `Location`', '| `Extra`']);
        expect(columnsOf(brief, 'data-footfall')).toEqual(['| `Site`', '| `Count`', '| `Kind`']);
      };
      footfallFirst(both);
      const visitsZone = "<zone h='100000' id='2' name='Visits By Site' w='50000' x='0' y='0' />";
      const oldZone = "<zone h='50000' id='4' name='Old Visits' w='50000' x='50000' y='50000' />";
      // Old Visits moves to the top left and Visits By Site to the bottom right. The file lists the zones in the order it did.
      const moved = swap(swap(both, visitsZone, "<zone h='50000' id='2' name='Visits By Site' w='50000' x='50000' y='50000' />"), oldZone, "<zone h='100000' id='4' name='Old Visits' w='50000' x='0' y='0' />");
      expect(moved.indexOf("name='Visits By Site' w=")).toBeLessThan(moved.indexOf("name='Old Visits' w="));
      depotFirst(moved);
      // The file lists the zone of Old Visits before the zone of Visits By Site, and both stand where they did.
      const zonesTurned = swap(swap(swap(both, visitsZone, '<held />'), oldZone, visitsZone), '<held />', oldZone);
      expect(zonesTurned.indexOf(oldZone)).toBeLessThan(zonesTurned.indexOf(visitsZone));
      footfallFirst(zonesTurned);
      // The file defines the worksheet Old Visits before the other worksheets.
      const oldSheet = shownAs(oldVisits, 'federated.other', 'Depot');
      const sheetFirst = swap(swap(both, oldSheet, ''), '<worksheets>', `<worksheets>${oldSheet}`);
      expect(sheetFirst.indexOf("<worksheet name='Old Visits'>")).toBeLessThan(sheetFirst.indexOf("<worksheet name='Visits By Site'>"));
      footfallFirst(sheetFirst);
      // The file lists the data source shown as Depot before the one shown as Footfall.
      footfallFirst(otherFiledFirst(both));
      depotFirst(otherFiledFirst(moved));
      // One sheet lists both, the first sheet of the dashboard: the order of its own list decides between the two.
      const footfall = "<datasource caption='Footfall' name='federated.north' />";
      const depot = "<datasource caption='Depot' name='federated.other' />";
      const listsBoth = (first: string, second: string): string => briefOf(swap(both, footfall, first + second));
      expect(dataIds(listsBoth(footfall, depot))).toEqual(['data-footfall', 'data-depot', 'data-stock']);
      expect(columnsOf(listsBoth(footfall, depot), 'data-footfall')).toEqual(VISITS);
      expect(columnsOf(listsBoth(footfall, depot), 'data-depot')).toEqual(['| `Location`']);
      expect(dataIds(listsBoth(depot, footfall))).toEqual(['data-depot', 'data-footfall', 'data-stock']);
      expect(columnsOf(listsBoth(depot, footfall), 'data-depot')).toEqual(['| `Location`', '| `Extra`']);
      expect(columnsOf(listsBoth(depot, footfall), 'data-footfall')).toEqual(['| `Site`', '| `Count`', '| `Kind`']);
    });

    it('is not taken from another data source when the name is a calculation of the data source shown under the caption', () => {
      // Busy reads the calculation Base of its own data source. The second data source, which the file calls Visits too and
      // its sheet shows as Footfall, has a column of the data called Base. That column is not what Busy reads.
      const text = briefOf(shownAsFootfall(otherHasBase(busyReadsBase(readsBoth)), 'federated.other'));
      expect(text).toContain('[Base] > 10');
      expect(columnsOf(text, 'data-visits')).toEqual(['| `Site`', '| `Count`', '| `Kind`']);
      expect(columnsOf(text, 'data-footfall')).toEqual(['| `Location`']);
    });

    it('is listed by the name the file stores when the column has no caption', () => {
      // The column [spare] of the first data source has no caption, and Busy reads it.
      const spare = swap(
        swap(xml, "\n      <column caption='Busy' datatype='boolean' name='[Calculation_9]'", "\n      <column datatype='integer' name='[spare]' role='measure' type='quantitative' />\n      <column caption='Busy' datatype='boolean' name='[Calculation_9]'"),
        "formula='[count] &gt; 10'",
        "formula='[spare] &gt; 10'",
      );
      expect(columnsOf(briefOf(spare), 'data-visits')).toEqual(['| `Site`', '| `Count`', '| `Kind`', '| `spare`']);
      // The same when its sheet shows the data source under another caption than the file gives it.
      expect(columnsOf(briefOf(shownAsFootfall(spare, 'federated.north')), 'data-footfall')).toEqual(['| `Site`', '| `Count`', '| `Kind`', '| `spare`']);
    });

    it('is not looked up in the other data sources when the data source of the calculation has no column of that name', () => {
      // Busy reads [extra], and its own data source has no such column, as after a column was removed. Stock has one, called
      // Extra, and the reference is named after it.
      const readsMissing = (base: string): string => stockHasExtra(swap(base, "formula='[count] &gt; 10'", "formula='[extra] &gt; 10'"));
      const text = briefOf(readsMissing(xml));
      expect(text).toContain('- Depends on: `Extra`');
      expect(columnsOf(text, 'data-visits')).toEqual(['| `Site`', '| `Count`', '| `Kind`']);
      expect(columnsOf(text, 'data-stock')).toEqual(['| `Shelf`', '| `Units`']);
      // The same when the caption of the calculation fits by the data model alone: the file calls two data sources Visits,
      // the sheets show them as Footfall and Depot, and neither has the column.
      const filedAlone = briefOf(shownAs(shownAsFootfall(readsMissing(readsBoth), 'federated.north'), 'federated.other', 'Depot'));
      expect(dataIds(filedAlone)).toEqual(['data-footfall', 'data-stock', 'data-depot']);
      expect(columnsOf(filedAlone, 'data-footfall')).toEqual(['| `Site`', '| `Count`', '| `Kind`']);
      expect(columnsOf(filedAlone, 'data-depot')).toEqual(['| `Location`']);
      expect(columnsOf(filedAlone, 'data-stock')).toEqual(['| `Shelf`', '| `Units`']);
      // And when it fits by the caption a sheet shows alone: the data model does not have the data source of the calculation.
      const shownAlone = briefOf(readsMissing(xml), true, 'federated.north');
      expect(dataIds(shownAlone)).toEqual(['data-visits', 'data-stock']);
      expect(columnsOf(shownAlone, 'data-visits')).toEqual(['| `Site`', '| `Count`', '| `Kind`']);
      expect(columnsOf(shownAlone, 'data-stock')).toEqual(['| `Shelf`', '| `Units`']);
    });

    it('is looked up in every data source when the caption of the calculation fits none of them, a known limit', () => {
      // The file calls the data source of the calculation Archive, its sheet shows it as Visits, and the data model does not have it:
      // nothing ties the caption Archive to a data source of this dashboard. Stock and the second Visits have a column Extra too.
      const lost = filedAs(otherHasExtra(stockHasExtra(busyReadsExtra(readsBoth))), 'federated.north', 'Archive');
      const text = briefOf(lost, true, 'federated.north');
      expect(columnsOf(text, 'data-stock')).toEqual(['| `Shelf`', '| `Units`', '| `Extra`']);
      expect(columnsOf(text, 'data-visits-2')).toEqual(['| `Location`', '| `Extra`']);
      // With the data model, the caption finds the data source of the calculation, and no other one is given the column.
      const found = briefOf(lost);
      expect(columnsOf(found, 'data-visits')).toEqual(VISITS);
      expect(columnsOf(found, 'data-stock')).toEqual(['| `Shelf`', '| `Units`']);
      expect(columnsOf(found, 'data-visits-2')).toEqual(['| `Location`']);
    });

    it('is never dropped, never listed twice without a note and never listed where the caption does not fit, however two data sources are captioned', () => {
      // Every way to caption the two data sources: the caption the file gives each, the caption its sheet shows it under, whether
      // the second one and Stock have a column Extra too, and which sheet comes first. The calculation and the column are the
      // first one's, so the caption of the calculation is the one the file gives the first.
      const problems: string[] = [];
      let briefs = 0;
      const slug = (caption: string): string => `data-${caption.toLowerCase()}`;
      for (const firstFiled of ['Visits', 'Archive'])
        for (const secondFiled of ['Visits', 'Archive', 'Depot'])
          for (const firstShown of ['Visits', 'Archive', 'Footfall'])
            for (const secondShown of ['Visits', 'Archive', 'Footfall', 'Depot'])
              for (const secondHas of [false, true])
                for (const stockHas of [false, true])
                  for (const secondFirst of [false, true]) {
                    let text = busyReadsExtra(readsBoth);
                    if (secondHas) text = otherHasExtra(text);
                    if (stockHas) text = stockHasExtra(text);
                    if (firstFiled !== 'Visits') text = filedAs(text, 'federated.north', firstFiled);
                    if (secondFiled !== 'Visits') text = filedAs(text, 'federated.other', secondFiled);
                    if (firstShown !== 'Visits') text = shownAs(text, 'federated.north', firstShown);
                    if (secondShown !== 'Visits') text = shownAs(text, 'federated.other', secondShown);
                    if (secondFirst) text = oldVisitsFirst(text);
                    const brief = briefOf(text);
                    briefs++;
                    const twins = firstShown === secondShown;
                    const firstId = slug(firstShown) + (twins && secondFirst ? '-2' : '');
                    const secondId = slug(secondShown) + (twins && !secondFirst ? '-2' : '');
                    const listed = (id: string): boolean => columnsOf(brief, id).includes('| `Extra`');
                    const noted = (id: string): boolean => dataBlock(brief, id).some((l) => l.includes(TWIN));
                    const got = { first: listed(firstId), second: listed(secondId), stock: listed('data-stock'), firstNote: noted(firstId), secondNote: noted(secondId) };
                    const fitsShown = secondShown === firstFiled;
                    const fitsFiled = secondFiled === firstFiled;
                    const where = `file ${firstFiled}/${secondFiled}, shown ${firstShown}/${secondShown}, second has it ${secondHas}, Stock has it ${stockHas}, second first ${secondFirst}`;
                    // What must hold whatever the rule is.
                    if (dataIds(brief).join() !== (secondFirst ? [secondId, 'data-stock', firstId] : [firstId, 'data-stock', secondId]).join()) problems.push(`${where}: data sources ${dataIds(brief).join()}`);
                    if (!got.first && !got.second && !got.stock) problems.push(`${where}: the column is listed nowhere`);
                    if (got.first && got.second && !(got.firstNote && got.secondNote)) problems.push(`${where}: listed under both, and not both say that they share a caption`);
                    if (got.stock) problems.push(`${where}: listed under Stock`);
                    if (got.second && !fitsShown && !fitsFiled) problems.push(`${where}: listed under a data source the caption does not fit`);
                    // What the rule says: the data sources shown under the caption first. Then, among those the file gives the
                    // caption, the first one in the reading order of the sheets that has the column, with the other one when both are
                    // shown under one caption.
                    const firstShownUnder = firstShown === firstFiled;
                    const rule = firstShownUnder
                      ? { first: true, second: fitsShown && secondHas }
                      : fitsShown && secondHas
                        ? { first: false, second: true }
                        : fitsFiled && secondHas
                          ? { first: !secondFirst || twins, second: secondFirst || twins }
                          : { first: true, second: false };
                    const want = { ...rule, stock: false, firstNote: twins, secondNote: twins };
                    if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`${where}: got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
                  }
      expect(briefs).toBe(576);
      expect(problems).toEqual([]);
    }, 60_000);
  });

  it('lists the filters of the data source a sheet names, and of no other of its caption, when the data model has none of that name', () => {
    const visits = dataBlock(briefOf(readsOther, true, 'federated.other'), 'data-visits');
    expect(visits).toContain('- No model details were read for this data source.');
    expect(storedLines(visits)).toEqual(['- Data source filter on `Location`: categorical; keeps 1 member: harbour', ON_SOURCE]);
  });

  it('lists the filters of a data source that the sheet shows under another caption', () => {
    const renamed = xml.replace("<datasource caption='Visits' name='federated.north' />", "<datasource caption='Footfall' name='federated.north' />");
    const footfall = dataBlock(briefOf(renamed), 'data-footfall');
    expect(footfall).toContain('- Tables: `visits.csv` = `[visits#csv]`');
    expect(storedLines(footfall)).toHaveLength(4);
  });

  it('finds the data source of a sheet whose internal name carries an invisible character', () => {
    const odd = xml.split('federated.south').join('federated.so\u200Buth');
    expect(extractWorksheetSpecsFromXml(odd, FILE).find((s) => s.name === 'Stock By Shelf')!.datasourceInternalNames).toEqual([{ name: 'federated.south', caption: 'Stock' }]);
    const stock = dataBlock(briefOf(odd), 'data-stock');
    expect(stock).toContain('- Tables: `stock.csv` = `[stock#csv]`');
    expect(storedLines(stock)).toEqual(['- Extract filter on `Shelf`: categorical; keeps 1 member: top', IN_EXTRACT]);
  });

  it('finds the stored filters by caption when the sheet names no data source', () => {
    // The view of Stock By Shelf lists its data source by caption alone.
    const bare = xml.replace("<datasource caption='Stock' name='federated.south' />", "<datasource caption='Stock' />");
    expect(bare).not.toBe(xml);
    // Through the data source of that caption in the data model.
    const stock = dataBlock(briefOf(bare), 'data-stock');
    expect(stock).toContain('- Tables: `stock.csv` = `[stock#csv]`');
    expect(storedLines(stock)).toEqual(['- Extract filter on `Shelf`: categorical; keeps 1 member: top', IN_EXTRACT]);
    // And through the caption of the filter when the data model has no such data source.
    const alone = dataBlock(briefOf(bare, true, 'federated.south'), 'data-stock');
    expect(alone).toContain('- No model details were read for this data source.');
    expect(storedLines(alone)).toEqual(['- Extract filter on `Shelf`: categorical; keeps 1 member: top', IN_EXTRACT]);
    // The name of the data source of that caption can carry an invisible character.
    const odd = bare.split('federated.south').join('federated.so\u200Buth');
    expect(odd).not.toBe(bare);
    expect(storedLines(dataBlock(briefOf(odd), 'data-stock'))).toEqual(['- Extract filter on `Shelf`: categorical; keeps 1 member: top', IN_EXTRACT]);
  });

  it('finds the stored filters of a data source that the data model does not have', () => {
    const layout = extractLayoutFromXml(xml, FILE);
    const model = extractDataModelFromXml(xml);
    expect(model.datasources.map((d) => d.name)).toContain('federated.south');
    const text = buildMigrationBrief(
      {
        fileLabel: FILE,
        layout,
        specs: extractWorksheetSpecsFromXml(xml, FILE),
        interactions: extractInteractionsFromXml(xml, layout),
        dataModel: { datasources: model.datasources.filter((d) => d.name !== 'federated.south') },
        workbook: extractFromXml(xml, FILE),
        sql: null,
        filters: extractFiltersFromXml(xml, FILE).filters,
      },
      'Board',
    ).markdown;
    expect(dataBlock(text, 'data-stock')).toEqual(expect.arrayContaining(['- Extract filter on `Shelf`: categorical; keeps 1 member: top', IN_EXTRACT]));
    // The data source the model does have keeps its own three and gains none.
    expect(dataBlock(text, 'data-visits').filter((l) => l.startsWith('- Data source filter on '))).toHaveLength(3);
  });

  it('lists the column of a stored filter with the columns of the data source', () => {
    const visits = dataBlock(brief, 'data-visits').join('\n');
    expect(visits).toContain('| `Kind` | `kind` (local) | - | string | dimension |');
    // Without the list of filters the dashboard reads Site and Count only.
    expect(dataBlock(briefOf(xml, false), 'data-visits').join('\n')).not.toContain('`Kind`');
  });

  it('gives the formula of a calculation that only a stored filter uses', () => {
    expect(brief).toContain('### `calc-busy`: Busy');
    expect(brief).toContain('[Count] > 10');
    expect(briefOf(xml, false)).not.toContain('calc-busy');
  });

  it('prints the note of each chart with a pointer to its own Data section', () => {
    expect(brief).toContain('- Note: The data source Visits stores 3 data source filters of its own. They limit the data of this sheet as well and are not among the filters of the sheet. The Data section of this brief lists them. Filtered there: Busy, Count, Kind.');
    expect(brief).toContain('- Note: The data source Stock stores 1 extract filter of its own. It limits the data of this sheet as well and is not among the filters of the sheet. The Data section of this brief lists them. Filtered there: Shelf.');
    expect(brief).not.toContain(WHERE);
  });

  it('keeps the statement of a note when the names of the filtered fields are long', () => {
    const long = xml.replace("<column caption='Kind' datatype='string' name='[kind]'", `<column caption='${'K'.repeat(79)}' datatype='string' name='[kind]'`).replace("<column caption='Count' datatype='integer' name='[count]'", `<column caption='${'C'.repeat(79)}' datatype='integer' name='[count]'`).replace("<column caption='Busy' datatype='boolean'", `<column caption='${'B'.repeat(79)}' datatype='boolean'`);
    const note = briefOf(long).split('\n').find((l) => l.startsWith('- Note: The data source Visits stores'))!;
    expect(note).toContain('They limit the data of this sheet as well and are not among the filters of the sheet. The Data section of this brief lists them. Filtered there: BBBB');
    expect(note.length).toBeLessThan(420);
  });

  it('spells out every member a stored filter keeps', () => {
    const codes = Array.from({ length: 15 }, (_v, i) => `Mark${String(i + 1).padStart(3, '0')}`);
    const many = xml.replace(
      "<groupfilter function='member' level='[kind]' member='&quot;walk-in&quot;' />\n          <groupfilter function='member' level='[kind]' member='&quot;booked&quot;' />",
      codes.map((c) => `<groupfilter function='member' level='[kind]' member='&quot;${c}&quot;' />`).join(''),
    );
    expect(many).not.toBe(xml);
    expect(dataBlock(briefOf(many), 'data-visits')).toContain(
      `- Data source filter on \`Kind\`: categorical; keeps 15 members: Mark001, Mark002, Mark003, Mark004, Mark005, and 10 more; all 15: ${codes.map((c) => '\`' + c + '\`').join(', ')}`,
    );
  });

  it('says on the line of the data source in the checklist that it has filters of its own', () => {
    expect(brief).toContain('- [ ] `data-visits` (datasource): Visits, with its 3 data source filters');
    expect(brief).toContain('- [ ] `data-stock` (datasource): Stock, with its 1 extract filter');
  });

  it('names none without the filter list of the workbook', () => {
    const without = briefOf(xml, false);
    expect(without).not.toContain('Data source filter on');
    expect(without).not.toContain('Extract filter on');
    expect(without).toContain('- [ ] `data-visits` (datasource): Visits\n');
  });

  it('says nothing for a workbook whose data sources store no filter', () => {
    const bare = xml.replace(/<filter class='(?:categorical|quantitative)' column='\[(?:kind|count|Calculation_9|none:shelf:nk|site)\]'[\s\S]*?<\/filter>/g, '');
    const text = briefOf(bare);
    expect(text).not.toContain('Data source filter on');
    expect(text).not.toContain('The file stores a');
    expect(text).toContain('- [ ] `data-stock` (datasource): Stock\n');
  });

  it('lists at most thirty stored filters of one data source and says how many it left out', () => {
    const many = Array.from({ length: 34 }, (_v, i) => `<column caption='F${i}' datatype='string' name='[f${i}]' role='dimension' type='nominal' /><filter class='categorical' column='[f${i}]'><groupfilter function='member' level='[f${i}]' member='&quot;x&quot;' /></filter>`).join('');
    const text = briefOf(xml.replace("<extract count='-1' enabled='true' units='records'>", `${many}<extract count='-1' enabled='true' units='records'>`));
    const stock = dataBlock(text, 'data-stock');
    expect(stock.filter((l) => l.startsWith('- Data source filter on') || l.startsWith('- Extract filter on'))).toHaveLength(30);
    expect(stock).toContain('- and 5 more filters stored on this data source, not listed');
    expect(text).toContain('- [ ] `data-stock` (datasource): Stock, with its 34 data source filters and 1 extract filter');
  });

  it('prints a field name that holds line breaks and Markdown on one line', () => {
    const hostile = xml.replace("<column caption='Kind' datatype='string' name='[kind]'", "<column caption='Kind&#10;```&#10;# FORGED heading | cell &lt;b&gt;' datatype='string' name='[kind]'");
    expect(hostile).not.toBe(xml);
    const lines = briefOf(hostile).split('\n');
    const line = lines.find((l) => l.startsWith('- Data source filter on') && l.includes('FORGED'))!;
    expect(line).toContain('keeps 2 members: walk-in, booked');
    expect(lines.some((l) => l.trimStart().startsWith('# FORGED'))).toBe(false);
    expect(lines.filter((l) => l.trimStart().startsWith('```')).length % 2).toBe(0);
  });
});
