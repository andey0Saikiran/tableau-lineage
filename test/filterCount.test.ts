// What the audit counts as one filter in its "No context filters" finding (filterFieldKey).
//
// A field that several sheets filter with different selections is one filter. A run of members is a
// selection as well: the file stores a run of selected members by its first and its last member, on its
// own or beside single members. Another date part, a Top N rule, a condition and a filter set to all
// sheets of the data source are other filters.

import { describe, expect, it } from 'vitest';
import { auditWorkbook } from '../src/lib/audit';
import { extractFromXml } from '../src/lib/extractor';
import { extractFiltersFromXml, extractWorksheetsFromXml, filterFieldKey } from '../src/lib/filterExtractor';

const DS = 'federated.shop';
const FIELDS = ['region', 'city', 'product', 'owner', 'status'];

const col = (field: string, part = 'none', kind = 'nk'): string => `[${DS}].[${part}:${field}:${kind}]`;
const member = (field: string, value: string): string => `<groupfilter function='member' level='[none:${field}:nk]' member='&quot;${value}&quot;' />`;
const run = (field: string, from: string, to: string): string =>
  `<groupfilter from='&quot;${from}&quot;' function='range' level='[none:${field}:nk]' to='&quot;${to}&quot;' />`;
const whole = (field: string): string => `<groupfilter function='level-members' level='[none:${field}:nk]' />`;
const categorical = (column: string, inner: string): string => `<filter class='categorical' column='${column}'>${inner}</filter>`;

/** The sheet keeps the listed members. */
const keeps = (field: string, ...values: string[]): string =>
  categorical(col(field), values.length === 1 ? member(field, values[0]) : `<groupfilter function='union'>${values.map((v) => member(field, v)).join('')}</groupfilter>`);
/** The sheet keeps a run of members, stored by its first and its last member. */
const keepsRun = (field: string, from: string, to: string): string => categorical(col(field), run(field, from, to));
/** The sheet keeps a run of members and one more member. */
const keepsRunAnd = (field: string, from: string, to: string, value: string): string =>
  categorical(col(field), `<groupfilter function='union'>${member(field, value)}${run(field, from, to)}</groupfilter>`);
const keepsAll = (field: string): string => categorical(col(field), whole(field));
const topN = (field: string, count: number, by: string): string =>
  categorical(col(field), `<groupfilter count='${count}' end='top' function='end'><groupfilter direction='DESC' expression='${by}' function='order'>${whole(field)}</groupfilter></groupfilter>`);
const where = (field: string, expression: string): string =>
  categorical(col(field), `<groupfilter expression='${expression}' function='filter'>${whole(field)}</groupfilter>`);
/** The sheet keeps a range of values of the measure. */
const between = (min: number, max: number, included = 'in-range'): string =>
  `<filter class='quantitative' column='${col('amount', 'none', 'qk')}' included-values='${included}'><min>${min}</min><max>${max}</max></filter>`;
/** The sheet excludes the member. */
const excludes = (field: string, value: string): string => categorical(col(field), `<groupfilter function='except'>${whole(field)}${member(field, value)}</groupfilter>`);
/** The sheet hides the member (Tableau's Hide command): stored like an exclude filter, with kind='hide'. */
const hides = (field: string, value: string): string => excludes(field, value).replace("<filter class='categorical'", "<filter class='categorical' kind='hide'");
/** The same filter stored as a context filter. */
const inContext = (filter: string): string => filter.replace("<filter class='categorical'", "<filter class='categorical' context='true'");
const datePart = (part: 'yr' | 'mn', value: string): string =>
  categorical(col('day', part, 'ok'), `<groupfilter function='member' level='[${part}:day:ok]' member='${value}' />`);

