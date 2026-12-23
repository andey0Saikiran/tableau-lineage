// How a table of the data model is named where a formula or a shelf counts its rows. The file
// names a table by an id. The readers print the name that the data source of the reference gives
// the table, then the first name the file has for the id, then the id without its trailing code.
// Also here: a custom SQL query that a newer file stores twice in one data source.
// The workbook is hand-written (test/fixtures/table-names-by-datasource.twb).

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { extractFromXml, isTopLevelDatasource, tableNameOf, tableNamesIn } from '../src/lib/extractor';
import { extractWorksheetsFromXml } from '../src/lib/filterExtractor';
import { extractWorksheetSpecsFromXml } from '../src/lib/worksheetSpec';
import { extractLayoutFromXml } from '../src/lib/layoutExtractor';
import { extractInteractionsFromXml } from '../src/lib/interactions';
import { extractDataModelFromXml } from '../src/lib/dataModel';
import { extractSqlFromXml } from '../src/lib/sqlExtractor';
import { bracketRefs, buildMigrationBrief, showTableCounts, tableNamer } from '../src/lib/migrationBrief';
import { buildFieldIndex, descendants, parseRoot } from '../src/lib/xmlHelpers';
import type { DataModel, DatasourceModel } from '../src/lib/layoutTypes';

const FILE = 'table-names-by-datasource.twb';
const xml = fs.readFileSync(path.join(__dirname, 'fixtures', FILE), 'utf8');
const MARKER = '__tableau_internal_object_id__';
const ORDERS = 'orders.csv_' + 'A'.repeat(32);
const QUERY = '_' + 'C'.repeat(32);
const REVIEWS = 'R!REVIEWS_' + 'D'.repeat(32);
const UNKNOWN_CODE = '_' + 'F'.repeat(32);
const M = `[${MARKER}]`;

describe('a counted table in a calculation of the workbook', () => {
  const result = extractFromXml(xml, FILE);
  const calc = (datasource: string, name: string) => result.fields.find((f) => f.datasource === datasource && f.field_name === name)!;

  it('has the name its data source gives it', () => {
    const f = calc('Sales', 'Order Rows');
    expect(f.formula).toBe('COUNT([Orders])');
    expect(f.table_row_counts).toEqual(['Orders']);
    expect(f.ingredients).toEqual([]);
  });

  it('has another name in a copy of the data source that keeps the id and renames the table', () => {
    const f = calc('Sales by Region', 'Order Rows');
    expect(f.formula).toBe('COUNT([Regional Orders])');
    expect(f.table_row_counts).toEqual(['Regional Orders']);
  });

  it('is named when its id is only a 32-character code', () => {
    expect(calc('Sales', 'Query Rows').formula).toBe('COUNT([Custom SQL Query])');
    expect(calc('Sales', 'Query Rows').table_row_counts).toEqual(['Custom SQL Query']);
  });

  it('is named when the file writes its element behind a feature-flag prefix', () => {
    expect(calc('Sales', 'Review Rows').formula).toBe('COUNT([R_REVIEWS])');
    expect(calc('Sales', 'Review Rows').table_row_counts).toEqual(['R_REVIEWS']);
  });

  it('is named by its caption when the id has no code and reads otherwise', () => {
    expect(calc('Sales', 'Plan Rows').formula).toBe('COUNT([Plan Lines])');
  });

  it('takes the first name the file has when its own data source has no data model', () => {
    expect(calc('Notes', 'Borrowed Rows').formula).toBe('COUNT([Orders])');
    expect(calc('Notes', 'Borrowed Rows').table_row_counts).toEqual(['Orders']);
  });

  it('keeps the id without its code when nothing describes it, and the whole id when it is only a code', () => {
    const f = calc('Sales', 'Ghost Rows');
    expect(f.formula).toBe(`COUNT([ghost.csv]) + COUNT([${UNKNOWN_CODE}])`);
    expect(f.table_row_counts).toEqual([UNKNOWN_CODE, 'ghost.csv']);
    expect(f.ingredients).toEqual([]);
  });

  it('never leaves the marker or an empty name in a formula', () => {
    for (const f of result.fields) {
      expect(f.formula).not.toContain(MARKER);
      expect(f.formula).not.toContain('[]');
      expect(f.table_row_counts ?? []).not.toContain('');
    }
  });
});

