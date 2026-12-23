import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { extractActionsFromXml, extractInteractionsFromXml } from '../src/lib/interactions';
import { extractLayoutFromXml } from '../src/lib/layoutExtractor';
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
    expect(a.url).toBe('https://example.com/region/<Region>');
    expect(a.urlInserts).toEqual(['Region']);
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

describe('action attributes the file stores', () => {
  const attrsXml = read('actions-attrs.twb');
  const real = extractLayoutFromXml(attrsXml, 'attrs');
  const acts = extractActionsFromXml(attrsXml, real);
  const named = (caption: string) => {
    const a = acts.find((x) => x.caption === caption);
    if (!a) throw new Error(`no action ${caption}`);
    return a;
  };

  it('keeps the source field, aggregation and cleared value of a parameter action', () => {
    const a = named('Pick region');
    expect(a.kind).toBe('parameter');
    expect(a.parameter).toBe('Chosen Region');
    expect(a.sourceField).toBe('Region');
    expect(a.fields).toEqual(['Region']);
    expect(a.aggregation).toBe('max');
    expect(a.onClear).toBe('set-value');
    expect(a.onClearValue).toBe('s:LROOT:All');
  });

  it('leaves the parameter action fields null when the file stores none', () => {
    const a = named('Bare parameter action');
    expect(a.sourceField).toBeNull();
    expect(a.aggregation).toBeNull();
    expect(a.onClear).toBeNull();
    expect(a.onClearValue).toBeNull();
  });

  it('names the web page zone a URL action loads into, and its menu caption', () => {
    const a = named('Open page');
    expect(a.urlActionType).toBe('specific-zone');
    expect(a.urlTargetZone).toBe('9');
    expect(a.urlTargetSlot).toBe('web-https-example-com');
    expect(a.urlTargetNote ?? null).toBeNull();
    expect(a.linkCaption).toBe('Show page');
  });

  it('says so when the target zone is not in the layout or the source dashboard is unknown', () => {
    expect(named('Open page missing zone').urlTargetSlot ?? null).toBeNull();
    expect(named('Open page missing zone').urlTargetNote).toContain('Zone 77 is not in');
    expect(named('Open from data source').urlTargetNote).toContain('no source dashboard');
  });

  it('reads a browser URL action without a target zone', () => {
    const a = named('Open in browser');
    expect(a.urlActionType).toBe('browser');
    expect(a.urlTargetZone).toBeNull();
    expect(a.linkCaption).toBeNull();
  });

  it('reports auto-clear as stored: true, false, or null when absent', () => {
    expect(named('Cross filter').autoClear).toBe(true);
    expect(named('Cross filter kept').autoClear).toBe(false);
    expect(named('Cross filter silent').autoClear).toBeNull();
    expect(named('Old style link filter').autoClear).toBe(true);
  });

  it('reads what a set action stores about add or remove, and nothing else', () => {
    expect(named('Update set').addOrRemove).toBe('assign');
    expect(named('Update set').fields).toEqual([]);
    expect(named('Update set no mode').addOrRemove).toBeNull();
  });

  it('carries the source dashboard on every action kind, including the old tsl link form', () => {
    for (const caption of ['Pick region', 'Open page', 'Cross filter', 'Old style link filter', 'Update set', 'Go detail']) {
      expect(named(caption).sourceDashboard).toBe(caption === 'Old style link filter' ? 'Detail' : 'Overview');
    }
    expect(named('Open from data source').sourceDashboard).toBeNull();
    expect(named('Open from data source').sourceDashboardsInferred).toBeUndefined();
  });

  it('infers the dashboards a sheet-only source sits on, and labels them as inferred', () => {
    const noDash = `<workbook><worksheets><worksheet name="A"/><worksheet name="B"/></worksheets>
      <actions><action caption="Hi" name="[1]"><activation type="on-hover"/><source type="sheet" worksheet="A"/>
      <command command="tsc:brush"><param name="target" value="B"/></command></action></actions>
      <dashboards><dashboard name="D1"><zones><zone id="1" name="A" x="0" y="0" w="50000" h="100000"/></zones></dashboard>
      <dashboard name="D2"><zones><zone id="1" name="B" x="0" y="0" w="50000" h="100000"/></zones></dashboard></dashboards></workbook>`;
    const a = extractActionsFromXml(noDash, extractLayoutFromXml(noDash, 'x'))[0];
    expect(a.sourceDashboard).toBeNull();
    expect(a.sourceDashboardsInferred).toEqual(['D1']);
  });
});

