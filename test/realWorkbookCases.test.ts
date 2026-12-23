// Cases that only turned up when the extractors were run over a few hundred
// real workbooks. Each test names what went wrong before the fix.

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { buildFieldIndex, buildInstanceIndex, parseFieldRef, parseRoot, resolveField } from '../src/lib/xmlHelpers';
import { extractWorksheetSpecsFromXml, fieldLabel } from '../src/lib/worksheetSpec';
import { extractActionsFromXml } from '../src/lib/interactions';
import { extractFromXml } from '../src/lib/extractor';
import { extractFiltersFromXml, extractWorksheetsFromXml } from '../src/lib/filterExtractor';
import { extractSqlFromXml } from '../src/lib/sqlExtractor';
import { auditWorkbook } from '../src/lib/audit';
import { makeDashboard, makeVariant, makeCanvas, makeWorkbookLayout } from './helpers/layoutFactory';

const fixture = (file: string) => fs.readFileSync(path.join(__dirname, 'fixtures', file), 'utf8');

describe('the row count Tableau generates for a table', () => {
  const xml = fixture('spec-generated.twb');
  const REF = '[federated.r1].[__tableau_internal_object_id__].[cnt:recipes.csv_0123456789ABCDEF0123456789ABCDEF:qk]';

  it('does not mistake the object marker for a data source', () => {
    const parsed = parseFieldRef(REF);
    expect(parsed.tableCount).toBe(true);
    expect(parsed.datasource).toBe('federated.r1');
    expect(parsed.column).toBe('recipes.csv_0123456789ABCDEF0123456789ABCDEF');
  });

  it('names the table by its caption, not by an id ending in a 32-character code', () => {
    const index = buildFieldIndex(parseRoot(xml));
    const resolved = resolveField(parseFieldRef(REF), index);
    expect(resolved.field).toBe('recipes.csv');
    expect(resolved.tableCount).toBe(true);
    expect(resolved.datasourceLabel).toBe('Recipes');
  });

  it('still gives a readable name when the file lists no such table', () => {
    const index = buildFieldIndex(parseRoot('<workbook><datasources/></workbook>'));
    expect(resolveField(parseFieldRef(REF), index).field).toBe('recipes.csv');
  });

  it('finds the instance although its name is written with two bracket groups', () => {
    const instances = buildInstanceIndex(parseRoot(xml));
    const hit = instances.get('federated.r1')?.get('cnt:recipes.csv_0123456789ABCDEF0123456789ABCDEF:qk');
    expect(hit?.derivation).toBe('Count');
    expect(hit?.column).toBe('recipes.csv_0123456789ABCDEF0123456789ABCDEF');
  });

  it('reads the sheet as COUNT of the table, marked as generated, with a note', () => {
    const spec = extractWorksheetSpecsFromXml(xml)[0];
    const count = spec.cols.fields[0];
    expect(fieldLabel(count)).toBe('COUNT(recipes.csv)');
    expect(count.source).toBe('generated');
    expect(count.pill).toBe('continuous');
    expect(spec.notes).toContain('COUNT(recipes.csv) is the row count Tableau generates for the table recipes.csv.');
    expect(spec.chartGuess.type).toBe('bar chart');
  });
});

describe('a set used on a sheet', () => {
  it('is named by its caption and marked as a set or group, not as unknown', () => {
    const spec = extractWorksheetSpecsFromXml(fixture('spec-generated.twb'))[0];
    const color = spec.panes[0].encodings.find((e) => e.channel === 'color')?.field;
    expect(color?.field).toBe('Top Cuisines');
    expect(color?.source).toBe('set-or-group');
    expect(color?.derivation).toBe('InOut');
  });
});

