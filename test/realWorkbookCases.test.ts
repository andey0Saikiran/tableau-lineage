// Cases that only turned up when the extractors were run over a few hundred
// real workbooks. Each test names what went wrong before the fix.

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { buildFieldIndex, buildInstanceIndex, parseFieldRef, parseRoot, resolveField } from '../src/lib/xmlHelpers';
import { extractWorksheetSpecsFromXml, fieldLabel } from '../src/lib/worksheetSpec';
import { extractActionsFromXml } from '../src/lib/interactions';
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
