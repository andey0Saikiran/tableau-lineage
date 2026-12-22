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
    expect(p.allowed_values).toEqual([{ value: '"a"' }]);
  });
});
