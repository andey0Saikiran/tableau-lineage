import { describe, expect, it } from 'vitest';
import {
  attr,
  attrBool,
  attrNum,
  buildFieldIndex,
  buildInstanceIndex,
  childElements,
  descendants,
  formattedRunsText,
  localName,
  parseFieldRef,
  parseRoot,
  pseudoFieldLabel,
  resolveField,
  splitBracketGroups,
  unquoteStored,
} from '../src/lib/xmlHelpers';
import { TableauExtractionError } from '../src/lib/extractor';

const XML = `<?xml version='1.0' encoding='utf-8' ?>
<workbook>
  <datasources>
    <datasource name='Parameters'>
      <column caption='Top N' datatype='integer' name='[Parameter 1]' role='measure' type='quantitative' value='10' />
    </datasource>
    <datasource caption='Orders' name='federated.abc'>
      <column caption='Region Name' datatype='string' name='[region]' role='dimension' type='nominal' />
      <column datatype='real' name='[Sales]' role='measure' type='quantitative' />
      <column caption='Profit Ratio' datatype='real' name='[Calculation_1]' role='measure' type='quantitative'>
        <calculation class='tableau' formula='SUM([Profit])/SUM([Sales])' />
      </column>
      <column caption='Ratio: A to B' datatype='real' name='[a:b]' role='measure' type='quantitative' />
    </datasource>
  </datasources>
  <worksheets>
    <worksheet name='Sheet 1'>
      <table>
        <view>
          <datasources><datasource caption='Orders' name='federated.abc' /></datasources>
          <datasource-dependencies datasource='federated.abc'>
            <column caption='Only In Sheet' datatype='string' name='[stub]' role='dimension' type='nominal' />
            <column-instance column='[Sales]' derivation='Sum' name='[sum:Sales:qk]' pivot='key' type='quantitative' />
            <column-instance column='[Sales]' derivation='Sum' name='[pcto:sum:Sales:qk]' pivot='key' type='quantitative'>
              <table-calc ordering-type='Rows' type='PctTotal' />
            </column-instance>
          </datasource-dependencies>
        </view>
        <_.fcp.SomeFlag.true...rows>[federated.abc].[none:region:nk]</_.fcp.SomeFlag.true...rows>
      </table>
    </worksheet>
  </worksheets>
</workbook>`;

