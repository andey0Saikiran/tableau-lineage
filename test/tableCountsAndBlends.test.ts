// What stands in a formula in brackets and is not a field: the row count Tableau generates for a
// table of the data model, the data source written in front of another data source's field (a
// blend), and Parameters. Each was read as a field at some point, which put a table or a data
// source id into dependency lists and called a table an unused column.
// The workbook is hand-written (test/fixtures/table-count-and-blend.twb).

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { extractFromXml } from '../src/lib/extractor';
import { extractFiltersFromXml, extractWorksheetsFromXml } from '../src/lib/filterExtractor';
import { extractSqlFromXml } from '../src/lib/sqlExtractor';
import { auditWorkbook } from '../src/lib/audit';
import { bracketRefs, showTableCounts } from '../src/lib/migrationBrief';

const FILE = 'table-count-and-blend.twb';
const xml = fs.readFileSync(path.join(__dirname, 'fixtures', FILE), 'utf8');
const result = extractFromXml(xml, FILE);
result.worksheets = extractWorksheetsFromXml(xml, FILE);
const audit = auditWorkbook({ result, filters: extractFiltersFromXml(xml, FILE), sql: extractSqlFromXml(xml, FILE) });
const calc = (name: string) => result.fields.find((f) => f.field_name === name)!;
const dead = (datasource: string) => audit.dead.filter((d) => d.datasource === datasource);

describe('the row count Tableau generates for a table', () => {
  it('is not in the list of columns, whether a formula uses it or nothing does', () => {
    expect(result.allColumns.filter((c) => c.internal_name.includes('__tableau_internal_object_id__'))).toEqual([]);
    expect(result.allColumns.filter((c) => c.datatype === 'table')).toEqual([]);
    expect(result.allColumns.map((c) => c.name)).not.toContain('Returns');
  });

  it('leaves a real field with the same name as the table in the list', () => {
    const orders = result.allColumns.filter((c) => c.datasource === 'Orders Model' && c.name === 'Orders');
    expect(orders).toHaveLength(1);
    expect(orders[0].internal_name).toBe('[orders_n]');
    expect(orders[0].datatype).toBe('integer');
  });

  it('is named apart from the fields a formula depends on', () => {
    const f = calc('Orders Per Id');
    expect(f.formula).toBe('COUNT([Orders]) / COUNTD([Order Id])');
    expect(f.ingredients).toEqual(['Order Id']);
    expect(f.table_row_counts).toEqual(['Orders']);
  });

  it('is not counted as a raw field', () => {
    expect(result.rawFields).toEqual(['Amount', 'Order Id', 'Target Amount']);
    expect(result.stats.raw_fields).toBe(3);
  });

  it('is not listed by the audit as an unused column', () => {
    const names = dead('Orders Model').map((d) => d.name);
    expect(names).not.toContain('Returns');
    expect(audit.dead.filter((d) => d.name === 'Returns')).toEqual([]);
  });

  it('does not make a real field of the same name look used, and does not call it a mention in a comment', () => {
    // "Orders Per Id" is on a worksheet and counts the rows of the table Orders. The field Orders
    // (orders_n) is used by nothing.
    const orders = dead('Orders Model').find((d) => d.name === 'Orders');
    expect(orders).toBeDefined();
    expect(orders!.kind).toBe('column');
    expect(orders!.confidence).toBe('unused');
  });

  it('is left out of the count the unused share is taken from', () => {
    // 14 columns and calculations of the data sources and 1 parameter; 7 of them unused.
    expect(result.allColumns).toHaveLength(14);
    expect(audit.dead).toHaveLength(7);
    expect(audit.dead_weight_pct).toBe(47);
  });
});

describe('Measure Names, which Tableau generates and the file stores as a column once it has aliases', () => {
  it('is in the file of both data sources, and a sheet filters on it in one', () => {
    expect(xml.match(/<column [^>]*name='\[:Measure Names\]'/g)).toHaveLength(2);
    const filters = extractFiltersFromXml(xml, FILE).filters.map((f) => f.field);
    expect(filters).toEqual(['Measure Names']);
  });

  it('is not in the list of columns', () => {
    expect(result.allColumns.filter((c) => c.internal_name === '[:Measure Names]')).toEqual([]);
    expect(result.allColumns.map((c) => c.name).filter((n) => /measure names/i.test(n))).toEqual([]);
  });

  it('is not listed as unused, where a sheet filters on it and where nothing uses it', () => {
    expect(audit.dead.filter((d) => /measure names/i.test(d.name))).toEqual([]);
  });
});

describe('a field of another data source in a formula (a blend)', () => {
  it('is one dependency: the data source in front of it is not a field', () => {
    const f = calc('Gap');
    expect(f.ingredients).toEqual(['Amount', 'Target Amount']);
    for (const g of result.fields) {
      expect(g.ingredients).not.toContain('federated.om1');
      expect(g.ingredients).not.toContain('Orders Model');
    }
    expect(result.rawFields).not.toContain('federated.om1');
  });

  it('shows the data source by its caption and the field by its caption in that data source', () => {
    // Both data sources store a column named amount. In Targets it is shown as Target Amount, in
    // Orders Model as Amount. The name after the data source belongs to Orders Model.
    expect(calc('Gap').formula).toBe('SUM([Target Amount]) - SUM([Orders Model].[Amount])');
  });

  it('does not turn the data source in front of the field into a mention in a comment', () => {
    // Targets has an unused column that is shown as "Orders Model", the caption of the other data source.
    const col = dead('Targets').find((d) => d.name === 'Orders Model');
    expect(col).toBeDefined();
    expect(col!.confidence).toBe('unused');
  });

  it('keeps the field of the other data source alive', () => {
    expect(dead('Orders Model').map((d) => d.name)).not.toContain('Amount');
    expect(dead('Targets').map((d) => d.name)).toEqual(['Orders Model']);
  });
});

