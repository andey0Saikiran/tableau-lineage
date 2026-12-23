import { describe, expect, it } from 'vitest';
import { checkMigration } from '../src/lib/migrationCheck';
import type { CheckFile } from '../src/lib/migrationCheck';
import { renderSkeleton, todoMarker } from '../src/lib/layoutSkeleton';
import { demoDashboard, makeCanvas, makeVariant } from './helpers/layoutFactory';
import type { CheckStatus, ManifestItem, MigrationManifest, SkeletonFramework } from '../src/lib/layoutTypes';

const slotItem = (id: string, extra: Partial<ManifestItem> = {}): ManifestItem => ({
  id,
  kind: 'sheet',
  label: id,
  evidence: 'slot',
  required: true,
  detail: null,
  ...extra,
});
const nameItem = (id: string, label: string, extra: Partial<ManifestItem> = {}): ManifestItem => ({
  id,
  kind: 'calculation',
  label,
  evidence: 'name',
  required: false,
  detail: null,
  ...extra,
});
const manifestOf = (items: ManifestItem[]): MigrationManifest => ({ workbook: 'wb', dashboard: 'Dash', items });
const file = (text: string, path = 'app.py'): CheckFile => ({ path, text });
const statusOf = (m: MigrationManifest, files: CheckFile[]): CheckStatus[] =>
  checkMigration(m, files).findings.map((f) => f.status);

