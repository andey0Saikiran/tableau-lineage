// Reads the source text of a rebuilt dashboard app and says, for every item in
// a migration manifest, what the code shows. Pure text work: no file system,
// no Node or Vite imports, so it runs in the browser and inside the MCP server.
//
// Manifest text (ids, labels) comes from a workbook and is untrusted. No
// regular expression is ever built from it. Matching uses indexOf, Maps and
// small character checks written here.

import { TODO_MARKER_PATTERN } from './layoutSkeleton';
import type { CheckFinding, CheckStatus, MigrationCheckResult, MigrationManifest } from './layoutTypes';

export interface CheckFile {
  path: string;
  text: string;
}

export interface CheckOptions {
  /**
   * Full text of the text, title and button objects of the dashboard. A slot id
   * written inside such a text is copied into the app together with the text,
   * so it is not evidence that another object was built. When this is left out,
   * the labels of the text and title items in the manifest are used, which are
   * clipped.
   */
  copiedTexts?: string[];
}

/** Longest copied text, in characters, and the most texts and contexts looked at. */
const MAX_COPY_CHARS = 4000;
const MAX_COPY_TEXTS = 500;
const MAX_COPY_CTX = 8;
const MAX_COPY_TOKENS = 2000;

const MAX_WHERE = 3;
/** Lines longer than this are tokenised but not searched for label phrases. */
const MAX_PHRASE_LINE = 20000;
/** Labels shorter than this are matched by id only. */
const MIN_PHRASE_LEN = 4;
const MARKER_HEAD = 'TODO(tableau-lineage:';

/** A slot id is made of letters, digits and hyphens (see slugify in layoutCore). Fixed pattern, no workbook text. */
const TOKEN_RE = /[\p{L}\p{N}-]+/gu;
const ALNUM_RE = /^[\p{L}\p{N}]$/u;
const MARKER_RE = new RegExp(TODO_MARKER_PATTERN, 'g');

const COMMENT_STARTS = ['#', '//', '/*', '*', '<!--', '{/*'];

/**
 * Fallback for file types without a scanner (.vue, .svelte): a line counts as a
 * comment when its first characters open one. It does not parse any language,
 * so a comment after code on the same line, or a line inside a block comment
 * that does not start with "*", is read as code.
 */
function isCommentOnly(line: string): boolean {
  let i = 0;
  while (i < line.length && (line.charCodeAt(i) <= 32 || line.charCodeAt(i) === 0xa0 || line.charCodeAt(i) === 0xfeff)) i++;
  for (const s of COMMENT_STARTS) {
    if (line.startsWith(s, i)) return true;
  }
  return false;
}

type Lang = 'py' | 'js' | 'html';

const JS_EXTENSIONS = new Set(['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts']);

/** The comment syntax scanner for a file, chosen by its extension; null when there is none. */
function langOf(filePath: string): Lang | null {
  const dot = filePath.lastIndexOf('.');
  if (dot < 0) return null;
  const ext = filePath.slice(dot + 1).toLowerCase();
  if (ext === 'py') return 'py';
  if (JS_EXTENSIONS.has(ext)) return 'js';
  if (ext === 'html' || ext === 'htm') return 'html';
  return null;
}

/** End of a quoted string that starts at i. A single-quoted string also ends at a line break. */
function skipQuoted(text: string, i: number, triple: boolean): number {
  const n = text.length;
  const q = text.charCodeAt(i);
  let j = i + (triple ? 3 : 1);
  while (j < n) {
    const c = text.charCodeAt(j);
    if (c === 92) {
      j += text.charCodeAt(j + 1) === 13 && text.charCodeAt(j + 2) === 10 ? 3 : 2;
    } else if (c === q && (!triple || (text.charCodeAt(j + 1) === q && text.charCodeAt(j + 2) === q))) {
      return j + (triple ? 3 : 1);
    } else if (c === 10 && !triple) {
      return j;
    } else {
      j++;
    }
  }
  return n;
}

/**
 * Comments of JS, JSX, TS or TSX text, added to `out` as start and end offsets
 * moved by `base`. "//" and slash-star blocks (so also the JSX form), with quoted
 * strings and template literals, including "${ }" inside them. One linear pass.
 */
