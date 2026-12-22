// One shared answer to "which characters can hide text from a person reading
// it". Workbook text reaches Markdown, generated source code, a text wireframe
// and JSON; if each of those kept its own list, a character removed in one
// place and kept in another could join two harmless pieces into something that
// is not harmless. So every writer uses the functions below and nothing else.
// Pure string functions, no imports: they run in the browser and in Node.

/**
 * True for a character that draws nothing and only changes how its neighbours
 * are read: soft hyphen, zero-width and joining characters, direction marks and
 * overrides, fillers, variation selectors and the whole tag block.
 *
 * One emoji selector (U+FE0F) is kept when it directly follows a symbol, so a
 * warning sign in a dashboard title still looks like one. A run of selectors is
 * never kept, because a run can carry hidden data.
 */
function isInvisible(cp: number, prevKept: number): boolean {
  if (cp < 0xad) return false;
  if (cp === 0xad || cp === 0x34f || cp === 0x61c) return true;
  if (cp === 0x115f || cp === 0x1160 || cp === 0x17b4 || cp === 0x17b5) return true;
  if (cp >= 0x180b && cp <= 0x180f) return true;
  if (cp >= 0x200b && cp <= 0x200f) return true;
  if (cp >= 0x202a && cp <= 0x202e) return true;
  if (cp >= 0x2060 && cp <= 0x206f) return true;
  if (cp === 0x3164 || cp === 0xffa0 || cp === 0xfeff) return true;
  if (cp >= 0xfe00 && cp <= 0xfe0e) return true;
  if (cp === 0xfe0f) return !(prevKept >= 0x203c && prevKept !== 0xfe0f);
  if (cp >= 0xfff9 && cp <= 0xfffb) return true;
  if (cp >= 0xe0000 && cp <= 0xe0fff) return true;
  return false;
}

/** Cheap test so ordinary text is returned untouched without a second pass. */
const MAYBE_INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb\udb40]/;

/**
 * The text without invisible characters. One pass, linear in the length of the
 * text. Visible characters, spaces, tabs and line breaks are left alone.
 */
export function stripInvisible(text: string): string {
  if (!MAYBE_INVISIBLE.test(text)) return text;
  let out = '';
  let prevKept = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) as number;
    if (isInvisible(cp, prevKept)) continue;
    out += ch;
    prevKept = cp;
  }
  return out;
}

/** Control characters other than tab, line feed and carriage return, plus the line and paragraph separators. */
const HARD_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/g;

/**
 * A string made safe to return as data (a JSON value, say): invisible
 * characters removed and control characters dropped. Tabs and line breaks are
 * kept, because formulas and SQL use them.
 */
export function cleanDataText(text: string): string {
  return stripInvisible(text).replace(HARD_CONTROLS, '');
}