describe('slot evidence', () => {
  const m = manifestOf([slotItem('sheet-a'), slotItem('sheet-b'), slotItem('sheet-c'), slotItem('sheet-d')]);
  const text = [
    '# TODO(tableau-lineage:sheet-a) the first chart',
    'st.plotly_chart(fig, key="sheet-a")',
    'st.plotly_chart(fig, key="sheet-b")',
    '# sheet-c is not built yet',
    '# TODO(tableau-lineage:sheet-d) last one',
  ].join('\n');

  it('reports todo, placed and missing', () => {
    const r = checkMigration(m, [file(text)]);
    expect(r.findings.map((f) => f.status)).toEqual(['todo', 'placed', 'missing', 'todo']);
    expect(r.findings[0].where).toEqual(['app.py:1']);
    expect(r.findings[1].where).toEqual(['app.py:3']);
    expect(r.filesScanned).toBe(1);
    expect(r.dashboard).toBe('Dash');
  });

  it('puts comment-only lines in where for a missing slot', () => {
    const r = checkMigration(m, [file(text)]);
    expect(r.findings[2].where).toEqual(['app.py:4']);
  });

  it('does not let a marker place the slot', () => {
    expect(statusOf(manifestOf([slotItem('sheet-a')]), [file('# TODO(tableau-lineage:sheet-a) x')])).toEqual(['todo']);
  });

  it('keeps todo when the marker and the element share a line', () => {
    const r = checkMigration(manifestOf([slotItem('sheet-a')]), [file('<div data-slot="sheet-a"></div> <!-- TODO(tableau-lineage:sheet-a) -->')]);
    expect(r.findings[0].status).toBe('todo');
  });

  it('reads markers in Python, JSX and HTML comments', () => {
    const one = manifestOf([slotItem('sheet-a')]);
    expect(statusOf(one, [file('# TODO(tableau-lineage:sheet-a) x\n')])).toEqual(['todo']);
    expect(statusOf(one, [file('{/* TODO(tableau-lineage:sheet-a) x */}\n<div data-slot="sheet-a" />', 'App.jsx')])).toEqual(['todo']);
    expect(statusOf(one, [file('<!-- TODO(tableau-lineage:sheet-a) x -->\n<div id="sheet-a"></div>', 'i.html')])).toEqual(['todo']);
    expect(statusOf(one, [file('{/* done */}\n<div data-slot="sheet-a" />', 'App.jsx')])).toEqual(['placed']);
    expect(statusOf(one, [file('<!-- note -->\n<div id="sheet-a"></div>', 'i.html')])).toEqual(['placed']);
  });

  it('treats an id only in comments as missing, for each comment style', () => {
    const one = manifestOf([slotItem('sheet-a')]);
    const cases: Array<[string, string]> = [
      ['# sheet-a', 'a.py'],
      ['// sheet-a', 'a.js'],
      ['/* sheet-a */', 'a.ts'],
      ['/*\n * sheet-a\n */', 'a.tsx'],
      ['/*\nsheet-a\n*/', 'a.mjs'],
      ['<!-- sheet-a -->', 'a.html'],
      ['<!--\nsheet-a\n-->', 'a.htm'],
      ['{/* sheet-a */}', 'a.jsx'],
      ['# sheet-a', 'a.vue'],
      ['// sheet-a', 'a.svelte'],
    ];
    for (const [t, path] of cases) expect(statusOf(one, [file(t, path)]), path + ': ' + t).toEqual(['missing']);
  });

  it('HTML: a comment inside a script or style block is a comment, and code there is code', () => {
    const one = manifestOf([slotItem('sheet-a')]);
    const page = (script: string, style = '') => `<html><head><style>${style}</style></head><body><div></div>\n<script>\n${script}\n</script></body></html>`;
    expect(statusOf(one, [file(page('const x = 1; // was sheet-a'), 'a.html')])).toEqual(['missing']);
    expect(statusOf(one, [file(page('/* sheet-a\n is gone */ run();'), 'a.html')])).toEqual(['missing']);
    expect(statusOf(one, [file(page('run();', '/* #sheet-a { color: red } */'), 'a.html')])).toEqual(['missing']);
    expect(statusOf(one, [file('<SCRIPT type="module">\n// sheet-a\n</SCRIPT>', 'a.htm')])).toEqual(['missing']);
    // Code in the same places counts, and keeps its line number.
    const placed = checkMigration(one, [file(page('const u = "https://x/y"; draw("sheet-a"); // note'), 'a.html')]);
    expect(placed.findings[0].status).toBe('placed');
    expect(placed.findings[0].where).toEqual(['a.html:3']);
    expect(statusOf(one, [file(page('run();', '#sheet-a { color: red }'), 'a.html')])).toEqual(['placed']);
    // After the script block the page is HTML again: "//" in an address is not a comment there.
    expect(statusOf(one, [file('<script>go(); // x\n</script><a href=https://x/y id="sheet-a">a</a>', 'a.html')])).toEqual(['placed']);
    // An unclosed script block runs to the end of the file.
    expect(statusOf(one, [file('<script>\n/* sheet-a', 'a.html')])).toEqual(['missing']);
  });

  it('treats an id after code on the same line as a comment, not as code', () => {
    const one = manifestOf([slotItem('sheet-a')]);
    const r = checkMigration(one, [file('pass  # was key=sheet-a')]);
    expect(r.findings[0].status).toBe('missing');
    expect(r.findings[0].where).toEqual(['app.py:1']);
    expect(statusOf(one, [file('const x = 1; // key sheet-a', 'a.js')])).toEqual(['missing']);
    expect(statusOf(one, [file('const x = 1; /* key sheet-a */', 'a.ts')])).toEqual(['missing']);
    expect(statusOf(one, [file('<div></div> <!-- key sheet-a -->', 'a.html')])).toEqual(['missing']);
    expect(statusOf(one, [file('<div /> {/* key sheet-a */}', 'a.tsx')])).toEqual(['missing']);
  });

  it('keeps the line number of an id after a multi-line comment', () => {
    const r = checkMigration(manifestOf([slotItem('sheet-a')]), [file('/*\n one\n two\n*/\nconst id = "sheet-a";', 'a.js')]);
    expect(r.findings[0].status).toBe('placed');
    expect(r.findings[0].where).toEqual(['a.js:5']);
  });

  it('the starter pattern still works: the marker goes, the id before it counts', () => {
    const one = manifestOf([slotItem('sheet-a')]);
    expect(statusOf(one, [file('st.plotly_chart(fig, key="sheet-a")  # TODO(tableau-lineage:sheet-a) x')])).toEqual(['todo']);
    expect(statusOf(one, [file('st.plotly_chart(fig, key="sheet-a")  # done')])).toEqual(['placed']);
  });

  describe('strings that hold comment marks', () => {
    const one = manifestOf([slotItem('sheet-a')]);
    it('Python: # inside a string is not a comment', () => {
      expect(statusOf(one, [file('st.write("#", key="sheet-a")')])).toEqual(['placed']);
      expect(statusOf(one, [file("x = 'a # b'; y = 'sheet-a'")])).toEqual(['placed']);
      expect(statusOf(one, [file('x = "q\\"#"; y = "sheet-a"')])).toEqual(['placed']);
      expect(statusOf(one, [file('x = "# sheet-a"')])).toEqual(['placed']);
    });
    it('Python: a triple-quoted string is a string, not a comment', () => {
      expect(statusOf(one, [file('"""\n# not a comment, sheet-a\n"""')])).toEqual(['placed']);
      expect(statusOf(one, [file("'''sheet-a'''")])).toEqual(['placed']);
      expect(statusOf(one, [file('x = """a\n# b\n"""\n# sheet-a')])).toEqual(['missing']);
    });
    it('Python: a string left open at the end of a line does not hide a later comment', () => {
      expect(statusOf(one, [file("x = 'abc\n# sheet-a")])).toEqual(['missing']);
    });
    it('JS family: // inside a string, and a URL, is not a comment', () => {
      expect(statusOf(one, [file('const u = "https://x/y"; const k = "sheet-a";', 'a.js')])).toEqual(['placed']);
      expect(statusOf(one, [file("fetch('https://x/y', { key: 'sheet-a' })", 'a.ts')])).toEqual(['placed']);
      expect(statusOf(one, [file('const s = "a // b sheet-a";', 'a.tsx')])).toEqual(['placed']);
      expect(statusOf(one, [file('const s = "a /* b */ sheet-a";', 'a.jsx')])).toEqual(['placed']);
      expect(statusOf(one, [file('<a href="https://x/y" data-slot="sheet-a" />', 'a.jsx')])).toEqual(['placed']);
    });
    it('JS family: a template literal is a string, including text with // and a nested ${ }', () => {
      expect(statusOf(one, [file('const t = `http://x // sheet-a`;', 'a.js')])).toEqual(['placed']);
      expect(statusOf(one, [file('const t = `a ${b ? `c` : "d"} e`; // sheet-a', 'a.js')])).toEqual(['missing']);
      expect(statusOf(one, [file('const t = `${f({ a: 1 })} // sheet-a`;', 'a.js')])).toEqual(['placed']);
      expect(statusOf(one, [file('const t = `${x /* sheet-a */}`;', 'a.js')])).toEqual(['missing']);
    });
    it('JS family: a quote inside a block comment does not start a string', () => {
      expect(statusOf(one, [file("/* don't */\nconst k = 'sheet-a';", 'a.js')])).toEqual(['placed']);
    });
    it('an unclosed block comment runs to the end of the file', () => {
      expect(statusOf(one, [file('const a = 1;\n/* sheet-a', 'a.js')])).toEqual(['missing']);
      expect(statusOf(one, [file('<p></p>\n<!-- sheet-a', 'a.html')])).toEqual(['missing']);
    });
    it('Python: * at the start of a line is code, not a comment', () => {
      expect(statusOf(one, [file('f(\n  *sheet-a)')])).toEqual(['placed']);
    });
  });

  it('handles CRLF and reports 1-based lines', () => {
    const r = checkMigration(manifestOf([slotItem('sheet-a'), slotItem('sheet-b')]), [
      file('x = 1\r\n# TODO(tableau-lineage:sheet-a)\r\nkey="sheet-b"\r\n'),
    ]);
    expect(r.findings.map((f) => f.status)).toEqual(['todo', 'placed']);
    expect(r.findings[0].where).toEqual(['app.py:2']);
    expect(r.findings[1].where).toEqual(['app.py:3']);
  });

  it('caps where at three, in file order', () => {
    const body = ['key="sheet-a"', 'key="sheet-a"', 'key="sheet-a"', 'key="sheet-a"'];
    const r = checkMigration(manifestOf([slotItem('sheet-a')]), [file(body.join('\n'), 'one.py'), file(body.join('\n'), 'two.py')]);
    expect(r.findings[0].where).toEqual(['one.py:1', 'one.py:2', 'one.py:3']);
    const r2 = checkMigration(manifestOf([slotItem('sheet-a')]), [file('x', 'one.py'), file('key="sheet-a"', 'two.py')]);
    expect(r2.findings[0].where).toEqual(['two.py:1']);
  });
});

