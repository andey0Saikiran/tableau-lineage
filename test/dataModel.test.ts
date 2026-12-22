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
});