describe('action shapes from older workbooks', () => {
  const xml = fixture('actions-legacy.twb');
  const actions = extractActionsFromXml(xml);

  it('keeps the target of a filter action that carries both a command and a tsl: link', () => {
    const a = actions[0];
    expect(a.kind).toBe('filter');
    expect(a.command).toBe('tsc:tsl-filter');
    expect(a.targetWorksheets).toEqual(['By Year']);
    expect(a.sourceScope).toBe('datasource');
  });

  it('reads the fields of a percent-encoded tsl: link', () => {
    expect(actions[0].fields).toEqual(['Sales Country']);
    expect(actions[1].fields).toEqual(['Sales Country']);
  });

  it('takes the target of a link-only filter action from the link itself', () => {
    const a = actions[1];
    expect(a.kind).toBe('filter');
    expect(a.command).toBeNull();
    expect(a.targetWorksheets).toEqual(['By Quarter']);
    expect(a.trigger).toBe('select');
  });

  it('reads an action element that sits behind a feature-flag prefix', () => {
    expect(actions).toHaveLength(3);
    expect(actions[2].kind).toBe('highlight');
    expect(actions[2].caption).toBe('Flagged highlight');
    expect(actions[2].trigger).toBe('hover');
  });

  it('resolves a link target that is a dashboard to that dashboard\'s sheets', () => {
    const canvas = makeCanvas(1000, 800, 'fixed');
    const variant = makeVariant(canvas, [
      { kind: 'sheet', label: 'Summary', x: 0, y: 0, w: 500, h: 800 },
      { kind: 'sheet', label: 'By Year', x: 500, y: 0, w: 500, h: 800 },
    ]);
    const layout = makeWorkbookLayout([makeDashboard('By Quarter', variant)]);
    const a = extractActionsFromXml(xml, layout)[1];
    expect(a.targetDashboard).toBe('By Quarter');
    expect(a.targetWorksheets).toEqual(['Summary', 'By Year']);
  });

  it('survives a stray percent sign in a link', () => {
    const odd = xml.replace('tsl:By%20Quarter?', 'tsl:100%25%20of%Z?');
    expect(() => extractActionsFromXml(odd)).not.toThrow();
  });
});

// A data source built on a file lists the file's columns first, by their names in the file, and
// only then its own element for a column the author renamed. Before the fix the first one won, so
// 717 columns in 283 real workbooks were listed as unused under a name no worksheet uses.
describe('a column the author renamed, on a data source built on a file', () => {
  const xml = fixture('renamed-file-columns.twb');
  const result = extractFromXml(xml, 'renamed-file-columns.twb');
  result.worksheets = extractWorksheetsFromXml(xml, 'renamed-file-columns.twb');
  const audit = auditWorkbook({
    result,
    filters: extractFiltersFromXml(xml, 'renamed-file-columns.twb'),
    sql: extractSqlFromXml(xml, 'renamed-file-columns.twb'),
  });
  const shop = result.allColumns.filter((c) => c.datasource === 'Shop');
  const dead = audit.dead.map((d) => `${d.datasource}: ${d.name}`);

  it('is listed once, under the name Tableau shows, with the role and the hidden flag of the data source', () => {
    expect(shop.find((c) => c.name === 'Sold On')).toEqual({
      name: 'Sold On',
      internal_name: '[sold_on]',
      datasource: 'Shop',
      datatype: 'date',
      role: 'dimension',
      hidden: false,
      is_calculated: false,
    });
    expect(shop.find((c) => c.name === 'Old Code')?.hidden).toBe(true);
    expect(shop.map((c) => c.name)).not.toContain('sold_on');
    expect(shop.map((c) => c.name)).not.toContain('net_amt');
    expect(shop.map((c) => c.name)).not.toContain('legacy_code');
  });

  it('keeps a column the data source says nothing about under its name in the file', () => {
    expect(shop.find((c) => c.name === 'channel')?.internal_name).toBe('channel');
    expect(shop.find((c) => c.name === 'buyer_name')?.internal_name).toBe('buyer_name');
  });

  it('is not called unused when a worksheet or a used calculation names it', () => {
    expect(dead).not.toContain('Shop: Sold On');
    expect(dead).not.toContain('Shop: sold_on');
    expect(dead).not.toContain('Shop: Net Amount');
    expect(dead).not.toContain('Shop: net_amt');
    expect(dead).not.toContain('Shop: channel');
  });

  it('is called unused under its display name when nothing uses it', () => {
    expect(dead).toContain('Shop: Old Code');
    expect(dead).not.toContain('Shop: legacy_code');
    expect(dead).toContain('Shop: buyer_name');
    expect(audit.dead.find((d) => d.name === 'Old Code')?.hidden).toBe(true);
  });

  it('does not list the row count Tableau generates for a table as a column, used or not', () => {
    expect(result.allColumns.filter((c) => c.internal_name.includes('__tableau_internal_object_id__'))).toEqual([]);
    expect(shop.map((c) => c.name)).not.toContain('buyers.csv');
    expect(dead).not.toContain('Shop: buyers.csv');
    expect(dead).not.toContain('Shop: Sales');
  });
});