describe('longest id rule', () => {
  const m = manifestOf([slotItem('sheet-sales'), slotItem('sheet-sales-2')]);

  it('gives sheet-sales-2 to the longer id', () => {
    expect(statusOf(m, [file('key="sheet-sales-2"')])).toEqual(['missing', 'placed']);
  });
  it('gives sheet-sales-graph to sheet-sales', () => {
    expect(statusOf(m, [file('key="sheet-sales-graph"')])).toEqual(['placed', 'missing']);
  });
  it('gives sheet-salesforce to nothing', () => {
    expect(statusOf(m, [file('key="sheet-salesforce"')])).toEqual(['missing', 'missing']);
  });
  it('counts the plain id too', () => {
    expect(statusOf(m, [file('key="sheet-sales"\nkey="sheet-sales-2"')])).toEqual(['placed', 'placed']);
  });
  it('does not match a token that merely contains the id', () => {
    expect(statusOf(m, [file('xsheet-sales\nsheet-salesx')])).toEqual(['missing', 'missing']);
  });
});

describe('name evidence', () => {
  const m = manifestOf([
    nameItem('calc-profit-ratio', 'Profit Ratio'),
    nameItem('action-filter-region', 'Filter Region'),
    nameItem('data-orders', 'Orders'),
    nameItem('calc-xy', 'xy'),
  ]);

  it('is mentioned by id, in code or in a comment, as the brief asks for it', () => {
    const r = checkMigration(m, [file('x = "calc-profit-ratio"')]);
    expect(r.findings[0].status).toBe('mentioned');
    expect(r.findings[0].where).toEqual(['app.py:1']);
    for (const [t, path] of [['# uses calc-profit-ratio here', 'a.py'], ['x = 1  # calc-profit-ratio', 'a.py'], ['f() // calc-profit-ratio', 'a.js'], ['<p></p><!-- calc-profit-ratio -->', 'a.html'], ['y = 2\n/* calc-profit-ratio:\n   margin */\nz = 3', 'a.ts']]) {
      const f = checkMigration(m, [file(t, path)]).findings[0];
      expect(f.status, t).toBe('mentioned');
      expect(f.where, t).toEqual([`${path}:${t.split('\n').findIndex((l) => l.includes('calc-profit-ratio')) + 1}`]);
    }
  });
  it('is not mentioned by its name when the name only sits in a comment', () => {
    for (const [t, path] of [['# Profit Ratio', 'a.py'], ['x = 1  # Profit Ratio', 'a.py'], ['f() // Profit Ratio', 'a.js'], ['<p></p><!-- Profit Ratio -->', 'a.html']]) {
      expect(checkMigration(m, [file(t, path)]).findings[0].status, t).toBe('not-mentioned');
    }
  });
  it('is mentioned by label, case-insensitively, as a whole phrase', () => {
    expect(statusOf(m, [file('df["PROFIT ratio"] = 1')])[0]).toBe('mentioned');
    expect(statusOf(m, [file('profit ratios = 1')])[0]).toBe('not-mentioned');
    expect(statusOf(m, [file('superorders = 1')])[2]).toBe('not-mentioned');
    expect(statusOf(m, [file('df = load("Orders")')])[2]).toBe('mentioned');
  });
  it('is not mentioned when absent', () => {
    expect(statusOf(m, [file('print(1)')])).toEqual(['not-mentioned', 'not-mentioned', 'not-mentioned', 'not-mentioned']);
  });
  it('matches labels under four characters only by id', () => {
    expect(statusOf(m, [file('xy = 1')])[3]).toBe('not-mentioned');
    expect(statusOf(m, [file('calc_xy = "calc-xy"')])[3]).toBe('mentioned');
  });
  it('records label hits across lines and files, capped at three', () => {
    const r = checkMigration(m, [file('orders\nx\norders\norders', 'a.py'), file('orders', 'b.py')]);
    expect(r.findings[2].where).toEqual(['a.py:1', 'a.py:3', 'a.py:4']);
  });
  it('merges id hits and label hits in line order', () => {
    const r = checkMigration(m, [file('a\nprofit ratio\nb\ncalc-profit-ratio')]);
    expect(r.findings[0].where).toEqual(['app.py:2', 'app.py:4']);
  });
  it('skips label phrase search on lines over 20000 characters but still finds ids', () => {
    const long = 'x'.repeat(25000);
    expect(statusOf(m, [file(`${long} profit ratio ${long}`)])[0]).toBe('not-mentioned');
    expect(statusOf(m, [file(`${long} calc-profit-ratio ${long}`)])[0]).toBe('mentioned');
  });
});