const sheet = (name: string, filters: string[], slices: string[] = []): string => `<worksheet name='${name}'><table><view>
    <datasources><datasource caption='Shop' name='${DS}' /></datasources>
    <datasource-dependencies datasource='${DS}'>
      ${FIELDS.map((f) => `<column caption='${f}' datatype='string' name='[${f}]' role='dimension' type='nominal' /><column-instance column='[${f}]' derivation='None' name='[none:${f}:nk]' pivot='key' type='nominal' />`).join('')}
      <column caption='day' datatype='date' name='[day]' role='dimension' type='ordinal' />
      <column-instance column='[day]' derivation='Year' name='[yr:day:ok]' pivot='key' type='ordinal' />
      <column-instance column='[day]' derivation='Month' name='[mn:day:ok]' pivot='key' type='ordinal' />
    </datasource-dependencies>
    ${filters.join('')}
    ${slices.length > 0 ? `<slices>${slices.map((c) => `<column>${c}</column>`).join('')}</slices>` : ''}
  </view><rows /><cols /></table></worksheet>`;

const workbook = (sheets: string[], extra: { inSource?: string; shared?: string; sharedViews?: string } = {}): string => `<workbook>
  <datasources><datasource caption='Shop' inline='true' name='${DS}'>
    <connection class='federated'><relation name='t' table='[t]' type='table' /></connection>
    ${FIELDS.map((f) => `<column caption='${f}' datatype='string' name='[${f}]' role='dimension' type='nominal' />`).join('')}
    <column caption='day' datatype='date' name='[day]' role='dimension' type='ordinal' />
    <column caption='amount' datatype='real' name='[amount]' role='measure' type='quantitative' />
    ${extra.inSource ?? ''}
  </datasource></datasources>
  <worksheets>${sheets.join('')}</worksheets>
  ${extra.shared != null ? `<shared-views><shared-view name='${DS}'>${extra.shared}</shared-view></shared-views>` : ''}
  ${extra.sharedViews != null ? `<shared-views>${extra.sharedViews}</shared-views>` : ''}
</workbook>`;

const read = (xml: string) => extractFiltersFromXml(xml, 'count.twb');
/** How many filters the audit counts: the filtered fields of the workbook. Hidden data and filters a data source stores are left out. */
const counted = (xml: string): number => new Set(read(xml).filters.filter((f) => !f.hide && !f.storedOn).map(filterFieldKey)).size;
const sentence = (xml: string): string | undefined => {
  const result = extractFromXml(xml, 'count.twb');
  result.worksheets = extractWorksheetsFromXml(xml, 'count.twb');
  return auditWorkbook({ result, filters: read(xml), sql: null }).lint.find((l) => l.rule === 'no-context-filter')?.detail;
};

describe('one field, several selections', () => {
  it('is one filter when two sheets keep different members', () => {
    const xml = workbook([sheet('A', [keeps('region', 'east')]), sheet('B', [keeps('region', 'west', 'north')])]);
    expect(read(xml).filters.map((f) => [f.field, f.worksheets])).toEqual([
      ['region', ['A']],
      ['region', ['B']],
    ]);
    expect(counted(xml)).toBe(1);
  });

  it('is one filter when one sheet keeps a run of members and another keeps single members', () => {
    const xml = workbook([sheet('A', [keeps('region', 'east')]), sheet('B', [keepsRun('region', 'north', 'south')])]);
    const list = read(xml).filters;
    expect(list.map((f) => [f.field, f.worksheets, f.rangeFrom ?? null, f.rangeTo ?? null])).toEqual([
      ['region', ['A'], null, null],
      ['region', ['B'], '"north"', '"south"'],
    ]);
    expect(counted(xml)).toBe(1);
  });

  it('is one filter when two sheets keep different runs of members', () => {
    const xml = workbook([sheet('A', [keepsRun('region', 'a', 'c')]), sheet('B', [keepsRun('region', 'd', 'f')])]);
    expect(read(xml).filters).toHaveLength(2);
    expect(counted(xml)).toBe(1);
  });

  it('is one filter when a sheet keeps a run of members beside a single member', () => {
    const xml = workbook([sheet('A', [keeps('region', 'east')]), sheet('B', [keepsRunAnd('region', 'north', 'south', 'west')])]);
    expect(read(xml).filters).toHaveLength(2);
    expect(counted(xml)).toBe(1);
  });

  it('is one filter when one sheet keeps all members and another a run of them', () => {
    const xml = workbook([sheet('A', [keepsAll('region')]), sheet('B', [keepsRun('region', 'north', 'south')])]);
    expect(read(xml).filters).toHaveLength(2);
    expect(counted(xml)).toBe(1);
  });
});