describe('stored SQL that names a renamed column by its database name', () => {
  const xml = fixture('renamed-file-columns.twb');
  const result = extractFromXml(xml, 'renamed-file-columns.twb');
  result.worksheets = extractWorksheetsFromXml(xml, 'renamed-file-columns.twb');
  const audit = auditWorkbook({ result, filters: null, sql: extractSqlFromXml(xml, 'renamed-file-columns.twb') });
  const dead = audit.dead.filter((d) => d.datasource === 'Warehouse').map((d) => d.name);

  it('counts the column as used, as it does for a column that was not renamed', () => {
    expect(dead).not.toContain('Stock Id');
    expect(dead).not.toContain('On Hand');
  });

  it('still lists a column the SQL does not name', () => {
    expect(dead).toEqual(['Shelf']);
  });
});

describe('a formula that counts the rows of a table', () => {
  const result = extractFromXml(fixture('renamed-file-columns.twb'), 'renamed-file-columns.twb');
  const calc = (name: string) => result.fields.find((f) => f.field_name === name)!;

  it('reads the two bracket groups as one reference, to the table as Tableau names it', () => {
    const f = calc('Average Sale');
    expect(f.formula).toBe('SUM([Net Amount]) / COUNT([Sales])');
    expect(f.table_row_counts).toEqual(['Sales']);
  });

  it('does not list the table among the fields the formula depends on', () => {
    expect(calc('Average Sale').ingredients).toEqual(['Net Amount']);
    expect(calc('Unknown Table Rows').ingredients).toEqual([]);
  });

  it('gives no dependency that is a marker or an id ending in a 32-character code', () => {
    for (const f of result.fields) {
      expect(f.formula).not.toContain('__tableau_internal_object_id__');
      for (const name of f.ingredients) {
        expect(name).not.toBe('__tableau_internal_object_id__');
        expect(name).not.toMatch(/_[0-9A-F]{32}$/);
      }
    }
    expect(result.rawFields).toEqual(['Net Amount']);
  });

  it('names a table the file does not describe by its id without the code', () => {
    const f = calc('Unknown Table Rows');
    expect(f.formula).toBe('COUNT([returns.csv])');
    expect(f.table_row_counts).toEqual(['returns.csv']);
  });

  it('does not count a table that is only named inside a comment', () => {
    const f = calc('Rows Noted');
    expect(f.formula).toBe('1 // COUNT([buyers.csv])');
    expect(f.ingredients).toEqual([]);
    expect(f.table_row_counts).toBeUndefined();
  });

  it('leaves the key out of a calculation that counts no table', () => {
    const plain = extractFromXml(fixture('spec-sheets.twb'), 'spec-sheets.twb');
    for (const f of plain.fields) expect('table_row_counts' in f).toBe(false);
  });
});