describe('summary and odd input', () => {
  it('has all five keys and totals equal the finding count', () => {
    const m = manifestOf([slotItem('a-1'), slotItem('a-2'), slotItem('a-3'), nameItem('calc-x', 'Alpha beta'), nameItem('calc-y', 'Gamma delta')]);
    const r = checkMigration(m, [file('# TODO(tableau-lineage:a-1)\nkey="a-2"\nalpha beta')]);
    expect(Object.keys(r.summary).sort()).toEqual(['missing', 'mentioned', 'not-mentioned', 'placed', 'todo'].sort());
    expect(r.summary).toEqual({ todo: 1, placed: 1, missing: 1, mentioned: 1, 'not-mentioned': 1 });
    const total = Object.values(r.summary).reduce((a, b) => a + b, 0);
    expect(total).toBe(r.findings.length);
    expect(r.findings.map((f) => f.id)).toEqual(m.items.map((i) => i.id));
  });

  it('handles an empty file list and an empty manifest', () => {
    const none = checkMigration(manifestOf([slotItem('a'), nameItem('calc-b', 'Beta thing')]), []);
    expect(none.findings.map((f) => f.status)).toEqual(['missing', 'not-mentioned']);
    expect(none.filesScanned).toBe(0);
    const empty = checkMigration(manifestOf([]), [file('anything')]);
    expect(empty.findings).toEqual([]);
    expect(Object.values(empty.summary)).toEqual([0, 0, 0, 0, 0]);
    expect(empty.caveats.length).toBeGreaterThanOrEqual(3);
    expect(empty.caveats.length).toBeLessThanOrEqual(4);
  });

  it('lets the first duplicate id win', () => {
    const m = manifestOf([slotItem('a-1', { label: 'first' }), slotItem('a-1', { label: 'second' })]);
    const r = checkMigration(m, [file('key="a-1"')]);
    expect(r.findings.map((f) => [f.label, f.status])).toEqual([
      ['first', 'placed'],
      ['second', 'placed'],
    ]);
    expect(r.summary.placed).toBe(2);
  });

  it('does not throw on hostile ids and labels and never treats them as patterns', () => {
    const m = manifestOf([
      nameItem('calc-1', '(.*)+$[a-z'),
      nameItem('calc-2', '\\'),
      nameItem('calc-3', ''),
      nameItem('calc-4', '   '),
      nameItem('calc-5', 'a'.repeat(100000)),
      nameItem('calc-6', 'line one\nline two'),
      slotItem('(.*)'),
      slotItem('[a-'),
      slotItem(''),
      slotItem('a\u0000b'),
    ]);
    const files = [file('plain text with abc and aaaa\nline one\nline two\n(.*)+$[a-z?')];
    expect(() => checkMigration(m, files)).not.toThrow();
    const r = checkMigration(m, files);
    expect(r.findings[0].status).toBe('mentioned');
    expect(r.findings[1].status).toBe('not-mentioned');
    expect(r.findings[2].status).toBe('not-mentioned');
    expect(r.findings[4].status).toBe('not-mentioned');
    expect(r.findings[5].status).toBe('not-mentioned');
    expect(r.findings[6].status).toBe('missing');
    expect(r.findings[8].status).toBe('missing');
  });

  it('a label that looks like a pattern matches only itself', () => {
    const m = manifestOf([nameItem('calc-1', 'a.*c')]);
    expect(statusOf(m, [file('abc')])).toEqual(['not-mentioned']);
    expect(statusOf(m, [file('see a.*c now')])).toEqual(['mentioned']);
  });

  it('cannot forge a marker through a workbook-controlled slot id', () => {
    const m = manifestOf([slotItem('a)'), slotItem('a')]);
    expect(statusOf(m, [file('# TODO(tableau-lineage:a)')])).toEqual(['missing', 'todo']);
  });

  it('finishes a 2 MB single line quickly', () => {
    const items: ManifestItem[] = [];
    for (let i = 0; i < 50; i++) items.push(slotItem(`sheet-${i}`), nameItem(`calc-${i}`, `Calculation number ${i}`));
    const chunk = 'foo-bar baz-qux sheet-7-x calculation number 3 aaaa-aaaa-aaaa ';
    const big = chunk.repeat(Math.ceil((2 * 1024 * 1024) / chunk.length));
    const t0 = Date.now();
    const r = checkMigration(manifestOf(items), [file(big)]);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.findings.find((f) => f.id === 'sheet-7')?.status).toBe('placed');
    const hugeToken = 'a-'.repeat(1024 * 1024);
    const t1 = Date.now();
    checkMigration(manifestOf(items), [file(hugeToken)]);
    expect(Date.now() - t1).toBeLessThan(2000);
  });
});