describe('xmlHelpers', () => {
  const root = parseRoot(XML);

  it('reads attributes without confusing absent and empty', () => {
    const ds = descendants(root, 'datasource')[1];
    expect(attr(ds, 'caption')).toBe('Orders');
    expect(attr(ds, 'nope')).toBeNull();
    expect(attrNum(descendants(root, 'column')[0], 'value')).toBe(10);
    expect(attrNum(ds, 'caption')).toBeNull();
    expect(attrBool(ds, 'nope')).toBeNull();
  });

  it('matches elements written behind a feature-flag prefix', () => {
    const table = descendants(root, 'table')[0];
    const rows = childElements(table, 'rows');
    expect(rows).toHaveLength(1);
    expect(localName(rows[0])).toBe('rows');
  });

  it('finds attributes written behind a feature-flag prefix, preferring the newer form', () => {
    const zone = descendants(parseRoot(
      `<workbook><zone _.fcp.SetMembershipControl.false...type='filter' _.fcp.SetMembershipControl.true...type-v2='filter' ` +
        `_.fcp.X.false...mode='old' _.fcp.X.true...mode='new' id='4' /></workbook>`,
    ), 'zone')[0];
    expect(attr(zone, 'type-v2')).toBe('filter');
    expect(attr(zone, 'type')).toBe('filter');
    expect(attr(zone, 'mode')).toBe('new');
    expect(attr(zone, 'id')).toBe('4');
    expect(attr(zone, 'name')).toBeNull();
  });

  it('splits bracket groups and unescapes a doubled closing bracket', () => {
    expect(splitBracketGroups('[federated.abc].[none:region:nk]')).toEqual(['federated.abc', 'none:region:nk']);
    expect(splitBracketGroups('[a]]b]')).toEqual(['a]b']);
    expect(splitBracketGroups('([ds].[x] / [ds].[y])')).toEqual(['ds', 'x', 'ds', 'y']);
  });

  it('parses an instance token on the first and last colon', () => {
    expect(parseFieldRef('[federated.abc].[none:region:nk]')).toMatchObject({
      datasource: 'federated.abc',
      column: 'region',
      prefix: 'none',
      suffix: 'nk',
    });
    expect(parseFieldRef('[federated.abc].[sum:a:b:qk]')).toMatchObject({ column: 'a:b', prefix: 'sum', suffix: 'qk' });
    // A plain column whose name contains a colon is not an instance.
    expect(parseFieldRef('[Ratio: A to B]')).toMatchObject({ column: 'Ratio: A to B', prefix: null, suffix: null });
  });

  it('resolves captions from the named data source, with fallbacks', () => {
    const index = buildFieldIndex(root);
    expect(resolveField(parseFieldRef('[federated.abc].[none:region:nk]'), index)).toMatchObject({
      field: 'Region Name',
      datasourceLabel: 'Orders',
    });
    // No caption: the internal name is the field name.
    expect(resolveField(parseFieldRef('[federated.abc].[sum:Sales:qk]'), index).field).toBe('Sales');
    expect(resolveField(parseFieldRef('[federated.abc].[usr:Calculation_1:qk]'), index).meta?.isCalculation).toBe(true);
    expect(resolveField(parseFieldRef('[Parameters].[Parameter 1]'), index)).toMatchObject({ field: 'Top N' });
    expect(resolveField(parseFieldRef('[Parameters].[Parameter 1]'), index).meta?.isParameter).toBe(true);
    // Only declared on a worksheet stub: found by the document-wide sweep.
    expect(resolveField(parseFieldRef('[federated.abc].[none:stub:nk]'), index).field).toBe('Only In Sheet');
    // A nested table-calculation derivation is peeled off.
    expect(resolveField(parseFieldRef('[federated.abc].[pcto:sum:Sales:qk]'), index).field).toBe('Sales');
    expect(resolveField(parseFieldRef('[federated.abc].[:Measure Names]'), index).field).toBe('Measure Names');
    expect(resolveField(parseFieldRef('[federated.abc].[none:unknown_col:nk]'), index).field).toBe('unknown_col');
  });

  it('indexes column instances per data source', () => {
    const ws = descendants(root, 'worksheet')[0];
    const inst = buildInstanceIndex(ws).get('federated.abc')!;
    expect(inst.get('sum:Sales:qk')).toMatchObject({ column: 'Sales', derivation: 'Sum', tableCalc: false });
    expect(inst.get('pcto:sum:Sales:qk')?.tableCalc).toBe(true);
  });
});

describe('parseRoot', () => {
  it('reports broken XML with the one error type every caller expects', () => {
    expect(() => parseRoot('<workbook><dashboards></workbook>')).toThrow(TableauExtractionError);
    expect(() => parseRoot('this is not xml')).toThrow(TableauExtractionError);
  });
});

describe('buildFieldIndex with a physical column list', () => {
  // Real workbooks list the physical columns (no brackets, no caption) inside
  // <relation><columns> before the display columns. The display name must win.
  const PHYSICAL_FIRST = `<workbook><datasources>
    <datasource caption='Accidents' name='federated.x1'>
      <connection class='federated'>
        <relation name='Sheet1' table='[Sheet1$]' type='table'>
          <columns>
            <column datatype='string' name='Weather_Condition' ordinal='6' />
            <column datatype='integer' name='severity' ordinal='7' />
          </columns>
        </relation>
      </connection>
      <column caption='Weather Condition' datatype='string' name='[Weather_Condition]' role='dimension' type='nominal' />
    </datasource>
  </datasources></workbook>`;

  it('uses the caption of the display column, not the bare physical name', () => {
    const index = buildFieldIndex(parseRoot(PHYSICAL_FIRST));
    const resolved = resolveField(parseFieldRef('[federated.x1].[none:Weather_Condition:nk]'), index);
    expect(resolved.field).toBe('Weather Condition');
    expect(resolved.meta?.role).toBe('dimension');
  });

  it('still knows a column that only the physical list mentions', () => {
    const index = buildFieldIndex(parseRoot(PHYSICAL_FIRST));
    const resolved = resolveField(parseFieldRef('[federated.x1].[sum:severity:qk]'), index);
    expect(resolved.field).toBe('severity');
    expect(resolved.meta?.datatype).toBe('integer');
  });
});