function jsCommentRanges(text: string, base: number, out: number[]): void {
  const n = text.length;
  // "depth" counts open braces; a "${" in a template literal remembers the depth it opened at.
  const exprDepths: number[] = [];
  let depth = 0;
  let inTemplate = false;
  let i = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (inTemplate) {
      if (c === 92) i += 2;
      else if (c === 96) {
        inTemplate = false;
        i++;
      } else if (c === 36 && text.charCodeAt(i + 1) === 123) {
        exprDepths.push(++depth);
        inTemplate = false;
        i += 2;
      } else i++;
    } else if (c === 47 && text.charCodeAt(i + 1) === 47) {
      let e = text.indexOf('\n', i);
      if (e < 0) e = n;
      out.push(base + i, base + e);
      i = e;
    } else if (c === 47 && text.charCodeAt(i + 1) === 42) {
      const e = text.indexOf('*/', i + 2);
      const end = e < 0 ? n : e + 2;
      out.push(base + i, base + end);
      i = end;
    } else if (c === 39 || c === 34) {
      i = skipQuoted(text, i, false);
    } else if (c === 96) {
      inTemplate = true;
      i++;
    } else if (c === 123) {
      depth++;
      i++;
    } else if (c === 125) {
      if (exprDepths.length > 0 && exprDepths[exprDepths.length - 1] === depth) {
        exprDepths.pop();
        inTemplate = true;
      }
      if (depth > 0) depth--;
      i++;
    } else {
      i++;
    }
  }
}

/** Slash-star comments of a style block, added to `out` moved by `base`. */
function cssCommentRanges(text: string, base: number, out: number[]): void {
  const n = text.length;
  let i = text.indexOf('/*');
  while (i >= 0) {
    const e = text.indexOf('*/', i + 2);
    const end = e < 0 ? n : e + 2;
    out.push(base + i, base + end);
    i = e < 0 ? -1 : text.indexOf('/*', end);
  }
}

/**
 * Comments of an HTML file: comment blocks, the JS comments inside script
 * blocks and the slash-star comments inside style blocks. Each of the three
 * openers is searched for again only once the scan has passed it, so the work
 * stays linear in the text however many blocks there are.
 */
function htmlCommentRanges(text: string, out: number[]): void {
  const n = text.length;
  const lower = text.toLowerCase();
  const OPENERS = ['<!--', '<script', '<style'];
  const next = OPENERS.map((o) => lower.indexOf(o));
  let i = 0;
  for (;;) {
    let which = -1;
    for (let k = 0; k < next.length; k++) if (next[k] >= 0 && (which < 0 || next[k] < next[which])) which = k;
    if (which < 0) break;
    const at = next[which];
    if (which === 0) {
      const e = text.indexOf('-->', at + 4);
      const end = e < 0 ? n : e + 3;
      out.push(at, end);
      i = end;
    } else {
      const tagEnd = text.indexOf('>', at);
      if (tagEnd < 0) break;
      const closer = which === 1 ? '</script' : '</style';
      const close = lower.indexOf(closer, tagEnd + 1);
      const end = close < 0 ? n : close;
      const body = text.slice(tagEnd + 1, end);
      if (which === 1) jsCommentRanges(body, tagEnd + 1, out);
      else cssCommentRanges(body, tagEnd + 1, out);
      i = end;
    }
    for (let k = 0; k < next.length; k++) if (next[k] >= 0 && next[k] < i) next[k] = lower.indexOf(OPENERS[k], i);
  }
}

/**
 * Start and end offsets (flat list: start, end, start, end ...) of every comment.
 * One linear pass that knows string literals, so a "#" or "//" inside a string
 * or a URL is not a comment. Python: "#", with quoted and triple-quoted strings.
 * JS, JSX, TS, TSX: see jsCommentRanges. HTML: see htmlCommentRanges.
 * An unclosed block comment runs to the end of the file.
 */