describe('against generated starter code', () => {
  const variant = demoDashboard();
  const items: ManifestItem[] = variant.objects.map((o) =>
    slotItem(o.slot, { kind: o.kind, label: o.label }),
  );
  const m = manifestOf(items);
  const frameworks: SkeletonFramework[] = ['streamlit', 'react'];

  for (const fw of frameworks) {
    describe(fw, () => {
      const rendered = renderSkeleton('Demo', variant, fw);
      const f = rendered.files[0];
      const code = f.code;
      const target = variant.objects[0].slot;
      const other = variant.objects[1].slot;

      it('reports every fresh slot as todo', () => {
        const r = checkMigration(m, [{ path: f.path, text: code }]);
        expect(r.summary.todo).toBe(items.length);
        expect(r.summary.placed + r.summary.missing).toBe(0);
      });

      it('turns one slot into placed when its marker line is removed', () => {
        const marker = todoMarker(target);
        const text = code.split('\n').filter((l) => l.indexOf(marker) < 0).join('\n');
        expect(text.length).toBeLessThan(code.length);
        const r = checkMigration(m, [{ path: f.path, text }]);
        const byId = new Map(r.findings.map((x) => [x.id, x.status]));
        expect(byId.get(target)).toBe('placed');
        expect(byId.get(other)).toBe('todo');
        expect(r.summary.todo).toBe(items.length - 1);
        expect(r.summary.placed).toBe(1);
      });

      it('turns one slot into missing when its element is deleted', () => {
        const text = code.split('\n').filter((l) => l.indexOf(target) < 0).join('\n');
        const r = checkMigration(m, [{ path: f.path, text }]);
        const byId = new Map(r.findings.map((x) => [x.id, x.status]));
        expect(byId.get(target)).toBe('missing');
        expect(byId.get(other)).toBe('todo');
      });
    });
  }
});