describe('a counted table on a shelf', () => {
  const specs = extractWorksheetSpecsFromXml(xml, FILE);
  const rows = (sheet: string) => specs.find((s) => s.name === sheet)!.rows.fields;

  it('has the name the data source of the sheet gives it', () => {
    expect(rows('Sales Sheet').map((f) => [f.field, f.source, f.datasource])).toEqual([
      ['Orders', 'generated', 'Sales'],
      ['Custom SQL Query', 'generated', 'Sales'],
      ['R_REVIEWS', 'generated', 'Sales'],
    ]);
    expect(rows('Region Sheet').map((f) => [f.field, f.source, f.datasource])).toEqual([['Regional Orders', 'generated', 'Sales by Region']]);
  });

  it('is listed under the same name by the worksheet list', () => {
    const sheets = extractWorksheetsFromXml(xml, FILE);
    expect(sheets.find((s) => s.name === 'Sales Sheet')!.fields).toEqual(['Custom SQL Query', 'Order Id', 'Orders', 'R_REVIEWS']);
    expect(sheets.find((s) => s.name === 'Region Sheet')!.fields).toEqual(['Amount', 'Order Id', 'Regional Orders', 'Share']);
  });
});

describe('the list of tables the readers name a table from', () => {
  const root = parseRoot(xml);
  const datasources = descendants(root, 'datasource').filter((ds) => isTopLevelDatasource(ds, root));
  const byName = (name: string) => datasources.find((ds) => ds.getAttribute('name') === name)!;

  it('is the same for the calculation reader and for the worksheet reader', () => {
    const index = buildFieldIndex(root);
    expect([...index.tables]).toEqual([...tableNamesIn(root)]);
    for (const ds of datasources) {
      const name = ds.getAttribute('name')!;
      if (name === 'Parameters') continue;
      expect([...index.datasources.get(name)!.tables]).toEqual([...tableNamesIn(ds)]);
    }
  });

  it('holds every table of a data source that has an id and a caption, behind a prefix or not', () => {
    expect([...tableNamesIn(byName('federated.sales01'))]).toEqual([
      [ORDERS, 'Orders'],
      [QUERY, 'Custom SQL Query'],
      [REVIEWS, 'R_REVIEWS'],
      ['PLAN_LINES', 'Plan Lines'],
    ]);
    expect([...tableNamesIn(byName('federated.sales01 (copy)'))]).toEqual([[ORDERS, 'Regional Orders']]);
    expect([...tableNamesIn(byName('federated.notes01'))]).toEqual([]);
  });

  it('keeps the first name of an id across the file', () => {
    expect(tableNamesIn(root).get(ORDERS)).toBe('Orders');
  });

  it('reads only what stands inside a data model', () => {
    const lone = parseRoot(`<workbook><datasources><datasource name='d'>
      <object caption='Not A Table' id='loose_1' />
      <object-graph><objects><object caption='A Table' id='t_1' /><object id='no_caption' /><object caption='No Id' /></objects></object-graph>
    </datasource></datasources><worksheets><worksheet name='w'><object caption='Also Not' id='loose_2' /></worksheet></worksheets></workbook>`);
    expect([...tableNamesIn(lone)]).toEqual([['t_1', 'A Table']]);
  });
});

