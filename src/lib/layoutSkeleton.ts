// Code skeletons: one dashboard layout turned into starter code for Streamlit,
// Dash, React or plain HTML. Every visible object becomes one real element that
// carries its slot id, next to one marker comment. A checker later looks for the
// slot ids and for markers that are still there.
//
// Workbook text (labels, field names, image paths) is untrusted and ends up in
// generated source, so it only ever goes through pyString, jsString, htmlEscape
// or safeComment. Slots are the one exception: they are letters, digits and
// hyphens already, and are sanitised again here to be sure.

import { buildFlow, buildGrid, findBackdrops } from './layoutGeometry';
import { stripInvisible } from './textSafety';
import { imageFitWords, storedColor, toPctRect, zoneCss, zoneIsDrawn, zoneLookWords, zoneMargins } from './layoutCore';
import { LAYOUT_UNITS, isPartOfDashboard } from './layoutTypes';
import type {
  BriefPlatform,
  CanvasSize,
  DashboardLayout,
  FlowNode,
  LayoutContainer,
  LayoutGrid,
  LayoutObject,
  LayoutVariant,
  SkeletonFile,
  SkeletonFramework,
  SkeletonResult,
  SlotHint,
} from './layoutTypes';

const U = LAYOUT_UNITS;

// ── Text safety ──────────────────────────────────────────────────────────────

/** The text the checker looks for. Kept in one place so the pattern below can never drift from it. */
const MARKER_HEAD = 'TODO(tableau-lineage:';

/** Source of a regular expression that matches one marker and captures its slot. The slot part is bounded so a long run of marker heads cannot make a scan quadratic. */
export const TODO_MARKER_PATTERN = 'TODO\\(tableau-lineage:([^)\\s]{1,100})\\)';

