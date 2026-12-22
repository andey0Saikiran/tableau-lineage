import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { extractActionsFromXml, extractInteractionsFromXml } from '../src/lib/interactions';
import { readTwbXml } from '../src/lib/extractor';
import { extractDataModelFromTwbx, extractDataModelFromXml } from '../src/lib/dataModel';
import { makeCanvas, makeDashboard, makeVariant, makeWorkbookLayout } from './helpers/layoutFactory';

const FIXTURES = path.join(__dirname, 'fixtures');
const read = (f: string) => fs.readFileSync(path.join(FIXTURES, f), 'utf8');

function sheet(label: string, i: number) {
  return { label, x: i * 100, y: 0, w: 100, h: 100 };
}

const overview = makeDashboard(
  'Overview',
  makeVariant(makeCanvas(1000, 800), ['Revenue by Region', 'Sales, Net', 'Trend'].map(sheet)),
);
const detail = makeDashboard('Detail', makeVariant(makeCanvas(1000, 800), [sheet('Detail Table', 0)]));
const layout = makeWorkbookLayout([overview, detail]);

const xml = read('actions-all.twb');
const byCaption = (name: string) => {
  const a = extractActionsFromXml(xml, layout).find((x) => x.caption === name);
  if (!a) throw new Error(`no action ${name}`);
  return a;
};

describe('filter actions', () => {
  it('reads target, exclude and all-fields, and lists the sheets that receive the filter', () => {
    const a = byCaption('Region cross-filter');
    expect(a.kind).toBe('filter');
    expect(a.command).toBe('tsc:tsl-filter');
    expect(a.trigger).toBe('select');
    expect(a.sourceScope).toBe('sheet');
    expect(a.sourceDashboard).toBe('Overview');
    expect(a.sourceWorksheets).toEqual(['Revenue by Region']);
    expect(a.targetDashboard).toBe('Overview');
    expect(a.excludedTargetWorksheets).toEqual(['Revenue by Region']);
    expect(a.targetWorksheets).toEqual(['Sales, Net', 'Trend']);
    expect(a.fields).toEqual([]);
    expect(a.params['special-fields']).toBe('all');
  });

  it('keeps a sheet name that contains a comma whole when excluding', () => {
    const a = byCaption('Comma exclude');
    expect(a.excludedTargetWorksheets).toEqual(['Sales, Net', 'Trend']);
    expect(a.targetWorksheets).toEqual(['Revenue by Region']);
  });

  it('treats a target that is not a dashboard as a single sheet', () => {
    const a = byCaption('Odd command');
    expect(a.kind).toBe('unknown');
    expect(a.command).toBe('x:other');
    expect(a.targetDashboard).toBeNull();
    expect(a.targetWorksheets).toEqual([]);
  });

  it('keeps all exclude parts when the layout does not know the dashboard', () => {
    const a = extractActionsFromXml(xml).find((x) => x.caption === 'Comma exclude');
    expect(a?.targetDashboard).toBeNull();
    expect(a?.targetWorksheets).toEqual(['Overview']);
    expect(a?.params['exclude']).toBe('Sales, Net,Trend');
  });

  it('turns a tsl: link into a filter on the selected fields, using captions', () => {
    const a = byCaption('Filter on fields');
    expect(a.kind).toBe('filter');
    expect(a.command).toBeNull();
    expect(a.fields).toEqual(['Region', 'Category']);
    expect(a.url).toBeNull();
    expect(a.sourceScope).toBe('datasource');
  });
});