describe('mentioned and not-mentioned', () => {
  const calc = nameItem('calc-total-patients', 'Total Patients');

  it('the starter\'s own description comments do not count as a mention', () => {
    const m = manifestOf([calc, slotItem('sheet-total-patients')]);
    const py = ['# TODO(tableau-lineage:sheet-total-patients) sheet "Total Patients"', '# bar chart: rows Total Patients'].join('\n');
    const js = ['// Total Patients again', '/* Total Patients */'].join('\n');
    const html = '<!-- Total Patients -->';
    const jsx = '{/* Total Patients */}';
    expect(statusOf(m, [file(py), file(js, 'a.js'), file(html, 'a.html'), file(jsx, 'a.jsx')])).toEqual(['not-mentioned', 'todo']);
  });

  it('the name on a line of code is a mention and the name in a comment is not; the calc id is a mention anywhere', () => {
    expect(statusOf(manifestOf([calc]), [file('df["Total Patients"] = df.x.sum()')])).toEqual(['mentioned']);
    expect(statusOf(manifestOf([calc]), [file('q = "calc-total-patients"  # built in query_total()')])).toEqual(['mentioned']);
    expect(statusOf(manifestOf([calc]), [file('x = 1  # unrelated')])).toEqual(['not-mentioned']);
    expect(statusOf(manifestOf([calc]), [file('x = 1  # Total Patients')])).toEqual(['not-mentioned']);
    expect(statusOf(manifestOf([calc]), [file('# calc-total-patients is built in query_total()')])).toEqual(['mentioned']);
    expect(statusOf(manifestOf([calc]), [file('def q():\n    return 1  # calc-total-patients')])).toEqual(['mentioned']);
  });

  it('an untouched starter reports no calculation as mentioned', () => {
    const m = manifestOf([slotItem('sheet-a', { label: 'Total Patients' }), calc]);
    const code = renderSkeleton('Dash', demoDashboard(), 'streamlit').files[0].code;
    const r = checkMigration(m, [file(code)]);
    expect(r.summary.mentioned).toBe(0);
  });
});

