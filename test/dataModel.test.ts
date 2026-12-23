import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { extractDataModelFromXml } from '../src/lib/dataModel';

const read = (f: string) => fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8');
const only = (f: string) => {
  const m = extractDataModelFromXml(read(f));
  expect(m.datasources).toHaveLength(1);
  return m.datasources[0];
};

describe('data model', () => {
  it('lists two joined tables with a readable join condition, and skips Parameters', () => {
    const ds = only('model-joined.twb');
    expect(ds.label).toBe('Shop Data');
    expect(ds.published).toBe(false);
    expect(ds.tables.map((t) => t.name)).toEqual(['Orders', 'Returns']);
    expect(ds.tables[0].physical).toBe('[dbo].[orders]');
    expect(ds.tables[0].connection).toBe('warehouse-db');
    expect(ds.joins).toEqual([
      { type: 'inner', on: '[Orders].[id] = [Returns].[order_id]', tables: ['Orders', 'Returns'] },
    ]);
  });

  it('flags a Custom SQL table with no physical name', () => {
    const ds = only('model-custom-sql.twb');
    expect(ds.tables).toEqual([{ name: 'Custom SQL Query', physical: null, connection: 'postgres', customSql: true }]);
  });

  it('lists no tables for a published data source and says why', () => {
    const ds = only('model-published.twb');
    expect(ds.published).toBe(true);
    expect(ds.tables).toEqual([]);
    expect(ds.notes).toContain('Published data source: its tables and joins live on the server, not in this file.');
  });

  it('reads relationships from the logical model, with the tables each side names', () => {
    const ds = only('model-objectgraph.twb');
    expect(ds.tables.map((t) => t.name)).toEqual(['Customers.csv', 'Orders.csv']);
    expect(ds.relationships).toEqual([
      { left: 'Customers.csv', right: 'Orders.csv', on: '[customer_id] = [cust_id]' },
    ]);
  });

  it('reads feature-flag-prefixed relation and object-graph elements without double counting', () => {
    const ds = only('model-fcp.twb');
    expect(ds.tables.map((t) => t.name)).toEqual(['Parts.csv', 'Suppliers.csv']);
    expect(ds.relationships).toEqual([{ left: 'Parts.csv', right: 'Suppliers.csv', on: '[supplier] = [id]' }]);
  });

  it('records the member tables of a union and notes it', () => {
    const ds = only('model-union.twb');
    expect(ds.unions).toEqual(['Jan.csv', 'Feb.csv']);
    expect(ds.tables.map((t) => t.name)).toEqual(['Jan.csv', 'Feb.csv']);
    expect(ds.notes.some((n) => n.includes('union'))).toBe(true);
  });

  it('caps tables at 200 and says so', () => {
    const rels = Array.from({ length: 205 }, (_, i) => `<relation name='T${i}' table='[T${i}]' type='table'/>`).join('');
    const xml = `<workbook><datasources><datasource name='federated.x'><connection class='federated'>${rels}</connection></datasource></datasources></workbook>`;
    const ds = extractDataModelFromXml(xml).datasources[0];
    expect(ds.tables).toHaveLength(200);
    expect(ds.notes).toContain('5 more tables were left out after the first 200.');
  });

  describe('columns', () => {
    const cols = only('model-columns.twb').columns ?? [];
    const col = (n: string) => {
      const c = cols.find((x) => x.name === n);
      if (!c) throw new Error(`no column ${n}`);
      return c;
    };

    it('gives caption, local name, database name, table, type and role for each stored column', () => {
      expect(col('region_name')).toMatchObject({
        caption: 'Region',
        remoteName: 'region_name',
        table: 'Orders',
        datatype: 'string',
        role: 'dimension',
        type: 'nominal',
        isCalculation: false,
        isParameter: false,
      });
      expect(col('amount')).toMatchObject({ caption: 'Amount', remoteName: 'amount', role: 'measure', datatype: 'real' });
    });

    it('leaves the database name and table null for a calculation, and never invents them', () => {
      expect(col('Double Amount')).toMatchObject({ caption: null, remoteName: null, table: null, isCalculation: true });
    });

    it('keeps member aliases as stored, and omits the field when there are none', () => {
      expect(col('stage').aliases).toEqual([
        { member: '"I"', alias: 'Early (I)' },
        { member: '"II"', alias: 'Late (II)' },
      ]);
      expect(col('amount').aliases).toBeUndefined();
    });

    it('marks the data source copy of a parameter', () => {
      expect(col('Parameter 1').isParameter).toBe(true);
      expect(col('Parameter 1').caption).toBe('Region');
    });

    it('treats columns named constructor and __proto__ like any other', () => {
      expect(col('constructor')).toMatchObject({ remoteName: 'constructor', role: 'dimension' });
      expect(col('__proto__')).toMatchObject({ remoteName: '__proto__', role: 'dimension' });
    });

    it('does not list capability records as columns', () => {
      expect(cols.map((c) => c.name)).not.toContain('');
      expect(cols).toHaveLength(9);
    });

    it('stops at the ceiling and says so', () => {
      const rows = Array.from({ length: 5003 }, (_, i) => `<column name='[c${i}]' datatype='string' role='dimension' type='nominal'/>`).join('');
      const xml = `<workbook><datasources><datasource name='federated.x'><connection class='federated'/>${rows}</datasource></datasources></workbook>`;
      const ds = extractDataModelFromXml(xml).datasources[0];
      expect(ds.columns).toHaveLength(5000);
      expect(ds.notes.join(' ')).toContain('3 more columns');
    });
  });

  describe('role and type from the worksheet dependency stubs', () => {
    const ds = () => only('w2-stubs-urls.twb');
    const col = (name: string) => {
      const c = ds().columns?.find((x) => x.name === name);
      if (!c) throw new Error(`no column ${name}`);
      return c;
    };

    it('fills a missing role and type from the stubs of the worksheets', () => {
      expect(col('Category')).toMatchObject({ role: 'dimension', type: 'nominal', datatype: 'string' });
      expect(col('Sales')).toMatchObject({ role: 'measure', type: 'quantitative', datatype: 'real' });
    });

    it('keeps what the data source itself stores, even when a stub says otherwise', () => {
      expect(col('Profit').role).toBe('dimension');
      expect(col('Profit').type).toBe('quantitative');
    });

    it('keeps the most common value when stubs disagree, and a column named constructor works', () => {
      expect(col('Region')).toMatchObject({ role: 'dimension', type: 'nominal' });
      expect(col('constructor')).toMatchObject({ role: 'dimension' });
    });

    it('leaves a column no stub mentions as not stored', () => {
      expect(col('Unused')).toMatchObject({ role: null, type: null, datatype: 'string' });
    });
  });
});