function commentRanges(text: string, lang: Lang): number[] {
  const out: number[] = [];
  const n = text.length;
  if (lang === 'html') {
    htmlCommentRanges(text, out);
    return out;
  }
  if (lang === 'js') {
    jsCommentRanges(text, 0, out);
    return out;
  }
  let i = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 35) {
      let e = text.indexOf('\n', i);
      if (e < 0) e = n;
      out.push(i, e);
      i = e;
    } else if (c === 39 || c === 34) {
      i = skipQuoted(text, i, text.charCodeAt(i + 1) === c && text.charCodeAt(i + 2) === c);
    } else {
      i++;
    }
  }
  return out;
}

/** The text with every comment (keepComments false) or everything but the comments (true) turned into spaces; line breaks stay, so offsets and line numbers do not move. */
function withRanges(text: string, ranges: number[], keepComments: boolean): string {
  const blank = (s: string): string => s.replace(/[^\r\n]/g, ' ');
  const parts: string[] = [];
  let at = 0;
  for (let k = 0; k < ranges.length; k += 2) {
    const piece = text.slice(at, ranges[k]);
    parts.push(keepComments ? blank(piece) : piece);
    const comment = text.slice(ranges[k], ranges[k + 1]);
    parts.push(keepComments ? comment : blank(comment));
    at = ranges[k + 1];
  }
  const rest = text.slice(at);
  parts.push(keepComments ? blank(rest) : rest);
  return parts.join('');
}

/** The tokens just before and just after a slot id inside a copied text; null at an end of the text. */
interface CopyContext {
  prev: string | null;
  next: string | null;
}

interface ItemState {
  evidence: 'slot' | 'name';
  phrase: string | null;
  marker: string[];
  code: string[];
  comment: string[];
  mention: string[];
  copies: CopyContext[];
}