describe('other action kinds', () => {
  it('reads a highlight action with its field captions and a hover trigger', () => {
    const a = byCaption('Hover highlight');
    expect(a.kind).toBe('highlight');
    expect(a.trigger).toBe('hover');
    expect(a.fields).toEqual(['Region', 'Category']);
    expect(a.targetDashboard).toBe('Overview');
  });

  it('reads a URL action, its menu trigger and the sheets excluded from the source', () => {
    const a = byCaption('Open docs');
    expect(a.kind).toBe('url');
    expect(a.trigger).toBe('menu');
    expect(a.url).toBe('https://example.com/region/<[federated.shop1].[Region Code]>');
    expect(a.excludedSourceWorksheets).toEqual(['Sales, Net']);
  });

  it('reads go-to-sheet actions aimed at a dashboard and at a worksheet', () => {
    const toDash = byCaption('Go to detail');
    expect(toDash.kind).toBe('go-to-sheet');
    expect(toDash.targetDashboard).toBe('Detail');
    expect(toDash.targetWorksheets).toEqual([]);
    const toSheet = byCaption('Go to sheet');
    expect(toSheet.targetDashboard).toBeNull();
    expect(toSheet.targetWorksheets).toEqual(['Revenue by Region']);
  });

  it('reads a parameter action with resolved captions and the clear option', () => {
    const a = byCaption('Pick top n');
    expect(a.kind).toBe('parameter');
    expect(a.parameter).toBe('Top N');
    expect(a.fields).toEqual(['Region']);
    expect(a.onClear).toBe('do-nothing');
  });

  it('reads a set action with the set name stripped of its data source', () => {
    const a = byCaption('Pick set');
    expect(a.kind).toBe('set');
    expect(a.set).toBe('Region Set');
    expect(a.onClear).toBe('do-nothing');
  });
});

describe('interactions', () => {
  it('skips switched-off actions and says how many', () => {
    const r = extractInteractionsFromXml(xml, layout);
    expect(r.actions.find((a) => a.caption === 'Disabled one')).toBeUndefined();
    expect(r.actions).toHaveLength(10);
    expect(r.notes).toContain('1 action is switched off in the workbook and was left out.');
  });

  it('explains how target sheets are worked out when a filter action exists', () => {
    const r = extractInteractionsFromXml(xml, layout);
    expect(r.notes).toContain(
      "Target sheets are the sheets on the action's target dashboard minus the ones the action excludes.",
    );
  });

  it('returns nothing and no notes for a workbook with no actions', () => {
    const r = extractInteractionsFromXml(read('actions-none.twb'), layout);
    expect(r.actions).toEqual([]);
    expect(r.notes).toEqual([]);
    expect(extractActionsFromXml(read('actions-none.twb'))).toEqual([]);
  });

  it('shows which sheets a dashboard filter reaches and which it does not', () => {
    const dash = makeDashboard(
      'Scope',
      makeVariant(makeCanvas(1000, 800), [
        sheet('Sales', 0),
        sheet('Returns', 1),
        sheet('Notes', 2),
        { kind: 'filter', label: 'Region', field: 'Region', sheet: 'Sales', x: 0, y: 100, w: 100, h: 50 },
        { kind: 'filter', label: 'Year', field: 'Year', sheet: 'Sales', x: 100, y: 100, w: 100, h: 50 },
      ]),
    );
    const r = extractInteractionsFromXml(read('actions-scope.twb'), makeWorkbookLayout([dash]));
    expect(r.filterScopes).toHaveLength(2);
    const region = r.filterScopes.find((s) => s.field === 'Region');
    expect(region?.dashboard).toBe('Scope');
    expect(region?.slot).toBe('filter-region');
    expect(region?.ownerSheet).toBe('Sales');
    expect(region?.appliesTo).toEqual(['Sales', 'Returns']);
    expect(region?.notAppliedTo).toEqual(['Notes']);
    const year = r.filterScopes.find((s) => s.field === 'Year');
    expect(year?.appliesTo).toEqual(['Sales']);
    expect(year?.notAppliedTo).toEqual(['Returns', 'Notes']);
  });
});

describe('every fixture parses', () => {
  const files = [
    ...fs.readdirSync(FIXTURES).filter((f) => /\.twbx?$/.test(f)).map((f) => path.join(FIXTURES, f)),
    path.join(__dirname, '..', 'public', 'demo.twbx'),
  ];
  const empty = makeWorkbookLayout([]);
  for (const file of files) {
    it(`reads ${path.basename(file)} without throwing`, () => {
      const buf = fs.readFileSync(file);
      if (file.endsWith('.twbx')) {
        const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
        expect(() => extractDataModelFromTwbx(ab)).not.toThrow();
        const text = readTwbXml(ab);
        expect(() => extractInteractionsFromXml(text, empty)).not.toThrow();
      } else {
        const text = buf.toString('utf8');
        expect(() => extractDataModelFromXml(text)).not.toThrow();
        expect(() => extractInteractionsFromXml(text, empty)).not.toThrow();
      }
    });
  }
});