describe('a logical table shown under another name than the table it holds', () => {
  const m = extractDataModelFromXml(read('renamed-file-columns.twb'));
  const shop = m.datasources.find((d) => d.label === 'Shop')!;

  it('is one entry, not two: the table by the name the column list uses, with the logical name on it', () => {
    expect(shop.tables).toEqual([
      { name: 'sales.csv', physical: '[sales#csv]', connection: 'shop files', customSql: false, logicalTable: 'Sales' },
      { name: 'buyers.csv', physical: '[buyers#csv]', connection: 'shop files', customSql: false },
    ]);
  });

  it('names the relationship ends as Tableau shows them', () => {
    expect(shop.relationships).toEqual([{ left: 'Sales', right: 'buyers.csv', on: '[buyer_ref] = [buyer_name]' }]);
  });

  it('does not list the row count Tableau generates for a table as a column of the data', () => {
    const names = (shop.columns ?? []).map((c) => c.name);
    expect(names).toEqual(['sold_on', 'net_amt', 'channel', 'buyer_ref', 'legacy_code', 'Calculation_901', 'Calculation_902', 'Calculation_903']);
    for (const c of shop.columns ?? []) {
      expect(c.name).not.toContain('__tableau_internal_object_id__');
      expect(c.datatype).not.toBe('table');
    }
  });

  it('names the table of a column that an extract stores under the logical table\'s id', () => {
    const col = (shop.columns ?? []).find((c) => c.name === 'buyer_ref');
    expect(col?.table).toBe('sales.csv');
    expect(col?.remoteName).toBe('buyer_ref');
    for (const c of shop.columns ?? []) expect(c.table ?? '').not.toMatch(/_[0-9A-F]{32}$/);
  });

  it('keeps one entry per table when the logical name is the same as the table name', () => {
    const ds = only('model-fcp.twb');
    expect(ds.tables.map((t) => t.name)).toEqual(['Parts.csv', 'Suppliers.csv']);
    for (const t of ds.tables) expect('logicalTable' in t).toBe(false);
  });
});