/** Escaped quotes, backslashes and line breaks of source strings become spaces, so a copied text reads as it does in the workbook. */
const ESCAPES_RE = /\\[nrt"'\\]/g;
const normEsc = (line: string): string => (line.indexOf('\\') >= 0 ? line.replace(ESCAPES_RE, ' ') : line);

function emptySummary(): Record<CheckStatus, number> {
  return { placed: 0, todo: 0, missing: 0, mentioned: 0, 'not-mentioned': 0 };
}

/** True when the character just before index i (or just after the end index) is a letter or digit. */
function alnumBefore(s: string, i: number): boolean {
  if (i <= 0) return false;
  const lo = s.charCodeAt(i - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && i >= 2) return ALNUM_RE.test(s.slice(i - 2, i));
  return ALNUM_RE.test(s.charAt(i - 1));
}
function alnumAt(s: string, i: number): boolean {
  if (i >= s.length) return false;
  const hi = s.charCodeAt(i);
  if (hi >= 0xd800 && hi <= 0xdbff && i + 1 < s.length) return ALNUM_RE.test(s.slice(i, i + 2));
  return ALNUM_RE.test(s.charAt(i));
}

function pushCapped(list: string[], where: string): void {
  if (list.length < MAX_WHERE && list[list.length - 1] !== where) list.push(where);
}

/** Start offset of every line in s (lines end at "\n"). */
function lineStartsOf(s: string): number[] {
  const starts = [0];
  let p = s.indexOf('\n');
  while (p >= 0) {
    starts.push(p + 1);
    p = s.indexOf('\n', p + 1);
  }
  return starts;
}

/** Index of the line holding offset pos. */
function lineIndexAt(starts: number[], pos: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function checkMigration(manifest: MigrationManifest, files: CheckFile[], opts?: CheckOptions): MigrationCheckResult {
  // First item with an id wins; later items with the same id share its result.
  const states = new Map<string, ItemState>();
  let maxIdLen = 0;
  for (const item of manifest.items) {
    if (states.has(item.id)) continue;
    const label = item.label.trim().toLowerCase();
    const searchable =
      item.evidence === 'name' &&
      label.length >= MIN_PHRASE_LEN &&
      label.indexOf('\n') < 0 &&
      label.indexOf('\r') < 0;
    states.set(item.id, {
      evidence: item.evidence,
      phrase: searchable ? label : null,
      marker: [],
      code: [],
      comment: [],
      mention: [],
      copies: [],
    });
    if (item.id.length > maxIdLen) maxIdLen = item.id.length;
  }
  const phraseItems = [...states.values()].filter((s) => s.phrase !== null);

  /** The state of the longest manifest id that equals the token or that the token extends with a hyphen. */
  const ownerOf = (token: string): ItemState | null => {
    for (let p = Math.min(token.length, maxIdLen); p >= 1; p--) {
      if (p === token.length) {
        const hit = states.get(token);
        if (hit) return hit;
      } else if (token.charCodeAt(p) === 45) {
        const hit = states.get(token.slice(0, p));
        if (hit) return hit;
      }
    }
    return null;
  };

  // Slot ids that sit inside text copied from the workbook: remember what surrounds each one.
  const sources: string[] = [...(opts?.copiedTexts ?? [])];
  for (const item of manifest.items) if (item.kind === 'text' || item.kind === 'title') sources.push(item.label);
  let anyCopies = false;
  for (const raw of sources.slice(0, MAX_COPY_TEXTS)) {
    const toks = normEsc(raw.length > MAX_COPY_CHARS ? raw.slice(0, MAX_COPY_CHARS) : raw).match(TOKEN_RE);
    if (!toks || toks.length < 2) continue;
    const n = Math.min(toks.length, MAX_COPY_TOKENS);
    for (let j = 0; j < n; j++) {
      const st = ownerOf(toks[j]);
      if (!st || st.evidence !== 'slot' || st.copies.length >= MAX_COPY_CTX) continue;
      st.copies.push({ prev: j === 0 ? null : toks[j - 1], next: j === toks.length - 1 ? null : toks[j + 1] });
      anyCopies = true;
    }
  }

  if (states.size > 0) {
    for (const file of files) {
      const text = file.text;
      // Comments are taken out with a scanner for the file types it knows. The text keeps its length and
      // line breaks, so every line number below is the real one.
      const lang = langOf(file.path);
      const ranges = lang ? commentRanges(text, lang) : [];
      const codeText = ranges.length > 0 ? withRanges(text, ranges, false) : text;
      const commentText = ranges.length > 0 ? withRanges(text, ranges, true) : null;
      const fileMentions = new Map<ItemState, number[]>();
      const noteMention = (st: ItemState, line: number): void => {
        const list = fileMentions.get(st);
        if (!list) fileMentions.set(st, [line]);
        else if (list.length < MAX_WHERE && !list.includes(line)) list.push(line);
      };

      let start = 0;
      let lineNo = 0;
      while (start <= text.length) {
        let end = text.indexOf('\n', start);
        if (end < 0) end = text.length;
        const stop = end > start && text.charCodeAt(end - 1) === 13 ? end - 1 : end;
        const raw = text.slice(start, stop);
        let codePart = codeText === text ? raw : codeText.slice(start, stop);
        let commentPart = commentText === null ? '' : commentText.slice(start, stop);
        lineNo++;
        start = end + 1;
        if (raw.length === 0) continue;
        if (!lang && isCommentOnly(raw)) {
          commentPart = raw;
          codePart = '';
        }

        const where = `${file.path}:${lineNo}`;
        if (raw.indexOf(MARKER_HEAD) >= 0) {
          // A marker normally sits in a comment, so it is read from the whole line and then taken out of both parts.
          for (const m of raw.matchAll(MARKER_RE)) {
            const st = states.get(m[1]);
            if (st && st.evidence === 'slot') pushCapped(st.marker, where);
          }
          codePart = codePart.replace(MARKER_RE, ' ');
          commentPart = commentPart.replace(MARKER_RE, ' ');
        }

        const note = (token: string, toks: string[] | null, k: number, inComment: boolean): void => {
          const st = ownerOf(token);
          if (!st) return;
          if (st.evidence !== 'slot') {
            // The brief asks for these ids in a comment next to the code that implements them, so a comment counts.
            noteMention(st, lineNo);
            return;
          }
          // An id that only sits inside text copied from the workbook is not a sign that its object was built.
          if (toks && st.copies.some((c) => (c.prev === null || toks[k - 1] === c.prev) && (c.next === null || toks[k + 1] === c.next))) return;
          pushCapped(inComment ? st.comment : st.code, where);
        };
        const scanPart = (part: string, inComment: boolean): void => {
          if (part.length === 0) return;
          if (anyCopies && part.length <= MAX_PHRASE_LINE) {
            const toks = normEsc(part).match(TOKEN_RE) ?? [];
            for (let k = 0; k < toks.length; k++) note(toks[k], toks, k, inComment);
          } else {
            TOKEN_RE.lastIndex = 0;
            let m: RegExpExecArray | null;
            while ((m = TOKEN_RE.exec(part)) !== null) note(m[0], null, 0, inComment);
          }
        };
        scanPart(codePart, false);
        scanPart(commentPart, true);
      }

      // Label phrases: one indexOf scan per label over the lower-cased file.
      if (phraseItems.length > 0 && text.length > 0) {
        const lower = codeText.toLowerCase();
        const starts = lineStartsOf(lower);
        for (const st of phraseItems) {
          const phrase = st.phrase as string;
          const have = fileMentions.get(st);
          if (st.mention.length >= MAX_WHERE || (have && have.length >= MAX_WHERE)) continue;
          let pos = lower.indexOf(phrase);
          while (pos >= 0) {
            const after = pos + phrase.length;
            if (!alnumBefore(lower, pos) && !alnumAt(lower, after)) {
              const li = lineIndexAt(starts, pos);
              const lineEnd = li + 1 < starts.length ? starts[li + 1] - 1 : lower.length;
              // A name inside a comment (the starter's own description lines, say) is not a sign the thing was built.
              // With a scanner the comments are already blank here; without one a whole-line check is all there is.
              if (lineEnd - starts[li] <= MAX_PHRASE_LINE && (lang !== null || !isCommentOnly(lower.slice(starts[li], lineEnd)))) {
                noteMention(st, li + 1);
                const cur = fileMentions.get(st);
                if (cur && cur.length >= MAX_WHERE) break;
              }
            }
            pos = lower.indexOf(phrase, pos + 1);
          }
        }
      }

      for (const [st, lines] of fileMentions) {
        lines.sort((a, b) => a - b);
        for (const ln of lines) pushCapped(st.mention, `${file.path}:${ln}`);
      }
    }
  }

  const summary = emptySummary();
  const findings: CheckFinding[] = [];
  for (const item of manifest.items) {
    const st = states.get(item.id);
    let status: CheckStatus;
    let where: string[];
    if (!st) {
      status = item.evidence === 'slot' ? 'missing' : 'not-mentioned';
      where = [];
    } else if (st.evidence === 'slot') {
      if (st.marker.length > 0) {
        status = 'todo';
        where = st.marker;
      } else if (st.code.length > 0) {
        status = 'placed';
        where = st.code;
      } else {
        status = 'missing';
        where = st.comment;
      }
    } else if (st.mention.length > 0) {
      status = 'mentioned';
      where = st.mention;
    } else {
      status = 'not-mentioned';
      where = [];
    }
    summary[status]++;
    findings.push({
      id: item.id,
      kind: item.kind,
      label: item.label,
      required: item.required,
      status,
      where: where.slice(0, MAX_WHERE),
    });
  }

  return {
    dashboard: manifest.dashboard,
    filesScanned: files.length,
    summary,
    findings,
    caveats: [
      'A slot id found in the code shows that an element carries it. It does not show that the chart uses the right fields, filters or sizes, or that it looks right. An id that only sits inside text copied from the workbook is not counted.',
      'A calculation, action or data source marked mentioned only has its id somewhere in the text, a comment included, or its name in the code. A name inside a comment is not counted, on its own line or after code, so the starter\'s own description lines do not count. A slot id that only sits in a comment is not counted as placed either.',
      'The check reads source text and does not run the app. For .py, .js, .jsx, .mjs, .cjs, .ts, .tsx, .html and .htm files it takes the comments out with a small scanner that knows quoted strings and template literals; in an HTML file that covers comment blocks and the comments inside script and style blocks. What is left is an id inside a string that is not code, such as a docstring or a message: it counts as placed. Other file types, such as .vue and .svelte, only have lines that start with a comment mark ignored.',
      'Files that were not given to the check are not checked. If the app spreads its code over more files, pass them all.',
    ],
  };
}