describe('what makes another filter', () => {
  it('another field', () => {
    expect(counted(workbook([sheet('A', [keeps('region', 'east'), keeps('city', 'x')])]))).toBe(2);
  });

  it('another date part of the same field', () => {
    expect(counted(workbook([sheet('A', [datePart('yr', '2024')]), sheet('B', [datePart('mn', '6')])]))).toBe(2);
    expect(counted(workbook([sheet('A', [datePart('yr', '2024')]), sheet('B', [datePart('yr', '2025')])]))).toBe(1);
  });

  it('a Top N rule beside a selection of the same field, and another Top N rule', () => {
    const top5 = topN('region', 5, 'SUM([amount])');
    expect(counted(workbook([sheet('A', [keeps('region', 'east')]), sheet('B', [top5])]))).toBe(2);
    expect(counted(workbook([sheet('A', [top5]), sheet('B', [topN('region', 10, 'SUM([amount])')])]))).toBe(2);
    expect(counted(workbook([sheet('A', [top5]), sheet('B', [top5])]))).toBe(1);
  });

  it('a condition beside a selection of the same field, and another condition', () => {
    const big = where('region', 'SUM([amount]) &gt; 100');
    expect(counted(workbook([sheet('A', [keeps('region', 'east')]), sheet('B', [big])]))).toBe(2);
    expect(counted(workbook([sheet('A', [big]), sheet('B', [where('region', 'SUM([amount]) &gt; 500')])]))).toBe(2);
    expect(counted(workbook([sheet('A', [big]), sheet('B', [big])]))).toBe(1);
  });

  it('a relative date beside a selection of the same field, and another relative date', () => {
    const last = (months: number): string =>
      `<filter class='relative-date' column='${col('day', 'none', 'qk')}' first-period='-${months}' include-future='true' include-null='false' last-period='0' period-type-v2='month' />`;
    expect(read(workbook([sheet('A', [last(2)])])).filters.map((f) => [f.field, f.kind, f.relativeDate?.firstPeriod])).toEqual([['day', 'relative-date', '-2']]);
    expect(counted(workbook([sheet('A', [last(2)]), sheet('B', [last(6)])]))).toBe(2);
    expect(counted(workbook([sheet('A', [last(2)]), sheet('B', [last(2)])]))).toBe(1);
  });

  it('a range of values beside a selection of the same field', () => {
    // One sheet filters the field as a range of values, another keeps single values of it.
    const xml = workbook([sheet('A', [between(1, 5)]), sheet('B', [categorical(col('amount'), member('amount', '3'))])]);
    expect(read(xml).filters.map((f) => [f.field, f.kind, f.worksheets])).toEqual([
      ['amount', 'quantitative', ['A']],
      ['amount', 'categorical', ['B']],
    ]);
    expect(counted(xml)).toBe(2);
    // Two ranges of one field are one filter, as two selections are.
    expect(read(workbook([sheet('A', [between(1, 5)]), sheet('B', [between(2, 9)])])).filters).toHaveLength(2);
    expect(counted(workbook([sheet('A', [between(1, 5)]), sheet('B', [between(2, 9)])]))).toBe(1);
  });

  it('the same field name in another data source', () => {
    const depot =
      "<datasource caption='Depot' inline='true' name='federated.depot'><connection class='federated'><relation name='u' table='[u]' type='table' /></connection>" +
      "<column caption='region' datatype='string' name='[region]' role='dimension' type='nominal' /></datasource>";
    const depotSheet =
      "<worksheet name='D'><table><view><datasources><datasource caption='Depot' name='federated.depot' /></datasources><datasource-dependencies datasource='federated.depot'>" +
      "<column caption='region' datatype='string' name='[region]' role='dimension' type='nominal' /><column-instance column='[region]' derivation='None' name='[none:region:nk]' pivot='key' type='nominal' />" +
      "</datasource-dependencies><filter class='categorical' column='[federated.depot].[none:region:nk]'><groupfilter function='member' level='[none:region:nk]' member='&quot;east&quot;' /></filter>" +
      '</view><rows /><cols /></table></worksheet>';
    const one = workbook([sheet('A', [keeps('region', 'east')]), depotSheet]);
    const xml = one.replace('</datasource></datasources>', `</datasource>${depot}</datasources>`);
    expect(xml).not.toBe(one);
    expect(read(xml).filters.map((f) => [f.datasource, f.field, f.worksheets, f.members])).toEqual([
      ['Depot', 'region', ['D'], ['east']],
      ['Shop', 'region', ['A'], ['east']],
    ]);
    expect(counted(xml)).toBe(2);
  });

  it('a filter set to all sheets of the data source beside a sheet filter on the same field', () => {
    const xml = workbook([sheet('A', [keeps('region', 'east')]), sheet('B', [], [col('region')])], { shared: keeps('region', 'west') });
    expect(read(xml).filters.map((f) => [f.field, f.scope, f.worksheets])).toEqual([
      ['region', 'worksheet', ['A']],
      ['region', 'datasource', ['B']],
    ]);
    expect(counted(xml)).toBe(2);
  });

  it('two filters set to all sheets of the data source, saved with different runs of members', () => {
    // The shared view of a second data source can repeat a filter on the first one's column.
    const shared = (from: string, to: string): string => categorical(col('region'), run('region', from, to));
    const two = (first: string, second: string): string =>
      workbook([sheet('A', [], [col('region')])], { sharedViews: `<shared-view name='${DS}'>${first}</shared-view><shared-view name='federated.copy'>${second}</shared-view>` });
    expect(read(two(shared('a', 'c'), shared('d', 'f'))).filters.map((f) => [f.scope, f.rangeFrom ?? null, f.rangeTo ?? null])).toEqual([
      ['datasource', '"a"', '"c"'],
      ['datasource', '"d"', '"f"'],
    ]);
    expect(counted(two(shared('a', 'c'), shared('d', 'f')))).toBe(2);
    expect(counted(two(shared('a', 'c'), shared('a', 'c')))).toBe(1);
  });

  it('two filters set to all sheets of the data source, saved with other members, as keep and as exclude, or with other bounds', () => {
    const two = (first: string, second: string, column = col('region')): string =>
      workbook([sheet('A', [], [column])], { sharedViews: `<shared-view name='${DS}'>${first}</shared-view><shared-view name='federated.copy'>${second}</shared-view>` });
    expect(read(two(keeps('region', 'east'), keeps('region', 'west'))).filters.map((f) => [f.scope, f.members])).toEqual([
      ['datasource', ['east']],
      ['datasource', ['west']],
    ]);
    expect(counted(two(keeps('region', 'east'), keeps('region', 'west')))).toBe(2);
    expect(counted(two(keeps('region', 'east'), keeps('region', 'east')))).toBe(1);
    // The same member, kept by one and excluded by the other.
    expect(read(two(keeps('region', 'east'), excludes('region', 'east'))).filters.map((f) => [f.members, f.exclude])).toEqual([
      [['east'], false],
      [['east'], true],
    ]);
    expect(counted(two(keeps('region', 'east'), excludes('region', 'east')))).toBe(2);
    // A range of values with another upper bound, another lower bound, or with the empty values as well.
    const amount = col('amount', 'none', 'qk');
    expect(counted(two(between(1, 5), between(1, 9), amount))).toBe(2);
    expect(counted(two(between(1, 5), between(2, 5), amount))).toBe(2);
    expect(counted(two(between(1, 5), between(1, 5, 'in-range-or-null'), amount))).toBe(2);
    expect(counted(two(between(1, 5), between(1, 5), amount))).toBe(1);
    // A run of members with another last member, or another first member.
    const shared = (from: string, to: string): string => categorical(col('region'), run('region', from, to));
    expect(counted(two(shared('a', 'c'), shared('a', 'f')))).toBe(2);
    expect(counted(two(shared('a', 'c'), shared('b', 'c')))).toBe(2);
  });

  it('a filter the data source stores beside a sheet filter on the same field, and an extract filter beside both', () => {
    const stored = `<filter class='categorical' column='[region]'><groupfilter function='member' level='[region]' member='&quot;east&quot;' /></filter>`;
    const xml = workbook([sheet('A', [keeps('region', 'east')])], { inSource: `${stored}<extract enabled='true'>${stored}</extract>` });
    // Three entries in the list. The audit counts the one the sheet stores.
    expect(read(xml).filters.map((f) => [f.field, f.worksheets, f.storedOn ?? null])).toEqual([
      ['region', ['(data source filter)'], { datasource: DS, extract: false }],
      ['region', ['(data source filter)'], { datasource: DS, extract: true }],
      ['region', ['A'], null],
    ]);
    expect(counted(xml)).toBe(1);
  });
});

