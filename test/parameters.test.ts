import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { extractFromTwbx, extractFromXml } from '../src/lib/extractor';
import type { Parameter } from '../src/lib/types';

const DEMO = path.join(__dirname, '..', 'public', 'demo.twbx');

function wb(columns: string): string {
  return `<?xml version='1.0' encoding='utf-8' ?><workbook version='18.1'><datasources><datasource caption='Parameters' name='Parameters' hasconnection='false'>${columns}</datasource></datasources></workbook>`;
}
function params(columns: string): Parameter[] {
  return extractFromXml(wb(columns)).parameters;
}

describe('parameter domain and range in the demo workbook', () => {
  const b = fs.readFileSync(DEMO);
  const parameters = extractFromTwbx(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer).parameters;
  const byName = (n: string): Parameter => {
    const p = parameters.find((x) => x.name === n);
    if (!p) throw new Error(`demo has no parameter ${n}`);
    return p;
  };

  it('has four parameters', () => {
    expect(parameters).toHaveLength(4);
  });

  it('reads the two lists with no range', () => {
    for (const n of ['Select Measure', 'Date Granularity']) {
      expect(byName(n).domain_type).toBe('list');
      expect(byName(n).range).toBeNull();
      expect(byName(n).allowed_values).not.toBeNull();
    }
  });

  it('reads the two ranges as written in the file', () => {
    expect(byName('Survival Target (Months)')).toMatchObject({ domain_type: 'range', range: { min: '12', max: '120', step: '6' } });
    expect(byName('Cost Alert Threshold')).toMatchObject({ domain_type: 'range', range: { min: '0.0', max: '1000.0', step: '25.0' } });
  });
});

describe('parameter domain and range in inline XML', () => {
  it('keeps a missing bound or step as null', () => {
    const [p] = params(`<column caption='Floor' datatype='integer' name='[P1]' value='5' param-domain-type='range'><range min='1'/></column>`);
    expect(p.domain_type).toBe('range');
    expect(p.range).toEqual({ min: '1', max: null, step: null });
  });

  it('reads domain type all with no range', () => {
    const [p] = params(`<column caption='Any' datatype='string' name='[P2]' value='"x"' param-domain-type='all'/>`);
    expect(p.domain_type).toBe('all');
    expect(p.range).toBeNull();
  });

  it('reads the word real files use for a parameter that accepts every value', () => {
    const xml =
      '<workbook><datasources><datasource name="Parameters">' +
      '<column caption="Free" name="[Parameter 9]" datatype="string" param-domain-type="any" value="&quot;x&quot;" />' +
      '</datasource></datasources></workbook>';
    const p = extractFromXml(xml, 'wb').parameters.find((x) => x.name === 'Free');
    expect(p?.domain_type).toBe('all');
  });

  it('gives null for both when there is no domain type', () => {
    const [p] = params(`<column caption='Plain' datatype='string' name='[P3]' value='"x"'/>`);
    expect(p.domain_type).toBeNull();
    expect(p.range).toBeNull();
  });

  it('keeps date bounds as the strings in the file', () => {
    const [p] = params(`<column caption='From' datatype='date' name='[P4]' value='#2020-01-01#' param-domain-type='range'><range max='#2024-12-31#' min='#2020-01-01#'/></column>`);
    expect(p.range).toEqual({ min: '#2020-01-01#', max: '#2024-12-31#', step: null });
  });

  it('gives null for an unknown domain type', () => {
    const [p] = params(`<column caption='Odd' datatype='string' name='[P5]' value='"x"' param-domain-type='weird'/>`);
    expect(p.domain_type).toBeNull();
  });

  it('reads a list domain type with members', () => {
    const [p] = params(`<column caption='L' datatype='string' name='[P6]' value='"a"' param-domain-type='list'><members><member value='"a"'/></members></column>`);
    expect(p.domain_type).toBe('list');
    expect(p.allowed_values).toEqual([{ value: 'a' }]);
  });
});