describe('slot ids inside text copied from the workbook', () => {
  const items = [
    slotItem('sheet-a'),
    slotItem('sheet-b'),
    slotItem('sheet-c'),
    slotItem('text-notes', { kind: 'text', label: 'Notes: see sheet-a and sheet-b for detail' }),
  ];
  const m = manifestOf(items);

  it('an id that only sits in a copied text is missing, not placed', () => {
    const app = 'st.markdown("Notes: see sheet-a and sheet-b for detail", key="text-notes")\n';
    expect(statusOf(m, [file(app)])).toEqual(['missing', 'missing', 'missing', 'placed']);
  });

  it('escaped quotes and line breaks in the copy still match', () => {
    const app = 'st.markdown("Notes:\\nsee \\"sheet-a\\" and sheet-b for detail", key="text-notes")\n';
    const r = checkMigration(manifestOf([...items.slice(0, 3), slotItem('text-notes', { kind: 'text', label: 'Notes:\nsee "sheet-a" and sheet-b for detail' })]), [file(app)]);
    expect(r.findings.map((f) => f.status)).toEqual(['missing', 'missing', 'missing', 'placed']);
  });

  it('the same id used for real next to the copy still counts', () => {
    const app = ['st.markdown("Notes: see sheet-a and sheet-b for detail", key="text-notes")', 'st.plotly_chart(fig, key="sheet-a")'].join('\n');
    expect(statusOf(m, [file(app)])).toEqual(['placed', 'missing', 'missing', 'placed']);
  });

  it('full text passed in options covers ids beyond the clipped label', () => {
    const long = 'x '.repeat(40) + 'then sheet-c is listed here';
    const mm = manifestOf([slotItem('sheet-c'), slotItem('text-n', { kind: 'text', label: 'x x x x' })]);
    const app = `st.markdown("${long}", key="text-n")\n`;
    expect(checkMigration(mm, [file(app)]).findings[0].status).toBe('placed');
    expect(checkMigration(mm, [file(app)], { copiedTexts: [long] }).findings[0].status).toBe('missing');
  });

  it('a text that is only an id gives no way to tell, so the id counts', () => {
    const mm = manifestOf([slotItem('sheet-a'), slotItem('text-n', { kind: 'text', label: 'sheet-a' })]);
    expect(checkMigration(mm, [file('st.markdown("sheet-a", key="text-n")')]).findings[0].status).toBe('placed');
  });
});