export function todoMarker(slot: string): string {
  return MARKER_HEAD + slot + ')';
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const LONE_SURROGATES = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** Workbook text must never be able to forge a marker. Done last, after every removal that could join pieces. */
function defang(text: string): string {
  return text.split(MARKER_HEAD).join('TODO (tableau-lineage:');
}

function cutText(text: string, max: number): string {
  // Slice first so a huge name never becomes a huge array.
  const head = text.length > max * 2 ? text.slice(0, max * 2) : text;
  const chars = Array.from(head);
  return chars.length > max ? chars.slice(0, max).join('') : head;
}

/** Comment closers and openers of the four languages. None may survive in a comment. */
const BANNED = ['*/', '/*', '-->', '<!--', '--!>', '{/*'];

/** Removes every banned sequence in one left-to-right pass. A removal can join its neighbours, so the tail is checked again. */
function removeBanned(text: string): string {
  const out: string[] = [];
  for (const ch of text) {
    out.push(ch);
    for (const b of BANNED) {
      if (out.length >= b.length) {
        let hit = true;
        for (let k = 0; k < b.length; k++) {
          if (out[out.length - b.length + k] !== b[k]) {
            hit = false;
            break;
          }
        }
        if (hit) {
          out.length -= b.length;
          break;
        }
      }
    }
  }
  return out.join('');
}

/**
 * Everything safeComment does except the final clip. The text is cut to a few
 * times the final length first, so the work never depends on how long a
 * workbook name is.
 */
function cleanComment(text: string, max: number): { text: string; cut: boolean } {
  const whole = String(text);
  const kept = cutText(whole, max * 4);
  let t = kept.replace(LONE_SURROGATES, '\ufffd');
  t = stripInvisible(t).replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ');
  t = removeBanned(t).replace(/\s+/g, ' ');
  // A comment may not contain the start of a script tag, even where it would do no harm.
  t = t.replace(/<(?=\s*\/?\s*script)/gi, '< ');
  return { text: defang(t).trim(), cut: kept.length < whole.length };
}

const COMMENT_MAX = 120;

/** Cut to max characters, ending in "..." when something was cut. `cut` says the caller already dropped the tail of the text. */
function clipWithMark(text: string, max: number, cut = false): string {
  const chars = Array.from(text);
  if (chars.length <= max && !cut) return text;
  const keep = chars.length <= max - 3 ? chars : chars.slice(0, max - 3);
  return keep.join('').trimEnd() + '...';
}

/** Text made safe to sit inside a one-line comment of any of the four languages. At most 120 characters; clipped text ends in "...". */
export function safeComment(text: string): string {
  const c = cleanComment(text, COMMENT_MAX);
  return clipWithMark(c.text, COMMENT_MAX, c.cut).trim();
}

const SUMMARY_MAX = 240;

/** A hint summary as comment text: same sanitising as safeComment, clipped at 240 characters with a visible "...". */
function summaryComment(text: string): string {
  const c = cleanComment(text, SUMMARY_MAX);
  return clipWithMark(c.text, SUMMARY_MAX, c.cut);
}

/** Largest size, in pixels, that is written to generated code. Anything bigger, negative or not a number is treated as missing. */
const MAX_PX = 100000;
/** Largest percentage written to generated code. */
const MAX_PCT = 1000;

/** A size the generated code may carry, or null. */
const sane = (v: number | null | undefined, max: number = MAX_PX): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : null;

/**
 * A size (a width or height) the generated code may carry, or null. Zero is a stored state ("no space"), not a size:
 * Streamlit raises on height=0, and a zero width or height in CSS hides the element. Positions use `sane`.
 */
const size = (v: number | null | undefined, max: number = MAX_PX): number | null => {
  const n = sane(v, max);
  return n !== null && n > 0 ? n : null;
};

/** A whole number of pixels for generated code, at least 1, or null when there is no usable size. */
const wholePx = (v: number | null | undefined): number | null => {
  const n = size(v);
  return n === null ? null : Math.max(1, Math.round(n));
};

const hex = (n: number, width: number): string => n.toString(16).padStart(width, '0');

/** A double-quoted Python string literal on one line, plain ASCII only. */
export function pyString(text: string): string {
  let out = '"';
  for (const ch of defang(text)) {
    const cp = ch.codePointAt(0) ?? 0;
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (cp === 10) out += '\\n';
    else if (cp === 13) out += '\\r';
    else if (cp === 9) out += '\\t';
    else if (cp >= 0x20 && cp <= 0x7e) out += ch;
    else if (cp <= 0xffff) out += '\\u' + hex(cp, 4);
    else out += '\\U' + hex(cp, 8);
  }
  return out + '"';
}

/** A double-quoted JavaScript string literal on one line, plain ASCII only, with "<" escaped. */
export function jsString(text: string): string {
  const src = defang(text);
  let out = '"';
  for (let i = 0; i < src.length; i++) {
    const c = src.charCodeAt(i);
    const ch = src[i];
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (c === 10) out += '\\n';
    else if (c === 13) out += '\\r';
    else if (c === 9) out += '\\t';
    else if (ch === '<') out += '\\u003c';
    else if (c >= 0x20 && c <= 0x7e) out += ch;
    else out += '\\u' + hex(c, 4);
  }
  return out + '"';
}

/** Text for an HTML element or attribute. Control characters become spaces. */
function htmlEscape(text: string): string {
  const t = defang(stripInvisible(text.replace(LONE_SURROGATES, '\ufffd')).replace(CONTROL_CHARS, ' '));
  return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Slots are letters, digits and hyphens already; anything else is turned into a hyphen to be sure. */
function safeSlot(slot: string): string {
  const s = slot.replace(/[^\p{L}\p{N}-]/gu, '-');
  return s === '' ? 'object' : s;
}

/** A slot-based identifier as a quoted string. Safe in Python, JavaScript and HTML because it has no quote or backslash. */
const quoted = (slot: string, suffix = ''): string => '"' + safeSlot(slot) + suffix + '"';

// ── Describing an object ─────────────────────────────────────────────────────

type Shape = 'multi' | 'checklist' | 'single' | 'radio' | 'slider' | 'range' | 'date' | 'daterange' | 'text';

interface Control {
  shape: Shape;
  /** False when the file names no control type, or one this tool does not know. */
  known: boolean;
}

function controlOf(o: LayoutObject): Control {
  switch (o.control) {
    case 'checkdropdown':
    case 'typeinlist':
      return { shape: 'multi', known: true };
    case 'checklist':
      return { shape: 'checklist', known: true };
    case 'dropdown':
    case 'compact':
      return { shape: 'single', known: true };
    case 'radiolist':
    case 'list':
      return { shape: 'radio', known: true };
    case 'slider':
      return { shape: 'slider', known: true };
    case 'range':
      return { shape: 'range', known: true };
    case 'datetime':
      // A date filter picks a period (two ends); a date parameter holds one date.
      return { shape: o.kind === 'filter' ? 'daterange' : 'date', known: true };
    case 'type_in':
      return { shape: 'text', known: true };
    default:
      return { shape: 'single', known: false };
  }
}

const SHAPE_WORDS: Record<Shape, string> = {
  multi: 'multi-select dropdown',
  checklist: 'checklist',
  single: 'single-select dropdown',
  radio: 'radio buttons',
  slider: 'slider',
  range: 'range slider',
  date: 'date picker',
  daterange: 'date range picker',
  text: 'text box',
};

const KIND_WORDS: Record<LayoutObject['kind'], string> = {
  sheet: 'sheet',
  filter: 'filter',
  parameter: 'parameter control',
  legend: 'legend',
  highlighter: 'highlighter',
  pages: 'pages control',
  title: 'title',
  text: 'text',
  image: 'image',
  web: 'web page',
  blank: 'blank space',
  button: 'button',
  extension: 'extension',
  story: 'story',
  'story-nav': 'story navigation',
  unknown: 'unknown object',
};

function isControl(o: LayoutObject): boolean {
  return o.kind === 'filter' || o.kind === 'parameter';
}

/** One short line: kind, label, control in plain words, pixel size when known. */
function describe(o: LayoutObject): string {
  const bits = [`${KIND_WORDS[o.kind]} "${o.label}"`];
  if (isControl(o)) {
    const c = controlOf(o);
    bits.push(c.known ? (o.controlLabel ?? SHAPE_WORDS[c.shape]) : 'control type not named in the file');
  }
  // A worksheet placed in a neighbor's box carries the neighbor's size, which the file does not store for it.
  const borrowed = (o as RenderObject).placedWith !== undefined;
  if (o.floating && !borrowed) bits.push('floating');
  if (!borrowed && o.px && size(o.px.w) !== null && size(o.px.h) !== null) bits.push(`${o.px.w} x ${o.px.h} px`);
  return bits.join(', ');
}

// ── What the workbook already knows about a slot ────────────────────────────

/**
 * Hints of the render in progress. Set by renderSkeleton for the length of one synchronous
 * render, so the many element writers do not each need another argument.
 */
let activeHints: ReadonlyMap<string, SlotHint> | null = null;

const hintOf = (o: LayoutObject): SlotHint | undefined => activeHints?.get(o.slot);

const MAX_OPTIONS = 200;
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

/** A plain decimal as a number, or null. The text is checked before it is converted, and exponent forms are refused. */
function parsePlain(text: string | undefined): number | null {
  if (text === undefined || !PLAIN_NUMBER.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) && !String(n).includes('e') ? n : null;
}

interface ListPlan {
  options: string[];
  /** Position of the saved value among the options kept, or -1. */
  selected: number;
  /** Options a multi-select starts with. */
  picks: string[];
  /** Visible text for each option, when the workbook gives aliases that differ from the values. */
  labels?: string[];
  total: number;
}

interface NumPlan {
  /** Numbers as source text, all written the same way. */
  min: string;
  max: string;
  value: string | null;
  step: string | null;
}

interface ParamPlan {
  /** The widget shape to draw; differs from the file's only when a slider is given a list of values. */
  shape: Shape;
  list?: ListPlan;
  num?: NumPlan;
  /** Saved value for a type-in box. */
  text?: string;
  /** Comment text about bounds the widget cannot carry. */
  bounds?: string;
  /** Saved ends of a date filter, as ISO dates. */
  dates?: { low: string | null; high: string | null };
  /** Comment lines for a filter control: what the file stores and what is a placeholder. */
  notes?: string[];
  /** True when a filter hint changed what is drawn or written. */
  used?: boolean;
}

function planNumeric(h: SlotHint): NumPlan | null {
  if (h.datatype !== 'integer' && h.datatype !== 'real') return null;
  const min = parsePlain(h.min);
  const max = parsePlain(h.max);
  if (min === null || max === null || min >= max) return null;
  const v = parsePlain(h.value);
  const value = v !== null && v >= min && v <= max ? v : null;
  const st = parsePlain(h.step);
  const step = st !== null && st > 0 ? st : null;
  const given = [min, max, ...(value === null ? [] : [value]), ...(step === null ? [] : [step])];
  const whole = h.datatype === 'integer' && given.every((n) => Number.isInteger(n));
  const fmt = (n: number): string => (whole ? String(n) : Number.isInteger(n) ? n.toFixed(1) : String(n));
  return { min: fmt(min), max: fmt(max), value: value === null ? null : fmt(value), step: step === null ? null : fmt(step) };
}

/** What to draw for a parameter control, from its hint. Null when there is nothing to add to the placeholder. */
function planParam(o: LayoutObject): ParamPlan | null {
  const h = hintOf(o);
  if (o.kind !== 'parameter' || !h) return null;
  const base = controlOf(o).shape;
  const all = h.options && h.options.length > 0 ? h.options : null;
  const list = (): ListPlan | undefined => {
    if (!all) return undefined;
    const options = all.slice(0, MAX_OPTIONS);
    const selected = h.value === undefined ? -1 : options.indexOf(h.value);
    const names = h.optionLabels && h.optionLabels.length === all.length ? h.optionLabels.slice(0, MAX_OPTIONS) : null;
    const labels = names && names.some((n, i) => n !== options[i]) ? names : undefined;
    return { options, selected, picks: selected >= 0 ? [options[selected]] : [], labels, total: all.length };
  };
  const num = planNumeric(h);
  const boundsText = (): string | undefined => {
    if (h.min === undefined && h.max === undefined) return undefined;
    const dated = h.datatype === 'date' || h.datatype === 'datetime';
    if (!dated && !num) return undefined;
    return `Allowed range in the workbook: ${h.min ?? '?'} to ${h.max ?? '?'}${h.step !== undefined ? `, step ${h.step}` : ''}.`;
  };
  switch (base) {
    case 'multi':
    case 'checklist':
    case 'radio':
    case 'single': {
      const l = list();
      return l ? { shape: base, list: l } : { shape: base, bounds: boundsText() };
    }
    case 'slider':
    case 'range': {
      if (num) return { shape: base, num };
      const l = list();
      return l ? { shape: 'single', list: l } : { shape: base, bounds: boundsText() };
    }
    case 'text':
      return h.value !== undefined ? { shape: base, text: h.value } : { shape: base };
    default:
      return { shape: base, bounds: boundsText() };
  }
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;
const isoDate = (t: string | undefined): string | null => {
  if (t === undefined || !ISO_DATE.test(t)) return null;
  const month = Number(t.slice(5, 7));
  const day = Number(t.slice(8, 10));
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? t.slice(0, 10) : null;
};
const MAX_SHOWN = 10;

/** "A", "B" and N more: a short list of saved members for a comment. */
function memberText(members: string[]): string {
  const shown = members.slice(0, MAX_SHOWN).map((m) => `"${m}"`).join(', ');
  return members.length > MAX_SHOWN ? `${shown} and ${members.length - MAX_SHOWN} more` : shown;
}

/** What to draw for a filter control, from its hint. Null when the hint adds nothing. */
function planFilter(o: LayoutObject): ParamPlan | null {
  const h = hintOf(o);
  if (o.kind !== 'filter' || !h) return null;
  const base = controlOf(o).shape;
  const kind = h.filterKind;
  if (base === 'daterange') {
    const low = isoDate(h.rangeLow);
    const high = isoDate(h.rangeHigh);
    const notes: string[] = [];
    if (kind === 'relative-date') {
      notes.push('The file stores a relative date filter, not fixed dates.', 'A plain date range is drawn here.');
    }
    if (low !== null || high !== null) notes.push(`Saved range in the workbook: ${low ?? '?'} to ${high ?? '?'}.`);
    else if (kind !== undefined) notes.push('The file stores no fixed dates for this filter, so the date range starts empty.');
    return { shape: base, dates: { low, high }, notes, used: kind !== undefined || low !== null || high !== null };
  }
  if (kind === 'quantitative' && (base === 'slider' || base === 'range')) {
    // A range on a date field is stored as dates; a number slider cannot carry it. One end may be missing.
    const lowDate = isoDate(h.rangeLow);
    const highDate = isoDate(h.rangeHigh);
    if ((lowDate !== null || highDate !== null) && (lowDate !== null || h.rangeLow === undefined) && (highDate !== null || h.rangeHigh === undefined)) {
      const saved =
        lowDate !== null && highDate !== null
          ? `${lowDate} to ${highDate}`
          : lowDate !== null
            ? `from ${lowDate}, no high end stored`
            : `up to ${highDate}, no low end stored`;
      return {
        shape: 'daterange',
        dates: { low: lowDate, high: highDate },
        notes: ['The file stores this filter as a range of dates.', `Saved range in the workbook: ${saved}.`],
        used: true,
      };
    }
    const lo = parsePlain(h.rangeLow);
    const hi = parsePlain(h.rangeHigh);
    if (lo !== null && hi !== null && lo < hi) {
      const whole = Number.isInteger(lo) && Number.isInteger(hi);
      const fmt = (n: number): string => (whole ? String(n) : Number.isInteger(n) ? n.toFixed(1) : String(n));
      return {
        shape: 'range',
        num: { min: fmt(lo), max: fmt(hi), value: null, step: null },
        notes: [
          `Saved range of this filter in the workbook: ${h.rangeLow} to ${h.rangeHigh}.`,
          'The slider ends are set to it as placeholders. Widen them to the range of the data.',
        ],
        used: true,
      };
    }
    const stored: string[] = [];
    if (h.rangeLow !== undefined) stored.push(`low end ${h.rangeLow}`);
    if (h.rangeHigh !== undefined) stored.push(`high end ${h.rangeHigh}`);
    const what = stored.length === 0 ? 'The file stores no range for this filter.' : `The file stores no usable range for this filter (${stored.join(', ')}).`;
    return { shape: 'range', notes: [what, 'The bounds 0 to 100 are placeholders.'], used: true };
  }
  const categorical = base === 'multi' || base === 'checklist' || base === 'radio' || base === 'single';
  if (categorical && h.members && h.members.length > 0) {
    const members = h.members;
    const options = h.excludeMembers ? [] : members.slice(0, MAX_OPTIONS);
    const picks = h.excludeMembers ? [] : base === 'multi' || base === 'checklist' ? options : options.length === 1 ? options : [];
    const partial = h.membersTotal !== undefined && h.membersTotal > members.length;
    const notes = [h.excludeMembers ? `Saved selection in the workbook: all values except ${memberText(members)}.` : `Saved selection in the workbook: only ${memberText(members)}.`];
    if (partial) {
      notes.push(`The workbook stores ${h.membersTotal} members here; ${members.length} are listed, so this list is not complete.`);
    }
    if (h.selection === 'mixed') {
      notes.push('The sheets store different selections for this filter. The brief lists them per sheet.');
    }
    if (!h.excludeMembers && members.length > MAX_OPTIONS) {
      notes.push(`Only the first ${MAX_OPTIONS} of the ${members.length} listed members are written as options.`);
    }
    notes.push(
      h.excludeMembers
        ? 'The full list of values comes from the data, so no default is set.'
        : 'Only the saved members are listed as options here; the other values come from the data.',
    );
    return {
      shape: base,
      list: options.length > 0 ? { options, selected: picks.length === 1 && base !== 'multi' && base !== 'checklist' ? 0 : -1, picks, total: options.length } : undefined,
      notes,
      used: true,
    };
  }
  if (kind !== 'quantitative' && (h.selection === 'all' || h.selection === 'empty' || h.selection === 'mixed')) {
    const notes =
      h.selection === 'all'
        ? ['Saved selection in the workbook: all members.']
        : h.selection === 'empty'
          ? ['The workbook stores an empty selection for this filter.']
          : ['The sheets store different selections for this filter. The brief lists them per sheet.'];
    return { shape: base, notes, used: true };
  }
  return null;
}

/** What to draw for a filter or parameter control, from its hint. */
function planControl(o: LayoutObject): ParamPlan | null {
  return o.kind === 'filter' ? planFilter(o) : planParam(o);
}

/** The widget shape for a control, after any hint has been applied. */
function shapeOf(o: LayoutObject): Shape {
  return planControl(o)?.shape ?? controlOf(o).shape;
}

function markerLine(o: LayoutObject): string {
  return `${todoMarker(safeSlot(o.slot))} ${safeComment(describe(o))}`;
}

function buttonAction(o: LayoutObject): string | null {
  const b = o.button;
  if (!b || !b.action) return null;
  if (b.action === 'navigate') return b.target ? `Navigates to ${b.target}.` : 'Navigates to another sheet or dashboard.';
  if (b.action === 'export') return b.target ? `Exports the dashboard as ${b.target}.` : 'Exports the dashboard.';
  return b.toggles.length === 1 ? 'Shows or hides 1 zone.' : `Shows or hides ${b.toggles.length} zones.`;
}

/** Extra plain-language comment lines for an object (not markers). Already safe to place in a comment. */
function extraNotes(o: LayoutObject): string[] {
  const out: string[] = [];
  if (isControl(o)) {
    const plan = planControl(o);
    if (o.kind === 'parameter' && activeHints !== null && activeHints.size > 0) {
      if (plan && (plan.list || plan.num)) out.push('Allowed values and the saved value come from the workbook.');
      else if (plan && plan.text !== undefined) out.push('The saved value comes from the workbook.');
      else out.push('Placeholder: the allowed values of this parameter are not known here.');
      if (plan?.bounds) out.push(plan.bounds);
      if (plan?.list && plan.list.total > MAX_OPTIONS) {
        out.push(`The workbook lists ${plan.list.total} allowed values; the first ${MAX_OPTIONS} are written here.`);
      }
    } else if (o.kind === 'filter' && plan?.used) {
      out.push(...(plan.notes ?? []));
    } else {
      out.push('Placeholder options and ranges: the real values come from the data.');
    }
    if (!controlOf(o).known) out.push('The file names no control type, so a single-select dropdown is used.');
  }
  if (o.kind === 'title' || o.kind === 'text') {
    const cutNote = textCutNote(o);
    if (cutNote !== null) out.push(cutNote);
  }
  if (o.kind === 'legend') {
    out.push('Most chart libraries draw the legend inside the chart, so this block can be deleted if yours does.');
  }
  if (o.kind === 'image') {
    out.push(`Image file: ${o.image ?? 'not named in the file'}.`);
    if (o.url) out.push(`Links to: ${o.url}.`);
    const fit = imageFitWords(o);
    if (fit.length > 0) out.push(`Stored in the file: ${fit.join(', ')}.`);
  }
  if (o.kind === 'web') out.push(`Web page address: ${o.url ?? 'not named in the file'}.`);
  if (o.kind === 'button') {
    const action = buttonAction(o);
    if (action) out.push(action);
  }
  if (!['sheet', 'filter', 'parameter', 'legend', 'title', 'text', 'image', 'web', 'button', 'blank'].includes(o.kind)) {
    out.push(`Kind in the file: ${o.kind}${o.rawType ? ` (${o.rawType})` : ''}. Nothing is generated for it beyond this container.`);
  }
  return out.map(safeComment);
}

/**
 * What one render knows about an object beyond the file. It is set only on copies made for that render, so no
 * state outlives a call: an exception leaves nothing behind.
 */
interface RenderObject extends LayoutObject {
  /** The object has a show and hide rule and is stored hidden. It is drawn like any other object. */
  storedHidden?: true;
  /** For a show/hide button: the sentence that names the section it opens. Already safe to place in a comment. */
  opensNote?: string;
  /** A worksheet stored with no size that is placed in the box of this neighbor (its slot): see placeCollapsed. */
  placedWith?: string;
}

/** Objects with a show and hide rule: the file ties them to one field, and Tableau shows them while it is true. */
const isConditional = (o: LayoutObject): boolean => o.shownWhile != null;

/** The comment that tells a reader the object is shown only while a field is true. Null for an object with no rule. */
function ruleLine(o: LayoutObject): string | null {
  const r = o.shownWhile;
  if (r == null) return null;
  const kind = r.kind === 'parameter' || r.kind === 'calculation' ? r.kind : 'field';
  // The field name is workbook text: it is cleaned and clipped here, and the fixed words are added after.
  const field = safeComment(String(r.field)) || 'unnamed field';
  let line = `Shown only while "${field}" is true in the workbook (${kind}).`;
  if ((o as RenderObject).storedHidden === true) line += ' The saved file stores it hidden.';
  if (!r.own) line += ' The rule is set on the enclosing container.';
  return line + ' Wrap this block in that condition.';
}

const MAX_BUTTONS_NAMED = 5;
const MAX_BUTTON_NAME = 80;

/** A button slot as a name in a label or comment: safe characters only, clipped so a long slot cannot flood a line. */
function buttonName(slot: string): string {
  const s = safeSlot(slot);
  return s.length > MAX_BUTTON_NAME ? s.slice(0, MAX_BUTTON_NAME) + '...' : s;
}

/** The show/hide buttons of an object, as a comment phrase. Slots are reduced to safe characters first. */
function buttonNames(slots: readonly string[]): string {
  const named = slots.slice(0, MAX_BUTTONS_NAMED).map((s) => '`' + buttonName(s) + '`');
  const more = slots.length - named.length;
  return named.join(', ') + (more > 0 ? ` and ${more} more` : '');
}

/**
 * Comment lines about the show/hide buttons of an object. An object stored as hidden that a button shows is part
 * of a closed panel: it is not in the grid, so its stored box is written here for whoever places the panel.
 * A button gets the sentence prepared for it by prepareVariant.
 */
function buttonLines(o: LayoutObject): string[] {
  const out: string[] = [];
  const slots = o.toggledBy ?? [];
  if (o.hidden && slots.length > 0 && o.shownWhile == null) {
    out.push(
      `In a closed panel: shown and hidden by ${buttonNames(slots)}. Stored as hidden, part of the dashboard.`,
      `Stored box in the file: ${boxWords(o)} of the canvas${boxPx(o)}.`,
    );
  } else if (slots.length > 0 && (o as RenderObject).storedHidden === true) {
    out.push(`Also shown and hidden by ${buttonNames(slots)}.`);
  }
  const note = (o as RenderObject).opensNote;
  if (note !== undefined) out.push(note);
  return out.map(safeComment);
}

const NO_SIDE = { height: 'no height', width: 'no width', both: 'no height and no width' } as const;

/**
 * Comment lines about a worksheet stored with no height or no width (the closed side of a sheet swap). It is part of
 * the dashboard. The stored zero is never written as a size: the object sits in the box of the one neighbor
 * worksheet that shares its container, or in a section of its own that names the slots it shares the container with.
 */
function collapsedLines(o: LayoutObject): string[] {
  const c = o.collapsed;
  if (c == null) return [];
  const what = NO_SIDE[c.side];
  const at = (o as RenderObject).placedWith;
  const lines =
    at !== undefined
      ? [
          `The file stores ${what} for this worksheet, the closed side of a sheet swap.`,
          `It is placed in the box of ${buttonNames([at])}, which shares its container.`,
          'A sheet swap shows one of the two at a time: show it when its filters let rows through.',
        ]
      : [
          `The file stores ${what} for this worksheet: the closed side of a sheet swap, part of the dashboard.`,
          ...(c.with.length > 0 ? [`Same container as ${buttonNames(c.with)}${c.withCut === true ? ' and others' : ''}.`] : []),
          'Show it when its filters let rows through.',
        ];
  return lines.map(safeComment);
}

/** The name the author gave an object, as a comment line. Null when it has none. */
function nameLine(o: LayoutObject): string | null {
  const name = o.itemName == null ? '' : safeComment(o.itemName);
  return name === '' ? null : `Named "${name}" by the author.`;
}

const boxPx = (o: LayoutObject): string => {
  const p = o.px;
  if (!p || sane(p.x) === null || sane(p.y) === null || size(p.w) === null || size(p.h) === null) return '';
  return ` (${p.x}, ${p.y} px, ${p.w} x ${p.h} px)`;
};

/** Marker line then extra lines, each with the language's comment syntax. */
function commentLines(o: LayoutObject, wrap: (text: string) => string, floatBox = false): string[] {
  const summary = hintOf(o)?.summary;
  const summaryLine = summary === undefined ? '' : summaryComment(summary);
  const rule = ruleLine(o);
  const named = nameLine(o);
  return [
    wrap(markerLine(o)),
    ...(named === null ? [] : [wrap(named)]),
    ...lookLines(o, floatBox).map(wrap),
    ...(rule === null ? [] : [wrap(rule)]),
    ...collapsedLines(o).map(wrap),
    ...buttonLines(o).map(wrap),
    ...(summaryLine === '' ? [] : [wrap(summaryLine)]),
    ...extraNotes(o).map(wrap),
  ];
}

/**
 * Notes about show and hide rules. One line says how many objects have one. A second sentence is added when
 * such an object floats or shares a box with another, which is how Tableau stores alternatives and panels.
 */
function ruleNotes(variant: LayoutVariant, overlapping: readonly string[]): string[] {
  const cond = variant.objects.filter(isConditional);
  if (cond.length === 0) return [];
  const lines = [
    `${cond.length === 1 ? '1 object has' : `${cond.length} objects have`} a show and hide rule in the workbook (shown only while a field is true). Each is marked at its slot.`,
  ];
  const over = new Set(overlapping);
  const backdrops = new Set(findBackdrops(variant));
  if (cond.some((o) => o.floating || over.has(o.slot) || backdrops.has(o.slot))) {
    lines.push('An object with a rule that shares a box with another object is an alternative to it, and one that floats is a panel above the rest.');
  }
  return lines;
}

/** An object that is stored hidden and that nothing in the file can show again: the only optional hidden kind. */
const isUnshown = (o: LayoutObject): boolean => o.hidden && !isPartOfDashboard(o);

/** Hidden objects that a button shows (and no rule): a panel that was closed when the file was saved. */
const isPanelObject = (o: LayoutObject): boolean => o.hidden && !isConditional(o) && isPartOfDashboard(o);

/** One closed panel: the objects a show/hide button opens, in file order. */
interface Panel {
  /** Slot of the first button of the first object; the panel is named after it. */
  button: string;
  title: string;
  /** Id of the block that holds it in Dash, HTML and React. */
  id: string;
  objects: LayoutObject[];
  /** Name the author gave the one container that holds every object of the panel. Absent when there is none. */
  containerName?: string;
}

/** The name of the container that is the parent of every object, when they share one and it has a name. */
function sharedContainerName(objects: readonly LayoutObject[], containers: readonly LayoutContainer[]): string | undefined {
  const parent = objects[0]?.parentId;
  if (parent == null || !objects.every((o) => o.parentId === parent)) return undefined;
  const name = containers.find((c) => c.id === parent)?.name;
  return name === undefined || name === '' ? undefined : name;
}

/** One panel per first button, in the order the objects appear. */
function panelsOf(objects: readonly LayoutObject[], containers: readonly LayoutContainer[]): Panel[] {
  const byButton = new Map<string, Panel>();
  for (const o of objects) {
    if (!isPanelObject(o)) continue;
    const button = (o.toggledBy as string[])[0];
    let panel = byButton.get(button);
    if (!panel) {
      panel = { button, title: `Panel shown by ${buttonName(button)}`, id: `tl-panel-${byButton.size + 1}`, objects: [] };
      byButton.set(button, panel);
    }
    panel.objects.push(o);
  }
  const panels = [...byButton.values()];
  for (const p of panels) {
    const name = sharedContainerName(p.objects, containers);
    if (name !== undefined) p.containerName = name;
  }
  return panels;
}

/**
 * A worksheet stored with no height or width gets the box of its neighbor when exactly one of the objects that share
 * its container is a worksheet with a size: a sheet swap shows one of the two at a time, so both belong in one cell.
 * With none or several, the worksheet stays without a box and is listed in a section of its own.
 */
function placeCollapsed(objects: readonly LayoutObject[]): LayoutObject[] {
  const bySlot = new Map(objects.map((o) => [o.slot, o]));
  return objects.map((o) => {
    if (o.collapsed == null || o.hidden) return o;
    const near = new Set<LayoutObject>();
    for (const slot of o.collapsed.with) {
      const n = bySlot.get(slot);
      if (n !== undefined && n !== o && n.kind === 'sheet' && !n.hidden && n.collapsed == null && n.rect.w > 0 && n.rect.h > 0) near.add(n);
    }
    if (near.size !== 1) return o;
    const [n] = [...near];
    return { ...o, rect: n.rect, px: n.px, pct: n.pct, floating: n.floating, placedWith: n.slot } as RenderObject;
  });
}

/**
 * The layout as one render sees it: each object with a rule that is stored hidden is treated as drawn (the geometry
 * skips hidden objects), and each show/hide button that opens a panel carries a sentence that names the panel.
 * Copies are made only where something changes; the input is never touched.
 */
function prepareVariant(variant: LayoutVariant, framework: SkeletonFramework): LayoutVariant {
  const objects: LayoutObject[] = placeCollapsed(
    variant.objects.map((o) => (o.hidden && isConditional(o) ? ({ ...o, hidden: false, storedHidden: true } as RenderObject) : o)),
  );
  const panels = panelsOf(objects, variant.containers);
  if (panels.length === 0) return objects.some((o, i) => o !== variant.objects[i]) ? { ...variant, objects } : variant;
  const where = (p: Panel): string =>
    framework === 'streamlit' ? `the expander "${p.title}"` : `the block "${p.id}"`;
  const opens = new Map<string, string[]>();
  for (const p of panels) {
    for (const o of p.objects) {
      for (const b of o.toggledBy as string[]) {
        const list = opens.get(b) ?? [];
        if (!list.includes(p.id)) list.push(p.id);
        opens.set(b, list);
      }
    }
  }
  const byId = new Map(panels.map((p) => [p.id, p]));
  const result = objects.map((o) => {
    const ids = opens.get(o.slot);
    if (!ids) return o;
    const named = ids.slice(0, 3).map((id) => where(byId.get(id) as Panel));
    const more = ids.length - named.length;
    const text = `Shows and hides ${named.join(' and ')}${more > 0 ? ` and ${more} more` : ''}, the panel that was closed when saved.`;
    return { ...o, opensNote: text } as RenderObject;
  });
  return { ...variant, objects: result };
}

/** The layout reader keeps at most 5,000 characters of a text; the starter writes all of them. */
const MAX_TEXT = 5000;

function textOf(o: LayoutObject): string {
  return cutText(o.text ?? o.label, MAX_TEXT);
}

const codePointCount = (t: string): number => {
  let n = 0;
  for (const _ of t) n++;
  return n;
};

/** A comment line when the text written is shorter than the text in the workbook. Null when nothing is missing. */
function textCutNote(o: LayoutObject): string | null {
  const shown = codePointCount(textOf(o));
  if (o.textCutAt !== undefined) {
    return o.textLength !== undefined && o.textLength > shown
      ? `The workbook's text is ${o.textLength} characters long; the first ${shown} are written here.`
      : `The workbook's text is longer than the ${shown} characters written here.`;
  }
  const whole = o.text ?? o.label;
  return whole.length > shown ? `The text is ${codePointCount(whole)} characters long; the first ${shown} are written here.` : null;
}

// ── Layout plan shared by the grid frameworks ────────────────────────────────

type StyleValue = string | number;
type Style = Array<[string, StyleValue]>;

const camel = (k: string): string => k.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());

function canvasStyle(c: CanvasSize, grid: LayoutGrid): Style {
  const s: Style = [
    ['position', 'relative'],
    ['display', 'grid'],
  ];
  const px = (v: number | null): string | null => {
    const n = size(v);
    return n === null ? null : `${n}px`;
  };
  if (c.sizing === 'fixed') {
    s.push(['width', px(c.width) ?? '100%'], ['height', px(c.height) ?? '100%']);
  } else if (c.sizing === 'range') {
    s.push(['width', '100%']);
    const bounds: Array<[string, number | null]> = [
      ['min-width', c.minWidth],
      ['max-width', c.maxWidth],
      ['min-height', c.minHeight],
      ['max-height', c.maxHeight],
    ];
    for (const [k, v] of bounds) if (px(v) !== null) s.push([k, px(v) as string]);
    // The grid rows need a height to share out; the reference size is the largest the file allows.
    if (px(c.height) !== null) s.push(['height', px(c.height) as string]);
  } else if (c.sizing === 'automatic') {
    s.push(['width', '100%'], ['height', '100vh']);
  } else {
    s.push(['width', '100%']);
    if (px(c.height) !== null) s.push(['height', px(c.height) as string]);
  }
  // A track with no usable size shares the space equally (1fr).
  const fr = (tracks: LayoutGrid['cols']): string =>
    tracks
      .map((t) => {
        const a = size(t.px);
        const b = size(t.share, 1);
        return `${a !== null ? a : b !== null ? Math.max(1, Math.round(b * 1000)) : 1}fr`;
      })
      .join(' ');
  s.push(['grid-template-columns', fr(grid.cols)], ['grid-template-rows', fr(grid.rows)]);
  return s;
}

/** A percentage as text, or "unknown" when the stored number cannot be used. */
const pct2 = (v: number): string => {
  const n = sane(v, MAX_PCT);
  return n === null ? 'unknown' : `${n.toFixed(2)}%`;
};

/** A stored size as a percentage for a comment. A stored zero is said in words, never written as a size. */
const pctSize = (v: number, side: 'width' | 'height'): string => (sane(v, MAX_PCT) === 0 ? `no ${side} stored` : `${side} ${pct2(v)}`);

/** The stored box of an object in words: position first, then the sizes. */
const boxWords = (o: LayoutObject): string =>
  `left ${pct2(o.pct.x)}, top ${pct2(o.pct.y)}, ${pctSize(o.pct.w, 'width')}, ${pctSize(o.pct.h, 'height')}`;

/** Largest stored margin, in pixels, that is taken off an absolute box. A larger one is left to the comment. */
const MAX_INSET_PX = 200;

/** The margin an absolute box is drawn inside, or null when the file stores none that can be used. */
function insetOf(style: Record<string, string> | null | undefined): { top: number; right: number; bottom: number; left: number } | null {
  const m = zoneMargins(styleOf(style));
  const sides = [m.top, m.right, m.bottom, m.left];
  return sides.some((v) => v > 0) && sides.every((v) => v <= MAX_INSET_PX) ? m : null;
}

/**
 * An absolute box in percent of the canvas. A side with no usable number is left out.
 * With a margin, the box is drawn inside it: Tableau keeps the margin inside the stored box, around the fill,
 * and a CSS margin would move an absolute box instead of making it smaller.
 */
function absBox(pct: { x: number; y: number; w: number; h: number }, inset: { top: number; right: number; bottom: number; left: number } | null = null): Style {
  const s: Style = [['position', 'absolute']];
  const m = inset ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const sides: Array<[string, number, number]> = [
    ['left', pct.x, m.left],
    ['top', pct.y, m.top],
    ['width', pct.w, -(m.left + m.right)],
    ['height', pct.h, -(m.top + m.bottom)],
  ];
  for (const [k, v, px] of sides) {
    if ((k === 'left' || k === 'top' ? sane(v, MAX_PCT) : size(v, MAX_PCT)) === null) continue;
    s.push([k, px === 0 ? pct2(v) : `calc(${pct2(v)} ${px > 0 ? '+' : '-'} ${Math.abs(px)}px)`]);
  }
  return s;
}

const floatStyle = (o: LayoutObject): Style => absBox(o.pct, insetOf(o.style));

/** What a comment says about the margin of an absolute box: taken off with calc(), or too large to take off. */
function insetWords(style: Record<string, string> | null | undefined, css: [string, string][]): string | null {
  const m = zoneMargins(styleOf(style));
  if (![m.top, m.right, m.bottom, m.left].some((v) => v > 0)) return null;
  return insetOf(style) !== null
    ? `The stored margin of ${marginWords(css)} lies inside the stored box, around the fill, so the position and size take it off with calc() and no CSS margin is written.`
    : `The stored margin of ${marginWords(css)} lies inside the stored box, around the fill. It is too large to take off here, so the box is written at its full stored size.`;
}

// ── Stored look: fills, borders and spacing ──────────────────────────────────

/** The background color of the render in progress, already checked. Set by renderSkeleton, like the hints. */
let activeBackground: string | null = null;

/** A zone style that can be read safely whatever the caller built. */
const styleOf = (s: Record<string, string> | null | undefined): Record<string, string> => (s != null && typeof s === 'object' ? s : {});

const isMarginKey = (k: string): boolean => k === 'margin' || k.startsWith('margin-');
const isPaddingKey = (k: string): boolean => k === 'padding' || k.startsWith('padding-');

/**
 * The CSS of an object's stored look. A margin is written only on a tiled object: a grid item that stretches is
 * inset inside its cell by it, which is what Tableau does. On a floating object a margin would move the box, so it
 * is left out (the comment says where it lies). box-sizing keeps a border or padding inside the stored size.
 */
function lookStyle(o: LayoutObject, tiled: boolean): Style {
  const s: Style = [];
  for (const [k, v] of zoneCss(styleOf(o.style))) if (tiled || !isMarginKey(k)) s.push([k, v]);
  if (s.some(([k]) => k === 'background-color' || k === 'border' || isPaddingKey(k))) s.push(['box-sizing', 'border-box']);
  return s;
}

/** True when the stored style draws a border. */
const hasBorder = (o: LayoutObject): boolean => zoneCss(styleOf(o.style)).some(([k]) => k === 'border');

/** The stored margin as words for a comment: "4px", "4px (top 8px)" or "top 8px, left 2px". */
function marginWords(css: [string, string][]): string {
  const all = css.find(([k]) => k === 'margin');
  const sides = css.filter(([k]) => k.startsWith('margin-')).map(([k, v]) => `${k.slice(7)} ${v}`);
  if (all) return sides.length > 0 ? `${all[1]} (${sides.join(', ')})` : all[1];
  return sides.join(', ');
}

/** Comment lines that say what the file stores about how an object is drawn. Empty when it stores nothing. */
function lookLines(o: LayoutObject, floatBox: boolean): string[] {
  const style = styleOf(o.style);
  const css = zoneCss(style);
  if (css.length === 0) return [];
  const lines = [`Stored look: ${zoneLookWords(style)}.`];
  const inset = floatBox ? insetWords(style, css) : null;
  if (inset !== null) lines.push(inset);
  return lines.map(summaryComment);
}

/** A container that stores a fill or a border and is drawn as a box of its own behind the objects. */
interface ZoneBox {
  c: LayoutContainer;
  /** Id of the element. Never equal to any other id the starter writes. */
  id: string;
}

/** A container that stores a fill or a border and is not drawn, with the reason in words. */
interface UndrawnZone {
  c: LayoutContainer;
  why: string;
}

/** What one render knows about stored looks. */
interface LookReport {
  boxes: ZoneBox[];
  undrawn: UndrawnZone[];
  /** Objects and containers that store a fill or a border. */
  objects: number;
  containers: number;
  /** Containers that store a margin or padding and no fill or border. They are not elements here, so nothing is written for them. */
  spacingOnly: number;
  /** The dashboard background, or null. */
  background: string | null;
}

const MAX_ZONE_NAMES = 20;
const MAX_ZONE_CHAIN = 64;
const MAX_ZONE_BUTTONS = 5;
const MAX_ZONE_ID = 40;
const ID_SUFFIXES = ['', '-graph', '-input', '-input-min', '-input-max'];

/** Why a container with a stored look is not drawn, or null when it is drawn. */
function zoneVerdict(
  c: LayoutContainer,
  byId: ReadonlyMap<string, LayoutContainer>,
  buttonsOf: ReadonlyMap<string, string[]>,
): string | null {
  let hiddenAbove = false;
  let rule = c.shownWhile ?? null;
  const buttons: string[] = [];
  const seen = new Set<string>();
  let cur: LayoutContainer | undefined = c;
  for (let step = 0; cur !== undefined && step < MAX_ZONE_CHAIN && !seen.has(cur.id); step++) {
    seen.add(cur.id);
    if (cur !== c && cur.hidden) hiddenAbove = true;
    if (rule === null && cur.shownWhile != null) rule = cur.shownWhile;
    for (const b of buttonsOf.get(cur.id) ?? []) if (!buttons.includes(b) && buttons.length < MAX_ZONE_BUTTONS) buttons.push(b);
    cur = cur.parentId == null ? undefined : byId.get(cur.parentId);
  }
  if (rule !== null) return `shown only while "${safeComment(String(rule.field)) || 'unnamed field'}" is true`;
  if (buttons.length > 0) return `shown and hidden by ${buttonNames(buttons)}`;
  if (c.hidden) return 'stored as hidden';
  if (hiddenAbove) return 'inside a container stored as hidden';
  const pct = toPctRect(c.rect);
  const noWidth = size(pct.w, MAX_PCT) === null;
  const noHeight = size(pct.h, MAX_PCT) === null;
  if (noWidth && noHeight) return 'stored with no height and no width';
  if (noHeight) return 'stored with no height';
  if (noWidth) return 'stored with no width';
  return null;
}

/** Which containers are drawn as boxes, which are not and why, and how many objects and containers store a look. */
function lookReport(variant: LayoutVariant): LookReport {
  const stored = variant.containers.filter((c) => zoneIsDrawn(styleOf(c.style)));
  const report: LookReport = {
    boxes: [],
    undrawn: [],
    objects: variant.objects.filter((o) => zoneIsDrawn(styleOf(o.style))).length,
    containers: stored.length,
    spacingOnly: variant.containers.filter((c) => !zoneIsDrawn(styleOf(c.style)) && zoneCss(styleOf(c.style)).length > 0).length,
    background: activeBackground,
  };
  if (stored.length === 0) return report;
  const byId = new Map(variant.containers.map((c) => [c.id, c]));
  const buttonsOf = new Map<string, string[]>();
  for (const o of variant.objects) {
    for (const zone of o.button?.toggles ?? []) {
      const list = buttonsOf.get(zone) ?? [];
      if (list.length < MAX_ZONE_BUTTONS) list.push(o.slot);
      buttonsOf.set(zone, list);
    }
  }
  // Every id the starter writes for an object or a section, so a box never takes one of them.
  const used = new Set<string>(['tl-canvas', 'tl-collapsed', 'tl-hidden', 'tl-no-size']);
  for (const o of variant.objects) for (const suffix of ID_SUFFIXES) used.add(safeSlot(o.slot) + suffix);
  const panelCount = panelsOf(variant.objects, variant.containers).length;
  for (let i = 1; i <= panelCount; i++) used.add(`tl-panel-${i}`);
  // Outermost container first, so an inner box paints over the box around it.
  const order = stored.map((c, i) => ({ c, i })).sort((a, b) => a.c.depth - b.c.depth || a.i - b.i);
  for (const { c } of order) {
    const why = zoneVerdict(c, byId, buttonsOf);
    if (why !== null) {
      report.undrawn.push({ c, why });
      continue;
    }
    const base = 'zone-fill-' + safeSlot(c.id).slice(0, MAX_ZONE_ID);
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    report.boxes.push({ c, id });
  }
  return report;
}

/** The container in words for a comment: its zone id, and the name the author gave it. */
function zoneName(c: LayoutContainer): string {
  const name = c.name == null ? '' : clipWithMark(safeComment(c.name), 40);
  return `zone ${safeComment(c.id)}${name === '' ? '' : ` "${name}"`}`;
}

/** A short list of containers, at most 20, then "and N more". */
function zoneList(zones: ReadonlyArray<{ c: LayoutContainer }>): string {
  const shown = zones.slice(0, MAX_ZONE_NAMES).map((z) => zoneName(z.c)).join(', ');
  return zones.length > MAX_ZONE_NAMES ? `${shown} and ${zones.length - MAX_ZONE_NAMES} more` : shown;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Objects that Streamlit writes as an st.container, which is where border=True can go. */
const hasStContainer = (o: LayoutObject): boolean => o.kind !== 'filter' && o.kind !== 'parameter' && o.kind !== 'button';

/** Lines for the top of a starter: the background, and which containers were drawn and which were not. */
function lookHeader(look: LookReport, streamlit: boolean): string[] {
  const out: string[] = [];
  if (streamlit) {
    if (look.objects + look.containers > 0) {
      out.push(
        `${plural(look.objects, 'object', 'objects')} and ${plural(look.containers, 'container', 'containers')} store a fill or a border. ` +
          (look.background !== null ? `The dashboard background is ${look.background}. ` : '') +
          'Streamlit needs custom CSS (st.markdown with a style block, or a theme) to draw them. Each object has a "Stored look" comment.',
      );
    } else if (look.background !== null) {
      out.push(`The dashboard background is ${look.background}. Streamlit needs custom CSS (st.markdown with a style block, or a theme) to draw it.`);
    }
    return out;
  }
  if (look.background !== null) out.push(`Dashboard background: ${look.background}, written on the canvas.`);
  if (look.boxes.length > 0) out.push(`Containers drawn as a box behind the objects: ${zoneList(look.boxes)}.`);
  if (look.undrawn.length > 0) out.push(`Containers with a stored fill or border that are not drawn: ${zoneList(look.undrawn)}. The notes say why.`);
  return out;
}

/** A container with only a margin or padding has no box here, so its spacing is said to be unwritten. */
const spacingNote = (look: LookReport): string[] =>
  look.spacingOnly > 0
    ? [`${plural(look.spacingOnly, 'container stores', 'containers store')} a margin or padding and no fill or border. A container is not an element in this starter, so that spacing is not written.`]
    : [];

const NOTE_MAX = 2000;

/** A note may be a few sentences, so it is cleaned like a comment but clipped later than one. */
function safeNote(text: string): string {
  const c = cleanComment(text, NOTE_MAX);
  return clipWithMark(c.text, NOTE_MAX, c.cut);
}

/** Notes for the result of a starter about stored looks. Empty when the file stores none. */
function lookNotes(look: LookReport, streamlit: boolean, variant: LayoutVariant): string[] {
  if (streamlit) {
    const out = lookHeader(look, true).map(safeNote);
    const bordered = variant.objects.filter((o) => hasBorder(o) && hasStContainer(o)).length;
    if (bordered > 0) {
      out.push(
        `${plural(bordered, 'object with a stored border is', 'objects with a stored border are')} written with border=True on its st.container. That draws Streamlit's own border, not the stored color or width.`,
      );
    }
    out.push(...spacingNote(look));
    return out;
  }
  const out: string[] = [];
  if (look.background !== null) out.push(`The dashboard background ${look.background} is the background-color of the canvas.`);
  if (look.objects > 0) {
    out.push(
      `${plural(look.objects, 'object stores', 'objects store')} a fill or a border. Each object's stored fill, border and spacing are written as CSS on its element. A margin is written only on a tiled object; on a floating object it lies inside the box, around the fill.`,
    );
  }
  if (look.boxes.length > 0) {
    out.push(
      `${plural(look.boxes.length, 'container stores', 'containers store')} a fill or a border and ${look.boxes.length === 1 ? 'is' : 'are'} drawn as a box behind the objects (position absolute at the stored box, z-index -1, pointer-events none; the canvas has isolation isolate): ${zoneList(look.boxes)}.`,
    );
  }
  for (const z of look.undrawn.slice(0, MAX_ZONE_NAMES)) {
    out.push(`Container ${zoneName(z.c)} is not drawn: ${z.why}. Stored look: ${zoneLookWords(styleOf(z.c.style))}.`);
  }
  if (look.undrawn.length > MAX_ZONE_NAMES) {
    out.push(`and ${look.undrawn.length - MAX_ZONE_NAMES} more containers store a look and are not drawn.`);
  }
  out.push(...spacingNote(look));
  return out.map(safeNote);
}

/** The elements of the drawn containers, outermost first, each after its comment lines. */
function zoneBoxLines(look: LookReport, wrap: (text: string) => string, write: (id: string, style: Style) => string): string[] {
  const out: string[] = [];
  for (const z of look.boxes) {
    const css = zoneCss(styleOf(z.c.style));
    const style = absBox(toPctRect(z.c.rect), insetOf(z.c.style));
    for (const [k, v] of css) if (k === 'background-color' || k === 'border') style.push([k, v]);
    style.push(['box-sizing', 'border-box'], ['z-index', -1], ['pointer-events', 'none']);
    out.push(
      wrap(summaryComment(`Box for the container ${zoneName(z.c)}: its stored fill and border, drawn behind the objects. It is not an object of the dashboard, so it has no marker.`)),
      wrap(summaryComment(`Stored look: ${zoneLookWords(styleOf(z.c.style))}.`)),
    );
    const inset = insetWords(z.c.style, css);
    if (inset !== null) out.push(wrap(summaryComment(inset)));
    out.push(write(z.id, style));
  }
  return out;
}

/** True for the style of a floating (absolutely positioned) object. */
const isFloatStyle = (s: Style | null): boolean => s !== null && s.length > 0 && s[0][0] === 'position';

interface PlacedObject {
  o: LayoutObject;
  /** Grid cell style for a tiled object, absolute box for a floating one. */
  style: Style;
}

interface Plan {
  grid: LayoutGrid;
  canvas: Style;
  placed: PlacedObject[];
  panels: Panel[];
  unshown: LayoutObject[];
  /** Worksheets stored with no height or width that have no neighbor box to sit in. */
  closed: LayoutObject[];
  noSize: LayoutObject[];
  floatCount: number;
  notes: string[];
  look: LookReport;
}

const isDrawn = (o: LayoutObject): boolean => !o.hidden && o.rect.w > 0 && o.rect.h > 0;

/** A worksheet stored with no height or width that was not given a neighbor's box. */
const isClosedSide = (o: LayoutObject): boolean => !o.hidden && o.collapsed != null && (o as RenderObject).placedWith === undefined;

function splitHidden(variant: LayoutVariant): { panels: Panel[]; unshown: LayoutObject[]; closed: LayoutObject[]; noSize: LayoutObject[] } {
  return {
    panels: panelsOf(variant.objects, variant.containers),
    unshown: variant.objects.filter(isUnshown),
    closed: variant.objects.filter(isClosedSide),
    noSize: variant.objects.filter((o) => !o.hidden && !isPartOfDashboard(o)),
  };
}

function planGrid(variant: LayoutVariant): Plan {
  const grid = buildGrid(variant);
  const backdrops = new Set(findBackdrops(variant));
  const cell = new Map(grid.placements.map((p) => [p.slot, p]));
  const { panels, unshown, closed, noSize } = splitHidden(variant);

  const look = lookReport(variant);
  const all: PlacedObject[] = [];
  let floatCount = 0;
  for (const o of variant.objects) {
    if (!isDrawn(o)) continue;
    const p = cell.get(o.slot);
    if (!o.floating && p) {
      all.push({
        o,
        style: [
          ['grid-column', `${p.colStart} / ${p.colEnd}`],
          ['grid-row', `${p.rowStart} / ${p.rowEnd}`],
          ...lookStyle(o, true),
        ],
      });
    } else {
      if (o.floating) floatCount++;
      all.push({ o, style: [...floatStyle(o), ...lookStyle(o, false)] });
    }
  }
  // Backdrops first so they sit underneath; tiled ones next, floats last, each group in document order.
  const rank = (p: PlacedObject): number => (backdrops.has(p.o.slot) ? 0 : p.style[0][0] === 'position' ? 2 : 1);
  const placed = all
    .map((p, i) => ({ p, i }))
    .sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i)
    .map((x) => x.p);

  const notes: string[] = [];
  if (floatCount > 0) {
    notes.push(
      floatCount === 1
        ? '1 floating object is positioned absolutely, in percent of the canvas.'
        : `${floatCount} floating objects are positioned absolutely, in percent of the canvas.`,
    );
  }
  if (grid.overlapping.length > 0) {
    notes.push(
      `${grid.overlapping.length} tiled objects overlap another object in the file. They share grid cells here, and later ones sit on top.`,
    );
  }
  if (grid.maxSnap > 0) {
    notes.push(
      `Object edges that nearly agreed were lined up on shared grid lines, moving an edge by at most ${((grid.maxSnap / U) * 100).toFixed(2)}% of the canvas.`,
    );
  }
  if (noSize.length > 0) {
    notes.push(
      noSize.length === 1
        ? '1 object has no size in the file. It is listed in a hidden container at the end.'
        : `${noSize.length} objects have no size in the file. They are listed in a hidden container at the end.`,
    );
  }
  if (variant.canvas.sizing === 'range' && variant.canvas.height != null) {
    notes.push('The canvas is a range size in the file. Its height is set to the largest declared height, so the grid rows have something to share out.');
  }
  notes.push(...ruleNotes(variant, grid.overlapping), ...hiddenNotes(variant), ...lookNotes(look, false, variant));
  const canvas = canvasStyle(variant.canvas, grid);
  if (look.background !== null) canvas.push(['background-color', look.background]);
  // The boxes of containers sit at z-index -1; isolation keeps them above the canvas background and below every object.
  if (look.boxes.length > 0) canvas.push(['isolation', 'isolate']);
  return { grid, canvas, placed, panels, unshown, closed, noSize, floatCount, notes, look };
}

// ── Shared pieces ────────────────────────────────────────────────────────────

const ind = (lines: string[], n: number): string[] => lines.map((l) => (l === '' ? l : ' '.repeat(n) + l));

function headerLines(name: string, variant: LayoutVariant, look: LookReport, streamlit: boolean): string[] {
  const rules = ruleCount(variant);
  const behind = variant.objects.filter(isPanelObject).length;
  const unshown = variant.objects.filter(isUnshown).length;
  const collapsed = collapsedOf(variant).length;
  // The dashboard name comes after the first two lines so a Python file's first lines never hold workbook text.
  return [
    'Starter skeleton for a Tableau dashboard, generated by the tableau-lineage tool.',
    'Keep the slot ids: each one is the id or key of an element below, and a checker looks for it.',
    'Delete each marker line (the comment that starts with TODO(tableau-lineage and a slot id) once that object is built.',
    `Dashboard: ${safeComment(name)}`,
    ...(rules > 0
      ? [`${rules === 1 ? '1 object has' : `${rules} objects have`} a show and hide rule (shown only while a field is true). Each is marked at its slot.`]
      : []),
    ...(behind > 0
      ? [`${behind === 1 ? '1 object sits' : `${behind} objects sit`} behind a show/hide button. ${behind === 1 ? 'It is' : 'They are'} part of the dashboard and ${behind === 1 ? 'is' : 'are'} in a closed section after the main layout.`]
      : []),
    ...(unshown > 0
      ? [`${unshown === 1 ? '1 object is' : `${unshown} objects are`} stored as hidden and nothing in the file shows ${unshown === 1 ? 'it' : 'them'}. ${unshown === 1 ? 'It' : 'They'} can be left out.`]
      : []),
    ...(collapsed > 0 ? [collapsedSentence(collapsed)] : []),
    ...lookHeader(look, streamlit),
  ];
}

const ruleCount = (variant: LayoutVariant): number => variant.objects.filter(isConditional).length;

const UNSHOWN_LABEL = 'Hidden in the saved file: nothing in the file shows these objects, so they can be left out.';
const panelLabel = (p: Panel): string =>
  `Panel that the show/hide button ${buttonName(p.button)} opens. It was closed when the file was saved and is part of the dashboard.` +
  (p.containerName === undefined ? '' : ` Its objects sit in the container that the author named "${safeComment(p.containerName)}".`);
const COLLAPSED_LABEL =
  'Worksheets stored with no height or width: they are the closed side of a sheet swap and are part of the dashboard. Each comment names the slots that share its container.';

/** Notes for the starter's own notes list: what sits behind a button and what nothing shows. */
function hiddenNotes(variant: LayoutVariant): string[] {
  const out: string[] = [];
  const panels = panelsOf(variant.objects, variant.containers);
  const behind = variant.objects.filter(isPanelObject).length;
  if (behind > 0) {
    out.push(
      `${behind === 1 ? '1 object sits' : `${behind} objects sit`} behind a show/hide button, in ${panels.length === 1 ? '1 closed section' : `${panels.length} closed sections`} after the main layout. ${behind === 1 ? 'It is' : 'They are'} part of the dashboard, stored as hidden because the panel was closed when the file was saved. Each section names its button and each object has its stored box in a comment.`,
    );
  }
  const unshown = variant.objects.filter(isUnshown).length;
  if (unshown > 0) {
    out.push(
      `${unshown === 1 ? '1 object is' : `${unshown} objects are`} stored as hidden and nothing in the file shows ${unshown === 1 ? 'it' : 'them'}. ${unshown === 1 ? 'It is' : 'They are'} in a closed section at the end and can be left out.`,
    );
  }
  out.push(...collapsedNotes(variant));
  return out;
}

const collapsedOf = (variant: LayoutVariant): LayoutObject[] => variant.objects.filter((o) => !o.hidden && o.collapsed != null);

/** The sentence for the header and the notes: how many worksheets are stored with no height or width and are part of the dashboard. */
const collapsedSentence = (n: number): string =>
  `${n === 1 ? '1 worksheet is' : `${n} worksheets are`} stored with no height or width and ${n === 1 ? 'is' : 'are'} part of the dashboard: ${n === 1 ? 'it is' : 'they are'} the closed side of a sheet swap.`;

/** Notes about worksheets stored with no height or width, and where each one is put. */
function collapsedNotes(variant: LayoutVariant): string[] {
  const all = collapsedOf(variant);
  if (all.length === 0) return [];
  const aside = all.filter(isClosedSide).length;
  const placed = all.length - aside;
  const where: string[] = [];
  if (placed > 0) where.push(`${placed} sit${placed === 1 ? 's' : ''} in the box of the one worksheet that shares ${placed === 1 ? 'its' : 'their'} container`);
  if (aside > 0) where.push(`${aside} ${aside === 1 ? 'is' : 'are'} in a closed section at the end that names the slots sharing the container`);
  return [`${collapsedSentence(all.length)} Tableau gives such a worksheet no space while its filters leave it nothing to show. ${where.join(', and ')}. Show a worksheet when its filters let rows through.`];
}
const NO_SIZE_LABEL = 'No size in the saved file: these objects have a zero width or height.';

const DATABRICKS_YAML_STREAMLIT = `command: ['streamlit', 'run', 'app.py']
env:
  - name: 'DATABRICKS_WAREHOUSE_ID'
    valueFrom: 'sql-warehouse'
`;
const DATABRICKS_YAML_DASH = `command: ['python', 'app.py']
env:
  - name: 'DATABRICKS_WAREHOUSE_ID'
    valueFrom: 'sql-warehouse'
`;

const DATABRICKS_HELPER = [
  'from functools import lru_cache',
  '',
  'from databricks import sql',
  'from databricks.sdk.core import Config',
  '',
  '',
  '@lru_cache(maxsize=1)',
  'def get_config():',
  '    # Created on the first query, not at import, so the layout renders on a machine without credentials.',
  '    return Config()  # reads the app\'s own credentials from the environment',
  '',
  '',
  'def run_query(query: str):',
  '    cfg = get_config()',
  '    # cfg.host is a URL ("https://..."). The SQL connector wants the host name alone.',
  '    server_hostname = (cfg.host or "").removeprefix("https://").removeprefix("http://").rstrip("/")',
  '    # http_path: shown on the SQL warehouse\'s "Connection details" tab.',
  '    with sql.connect(',
  '        server_hostname=server_hostname,',
  '        http_path=f"/sql/1.0/warehouses/{os.getenv(\'DATABRICKS_WAREHOUSE_ID\')}",',
  '        credentials_provider=lambda: cfg.authenticate,',
  '    ) as connection:',
  '        with connection.cursor() as cursor:',
  '            cursor.execute(query)',
  '            return cursor.fetchall_arrow().to_pandas()',
];

const DATABRICKS_PY_NOTES = [
  'app.yaml expects a SQL warehouse added to the app as a resource with the key sql-warehouse.',
  "The app runs as its own service principal. Grant that principal access to the tables, or switch to user authorization, where Databricks passes the user's token in the x-forwarded-access-token header.",
  'Pin the dependency versions you test with in requirements.txt. The versions preinstalled on Databricks Apps are deprecated.',
];

function databricksFiles(framework: 'streamlit' | 'dash'): SkeletonFile[] {
  return [
    { path: 'app.yaml', language: 'yaml', code: framework === 'streamlit' ? DATABRICKS_YAML_STREAMLIT : DATABRICKS_YAML_DASH },
    {
      path: 'requirements.txt',
      language: 'text',
      // fetchall_arrow().to_pandas() needs PyArrow, which the connector no longer installs by default.
      code: [framework, 'plotly', 'pandas', 'databricks-sql-connector[pyarrow]', 'databricks-sdk'].join('\n') + '\n',
    },
  ];
}

// ── Python values ────────────────────────────────────────────────────────────

const pyStyle = (s: Style): string =>
  '{' + s.map(([k, v]) => `${pyString(camel(k))}: ${typeof v === 'number' ? String(v) : pyString(v)}`).join(', ') + '}';

const pyComment = (text: string): string => '# ' + text;

// ── Streamlit ────────────────────────────────────────────────────────────────

const pyList = (items: string[]): string => '[' + items.map(pyString).join(', ') + ']';

const pyLabelMap = (list: ListPlan): string =>
  '{' + list.options.map((v, i) => `${pyString(v)}: ${pyString((list.labels as string[])[i])}`).join(', ') + '}';

function stControl(o: LayoutObject, key: string): string {
  const label = pyString(o.label);
  const plan = planControl(o);
  const list = plan?.list;
  const num = plan?.num;
  const options = list ? pyList(list.options) : '[]';
  const fmtArg = list?.labels ? `, format_func=${pyLabelMap(list)}.get` : '';
  const index = list ? `, index=${Math.max(list.selected, 0)}` : '';
  switch (shapeOf(o)) {
    case 'multi':
    case 'checklist': {
      const dflt = list && list.picks.length > 0 ? `, default=${pyList(list.picks)}` : '';
      return `st.multiselect(${label}, options=${options}${fmtArg}${dflt}, key=${key})`;
    }
    case 'radio':
      return `st.radio(${label}, options=${options}${fmtArg}${index}, key=${key})`;
    case 'slider':
      return num
        ? `st.slider(${label}, min_value=${num.min}, max_value=${num.max}${num.value ? `, value=${num.value}` : ''}${num.step ? `, step=${num.step}` : ''}, key=${key})`
        : `st.slider(${label}, min_value=0, max_value=100, key=${key})`;
    case 'range':
      return num
        ? `st.slider(${label}, min_value=${num.min}, max_value=${num.max}, value=(${num.min}, ${num.max})${num.step ? `, step=${num.step}` : ''}, key=${key})`
        : `st.slider(${label}, min_value=0, max_value=100, value=(0, 100), key=${key})`;
    case 'date':
      return `st.date_input(${label}, key=${key})`;
    case 'daterange': {
      const d = plan?.dates;
      const value = d && d.low !== null && d.high !== null ? `(${pyString(d.low)}, ${pyString(d.high)})` : d && d.low !== null ? `[${pyString(d.low)}]` : '[]';
      return `st.date_input(${label}, value=${value}, key=${key})`;
    }
    case 'text':
      return plan?.text !== undefined
        ? `st.text_input(${label}, value=${pyString(plan.text)}, key=${key})`
        : `st.text_input(${label}, key=${key})`;
    default:
      return `st.selectbox(${label}, options=${options}${fmtArg}${index}, key=${key})`;
  }
}

function stElement(o: LayoutObject, placed: Set<string>): string[] {
  placed.add(o.slot);
  const key = quoted(o.slot);
  const comments = commentLines(o, pyComment);
  // border=False: a container with a fixed height draws a border and scrolls unless told not to.
  // A stored border is written as border=True, which is Streamlit's own border.
  const border = hasBorder(o) ? 'True' : 'False';
  const withContainer = (body: string[], height?: number | null): string[] => [
    `with st.container(key=${key}${height != null ? `, height=${height}` : ''}, border=${border}):`,
    ...ind([...comments, ...body], 4),
  ];
  switch (o.kind) {
    case 'sheet': {
      const h = o.px ? size(o.px.h) : null;
      return withContainer(['st.empty()'], wholePx(h));
    }
    case 'filter':
    case 'parameter':
      return [...comments, stControl(o, key)];
    case 'title':
    case 'text':
      return withContainer([`st.markdown(${pyString(textOf(o))})`]);
    case 'button':
      return [...comments, `st.button(${pyString(o.label)}, key=${key})`];
    case 'blank':
      return [...comments, `st.container(key=${key}, border=${border})`];
    default:
      return withContainer(['st.empty()']);
  }
}

interface StContext {
  bySlot: Map<string, LayoutObject>;
  placed: Set<string>;
  width: number | null;
  height: number | null;
  /** Set once any columns were flattened because of nesting depth. */
  flattened: boolean;
}

/** Python allows 20 statically nested blocks. Columns are flattened once the nesting is this deep. */
const MAX_NEST = 14;

function stNode(node: FlowNode, path: number[], ctx: StContext, depth: number): string[] {
  switch (node.type) {
    case 'slot': {
      const o = ctx.bySlot.get(node.slot);
      return o ? stElement(o, ctx.placed) : [];
    }
    case 'gap':
      return [];
    case 'unsplittable': {
      const lines = ['# These objects overlap or interlock in the original, so they are stacked here in reading order.'];
      for (const slot of node.slots) {
        const o = ctx.bySlot.get(slot);
        if (o) lines.push(...stElement(o, ctx.placed));
      }
      return lines;
    }
    case 'rows': {
      const lines: string[] = [];
      node.children.forEach((child, i) => {
        if (child.type === 'gap') {
          const raw = ctx.height == null ? null : size((child.rect.h * ctx.height) / U);
          const px = raw === null ? null : Math.round(raw);
          if (px != null && px >= 12) lines.push(`# Gap of ${px} px between objects, kept as a spacer.`, `st.container(height=${px}, border=False)`);
          return;
        }
        lines.push(...stNode(child, [...path, i], ctx, depth));
      });
      return lines;
    }
    default: {
      if (depth >= MAX_NEST) {
        // Python refuses more than 20 nested blocks, so the rest is written one after the other in reading order.
        ctx.flattened = true;
        const flat = ['# Nesting is flattened here: Python allows only 20 nested blocks. These columns are listed in reading order.'];
        node.children.forEach((child, i) => {
          if (child.type !== 'gap') flat.push(...stNode(child, [...path, i], ctx, depth));
        });
        return flat;
      }
      const name = 'cols_' + (path.length > 0 ? path.join('_') : 'root');
      const widths = node.children.map((c) => {
        const w = ctx.width != null ? size((c.rect.w * ctx.width) / U) : null;
        const share = size(c.share, 1);
        return Math.max(1, w !== null ? Math.round(w) : share !== null ? Math.round(share * 1000) : 1);
      });
      const lines = [`${name} = st.columns([${widths.join(', ')}])`];
      node.children.forEach((child, i) => {
        const body = child.type === 'gap' ? ['st.empty()'] : stNode(child, [...path, i], ctx, depth + 1);
        lines.push(`with ${name}[${i}]:`, ...ind(body.length > 0 ? body : ['pass'], 4));
      });
      return lines;
    }
  }
}

function renderStreamlit(name: string, variant: LayoutVariant, platform: BriefPlatform): SkeletonResult {
  const flow = buildFlow(variant);
  const databricks = platform === 'databricks-apps';
  const bySlot = new Map(variant.objects.map((o) => [o.slot, o]));
  const { panels, unshown, closed, noSize } = splitHidden(variant);
  const canvasW = variant.canvas.sizing === 'fixed' ? size(variant.canvas.width) : null;
  const ctx: StContext = {
    bySlot,
    placed: new Set(),
    width: size(variant.canvas.width),
    height: size(variant.canvas.height),
    flattened: false,
  };

  const look = lookReport(variant);
  const out: string[] = [...headerLines(name, variant, look, true).map(pyComment), ''];
  if (databricks) out.push('import os');
  out.push('import streamlit as st');
  if (databricks) out.push('', ...DATABRICKS_HELPER, '', '');
  else out.push('');
  out.push(`st.set_page_config(page_title=${pyString(name)}, layout="wide")`, '');

  const capped = canvasW !== null && wholePx(canvasW) !== null;
  const main = stNode(flow.root, [], ctx, capped ? 1 : 0);
  if (main.length === 0) out.push('# Main layout, top to bottom.', '# This dashboard has no visible objects in the main layout.', '');
  else if (capped) {
    // Keeps the page as wide as the canvas instead of the whole browser window.
    out.push(`# Main layout, top to bottom, held to the canvas width of ${wholePx(canvasW) as number} px.`, `with st.container(width=${wholePx(canvasW) as number}, border=False):`, ...ind(main, 4), '');
  } else out.push('# Main layout, top to bottom.', ...main, '');

  if (flow.backdrops.length > 0) {
    out.push(
      '# Background objects. Streamlit cannot draw one object behind another, so these are listed here instead.',
      '# Use them as a page background or card style, or delete them.',
    );
    for (const slot of flow.backdrops) {
      const o = bySlot.get(slot);
      if (o) out.push(...stElement(o, ctx.placed));
    }
    out.push('');
  }

  if (flow.floating.length > 0) {
    out.push('# Floating objects. Streamlit cannot overlay objects, so each one is placed after the main layout.');
    for (const f of flow.floating) {
      const o = bySlot.get(f.slot);
      if (!o) continue;
      const where = f.over ? `over ${safeSlot(f.over)}` : 'over empty space';
      // Two short lines, so the position numbers are never what a clip removes.
      out.push(
        pyComment(safeComment(`${safeSlot(o.slot)}: ${boxWords(o)} of the canvas.`)),
        pyComment(safeComment(`It floats ${where}.`)),
        ...stElement(o, ctx.placed),
      );
    }
    out.push('');
  }

  const expander = (label: string, title: string, objects: LayoutObject[]): void => {
    out.push(pyComment(label), `with st.expander(${pyString(title)}, expanded=False):`);
    const body: string[] = [];
    for (const o of objects) body.push(...stElement(o, ctx.placed));
    out.push(...ind(body, 4), '');
  };
  for (const p of panels) expander(panelLabel(p), p.title, p.objects);
  if (closed.length > 0) expander(COLLAPSED_LABEL, 'Worksheets stored with no height or width', closed);
  if (unshown.length > 0) expander(UNSHOWN_LABEL, 'Hidden by default', unshown);
  if (noSize.length > 0) expander(NO_SIZE_LABEL, 'No size in the file', noSize);

  // Safety net: a visible object the flow somehow left out is still listed, so nothing goes missing.
  const missed = variant.objects.filter((o) => isDrawn(o) && !ctx.placed.has(o.slot));
  if (missed.length > 0) {
    out.push('# Not placed by the layout: these objects did not fit the rows and columns above.');
    for (const o of missed) out.push(...stElement(o, ctx.placed));
    out.push('');
  }

  const notes = [...flow.notes];
  notes.push(...ruleNotes(variant, buildGrid(variant).overlapping), ...hiddenNotes(variant), ...lookNotes(look, true, variant));
  notes.push(
    'Streamlit keeps the order, the proportions and the sheet heights of this layout, but not pixel positions. Row heights, gaps and widths can differ from the Tableau dashboard.',
  );
  if (capped) {
    notes.push(
      `The layout sits in a container as wide as the canvas (${wholePx(canvasW) as number} px). That needs a Streamlit version whose st.container takes a width argument (1.51 and later do).`,
    );
  }
  if (ctx.flattened) {
    notes.push('Columns nested more than about 14 levels deep are written one after the other in reading order, because Python allows only 20 nested blocks.');
  }
  if (flow.columnDepth >= 2) {
    notes.push(
      `This layout nests columns ${flow.columnDepth} levels deep. Older Streamlit versions allowed only one level of nesting; if yours refuses, upgrade Streamlit or flatten the inner columns.`,
    );
  }
  const files: SkeletonFile[] = [{ path: 'app.py', language: 'python', code: out.join('\n').replace(/\n+$/, '') + '\n' }];
  if (databricks) {
    files.push(...databricksFiles('streamlit'));
    notes.push(...DATABRICKS_PY_NOTES);
  }
  return { framework: 'streamlit', files, notes };
}

// ── Dash ─────────────────────────────────────────────────────────────────────

function dashOptions(list: ListPlan | undefined): string {
  if (!list) return '[]';
  const names = list.labels;
  if (!names) return pyList(list.options);
  return '[' + list.options.map((v, i) => `{"label": ${pyString(names[i])}, "value": ${pyString(v)}}`).join(', ') + ']';
}

function dashControl(o: LayoutObject, slot: string): string[] {
  const input = quoted(slot, '-input');
  const label = `html.Label(${pyString(o.label)}, htmlFor=${input}),`;
  const plan = planControl(o);
  const list = plan?.list;
  const num = plan?.num;
  const options = dashOptions(list);
  const picked = list && list.selected >= 0 ? list.options[list.selected] : null;
  const picks = list && list.picks.length > 0 ? list.picks : null;
  const step = num?.step ? `, step=${num.step}` : '';
  switch (shapeOf(o)) {
    case 'multi':
      return [label, `dcc.Dropdown(id=${input}, options=${options}${picks ? `, value=${pyList(picks)}` : ''}, multi=True),`];
    case 'checklist':
      return [label, `dcc.Checklist(id=${input}, options=${options}${picks ? `, value=${pyList(picks)}` : ''}),`];
    case 'radio':
      return [label, `dcc.RadioItems(id=${input}, options=${options}${picked !== null ? `, value=${pyString(picked)}` : ''}),`];
    case 'slider':
      return [
        label,
        num
          ? `dcc.Slider(id=${input}, min=${num.min}, max=${num.max}${num.value ? `, value=${num.value}` : ''}${step}),`
          : `dcc.Slider(id=${input}, min=0, max=100),`,
      ];
    case 'range':
      return [
        label,
        num
          ? `dcc.RangeSlider(id=${input}, min=${num.min}, max=${num.max}, value=[${num.min}, ${num.max}]${step}),`
          : `dcc.RangeSlider(id=${input}, min=0, max=100),`,
      ];
    case 'date':
      return [label, `dcc.DatePickerSingle(id=${input}),`];
    case 'daterange': {
      const d = plan?.dates;
      const start = d && d.low !== null ? `, start_date=${pyString(d.low)}` : '';
      const end = d && d.high !== null ? `, end_date=${pyString(d.high)}` : '';
      return [label, `dcc.DatePickerRange(id=${input}${start}${end}),`];
    }
    case 'text':
      return [label, `dcc.Input(id=${input}, type="text"${plan?.text !== undefined ? `, value=${pyString(plan.text)}` : ''}),`];
    default:
      return [label, `dcc.Dropdown(id=${input}, options=${options}${picked !== null ? `, value=${pyString(picked)}` : ''}),`];
  }
}

function dashElement(o: LayoutObject, style: Style | null): string[] {
  const id = quoted(o.slot);
  const styleArg = style ? `, style=${pyStyle(style)}` : '';
  const comments = commentLines(o, pyComment, isFloatStyle(style));
  const div = (children: string[]): string[] =>
    children.length === 0
      ? [`html.Div(id=${id}${styleArg}, children=[]),`]
      : [`html.Div(id=${id}${styleArg}, children=[`, ...ind(children, 4), ']),'];
  switch (o.kind) {
    case 'sheet':
      return [
        ...comments,
        ...div([`dcc.Graph(id=${quoted(o.slot, '-graph')}, responsive=True, style={"width": "100%", "height": "100%"}),`]),
      ];
    case 'filter':
    case 'parameter':
      return [...comments, ...div(dashControl(o, o.slot))];
    case 'title':
    case 'text':
      return [...comments, `html.Div(id=${id}${styleArg}, children=${pyString(textOf(o))}),`];
    case 'button':
      return [...comments, `html.Button(${pyString(o.label)}, id=${id}${styleArg}),`];
    default:
      return [...comments, ...div([])];
  }
}

function renderDash(name: string, variant: LayoutVariant, platform: BriefPlatform): SkeletonResult {
  const plan = planGrid(variant);
  const databricks = platform === 'databricks-apps';
  const out: string[] = [...headerLines(name, variant, plan.look, false).map(pyComment), '', 'import os', '', 'from dash import Dash, dcc, html'];
  if (databricks) out.push(...DATABRICKS_HELPER, '', '');
  else out.push('', '');
  out.push('app = Dash(__name__)', '', 'app.layout = html.Div(', '    id="tl-canvas",', `    style=${pyStyle(plan.canvas)},`, '    children=[');

  const kids: string[] = [];
  kids.push(...zoneBoxLines(plan.look, pyComment, (id, style) => `html.Div(id=${quoted(id)}, style=${pyStyle(style)}),`));
  for (const p of plan.placed) kids.push(...dashElement(p.o, p.style));
  const extraSection = (label: string, id: string, objects: LayoutObject[]): void => {
    if (objects.length === 0) return;
    kids.push(pyComment(label), `html.Div(id=${quoted(id)}, style={"display": "none"}, children=[`);
    const inner: string[] = [];
    for (const o of objects) inner.push(...dashElement(o, null));
    kids.push(...ind(inner, 4), ']),');
  };
  for (const p of plan.panels) extraSection(panelLabel(p), p.id, p.objects);
  extraSection(COLLAPSED_LABEL, 'tl-collapsed', plan.closed);
  extraSection(UNSHOWN_LABEL, 'tl-hidden', plan.unshown);
  extraSection(NO_SIZE_LABEL, 'tl-no-size', plan.noSize);

  out.push(...ind(kids, 8), '    ],', ')', '', '', 'if __name__ == "__main__":');
  out.push(
    databricks
      ? '    app.run(host="0.0.0.0", port=int(os.environ.get("DATABRICKS_APP_PORT", "8050")))'
      : '    app.run(debug=True)',
  );

  const notes = [...plan.notes];
  const files: SkeletonFile[] = [{ path: 'app.py', language: 'python', code: out.join('\n') + '\n' }];
  if (databricks) {
    files.push(...databricksFiles('dash'));
    notes.push(...DATABRICKS_PY_NOTES);
  }
  return { framework: 'dash', files, notes };
}

// ── HTML ─────────────────────────────────────────────────────────────────────

const htmlComment = (text: string): string => `<!-- ${text} -->`;
const cssStyle = (s: Style): string => s.map(([k, v]) => `${k}: ${v}`).join('; ');

function htmlControl(o: LayoutObject, slot: string): string[] {
  const input = quoted(slot, '-input');
  const label = `<label for=${input}>${htmlEscape(o.label)}</label>`;
  const plan = planControl(o);
  const list = plan?.list;
  const num = plan?.num;
  const shown = (i: number): string => (list?.labels ? list.labels[i] : (list as ListPlan).options[i]);
  const select = (extra: string): string[] =>
    list
      ? [
          `<select id=${input}${extra}>`,
          ...list.options.map(
            (v, i) =>
              `  <option value="${htmlEscape(v)}"${i === list.selected || (extra !== '' && list.picks.includes(v)) ? ' selected' : ''}>${htmlEscape(shown(i))}</option>`,
          ),
          '</select>',
        ]
      : [`<select id=${input}${extra}></select>`];
  const step = num?.step ? ` step="${num.step}"` : '';
  switch (shapeOf(o)) {
    case 'multi':
    case 'checklist':
      return [label, ...select(' multiple')];
    case 'radio':
      return [
        `<fieldset id=${input}>`,
        `  <legend>${htmlEscape(o.label)}</legend>`,
        ...(list
          ? list.options.map(
              (v, i) =>
                `  <label><input type="radio" name=${input} value="${htmlEscape(v)}"${i === list.selected ? ' checked' : ''}> ${htmlEscape(shown(i))}</label>`,
            )
          : []),
        '</fieldset>',
      ];
    case 'slider':
      return [
        label,
        num
          ? `<input id=${input} type="range" min="${num.min}" max="${num.max}"${num.value ? ` value="${num.value}"` : ''}${step}>`
          : `<input id=${input} type="range" min="0" max="100">`,
      ];
    case 'range': {
      const lo = num ? `min="${num.min}" max="${num.max}" value="${num.min}"${step}` : 'min="0" max="100" value="0"';
      const hi = num ? `min="${num.min}" max="${num.max}" value="${num.max}"${step}` : 'min="0" max="100" value="100"';
      return [
        `<label for=${quoted(slot, '-input-min')}>${htmlEscape(o.label)}</label>`,
        `<input id=${quoted(slot, '-input-min')} type="range" ${lo}>`,
        `<input id=${quoted(slot, '-input-max')} type="range" ${hi}>`,
      ];
    }
    case 'date':
      return [label, `<input id=${input} type="date">`];
    case 'daterange': {
      const d = plan?.dates;
      return [
        `<label for=${quoted(slot, '-input-min')}>${htmlEscape(o.label)}</label>`,
        `<input id=${quoted(slot, '-input-min')} type="date"${d && d.low !== null ? ` value="${d.low}"` : ''}>`,
        `<input id=${quoted(slot, '-input-max')} type="date"${d && d.high !== null ? ` value="${d.high}"` : ''}>`,
      ];
    }
    case 'text':
      return [label, `<input id=${input} type="text"${plan?.text !== undefined ? ` value="${htmlEscape(plan.text)}"` : ''}>`];
    default:
      return [label, ...select('')];
  }
}

function htmlElement(o: LayoutObject, style: Style | null, tile: boolean): string[] {
  const id = quoted(o.slot);
  const cls = tile ? ' class="tile"' : '';
  const styleAttr = style ? ` style="${cssStyle(style)}"` : '';
  const open = `<div id=${id}${cls}${styleAttr}`;
  const comments = commentLines(o, htmlComment, isFloatStyle(style));
  switch (o.kind) {
    case 'filter':
    case 'parameter':
      return [...comments, `${open}>`, ...ind(htmlControl(o, o.slot), 2), '</div>'];
    case 'title':
    case 'text':
      return [...comments, `${open}>${htmlEscape(textOf(o))}</div>`];
    case 'button':
      return [...comments, `<button id=${id}${cls}${styleAttr}>${htmlEscape(o.label)}</button>`];
    default:
      return [...comments, `${open}></div>`];
  }
}

function renderHtml(name: string, variant: LayoutVariant): SkeletonResult {
  const plan = planGrid(variant);
  const body: string[] = [];
  body.push(...zoneBoxLines(plan.look, htmlComment, (id, style) => `<div id=${quoted(id)} style="${cssStyle(style)}"></div>`));
  for (const p of plan.placed) body.push(...htmlElement(p.o, p.style, p.style[0][0] !== 'position'));
  const extraSection = (label: string, id: string, objects: LayoutObject[]): void => {
    if (objects.length === 0) return;
    body.push(htmlComment(label), `<div id=${quoted(id)} style="display: none">`);
    const inner: string[] = [];
    for (const o of objects) inner.push(...htmlElement(o, null, false));
    body.push(...ind(inner, 2), '</div>');
  };
  for (const p of plan.panels) extraSection(panelLabel(p), p.id, p.objects);
  extraSection(COLLAPSED_LABEL, 'tl-collapsed', plan.closed);
  extraSection(UNSHOWN_LABEL, 'tl-hidden', plan.unshown);
  extraSection(NO_SIZE_LABEL, 'tl-no-size', plan.noSize);

  const out = [
    '<!DOCTYPE html>',
    '<!--',
    ...headerLines(name, variant, plan.look, false).map((l) => '  ' + l),
    '-->',
    '<html lang="en">',
    '<head>',
    '  <meta charset="utf-8">',
    `  <title>${htmlEscape(name)}</title>`,
    '  <style>',
    '    body { margin: 0; }',
    `    #tl-canvas { ${cssStyle(plan.canvas)}; }`,
    '    .tile { min-width: 0; min-height: 0; overflow: hidden; }',
    '  </style>',
    '</head>',
    '<body>',
    '  <div id="tl-canvas">',
    ...ind(body, 4),
    '  </div>',
    '</body>',
    '</html>',
  ];
  return { framework: 'html', files: [{ path: 'index.html', language: 'html', code: out.join('\n') + '\n' }], notes: plan.notes };
}

// ── React ────────────────────────────────────────────────────────────────────

const jsxComment = (text: string): string => `{/* ${text} */}`;
const jsComment = (text: string): string => '// ' + text;

const jsStyle = (s: Style): string =>
  '{{ ' + s.map(([k, v]) => `${camel(k)}: ${typeof v === 'number' ? String(v) : jsString(v)}`).join(', ') + ' }}';

function reactControl(o: LayoutObject, slot: string): string[] {
  const input = quoted(slot, '-input');
  const label = `<label htmlFor=${input}>{${jsString(o.label)}}</label>`;
  const plan = planControl(o);
  const list = plan?.list;
  const num = plan?.num;
  const picked = list && list.selected >= 0 ? list.options[list.selected] : null;
  const select = (multiple: boolean): string[] => {
    if (!list) return [`<select id=${input}${multiple ? ' multiple' : ''} />`];
    const dflt = multiple
      ? list.picks.length > 0
        ? ` defaultValue={[${list.picks.map(jsString).join(', ')}]}`
        : ''
      : picked === null
        ? ''
        : ` defaultValue={${jsString(picked)}}`;
    return [
      `<select id=${input}${multiple ? ' multiple' : ''}${dflt}>`,
      ...list.options.map((v, i) => `  <option value={${jsString(v)}}>{${jsString(list.labels ? list.labels[i] : v)}}</option>`),
      '</select>',
    ];
  };
  const step = num?.step ? ` step={${num.step}}` : '';
  switch (shapeOf(o)) {
    case 'multi':
    case 'checklist':
      return [label, ...select(true)];
    case 'radio':
      return [
        `<fieldset id=${input}>`,
        `  <legend>{${jsString(o.label)}}</legend>`,
        ...(list
          ? list.options.map(
              (v, i) =>
                `  <label><input type="radio" name=${input} value={${jsString(v)}}${i === list.selected ? ' defaultChecked' : ''} /> {${jsString(list.labels ? list.labels[i] : v)}}</label>`,
            )
          : []),
        '</fieldset>',
      ];
    case 'slider':
      return [
        label,
        num
          ? `<input id=${input} type="range" min={${num.min}} max={${num.max}}${num.value ? ` defaultValue={${num.value}}` : ''}${step} />`
          : `<input id=${input} type="range" min={0} max={100} />`,
      ];
    case 'range': {
      const lo = num ? `min={${num.min}} max={${num.max}} defaultValue={${num.min}}${step}` : 'min={0} max={100} defaultValue={0}';
      const hi = num ? `min={${num.min}} max={${num.max}} defaultValue={${num.max}}${step}` : 'min={0} max={100} defaultValue={100}';
      return [
        `<label htmlFor=${quoted(slot, '-input-min')}>{${jsString(o.label)}}</label>`,
        `<input id=${quoted(slot, '-input-min')} type="range" ${lo} />`,
        `<input id=${quoted(slot, '-input-max')} type="range" ${hi} />`,
      ];
    }
    case 'date':
      return [label, `<input id=${input} type="date" />`];
    case 'daterange': {
      const d = plan?.dates;
      return [
        `<label htmlFor=${quoted(slot, '-input-min')}>{${jsString(o.label)}}</label>`,
        `<input id=${quoted(slot, '-input-min')} type="date"${d && d.low !== null ? ` defaultValue=${jsString(d.low)}` : ''} />`,
        `<input id=${quoted(slot, '-input-max')} type="date"${d && d.high !== null ? ` defaultValue=${jsString(d.high)}` : ''} />`,
      ];
    }
    case 'text':
      return [label, `<input id=${input} type="text"${plan?.text !== undefined ? ` defaultValue={${jsString(plan.text)}}` : ''} />`];
    default:
      return [label, ...select(false)];
  }
}

function reactElement(o: LayoutObject, style: Style | null): string[] {
  const id = quoted(o.slot);
  const styleAttr = style ? ` style=${jsStyle(style)}` : '';
  const open = `<div id=${id} data-slot=${id}${styleAttr}`;
  const comments = commentLines(o, jsxComment, isFloatStyle(style));
  switch (o.kind) {
    case 'filter':
    case 'parameter':
      return [...comments, `${open}>`, ...ind(reactControl(o, o.slot), 2), '</div>'];
    case 'title':
    case 'text':
      return [...comments, `${open}>{${jsString(textOf(o))}}</div>`];
    case 'button':
      return [...comments, `${open}>`, `  <button type="button">{${jsString(o.label)}}</button>`, '</div>'];
    default:
      return [...comments, `${open} />`];
  }
}

function renderReact(name: string, variant: LayoutVariant, platform: BriefPlatform): SkeletonResult {
  const plan = planGrid(variant);
  const body: string[] = [];
  body.push(...zoneBoxLines(plan.look, jsxComment, (id, style) => `<div id=${quoted(id)} style=${jsStyle(style)} />`));
  for (const p of plan.placed) body.push(...reactElement(p.o, p.style));
  const extraSection = (label: string, id: string, objects: LayoutObject[]): void => {
    if (objects.length === 0) return;
    body.push(jsxComment(label), `<div id=${quoted(id)} style={{ display: "none" }}>`);
    const inner: string[] = [];
    for (const o of objects) inner.push(...reactElement(o, null));
    body.push(...ind(inner, 2), '</div>');
  };
  for (const p of plan.panels) extraSection(panelLabel(p), p.id, p.objects);
  extraSection(COLLAPSED_LABEL, 'tl-collapsed', plan.closed);
  extraSection(UNSHOWN_LABEL, 'tl-hidden', plan.unshown);
  extraSection(NO_SIZE_LABEL, 'tl-no-size', plan.noSize);

  const out = [
    ...headerLines(name, variant, plan.look, false).map(jsComment),
    '',
    'export default function Dashboard() {',
    '  return (',
    `    <div id="tl-canvas" style=${jsStyle(plan.canvas)}>`,
    ...ind(body, 6),
    '    </div>',
    '  );',
    '}',
  ];
  const notes = [...plan.notes];
  if (platform === 'databricks-apps') {
    notes.push(
      'Databricks Apps runs a Node app with npm run start. Serving this component needs a build step and a small server, which this skeleton does not generate.',
    );
  }
  return { framework: 'react', files: [{ path: 'Dashboard.jsx', language: 'jsx', code: out.join('\n') + '\n' }], notes };
}

// ── Entry point ──────────────────────────────────────────────────────────────

export function renderSkeleton(
  dashboardName: string,
  variant: LayoutVariant,
  framework: SkeletonFramework,
  opts?: {
    platform?: BriefPlatform;
    hints?: ReadonlyMap<string, SlotHint>;
    /**
     * The dashboard background color. A DashboardLayout carries its own and needs nothing here. A device layout has
     * none of its own: pass the dashboard's `background` to give it the dashboard's.
     */
    background?: { color: string };
  },
): SkeletonResult {
  const platform: BriefPlatform = opts?.platform ?? 'none';
  activeHints = opts?.hints ?? null;
  // Checked again here: only #rrggbb or #rrggbbaa reaches generated code, whoever built the layout.
  activeBackground = storedColor(opts?.background?.color ?? (variant as Partial<DashboardLayout>).background?.color);
  try {
    const shown = prepareVariant(variant, framework);
    switch (framework) {
      case 'streamlit':
        return renderStreamlit(dashboardName, shown, platform);
      case 'dash':
        return renderDash(dashboardName, shown, platform);
      case 'react':
        return renderReact(dashboardName, shown, platform);
      default:
        return renderHtml(dashboardName, shown);
    }
  } finally {
    activeHints = null;
    activeBackground = null;
  }
}
