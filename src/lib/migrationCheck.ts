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
 * Heuristic only: a line counts as a comment when its first characters open one.
 * It does not parse any language, so a line inside a block comment that does not
 * start with "*", or a docstring, is read as code.
 */
function isCommentOnly(line: string): boolean {
  let i = 0;
  while (i < line.length && (line.charCodeAt(i) <= 32 || line.charCodeAt(i) === 0xa0 || line.charCodeAt(i) === 0xfeff)) i++;
  for (const s of COMMENT_STARTS) {
    if (line.startsWith(s, i)) return true;
  }
  return false;
}

interface ItemState {
  evidence: 'slot' | 'name';
  phrase: string | null;
  marker: string[];
  code: string[];
  comment: string[];
  mention: string[];
}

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

export function checkMigration(manifest: MigrationManifest, files: CheckFile[]): MigrationCheckResult {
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

  if (states.size > 0) {
    for (const file of files) {
      const text = file.text;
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
        let line = text.slice(start, stop);
        lineNo++;
        start = end + 1;
        if (line.length === 0) continue;

        const where = `${file.path}:${lineNo}`;
        if (line.indexOf(MARKER_HEAD) >= 0) {
          line = line.replace(MARKER_RE, (_m, slot: string) => {
            const st = states.get(slot);
            if (st && st.evidence === 'slot') pushCapped(st.marker, where);
            return ' ';
          });
        }
        const commentOnly = isCommentOnly(line);

        TOKEN_RE.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = TOKEN_RE.exec(line)) !== null) {
          const st = ownerOf(m[0]);
          if (!st) continue;
          if (st.evidence === 'slot') pushCapped(commentOnly ? st.comment : st.code, where);
          else noteMention(st, lineNo);
        }
      }

      // Label phrases: one indexOf scan per label over the lower-cased file.
      if (phraseItems.length > 0 && text.length > 0) {
        const lower = text.toLowerCase();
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
              if (lineEnd - starts[li] <= MAX_PHRASE_LINE) {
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
      'A slot id found in the code shows that an element carries it. It does not show that the chart uses the right fields, filters or sizes, or that it looks right.',
      'A calculation, action or data source marked mentioned only has its id or name somewhere in the text. That can be a comment.',
      'The check reads source text and does not run the app. Comment detection is a line-start heuristic, so code inside a block comment or a docstring can be misread.',
      'Files that were not given to the check are not checked. If the app spreads its code over more files, pass them all.',
    ],
  };
}