describe('a parameter in a formula nothing uses', () => {
  it('is a parameter dependency, written with its Parameters prefix when a field has the same name', () => {
    const f = calc('Old Rate Calc');
    expect(f.formula).toBe('SUM([Amount]) * [Parameters].[Rate]');
    expect(f.ingredients).toEqual(['Amount']);
    expect(f.parameter_dependencies).toEqual(['Rate']);
  });

  it('does not turn a column of the same name into a mention in a comment', () => {
    const rate = dead('Orders Model').find((d) => d.name === 'Rate');
    expect(rate).toBeDefined();
    expect(rate!.kind).toBe('column');
    expect(rate!.confidence).toBe('unused');
  });
});

describe('custom SQL that quotes a column whose name starts or ends with a bracket', () => {
  it('counts the column as used', () => {
    expect(dead('Ledger').map((d) => d.name)).toEqual(['memo']);
  });
});

describe('the whole unused list of the workbook', () => {
  it('is what a person would write down by hand', () => {
    expect(audit.dead.map((d) => `${d.datasource}: ${d.name} (${d.kind}, ${d.confidence})`)).toEqual([
      'Ledger: memo (column, unused)',
      'Orders Model: Old Rate Calc (calculated, unused)',
      'Orders Model: Orders (column, unused)',
      'Orders Model: Rate (column, unused)',
      'Orders Model: Return Ref (column, unused)',
      'Parameters: Rate (parameter, likely-unused)',
      'Targets: Orders Model (column, unused)',
    ]);
  });
});

describe('names in the text of a calculation the reader knows only by its caption', () => {
  it('tells a counted table from a field and drops the marker and the code of its id', () => {
    const r = bracketRefs('SUM([Sales]) / COUNT([__tableau_internal_object_id__].[Orders_0123456789ABCDEF0123456789ABCDEF])');
    expect(r).toEqual({ fields: ['Sales'], tables: ['Orders'] });
  });

  it('leaves out a name in front of a dot: a data source or Parameters', () => {
    expect(bracketRefs('[Amount] * [Parameters].[Rate]')).toEqual({ fields: ['Amount', 'Rate'], tables: [] });
    expect(bracketRefs('SUM([federated.om1] . [amount]) + [x]')).toEqual({ fields: ['amount', 'x'], tables: [] });
  });

  it('keeps a name that is followed by a dot and no bracket', () => {
    expect(bracketRefs('[Price].5 + [Qty]. ')).toEqual({ fields: ['Price', 'Qty'], tables: [] });
  });

  it('stops at an open bracket that never closes, and at its limit', () => {
    expect(bracketRefs('[a] + [b')).toEqual({ fields: ['a'], tables: [] });
    const many = Array.from({ length: 80 }, (_, i) => `[f${i}]`).join('+');
    expect(bracketRefs(many).fields).toHaveLength(50);
  });
});

describe('a formula the reader has only as the file stores it', () => {
  const ID = '0123456789ABCDEF0123456789ABCDEF';
  const M = '[__tableau_internal_object_id__]';

  it('is printed with the table name in place of the marker and the code', () => {
    expect(showTableCounts(`SUM([amount]) / COUNT(${M}.[Orders_${ID}])`)).toBe('SUM([amount]) / COUNT([Orders])');
    expect(showTableCounts(`COUNT(${M}.[orders.csv_${ID.toLowerCase()}]) + COUNT(${M} . [Returns_${ID}]) - 1`)).toBe('COUNT([orders.csv]) + COUNT([Returns]) - 1');
    expect(showTableCounts(`COUNT(${M}.\n  [Orders_${ID}])`)).toBe('COUNT([Orders])');
    expect(showTableCounts(`COUNT(${M}.[Orders])`)).toBe('COUNT([Orders])');
  });

  it('is returned as it is when it holds no table row count', () => {
    for (const text of ['', 'SUM([amount])', '[Parameters].[Rate] * [federated.om1].[amount]', '__tableau_internal_object_id__']) {
      expect(showTableCounts(text)).toBe(text);
    }
  });

  it('leaves what it cannot read as a table row count', () => {
    for (const text of [
      `${M} + 1`, // no second group
      `${M}.5`, // a dot and no group
      `COUNT(${M}.[Orders_${ID}`, // the group never closes
      `COUNT(${M}.[])`, // no id
      `COUNT(${M}${' '.repeat(80)}.[Orders_${ID}])`, // more blanks than a formula holds between the two
    ]) {
      expect(showTableCounts(text)).toBe(text);
    }
    // One it can read after one it cannot.
    expect(showTableCounts(`${M} + COUNT(${M}.[Orders_${ID}])`)).toBe(`${M} + COUNT([Orders])`);
  });

  it('keeps an id that is only a code, as the calculation tools do, and takes a name when it is given one', () => {
    expect(showTableCounts(`COUNT(${M}.[_${ID}])`)).toBe(`COUNT([_${ID}])`);
    expect(showTableCounts(`COUNT(${M}.[_${ID}])`, (id) => (id === '_' + ID ? 'Custom SQL Query' : id))).toBe('COUNT([Custom SQL Query])');
    expect(bracketRefs(`COUNT(${M}.[_${ID}])`).tables).toEqual(['_' + ID]);
  });

  it('stays linear on a long run of markers', () => {
    const text = (M + ' ').repeat(20000) + `${M}.[Orders_${ID}]`;
    const started = Date.now();
    const out = showTableCounts(text);
    expect(out.endsWith(' [Orders]')).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
