import { describe, expect, it } from 'vitest';
import {
  MAX_SCAN_NAME_CHARS,
  MAX_SCAN_NAME_LENGTH,
  namesFoundInSql,
} from '../src/lib/sqlNameScan';

// The test builds the old pattern itself: it is the reference the scan must agree with.
function oldTest(name: string, sql: string): boolean {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('\\b' + esc + '\\b', 'i').test(sql);
}

// Small fixed generator so a failure can be repeated.
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const ALPHABET = [
  'a', 'A', 'b', 'B', 'x', '0', '9', '_', ' ', '.', '[', ']', '-', "'",
  '\u00df', '\u00e9', '\u00c9', '\u03c3', '\u03c2', '\u03a3', '\u017f', '\u212a', 'k', 'K', 's', 'S',
];

describe('namesFoundInSql', () => {
  it('matches the old regular expression on generated cases', () => {
    const next = rng(12345);
    const pick = () => ALPHABET[Math.floor(next() * ALPHABET.length)];
    const word = (max: number) => {
      let w = '';
      const n = Math.floor(next() * max);
      for (let i = 0; i < n; i++) w += pick();
      return w;
    };
    let cases = 0;
    for (let round = 0; round < 1500; round++) {
      const names: string[] = [];
      const count = 1 + Math.floor(next() * 6);
      const base = word(4);
      for (let i = 0; i < count; i++) {
        const r = next();
        // Mix fresh names with prefixes and suffixes of each other.
        if (r < 0.3 && names.length) names.push(names[0].slice(Math.floor(next() * 3)));
        else if (r < 0.5) names.push(base + word(2));
        else if (r < 0.65) names.push(word(2) + base);
        else names.push(word(5));
      }
      const sqls: string[] = [];
      const sqlCount = 1 + Math.floor(next() * 3);
      for (let i = 0; i < sqlCount; i++) sqls.push(word(8) + (next() < 0.5 ? names[Math.floor(next() * names.length)] : '') + word(8));
      const got = namesFoundInSql(names, sqls);
      expect(got.limited).toBe(false);
      for (const name of new Set(names)) {
        const want = sqls.some((q) => oldTest(name, q));
        if (got.found.has(name) !== want) {
          throw new Error(`mismatch for ${JSON.stringify(name)} in ${JSON.stringify(sqls)}: want ${want}`);
        }
        cases++;
      }
    }
    expect(cases).toBeGreaterThan(3000);
  });

  it('handles an empty name list and an empty SQL list', () => {
    expect(namesFoundInSql([], ['select a'])).toEqual({ found: new Set(), limited: false });
    expect(namesFoundInSql(['a'], [])).toEqual({ found: new Set(), limited: false });
  });

  it('does not find a name that only sits inside a longer word', () => {
    const r = namesFoundInSql(['order', 'id'], ['select order_id, reorder, identity from t']);
    expect(r.found.size).toBe(0);
    expect(namesFoundInSql(['order'], ['select "order" from t']).found.has('order')).toBe(true);
  });

  it('finds the same name given twice, and names that differ only in case', () => {
    const r = namesFoundInSql(['Sales', 'Sales', 'SALES'], ['SELECT sales FROM t']);
    expect([...r.found].sort()).toEqual(['SALES', 'Sales']);
  });

  it('needs a word character before a name that starts with a non-word character', () => {
    expect(namesFoundInSql(['[x'], ['select [x]']).found.size).toBe(oldTest('[x', 'select [x]') ? 1 : 0);
    expect(namesFoundInSql(['[x'], ['a[x']).found.size).toBe(oldTest('[x', 'a[x') ? 1 : 0);
  });

  it('marks the result limited for a name that is too long, and keeps going', () => {
    const long = 'a'.repeat(MAX_SCAN_NAME_LENGTH + 1);
    const r = namesFoundInSql([long, 'ok'], [long + ' ok']);
    expect(r.limited).toBe(true);
    expect(r.found.has(long)).toBe(false);
    expect(r.found.has('ok')).toBe(true);
  });

  it('marks the result limited when the names together are too large', () => {
    const names: string[] = [];
    for (let i = 0; i < MAX_SCAN_NAME_CHARS / 10 + 5; i++) names.push(`n${String(i).padStart(9, '0')}`);
    const r = namesFoundInSql(names, ['n000000000 n000000001']);
    expect(r.limited).toBe(true);
    expect(r.found.has('n000000000')).toBe(true);
    expect(r.found.has(names[names.length - 1])).toBe(false);
  });

  it('marks the result limited when the chain work budget runs out, and stays fast', () => {
    // Names that are suffixes of the periodic text, start with b, and so fail the left boundary every time.
    const period = 'ab-'.repeat(400);
    const names: string[] = [];
    for (let len = 1; len <= 990; len++) {
      const nm = period.slice(period.length - len);
      if (nm[0] === 'b') names.push(nm);
    }
    const t = Date.now();
    const r = namesFoundInSql(names, ['ab-'.repeat(200000)]);
    expect(Date.now() - t).toBeLessThan(3000);
    expect(r.limited).toBe(true);
    expect(r.found.size).toBe(0);
  });

  it('runs fast on many names and a large text', () => {
    const names: string[] = [];
    for (let i = 0; i < 50000; i++) names.push(`col_${i}_name`);
    const sql = 'select a, b, c from t where x = 1 -- filler words here '.repeat(18000).slice(0, 1_000_000);
    const t = Date.now();
    const r = namesFoundInSql(names, [sql + ' col_49999_name']);
    expect(Date.now() - t).toBeLessThan(3000);
    expect(r.found.has('col_49999_name')).toBe(true);
    expect(r.found.size).toBe(1);
  });

  it('runs fast on names a, aa, aaa, ... against a text of only a', () => {
    const names: string[] = [];
    for (let i = 1; i <= 990; i++) names.push('a'.repeat(i));
    const t = Date.now();
    const r = namesFoundInSql(names, ['a'.repeat(1_000_000)]);
    expect(Date.now() - t).toBeLessThan(3000);
    expect(r.found.size).toBe(0);
    const t2 = Date.now();
    const r2 = namesFoundInSql(names, ['a']);
    expect(Date.now() - t2).toBeLessThan(3000);
    expect([...r2.found]).toEqual(['a']);
  });

  it('runs fast on suffix chains that end in a non-word character', () => {
    const names: string[] = [];
    for (let i = 1; i <= 990; i++) names.push('-'.repeat(i));
    const t = Date.now();
    namesFoundInSql(names, ['a' + '-'.repeat(500_000) + 'b']);
    expect(Date.now() - t).toBeLessThan(3000);
  });
});