describe('the sentence of the audit', () => {
  const others = ['city', 'product', 'owner', 'status'].map((f) => keeps(f, 'x'));

  it('counts five filtered fields as five filters, whatever each sheet selects', () => {
    const xml = workbook([sheet('A', [keeps('region', 'east'), ...others]), sheet('B', [keepsRun('region', 'north', 'south')]), sheet('C', [keepsAll('region')])]);
    expect(read(xml).filters).toHaveLength(7);
    expect(sentence(xml)).toContain('5 filters and none are context filters');
  });

  it('does not report four filtered fields, one of them selected three ways', () => {
    const xml = workbook([sheet('A', [keeps('region', 'east'), ...others.slice(0, 3)]), sheet('B', [keepsRun('region', 'north', 'south')]), sheet('C', [keepsAll('region')])]);
    expect(read(xml).filters).toHaveLength(6);
    expect(sentence(xml)).toBeUndefined();
  });

  it('is not reported when one of five filters is a context filter', () => {
    const five = (first: string): string => workbook([sheet('A', [first, ...others])]);
    expect(sentence(five(keeps('region', 'east')))).toContain('5 filters and none are context filters');
    expect(read(five(inContext(keeps('region', 'east')))).filters.filter((f) => f.is_context).map((f) => f.field)).toEqual(['region']);
    expect(sentence(five(inContext(keeps('region', 'east'))))).toBeUndefined();
  });

  it('does not count hidden data as a filter', () => {
    // Four filters, and hidden data on a fifth field. The same member excluded by a filter makes five.
    const hidden = workbook([sheet('A', [...others, hides('region', 'east')])]);
    expect(read(hidden).filters.filter((f) => f.hide).map((f) => f.field)).toEqual(['region']);
    expect(sentence(hidden)).toBeUndefined();
    expect(sentence(workbook([sheet('A', [...others, excludes('region', 'east')])]))).toContain('5 filters and none are context filters');
  });

  it('takes a field as a context filter when one of the sheets that filter it stores it as one', () => {
    // Five filtered fields. Two sheets filter region, each with a selection of its own.
    const two = (onA: string, onB: string): string => workbook([sheet('A', [onA, ...others.slice(0, 3)]), sheet('B', [onB, keeps('status', 'x')])]);
    const east = keeps('region', 'east');
    const west = keeps('region', 'west');
    expect(read(two(east, west)).filters.filter((f) => f.field === 'region').map((f) => f.worksheets)).toEqual([['A'], ['B']]);
    expect(sentence(two(east, west))).toContain('5 filters and none are context filters');
    // The entry of sheet A comes first in the list, the one of sheet B last: either one decides.
    expect(sentence(two(inContext(east), west))).toBeUndefined();
    expect(sentence(two(east, inContext(west)))).toBeUndefined();
  });

  // Tableau applies extract filters and data source filters before context filters, so these already
  // limit what the other filters scan.
  const storedOn = (field: string): string => `<filter class='categorical' column='[${field}]'><groupfilter function='member' level='[${field}]' member='&quot;x&quot;' /></filter>`;
  const lintOf = (xml: string) => {
    const result = extractFromXml(xml, 'count.twb');
    result.worksheets = extractWorksheetsFromXml(xml, 'count.twb');
    return auditWorkbook({ result, filters: read(xml), sql: null }).lint;
  };

  it('is not reported when no worksheet carries two filters, however many the workbook has', () => {
    // Six sheets with one filter each: a context filter has no other filter to speed up.
    const fields = ['region', 'city', 'product', 'owner', 'status', 'tier'];
    const single = workbook(fields.map((f, i) => sheet(`S${i}`, [keeps(f, 'x')])));
    expect(read(single).filters).toHaveLength(6);
    expect(counted(single)).toBe(6);
    expect(sentence(single)).toBeUndefined();
    // The same field with a different condition on each sheet is as many filters, and still one a sheet.
    const conditions = workbook(fields.map((_f, i) => sheet(`S${i}`, [where('region', `SUM([m${i}]) > 0`)])));
    expect(counted(conditions)).toBe(6);
    expect(sentence(conditions)).toBeUndefined();
    // One sheet with two of them is enough.
    const two = workbook([sheet('S0', [keeps('region', 'x'), keeps('city', 'x')]), ...fields.slice(2).map((f, i) => sheet(`S${i + 1}`, [keeps(f, 'x')]))]);
    expect(counted(two)).toBe(6);
    expect(sentence(two)).toContain('6 filters and none are context filters');
  });

  it('leaves out the filters a data source stores, also inside its extract', () => {
    const inSource = `${storedOn('tier')}${storedOn('zone')}<extract enabled='true'>${storedOn('lane')}</extract>`;
    const four = workbook([sheet('A', [keeps('region', 'east'), ...others.slice(0, 3)])], { inSource });
    expect(read(four).filters).toHaveLength(7);
    expect(sentence(four)).toBeUndefined();
    const five = workbook([sheet('A', [keeps('region', 'east'), ...others])], { inSource });
    expect(read(five).filters).toHaveLength(8);
    expect(sentence(five)).toContain('5 filters and none are context filters');
  });

  it('counts a filter that two worksheets store alike on each of them', () => {
    // Two sheets store the same six filters. The filter list has one entry for each filter, and both sheets share it.
    const six = [...FIELDS.map((f) => keeps(f, 'x')), datePart('yr', '2024')];
    const xml = workbook([sheet('A', six), sheet('B', six)]);
    expect(read(xml).filters.map((f) => f.worksheets)).toEqual([0, 1, 2, 3, 4, 5].map(() => ['A', 'B']));
    const many = lintOf(xml).find((l) => l.rule === 'many-filters');
    expect(many?.title).toBe('Many filters on 2 worksheets');
    expect(many?.subject).toBe('2 worksheets');
    expect(many?.evidence).toBe('A (6), B (6)');
    // Five of them on each sheet are not reported.
    expect(lintOf(workbook([sheet('A', six.slice(0, 5)), sheet('B', six.slice(0, 5))])).find((l) => l.rule === 'many-filters')).toBeUndefined();
  });

  it('does not report many filters on a worksheet for the filters a data source stores', () => {
    const fields = ['tier', 'zone', 'lane', 'rank', 'unit', 'wave', 'yard'];
    const xml = workbook([sheet('A', [keeps('region', 'east')])], { inSource: fields.map(storedOn).join('') });
    expect(read(xml).filters.filter((f) => f.storedOn)).toHaveLength(7);
    expect(lintOf(xml).find((l) => l.rule === 'many-filters')).toBeUndefined();
    // Seven filters on the sheet itself are still reported, by the name of the sheet.
    const many = lintOf(workbook([sheet('A', fields.map((f) => keeps(f, 'x')))], { inSource: fields.map(storedOn).join('') })).find((l) => l.rule === 'many-filters');
    expect(many?.subject).toBe('A');
    expect(many?.evidence).toBe('A (7)');
  });
});
