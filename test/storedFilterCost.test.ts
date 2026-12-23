// What reading the worksheet specs costs when a data source stores many filters.
//
// The reader counts the filters of each data source once for the workbook, and every sheet of the data
// source takes its note from that count. This test counts how often the reader looks at a stored filter.
// The count does not depend on the machine, so it also catches a reader that walks the stored filters
// again for every sheet, which a time limit only catches when the walk is slow enough. A ceiling on the
// count catches a reader that compares every stored filter with every other one.

import { describe, expect, it, vi } from 'vitest';

const looks = vi.hoisted(() => ({ count: 0 }));

vi.mock('../src/lib/filterExtractor', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/lib/filterExtractor')>();
  return {
    ...real,
    extractFiltersFromXml: (...args: Parameters<typeof real.extractFiltersFromXml>) => {
      const out = real.extractFiltersFromXml(...args);
      // Every read of a property of a filter that a data source stores is one look.
      const watched = out.filters.map((f) =>
        f.storedOn
          ? new Proxy(f, {
              get(target, key, receiver) {
                looks.count++;
                return Reflect.get(target, key, receiver);
              },
            })
          : f,
      );
      return { ...out, filters: watched };
    },
  };
});

import { extractWorksheetSpecsFromXml } from '../src/lib/worksheetSpec';

/** One data source that stores `filters` filters, and `sheets` worksheets that read it. */
const workbook = (filters: number, sheets: number): string => {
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
  return `<?xml version='1.0' encoding='utf-8' ?><workbook><datasources><datasource caption='Big' inline='true' name='federated.big'><connection class='federated' />${cols}</datasource></datasources><worksheets>${ws}</worksheets></workbook>`;
};

/** How often the reader looks at a stored filter while it reads the specs of such a workbook. */
const looksFor = (filters: number, sheets: number): number => {
  looks.count = 0;
  const specs = extractWorksheetSpecsFromXml(workbook(filters, sheets), 'big.twb');
  expect(specs).toHaveLength(sheets);
  for (const s of specs) expect(s.notes[0]?.startsWith(`The data source Big stores ${filters} data source filters of its own.`)).toBe(true);
  return looks.count;
};

describe('the cost of the notes on stored filters', () => {
  it('looks at each stored filter the same number of times, however many sheets read the data source', () => {
    const filters = 300;
    const onOneSheet = looksFor(filters, 1);
    // The watch works: the reader does look at every stored filter.
    expect(onOneSheet).toBeGreaterThanOrEqual(filters);
    expect(looksFor(filters, 5)).toBe(onOneSheet);
    expect(looksFor(filters, 120)).toBe(onOneSheet);
  });

  it('looks at each stored filter a few times, and no more often when the data source stores more of them', () => {
    const at300 = looksFor(300, 1);
    const at600 = looksFor(600, 1);
    const at1200 = looksFor(1200, 1);
    // The reader reads a handful of properties of each filter, once. Ten looks a filter is the ceiling, so a
    // reader that walks the stored filters twice fails here.
    expect(at300).toBeLessThanOrEqual(10 * 300);
    // The count grows with the number of filters and not with its square.
    expect(at1200 - at600).toBe(2 * (at600 - at300));
  });
});