describe('long lines', () => {
  it('a line of repeated marker heads is scanned in linear time', () => {
    const m = manifestOf([slotItem('sheet-a')]);
    const t0 = Date.now();
    const r = checkMigration(m, [file('TODO(tableau-lineage:'.repeat(60000))]);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.findings[0].status).toBe('missing');
  });

  it('a real marker still counts next to forged long ones', () => {
    const m = manifestOf([slotItem('sheet-a')]);
    const r = checkMigration(m, [file('TODO(tableau-lineage:'.repeat(1000) + ' TODO(tableau-lineage:sheet-a)')]);
    expect(r.findings[0].status).toBe('todo');
  });
});

describe('comment scanning on large and hostile text', () => {
  const one = manifestOf([slotItem('sheet-a')]);
  it('a megabyte of comments, quotes and braces is scanned in linear time', () => {
    const t0 = Date.now();
    for (const [text, path] of [
      ['#\n'.repeat(500000), 'a.py'],
      ['//\n'.repeat(250000), 'a.js'],
      ['/**/'.repeat(250000), 'a.ts'],
      ['<!---->'.repeat(150000), 'a.html'],
      ['<script>//\n</script>'.repeat(50000), 'a.html'],
      ['<style>/**/</style><!---->'.repeat(40000), 'a.html'],
      ['<script'.repeat(140000), 'a.html'],
      ['<script>' + '`${'.repeat(300000), 'a.html'],
      ['`${'.repeat(300000), 'a.js'],
      ["'".repeat(1000000), 'a.py'],
      ['"""'.repeat(300000), 'a.py'],
    ]) {
      expect(checkMigration(one, [file(text, path)]).findings[0].status).toBe('missing');
    }
    expect(Date.now() - t0).toBeLessThan(8000);
  });

  it('the caveats say what is left after comments are removed', () => {
    const c = checkMigration(one, []).caveats.join(' ');
    expect(c).toMatch(/only has its id somewhere in the text, a comment included, or its name in the code/);
    expect(c).toMatch(/inside a string that is not code, such as a docstring or a message/);
    expect(c).not.toMatch(/line-start heuristic/);
  });
});

describe('ids in a text object of a real starter', () => {
  it('the starter of a text that lists other slots does not place them, in every framework', () => {
    const v = makeVariant(makeCanvas(1000, 800), [
      { label: 'Notes', x: 0, y: 0, w: 1000, h: 100, kind: 'text', text: 'Charts: sheet-revenue-chart, sheet-cost-chart and sheet-profit-chart' },
    ]);
    const notesSlot = v.objects[0].slot;
    const m = manifestOf([
      slotItem(notesSlot, { kind: 'text', label: 'Charts: sheet-revenue-chart, sheet-cost-chart and sheet-profit-chart' }),
      slotItem('sheet-revenue-chart'),
      slotItem('sheet-cost-chart'),
      slotItem('sheet-profit-chart'),
    ]);
    for (const fw of ['streamlit', 'dash', 'react', 'html'] as SkeletonFramework[]) {
      const code = renderSkeleton('D', v, fw).files[0].code.split('\n').filter((l) => !l.includes('TODO(tableau-lineage:')).join('\n');
      const statuses = checkMigration(m, [file(code)]).findings.map((f) => f.status);
      expect(statuses.slice(1), fw).toEqual(['missing', 'missing', 'missing']);
    }
  });
});