describe('long and hostile exclude lists', () => {
  const sheetNames = Array.from({ length: 60 }, (_, i) => `Sheet number ${i + 1}, part of group`);
  const zones = sheetNames
    .map((n, i) => `<zone id="${i + 2}" name="${n}" x="0" y="${i * 1000}" w="100000" h="1000"/>`)
    .join('');
  const wb = (exclude: string, extraActions = 1) => `<workbook><worksheets>${sheetNames
    .map((n) => `<worksheet name="${n}"/>`)
    .join('')}</worksheets><actions>${Array.from({ length: extraActions }, (_, k) => `<action caption="A${k}" name="[${k}]"><activation type="on-select"/><source dashboard="Big" type="sheet" worksheet="${sheetNames[0]}"/><command command="tsc:tsl-filter"><param name="exclude" value="${exclude}"/><param name="target" value="Big"/></command></action>`).join('')}</actions><dashboards><dashboard name="Big"><zones><zone id="1" type-v2="layout-flow" param="vert" x="0" y="0" w="100000" h="100000">${zones}</zone></zones></dashboard></dashboards></workbook>`;

  it('keeps every excluded sheet of a list longer than 1000 characters, names with commas included', () => {
    const exclude = sheetNames.slice(0, 55).join(',');
    expect(exclude.length).toBeGreaterThan(1000);
    const xmlBig = wb(exclude);
    const a = extractActionsFromXml(xmlBig, extractLayoutFromXml(xmlBig, 'x'))[0];
    expect(a.excludedTargetWorksheets).toEqual(sheetNames.slice(0, 55));
    expect(a.targetWorksheets).toEqual(sheetNames.slice(55));
  });

  it('finishes a hostile list of commas and look-alike names quickly', () => {
    const hostile = ','.repeat(40000) + sheetNames[3] + ',' + 'Sheet number 9'.repeat(2000);
    const xmlHostile = wb(hostile, 200);
    const started = Date.now();
    const l = extractLayoutFromXml(xmlHostile, 'x');
    const list = extractActionsFromXml(xmlHostile, l);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(list[0].excludedTargetWorksheets).toEqual([sheetNames[3]]);
  });
});

describe('inserts inside a URL', () => {
  const text = read('w2-stubs-urls.twb');
  const lay = extractLayoutFromXml(text, 'w2');

  it('replaces each field and parameter insert in a URL action with its caption and lists them', () => {
    const a = extractActionsFromXml(text, lay)[0];
    expect(a.url).toBe('https://example.com/track/<Track Link>?q=<Page Link>&x=<[federated.sales1].[Missing_Col]>');
    expect(a.urlInserts).toEqual(['Track Link', 'Page Link']);
  });

  it('does the same for a web page object and keeps one it cannot resolve as stored', () => {
    const web = lay.dashboards[0].objects.find((o) => o.kind === 'web');
    expect(web?.url).toBe('<Page Link>/<Track Link>/<[federated.sales1].[Nope]>');
    expect(web?.urlInserts).toEqual(['Page Link', 'Track Link']);
  });

  it('does the same for the link of an image object', () => {
    const withImage = text.replace(
      "type-v2='web' w='100000' x='0' y='50000' />",
      "type-v2='web' w='50000' x='0' y='50000' /><zone h='50000' id='10' param='logo.png' type-v2='bitmap' url='https://example.com/&lt;[Parameters].[Parameter 1]&gt;' w='50000' x='50000' y='50000' />",
    );
    expect(withImage).not.toBe(text);
    const img = extractLayoutFromXml(withImage, 'w2').dashboards[0].objects.find((o) => o.kind === 'image');
    expect(img?.url).toBe('https://example.com/<Page Link>');
    expect(img?.urlInserts).toEqual(['Page Link']);
    const plain = extractLayoutFromXml(withImage.replace('https://example.com/&lt;[Parameters].[Parameter 1]&gt;', 'https://example.com/a'), 'w2').dashboards[0].objects.find((o) => o.kind === 'image');
    expect(plain?.url).toBe('https://example.com/a');
    expect(plain?.urlInserts).toBeUndefined();
  });

  it('stays fast on a text with many "<[" and no closing "]>"', () => {
    const bomb = '<['.repeat(100000);
    const t0 = Date.now();
    const doc = text.replace('https://example.com/track/', bomb.split('<').join('&lt;'));
    extractActionsFromXml(doc, lay);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});
