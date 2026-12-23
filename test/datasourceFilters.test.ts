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
import { extractWorksheetSpecsFromXml } from '../src/lib/worksheetSpec';

const FILE = 'datasource-filters.twb';
const xml = fs.readFileSync(path.join(__dirname, 'fixtures', FILE), 'utf8');

const WHERE = 'See the filter list of the workbook, or the data source in a migration brief.';
const THEY = `They limit the data of this sheet as well and are not among the filters of the sheet. ${WHERE}`;
const IT = `It limits the data of this sheet as well and is not among the filters of the sheet. ${WHERE}`;
const ON_SOURCE = '- The file stores a data source filter on the data source and not on a worksheet, so it is not among the filters of any chart above. Apply it to every query that reads this data source.';
const IN_EXTRACT = '- The file stores an extract filter inside the extract of the data source: it limits the rows the extract holds. Apply it as well when the app reads the table and not the extract.';

const briefOf = (text: string, withList = true): string => {
  const layout = extractLayoutFromXml(text, FILE);
  return buildMigrationBrief(
    {
      fileLabel: FILE,
      layout,
      specs: extractWorksheetSpecsFromXml(text, FILE),
      interactions: extractInteractionsFromXml(text, layout),
      dataModel: extractDataModelFromXml(text),
      workbook: extractFromXml(text, FILE),
      sql: null,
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
  const withSheetFilters = (names: string[]): string => {
    const columns = names.map((n) => `<column datatype='string' name='[${n}]' role='dimension' type='nominal' />`).join('');
    const out = xml
      .replace("<column caption='Busy' datatype='boolean' name='[Calculation_9]'", `${columns}<column caption='Busy' datatype='boolean' name='[Calculation_9]'`)
      .replace("<filter class='categorical' column='[federated.north].[none:site:nk]'>", `${names.map(sheetFilterOn).join('')}<filter class='categorical' column='[federated.north].[none:site:nk]'>`);
    expect(out.length).toBe(xml.length + columns.length + names.map(sheetFilterOn).join('').length);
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

  it('says how many more data sources of the sheet store filters when there are more than four', () => {
    expect(blendNotes(5)).toEqual([noteOf(0), noteOf(1), noteOf(2), noteOf(3), `1 more data source of this sheet stores filters of its own. ${WHERE}`]);
    expect(blendNotes(7)).toEqual([noteOf(0), noteOf(1), noteOf(2), noteOf(3), `3 more data sources of this sheet store filters of their own. ${WHERE}`]);
  });

  it('reads the notes of a workbook with thousands of stored filters and hundreds of sheets without counting them again for every sheet', () => {
    // Measured on this size, 6,000 filters stored on one data source and 800 worksheets that read it (1.8 MB):
    // 0.2 s. A version that walked the stored filters of the data source for every sheet, comparing each
    // field name with the names before it, took 57 s. The bound is 40 times the first and a seventh of the second.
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

  it('finds the stored filters by caption when the data model does not have the data source', () => {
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