describe('names that are also properties of Object', () => {
  it('pseudoFieldLabel treats constructor, toString and __proto__ as ordinary columns', () => {
    for (const n of ['constructor', 'toString', 'valueOf', '__proto__', 'hasOwnProperty']) {
      expect(pseudoFieldLabel(n)).toBeNull();
    }
    expect(pseudoFieldLabel(':Measure Names')).toBe('Measure Names');
    expect(pseudoFieldLabel('Multiple Values')).toBe('Measure Values');
  });

  it('resolveField returns a string for a column named constructor', () => {
    const root = parseRoot(`<workbook><datasources><datasource name='d'><column name='[constructor]' datatype='string' role='dimension' type='nominal'/></datasource></datasources></workbook>`);
    const r = resolveField(parseFieldRef('[d].[constructor]'), buildFieldIndex(root));
    expect(r.field).toBe('constructor');
    const other = resolveField(parseFieldRef('[d].[__proto__]'), buildFieldIndex(root));
    expect(other.field).toBe('__proto__');
  });
});

describe('formattedRunsText', () => {
  const AE = '\u00c6';
  const read = (runs: string[]): string => {
    const xml = `<workbook><formatted-text>${runs.map((r) => `<run>${r}</run>`).join('')}</formatted-text></workbook>`;
    return formattedRunsText(childElements(parseRoot(xml), 'formatted-text')[0]);
  };

  it('reads the letter in front of a line break as the line break alone', () => {
    expect(read(['Total Sales', `${AE}&#10;`, 'by region'])).toBe('Total Sales\nby region');
    expect(read(['a', `${AE}&#13;&#10;`, 'b'])).toBe('a\r\nb');
    expect(read(['a', `${AE}&#10;&#10;`, 'b'])).toBe('a\n\nb');
  });

  it('drops the letter in front of a run that is only a space, spaces or a tab', () => {
    expect(read(['| Sales Dashboard |', `${AE} `])).toBe('| Sales Dashboard | ');
    expect(read(['Region:', `${AE}&#9;`, 'West'])).toBe('Region:\tWest');
    expect(read(['a', `${AE}    `, 'b'])).toBe('a    b');
    expect(read(['a', `${AE} &#10;`, 'b'])).toBe('a \nb');
  });

  it('reads the letter and a line break at the end of a longer run as a line break', () => {
    expect(read([`first line${AE}&#10;second line`])).toBe('first line\nsecond line');
  });

  it('keeps the letter where it is text', () => {
    expect(read([AE])).toBe(AE);
    expect(read([`${AE}r${AE}sk${AE}bing`])).toBe(`${AE}r${AE}sk${AE}bing`);
    expect(read([`${AE} and more`])).toBe(`${AE} and more`);
    expect(read(['plain'])).toBe('plain');
    expect(read([])).toBe('');
  });
});

describe('unquoteStored', () => {
  it('takes the quotes off a stored string and the backslash off a quote, a percent sign and a hash', () => {
    expect(unquoteStored('"West"')).toBe('West');
    expect(unquoteStored('"Population growth (annual \\%)"')).toBe('Population growth (annual %)');
    expect(unquoteStored('"Nagaland\\#"')).toBe('Nagaland#');
    expect(unquoteStored('"\\"Usage Distribution\\""')).toBe('"Usage Distribution"');
    expect(unquoteStored('"[ds].[sum:Discount \\% (copy):qk]"')).toBe('[ds].[sum:Discount % (copy):qk]');
    expect(unquoteStored('""')).toBe('');
  });

  it('leaves every other backslash, and a value without the quotes, as written', () => {
    expect(unquoteStored('"C:\\data\\new"')).toBe('C:\\data\\new');
    expect(unquoteStored('%null%')).toBe('%null%');
    expect(unquoteStored('#2020-01-01#')).toBe('#2020-01-01#');
    expect(unquoteStored('12.5')).toBe('12.5');
    expect(unquoteStored('"')).toBe('"');
    expect(unquoteStored('"open')).toBe('"open');
    expect(unquoteStored('annual \\%')).toBe('annual \\%');
  });
});