describe('parameter values as plain text', () => {
  it('returns a string value and its list values without the stored quotes', () => {
    const [p] = params(
      `<column caption='Grain' datatype='string' name='[P7]' value='"week"' param-domain-type='list'><members><member alias='Week' value='"week"'/><member value='"month"'/></members></column>`,
    );
    expect(p.value).toBe('week');
    expect(p.allowed_values).toEqual([{ value: 'week', alias: 'Week' }, { value: 'month' }]);
  });

  it('keeps quotes that belong to the value and takes the stored backslashes off', () => {
    const [p] = params(
      `<column caption='Title' datatype='string' name='[P8]' value='"\\"Usage Distribution\\""' param-domain-type='list'><members><member value='"\\"Usage Distribution\\""'/><member value='"50 \\% off"'/></members></column>`,
    );
    expect(p.value).toBe('"Usage Distribution"');
    expect(p.allowed_values).toEqual([{ value: '"Usage Distribution"' }, { value: '50 % off' }]);
  });

  it('leaves a number, a date, a boolean and an empty string as the file writes them', () => {
    const [n, d, b, e] = params(
      `<column caption='N' datatype='integer' name='[P9]' value='5'/>` +
        `<column caption='D' datatype='date' name='[P10]' value='#2020-01-01#'/>` +
        `<column caption='B' datatype='boolean' name='[P11]' value='true'/>` +
        `<column caption='E' datatype='string' name='[P12]' value='""'/>`,
    );
    expect([n.value, d.value, b.value, e.value]).toEqual(['5', '#2020-01-01#', 'true', '']);
  });
});

describe('parameters are not calculated fields, and keep their qualifier when a field shares the caption', () => {
  const xml = fs.readFileSync(path.join(__dirname, 'fixtures', 'model-columns.twb'), 'utf8');
  const result = extractFromXml(xml);
  const field = (n: string) => {
    const f = result.fields.find((x) => x.field_name === n);
    if (!f) throw new Error(`no field ${n}`);
    return f;
  };

  it('lists a parameter once, under parameters, and not as a calculation', () => {
    expect(result.parameters.map((p) => p.name)).toEqual(['Region', 'Top N']);
    expect(result.fields.map((f) => f.field_name).sort()).toEqual(['Double Amount', 'Is Region', 'Is Top']);
    expect(result.stats.calculated_fields).toBe(3);
  });

  it('prints [Parameters].[caption] only when a field has the same caption', () => {
    expect(field('Is Region').formula).toBe('[Parameters].[Region] = [Region]');
    expect(field('Is Top').formula).toBe('[Double Amount] > [Top N]');
  });

  it('keeps fields and parameters apart in the dependency lists', () => {
    expect(field('Is Region').parameter_dependencies).toEqual(['Region']);
    expect(field('Is Region').ingredients).toEqual(['Region']);
    expect(field('Is Top').parameter_dependencies).toEqual(['Top N']);
    expect(field('Is Top').ingredients).toEqual(['Double Amount']);
  });

  it('returns a calculation with no caption without brackets, and matches it as an ingredient', () => {
    expect(field('Double Amount').field_name).toBe('Double Amount');
    expect(result.rawFields).not.toContain('Double Amount');
    expect(result.rawFields).not.toContain('[Double Amount]');
  });

  it('counts the data sources of the workbook, not only those with a calculation, and not Parameters', () => {
    const two = `<workbook><datasources>
      <datasource name='Parameters'/>
      <datasource name='a' caption='A'><column name='[x]' datatype='string'/></datasource>
      <datasource name='b' caption='B'><column name='[Calc]' datatype='real'><calculation class='tableau' formula='1'/></column></datasource>
    </datasources><worksheets><worksheet name='S'><table><view><datasources><datasource name='a'/></datasources></view></table></worksheet></worksheets></workbook>`;
    const r = extractFromXml(two);
    expect(r.stats.datasources).toBe(2);
    expect(result.stats.datasources).toBe(1);
  });
});

