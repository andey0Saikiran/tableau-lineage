// Helpers that make workbook text safe to place in a Markdown document. Names,
// captions, formulas and SQL come from a file anyone can write, so none of it
// may start a heading, list, quote, link or HTML tag, break out of a table cell
// or a code fence, or forge a TODO marker the migration check would count.
// Pure string functions, no imports: they run in the browser and in Node.

/** Control characters, including the line and paragraph separators. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
/** Zero-width and direction-changing characters can hide text from a reader. */
const INVISIBLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const LONE_SURROGATES = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** The start of the marker the migration check counts. Kept in step with layoutSkeleton. */
const MARKER_HEAD = 'TODO(tableau-lineage:';

/** Workbook text must never be able to forge a marker. Done after every removal that could join pieces. */
function defang(text: string): string {
  const head = MARKER_HEAD.toLowerCase();
  let out = '';
  let i = 0;
  const lower = text.toLowerCase();
  for (;;) {
    const at = lower.indexOf(head, i);
    if (at < 0) break;
    out += text.slice(i, at) + 'TODO (tableau-lineage:';
    i = at + head.length;
  }
  return out + text.slice(i);
}

/** One line: bad surrogates replaced, controls turned into spaces, invisible characters dropped, spaces collapsed. */
function oneLine(text: string): string {
  return String(text)
    .replace(LONE_SURROGATES, '\ufffd')
    .replace(CONTROL, ' ')
    .replace(INVISIBLE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Cut to a number of code points. Returns the text and whether it was cut. */
function cut(text: string, max: number): { text: string; cut: boolean } {
  const chars = Array.from(text);
  if (chars.length <= max) return { text, cut: false };
  return { text: chars.slice(0, max).join(''), cut: true };
}

/**
 * Inline prose on one line. Every character that Markdown reads as syntax is
 * backslash-escaped, and the characters that only matter at the start of a line
 * are escaped there, so the result is plain text wherever it is placed.
 */
export function mdText(text: string): string {
  let t = defang(oneLine(text));
  t = t.replace(/[\\`*_[\]<>|~&]/g, (m) => '\\' + m);
  // Bare addresses turn into links in GitHub-flavoured Markdown.
  t = t.replace(/:\/\//g, '\\://').replace(/\bwww\./gi, 'www\\.');
  if (/^[#+=-]/.test(t)) t = '\\' + t;
  t = t.replace(/^(\d+)([.)])/, '$1\\$2');
  return t;
}

/** Longest clip of a table cell, in characters. */
const CELL_MAX = 120;

/** mdText for a table cell: pipes are escaped by mdText, long text is cut and ends in "...". */
export function mdCell(text: string, max: number = CELL_MAX): string {
  const t = oneLine(text);
  const limit = Math.max(1, Math.floor(max));
  const c = cut(t, limit);
  return mdText(c.text) + (c.cut ? '...' : '');
}

/**
 * An inline code span. The backtick fence is longer than any backtick run in the
 * text, so the text cannot end the span early. Never empty. In a table cell pass
 * { table: true } so pipes are escaped.
 */
export function mdCode(text: string, opts?: { table?: boolean }): string {
  let t = defang(oneLine(text));
  if (opts?.table) t = t.split('|').join('\\|');
  if (t === '') return '` `';
  let longest = 0;
  for (const run of t.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  const fence = '`'.repeat(longest + 1);
  const pad = t.startsWith('`') || t.endsWith('`') ? ' ' : '';
  return fence + pad + t + pad + fence;
}

/**
 * A fenced block. The fence is longer than any backtick run inside the text, so
 * nothing in the text can close it. Control and invisible characters are
 * removed. Marker-like text is defanged unless keepMarkers is set, which is only
 * for code this tool generated itself.
 */
export function mdFence(text: string, lang = '', opts?: { keepMarkers?: boolean }): string {
  let t = String(text)
    .replace(LONE_SURROGATES, '\ufffd')
    .replace(/\r\n?|[\u0085\u2028\u2029]/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '')
    .replace(INVISIBLE, '')
    .replace(/\n+$/, '');
  if (!opts?.keepMarkers) t = defang(t);
  let longest = 0;
  for (const run of t.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  const fence = '`'.repeat(Math.max(3, longest + 1));
  const tag = lang.replace(/[^A-Za-z0-9_+-]/g, '').slice(0, 20);
  return `${fence}${tag}\n${t}\n${fence}`;
}
