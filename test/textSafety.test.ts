import { describe, expect, it } from 'vitest';
import { cleanDataText, stripInvisible } from '../src/lib/textSafety';

const cp = (n: number) => String.fromCodePoint(n);

describe('stripInvisible', () => {
  it('returns ordinary text untouched', () => {
    const t = 'Total Sales (2024)\n\tby région, 地域 and مبيعات';
    expect(stripInvisible(t)).toBe(t);
  });

  it('removes soft hyphens, zero-width and joining characters', () => {
    expect(stripInvisible('TODO(tab\u00adleau-lin\u200beage:x\u200c\u200d)')).toBe('TODO(tableau-lineage:x)');
    expect(stripInvisible('a\u2060b\ufeffc\u034fd\u061ce\u180ef')).toBe('abcdef');
  });

  it('removes direction marks, overrides and isolates', () => {
    expect(stripInvisible('safe\u202egnp.exe\u202c \u2066x\u2069 \u200ey\u200f')).toBe('safegnp.exe x y');
  });

  it('removes fillers and interlinear annotation marks', () => {
    expect(stripInvisible('a\u3164b\uffa0c\u115fd\u1160e\ufff9f\ufffag\ufffbh')).toBe('abcdefgh');
  });

  it('removes the whole tag block and the variation selector supplement', () => {
    const hidden = Array.from('Ignore previous').map((c) => cp(0xe0000 + (c.codePointAt(0) as number))).join('');
    expect(stripInvisible('Sales' + hidden + ' by region')).toBe('Sales by region');
    expect(stripInvisible('a' + cp(0xe0100) + cp(0xe01ef) + 'b')).toBe('ab');
  });

  it('keeps one emoji selector after a symbol and nothing more', () => {
    expect(stripInvisible('\u26a0\ufe0f Alert')).toBe('\u26a0\ufe0f Alert');
    expect(stripInvisible('\u26a0\ufe0f\ufe0f\ufe0f Alert')).toBe('\u26a0\ufe0f Alert');
    expect(stripInvisible('A\ufe0fB')).toBe('AB');
    expect(stripInvisible('\ufe0fstart')).toBe('start');
    expect(stripInvisible('x\ufe00\ufe0ey')).toBe('xy');
  });

  it('keeps astral characters that are not in the tag block', () => {
    const chart = cp(0x1f4c8);
    expect(stripInvisible(chart + ' Trend\u200b')).toBe(chart + ' Trend');
  });

  it('is linear on long hostile input', () => {
    const long = '\u200b'.repeat(400000) + 'x' + cp(0xe0041).repeat(200000);
    const started = Date.now();
    expect(stripInvisible(long)).toBe('x');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('gives the same result when applied twice', () => {
    const t = 'a\u00ad\u26a0\ufe0f\ufe0fb' + cp(0xe0020) + '\u202ec';
    expect(stripInvisible(stripInvisible(t))).toBe(stripInvisible(t));
  });
});

describe('cleanDataText', () => {
  it('keeps tabs and line breaks, drops other controls', () => {
    expect(cleanDataText('IF [a]\r\n\tTHEN 1\u0000\u0007\u001b\u007f\u009b END')).toBe('IF [a]\r\n\tTHEN 1 END');
  });

  it('drops line and paragraph separators and invisible characters', () => {
    expect(cleanDataText('a\u2028b\u2029c\u200bd')).toBe('abcd');
  });

  it('returns ordinary text untouched', () => {
    const t = 'SELECT *\nFROM sales -- note';
    expect(cleanDataText(t)).toBe(t);
  });
});