describe('data models nested far deeper than a workbook has them', () => {
  // 20,000 object-graphs, each inside the table of the one before. No Tableau file looks like this.
  const depth = 20000;
  const nested = (levels: number): string =>
    `<workbook><datasources><datasource caption='Deep' name='d'>` +
    Array.from({ length: levels }, (_v, i) => `<object-graph><object caption='T${i}' id='t_${i}'>`).join('') +
    '</object></object-graph>'.repeat(levels) +
    `<column caption='Count' datatype='integer' name='[Calculation_1]'><calculation class='tableau' formula='COUNT([__tableau_internal_object_id__].[t_${levels - 1}])' /></column>` +
    `</datasource></datasources></workbook>`;

  it('are read in one pass by the calculation reader', () => {
    const started = Date.now();
    const result = extractFromXml(nested(depth), 'deep.twb');
    expect(result.fields[0].formula).toBe(`COUNT([T${depth - 1}])`);
    expect(result.fields[0].table_row_counts).toEqual([`T${depth - 1}`]);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('give the same list of tables as the plain reading, nested or side by side', () => {
    const root = parseRoot(
      `<workbook><datasources><datasource name='d'>
        <object-graph><objects><object caption='A' id='a'><object-graph><objects><object caption='B' id='b' /></objects></object-graph></object>
        <object caption='C' id='c' /></objects></object-graph>
        <x><object caption='Outside' id='o' /></x>
        <object-graph><objects><object caption='D' id='d' /><object caption='A again' id='a' /></objects></object-graph>
        <object caption='After' id='z' />
      </datasource></datasources></workbook>`,
    );
    expect([...tableNamesIn(root)]).toEqual([
      ['a', 'A'],
      ['b', 'B'],
      ['c', 'C'],
      ['d', 'D'],
    ]);
  });

  it('are read once by the data model reader', () => {
    // 800 object-graphs, each inside a table of the one before and holding 10 more tables. The
    // innermost holds one relationship that names a table the file does not describe.
    const levels = 800;
    const xmlDeep =
      `<workbook><datasources><datasource caption='Deep' name='d'>` +
      Array.from({ length: levels }, (_v, i) => '<object-graph>' + Array.from({ length: 10 }, (_w, j) => `<object caption='T${i}_${j}' id='t_${i}_${j}' />`).join('') + `<object caption='N${i}' id='n_${i}'>`).join('') +
      `<relationship><first-end-point object-id='nowhere' /><second-end-point object-id='n_0' /></relationship>` +
      '</object></object-graph>'.repeat(levels) +
      `</datasource></datasources></workbook>`;
    const started = Date.now();
    const model = extractDataModelFromXml(xmlDeep);
    expect(Date.now() - started).toBeLessThan(1000);
    const deep = model.datasources[0];
    expect(deep.notes).toContain('1 relationship names a table the file does not describe and was left out.');
    expect(deep.tables).toHaveLength(200);
    expect(deep.tableIds).toHaveLength(200);
    expect(deep.tableIds![0]).toEqual({ id: 't_0_0', name: 'T0_0' });
  });
});

describe('many formulas over one large data model', () => {
  // 2,000 tables and 8,000 calculations, each counting one table. The tables of a data source are
  // read once for all of its formulas. Measured on the machine this was written on: 0.3 s that way,
  // 23 s when the tables are read again for every formula.
  const tables = 2000;
  const formulas = 8000;
  const big =
    `<workbook><datasources><datasource caption='Big' name='big'><object-graph><objects>` +
    Array.from({ length: tables }, (_v, i) => `<object caption='T${i}' id='t_${i}' />`).join('') +
    `</objects></object-graph>` +
    Array.from({ length: formulas }, (_v, i) => `<column caption='C${i}' datatype='integer' name='[Calculation_${i}]'><calculation class='tableau' formula='COUNT([__tableau_internal_object_id__].[t_${i % tables}])' /></column>`).join('') +
    `</datasource></datasources></workbook>`;

  it('names every table and stays far from the time a reading per formula takes', () => {
    const started = Date.now();
    const result = extractFromXml(big, 'big.twb');
    const took = Date.now() - started;
    expect(result.fields).toHaveLength(formulas);
    const last = result.fields.find((f) => f.field_name === `C${formulas - 1}`)!;
    expect(last.formula).toBe(`COUNT([T${(formulas - 1) % tables}])`);
    expect(last.table_row_counts).toEqual([`T${(formulas - 1) % tables}`]);
    expect(took).toBeLessThan(5000);
  }, 120000);
});

describe('a long table name', () => {
  it('is clipped in the list of table ids of the data model', () => {
    const model = extractDataModelFromXml(
      `<workbook><datasources><datasource caption='D' name='d'><connection class='federated'><relation name='t' table='[t]' type='table' /></connection>
        <object-graph><objects><object caption='${'T'.repeat(700)}' id='t_1'><properties><relation name='t' table='[t]' type='table' /></properties></object></objects></object-graph>
      </datasource></datasources></workbook>`,
    );
    expect(model.datasources[0].tableIds).toEqual([{ id: 't_1', name: 'T'.repeat(500) }]);
  });
});

describe('tableNameOf', () => {
  const own = new Map([['a_' + '1'.repeat(32), 'Own Name']]);
  const all = new Map([
    ['a_' + '1'.repeat(32), 'File Name'],
    ['b_' + '2'.repeat(32), 'Other'],
  ]);

  it('prefers the data source, then the file, then the id without its code', () => {
    expect(tableNameOf('a_' + '1'.repeat(32), own, all)).toBe('Own Name');
    expect(tableNameOf('b_' + '2'.repeat(32), own, all)).toBe('Other');
    expect(tableNameOf('c.csv_' + 'a'.repeat(32), own, all)).toBe('c.csv');
    expect(tableNameOf('a_' + '1'.repeat(32), null, all)).toBe('File Name');
    expect(tableNameOf('a_' + '1'.repeat(32))).toBe('a');
  });

  it('keeps an id that is nothing but a code, and one whose tail is not a code', () => {
    expect(tableNameOf('_' + 'F'.repeat(32))).toBe('_' + 'F'.repeat(32));
    expect(tableNameOf('Orders_' + 'F'.repeat(31))).toBe('Orders_' + 'F'.repeat(31));
    expect(tableNameOf('Orders_' + 'G'.repeat(32))).toBe('Orders_' + 'G'.repeat(32));
    expect(tableNameOf('Orders')).toBe('Orders');
    expect(tableNameOf('')).toBe('');
  });
});

describe('the data model and the brief', () => {
  const model = extractDataModelFromXml(xml);
  const ds = (label: string): DatasourceModel => model.datasources.find((d) => d.label === label)!;

  it('carries the table ids of each data source with the names it gives them', () => {
    expect(ds('Sales').tableIds).toEqual([
      { id: ORDERS, name: 'Orders' },
      { id: QUERY, name: 'Custom SQL Query' },
      { id: REVIEWS, name: 'R_REVIEWS' },
      { id: 'PLAN_LINES', name: 'Plan Lines' },
    ]);
    expect(ds('Sales by Region').tableIds).toEqual([{ id: ORDERS, name: 'Regional Orders' }]);
    expect(ds('Notes').tableIds).toBeUndefined();
  });

  const layout = extractLayoutFromXml(xml, FILE);
  const brief = buildMigrationBrief(
    {
      fileLabel: FILE,
      layout,
      specs: extractWorksheetSpecsFromXml(xml, FILE),
      interactions: extractInteractionsFromXml(xml, layout),
      dataModel: model,
      workbook: extractFromXml(xml, FILE),
      sql: extractSqlFromXml(xml, FILE),
    },
    'Board',
  ).markdown;
  const block = (id: string): string => {
    const lines = brief.split('\n');
    const from = lines.findIndex((l) => l.startsWith('### `' + id + '`'));
    expect(from).toBeGreaterThanOrEqual(0);
    const rest = lines.slice(from + 1);
    const to = rest.findIndex((l) => l.startsWith('#'));
    return (to < 0 ? rest : rest.slice(0, to)).join('\n');
  };

  it('prints a formula stored only in a worksheet with the name the sheet data source gives the table', () => {
    const share = block('calc-share');
    expect(share).toContain('- Kind: calculated field. Data source: Sales by Region.');
    expect(share).toContain('SUM([amount]) / COUNT([Regional Orders])');
    expect(share).toContain('- `Regional Orders` in the formula is a table of the data model, not a field: COUNT of a table is the row count Tableau generates for it.');
    expect(share).toContain('- Depends on: `amount`');
  });

  it('holds neither the marker nor a 32-character table code', () => {
    expect(brief).not.toContain(MARKER);
    expect(/[0-9A-F]{32}/i.test(brief)).toBe(false);
  });

  it('prints a custom SQL query once though the file stores it twice', () => {
    expect(brief.split('Custom SQL `Custom SQL Query`:').length - 1).toBe(1);
    expect(brief.split('select region_id from regions').length - 1).toBe(1);
  });
});

describe('tableNamer', () => {
  const model: DataModel = extractDataModelFromXml(xml);
  const nameIn = tableNamer(model);

  it('names a table as the data source does, given by internal name or by caption', () => {
    expect(nameIn({ label: 'Sales' })(ORDERS)).toBe('Orders');
    expect(nameIn({ label: 'Sales by Region' })(ORDERS)).toBe('Regional Orders');
    expect(nameIn({ name: 'federated.sales01 (copy)' })(ORDERS)).toBe('Regional Orders');
    expect(nameIn({ label: 'Sales' })(QUERY)).toBe('Custom SQL Query');
  });

  it('goes by the internal name when the caption says otherwise', () => {
    expect(nameIn({ name: 'federated.sales01 (copy)', label: 'Sales' })(ORDERS)).toBe('Regional Orders');
    expect(nameIn({ name: 'federated.sales01', label: 'Sales by Region' })(ORDERS)).toBe('Orders');
  });

  it('takes an internal name handed over as the label, and the caption when the internal name is unknown', () => {
    expect(nameIn({ label: 'federated.sales01 (copy)' })(ORDERS)).toBe('Regional Orders');
    expect(nameIn({ name: 'no.such.source', label: 'Sales by Region' })(ORDERS)).toBe('Regional Orders');
  });

  it('falls back to the first name in the file, then to the id without its code', () => {
    expect(nameIn({ label: 'Notes' })(ORDERS)).toBe('Orders');
    expect(nameIn({})(ORDERS)).toBe('Orders');
    expect(nameIn({ name: null, label: null })(REVIEWS)).toBe('R_REVIEWS');
    expect(nameIn({ name: undefined, label: undefined })(REVIEWS)).toBe('R_REVIEWS');
    expect(nameIn({ label: 'No Such Source' })(QUERY)).toBe('Custom SQL Query');
    expect(nameIn({ label: 'Sales' })('ghost.csv_' + 'E'.repeat(32))).toBe('ghost.csv');
    expect(nameIn({ label: 'Sales' })(UNKNOWN_CODE)).toBe(UNKNOWN_CODE);
  });

  it('takes the first name in the file when two data sources carry the caption', () => {
    const source = (name: string, label: string, table: string): DatasourceModel => ({ name, label, published: false, tables: [], joins: [], relationships: [], unions: [], notes: [], tableIds: [{ id: ORDERS, name: table }] });
    const twice = tableNamer({ datasources: [source('x', 'Other', 'First'), source('a', 'Twice', 'Second'), source('b', 'Twice', 'Third')] });
    expect(twice({ label: 'Twice' })(ORDERS)).toBe('First');
    expect(twice({ name: 'a', label: 'Twice' })(ORDERS)).toBe('Second');
    expect(twice({ name: 'b', label: 'Twice' })(ORDERS)).toBe('Third');
    expect(twice({ label: 'Other' })(ORDERS)).toBe('First');
  });

  it('works on a data model that carries no table ids', () => {
    const bare = tableNamer({ datasources: [{ name: 'd', label: 'D', published: false, tables: [], joins: [], relationships: [], unions: [], notes: [] }] });
    expect(bare({ label: 'D' })(ORDERS)).toBe('orders.csv');
    expect(bare({ name: 'd' })(ORDERS)).toBe('orders.csv');
    expect(tableNamer({ datasources: [] })({})('PLAN_LINES')).toBe('PLAN_LINES');
  });
});

describe('a stored formula printed with the names of a data source', () => {
  const nameOf = tableNamer(extractDataModelFromXml(xml))({ label: 'Sales by Region' });

  it('names each table through the function it is given', () => {
    expect(showTableCounts(`SUM([amount]) / COUNT(${M}.[${ORDERS}])`, nameOf)).toBe('SUM([amount]) / COUNT([Regional Orders])');
    expect(showTableCounts(`COUNT(${M}.[${QUERY}]) + COUNT(${M}.[${UNKNOWN_CODE}])`, nameOf)).toBe(`COUNT([Custom SQL Query]) + COUNT([${UNKNOWN_CODE}])`);
  });

  it('lists the tables by the same names, apart from the fields', () => {
    const refs = bracketRefs(`SUM([amount]) / COUNT(${M}.[${ORDERS}]) + COUNT(${M}.[${REVIEWS}])`, 50, nameOf);
    expect(refs.fields).toEqual(['amount']);
    expect(refs.tables).toEqual(['Regional Orders', 'R_REVIEWS']);
  });

  it('uses the id without its code when no function is given', () => {
    expect(showTableCounts(`COUNT(${M}.[${ORDERS}])`)).toBe('COUNT([orders.csv])');
    expect(bracketRefs(`COUNT(${M}.[${ORDERS}])`).tables).toEqual(['orders.csv']);
  });
});

describe('custom SQL and stored procedures that a file stores more than once', () => {
  it('lists the query of the fixture once, with its connection', () => {
    const sql = extractSqlFromXml(xml, FILE);
    expect(sql.custom_sql).toEqual([
      { datasource: 'Sales', relation_name: 'Custom SQL Query', connection: { class: 'postgres', server: null, dbname: null }, sql: 'select region_id from regions' },
    ]);
    expect(sql.has_sql).toBe(true);
  });

  const wb = (inner: string): string => `<workbook><datasources>${inner}</datasources></workbook>`;
  const conn = `<named-connections><named-connection name='pg.1'><connection class='postgres' server='db.example' dbname='shop' /></named-connection></named-connections>`;

  it('keeps two queries that differ in name or in text, and the same query in two data sources', () => {
    const sql = extractSqlFromXml(
      wb(`<datasource caption='One' name='one'><connection class='federated'>${conn}
          <relation connection='pg.1' name='Custom SQL Query' type='text'>select a from t</relation>
          <relation connection='pg.1' name='Custom SQL Query1' type='text'>select a from t</relation>
          <relation connection='pg.1' name='Custom SQL Query' type='text'>select b from t</relation>
          <relation connection='pg.1' name='Custom SQL Query' type='text'>select a from t</relation>
        </connection></datasource>
        <datasource caption='Two' name='two'><connection class='federated'>${conn}
          <relation connection='pg.1' name='Custom SQL Query' type='text'>select a from t</relation>
        </connection></datasource>`),
      'x.twb',
    );
    expect(sql.custom_sql.map((q) => [q.datasource, q.relation_name, q.sql])).toEqual([
      ['One', 'Custom SQL Query', 'select a from t'],
      ['One', 'Custom SQL Query1', 'select a from t'],
      ['One', 'Custom SQL Query', 'select b from t'],
      ['Two', 'Custom SQL Query', 'select a from t'],
    ]);
  });

  it('takes the connection from the copy that names one', () => {
    const sql = extractSqlFromXml(
      wb(`<datasource caption='One' name='one'><connection class='federated'>${conn}
          <relation name='Custom SQL Query' type='text'>select a from t</relation>
        </connection>
        <object-graph><objects><object caption='Custom SQL Query' id='q_1'><properties><relation connection='pg.1' name='Custom SQL Query' type='text'>select a from t</relation></properties></object></objects></object-graph>
        </datasource>`),
      'x.twb',
    );
    expect(sql.custom_sql).toEqual([{ datasource: 'One', relation_name: 'Custom SQL Query', connection: { class: 'postgres', server: 'db.example', dbname: 'shop' }, sql: 'select a from t' }]);
  });

  it('takes the connection of a stored procedure from the copy that names one', () => {
    const proc = (connection: string): string => `<relation ${connection}name='usp_report' type='stored-proc'><column name='@year' value='2024' /></relation>`;
    const sql = extractSqlFromXml(
      wb(`<datasource caption='One' name='one'><connection class='federated'>${conn}${proc('')}</connection>
        <object-graph><objects><object caption='usp_report' id='p_1'><properties>${proc("connection='pg.1' ")}</properties></object></objects></object-graph>
        </datasource>`),
      'x.twb',
    );
    expect(sql.stored_procedures).toEqual([
      { datasource: 'One', name: 'usp_report', connection: { class: 'postgres', server: 'db.example', dbname: 'shop' }, parameters: [{ name: '@year', value: '2024' }] },
    ]);
  });

  it('lists a stored procedure once, and twice when its parameters differ', () => {
    const proc = (value: string): string => `<relation connection='pg.1' name='usp_report' type='stored-proc'><column name='@year' value='${value}' /></relation>`;
    const sql = extractSqlFromXml(
      wb(`<datasource caption='One' name='one'><connection class='federated'>${conn}${proc('2024')}${proc('2025')}</connection>
        <object-graph><objects><object caption='usp_report' id='p_1'><properties>${proc('2024')}</properties></object></objects></object-graph>
        </datasource>`),
      'x.twb',
    );
    expect(sql.stored_procedures.map((p) => [p.name, p.parameters.map((x) => x.value).join()])).toEqual([
      ['usp_report', '2024'],
      ['usp_report', '2025'],
    ]);
  });
});
