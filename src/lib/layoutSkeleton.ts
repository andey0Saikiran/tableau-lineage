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
import { LAYOUT_UNITS } from './layoutTypes';
import type {
  BriefPlatform,
  CanvasSize,
  FlowNode,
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

/** Source of a regular expression that matches one marker and captures its slot. */
export const TODO_MARKER_PATTERN = 'TODO\\(tableau-lineage:([^)\\s]+)\\)';

export function todoMarker(slot: string): string {
  return MARKER_HEAD + slot + ')';
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
/** Zero-width and direction-changing characters can hide code from a reader, so they never reach a source file. */
const INVISIBLE_CHARS = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const LONE_SURROGATES = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** Workbook text must never be able to forge a marker. Done last, after every removal that could join pieces. */
function defang(text: string): string {
  return text.split(MARKER_HEAD).join('TODO (tableau-lineage:');
}

function cutText(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join('') : text;
}

/** Everything safeComment does except the length clip. */
function cleanComment(text: string): string {
  let t = text.replace(LONE_SURROGATES, '\ufffd').replace(CONTROL_CHARS, ' ').replace(INVISIBLE_CHARS, '').replace(/\s+/g, ' ');
  const banned = ['*/', '/*', '-->', '<!--', '--!>', '{/*'];
  let before: string;
  do {
    before = t;
    for (const b of banned) t = t.split(b).join('');
  } while (t !== before);
  t = t.replace(/\s+/g, ' ');
  // A comment may not contain the start of a script tag, even where it would do no harm.
  t = t.replace(/<(?=\s*\/?\s*script)/gi, '< ');
  return defang(t).trim();
}

/** Text made safe to sit inside a one-line comment of any of the four languages. */
export function safeComment(text: string): string {
  let t = cutText(cleanComment(text), 120);
  const last = t.charCodeAt(t.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) t = t.slice(0, -1);
  return t.trim();
}

const SUMMARY_MAX = 240;

/** A hint summary as comment text: same sanitising as safeComment, clipped at 240 characters with a visible "...". */
function summaryComment(text: string): string {
  const chars = Array.from(cleanComment(text));
  if (chars.length <= SUMMARY_MAX) return chars.join('');
  return chars.slice(0, SUMMARY_MAX - 3).join('').trimEnd() + '...';
}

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
  const t = defang(text.replace(LONE_SURROGATES, '\ufffd').replace(CONTROL_CHARS, ' ').replace(INVISIBLE_CHARS, ''));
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

type Shape = 'multi' | 'checklist' | 'single' | 'radio' | 'slider' | 'range' | 'date' | 'text';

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
      return { shape: 'date', known: true };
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
  if (o.floating) bits.push('floating');
  if (o.px) bits.push(`${o.px.w} x ${o.px.h} px`);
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
    return { options, selected: h.value === undefined ? -1 : options.indexOf(h.value), total: all.length };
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

/** The widget shape for a control, after any hint has been applied. */
function shapeOf(o: LayoutObject): Shape {
  return planParam(o)?.shape ?? controlOf(o).shape;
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
    const plan = planParam(o);
    if (o.kind === 'parameter' && activeHints !== null && activeHints.size > 0) {
      if (plan && (plan.list || plan.num)) out.push('Allowed values and the saved value come from the workbook.');
      else if (plan && plan.text !== undefined) out.push('The saved value comes from the workbook.');
      else out.push('Placeholder: the allowed values of this parameter are not known here.');
      if (plan?.bounds) out.push(plan.bounds);
      if (plan?.list && plan.list.total > MAX_OPTIONS) {
        out.push(`The workbook lists ${plan.list.total} allowed values; the first ${MAX_OPTIONS} are written here.`);
      }
    } else {
      out.push('Placeholder options and ranges: the real values come from the data.');
    }
    if (!controlOf(o).known) out.push('The file names no control type, so a single-select dropdown is used.');
  }
  if (o.kind === 'legend') {
    out.push('Most chart libraries draw the legend inside the chart, so this block can be deleted if yours does.');
  }
  if (o.kind === 'image') {
    out.push(`Image file: ${o.image ?? 'not named in the file'}.`);
    if (o.url) out.push(`Links to: ${o.url}.`);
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

/** Marker line then extra lines, each with the language's comment syntax. */
function commentLines(o: LayoutObject, wrap: (text: string) => string): string[] {
  const summary = hintOf(o)?.summary;
  const summaryLine = summary === undefined ? '' : summaryComment(summary);
  return [wrap(markerLine(o)), ...(summaryLine === '' ? [] : [wrap(summaryLine)]), ...extraNotes(o).map(wrap)];
}

function textOf(o: LayoutObject): string {
  return cutText(o.text ?? o.label, 500);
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
  const px = (v: number | null): string | null => (v == null ? null : `${v}px`);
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
    for (const [k, v] of bounds) if (v != null) s.push([k, `${v}px`]);
    // The grid rows need a height to share out; the reference size is the largest the file allows.
    if (c.height != null) s.push(['height', `${c.height}px`]);
  } else if (c.sizing === 'automatic') {
    s.push(['width', '100%'], ['height', '100vh']);
  } else {
    s.push(['width', '100%']);
    if (c.height != null) s.push(['height', `${c.height}px`]);
  }
  const fr = (tracks: LayoutGrid['cols']): string =>
    tracks.map((t) => `${t.px != null ? t.px : Math.round(t.share * 1000)}fr`).join(' ');
  s.push(['grid-template-columns', fr(grid.cols)], ['grid-template-rows', fr(grid.rows)]);
  return s;
}

const pct2 = (v: number): string => `${v.toFixed(2)}%`;

function floatStyle(o: LayoutObject): Style {
  return [
    ['position', 'absolute'],
    ['left', pct2(o.pct.x)],
    ['top', pct2(o.pct.y)],
    ['width', pct2(o.pct.w)],
    ['height', pct2(o.pct.h)],
  ];
}

interface PlacedObject {
  o: LayoutObject;
  /** Grid cell style for a tiled object, absolute box for a floating one. */
  style: Style;
}

interface Plan {
  grid: LayoutGrid;
  canvas: Style;
  placed: PlacedObject[];
  hidden: LayoutObject[];
  noSize: LayoutObject[];
  floatCount: number;
  notes: string[];
}

const isDrawn = (o: LayoutObject): boolean => !o.hidden && o.rect.w > 0 && o.rect.h > 0;

function splitHidden(variant: LayoutVariant): { hidden: LayoutObject[]; noSize: LayoutObject[] } {
  return {
    hidden: variant.objects.filter((o) => o.hidden),
    noSize: variant.objects.filter((o) => !o.hidden && !isDrawn(o)),
  };
}

function planGrid(variant: LayoutVariant): Plan {
  const grid = buildGrid(variant);
  const backdrops = new Set(findBackdrops(variant));
  const cell = new Map(grid.placements.map((p) => [p.slot, p]));
  const { hidden, noSize } = splitHidden(variant);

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
        ],
      });
    } else {
      if (o.floating) floatCount++;
      all.push({ o, style: floatStyle(o) });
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
  return { grid, canvas: canvasStyle(variant.canvas, grid), placed, hidden, noSize, floatCount, notes };
}

// ── Shared pieces ────────────────────────────────────────────────────────────

const ind = (lines: string[], n: number): string[] => lines.map((l) => (l === '' ? l : ' '.repeat(n) + l));

function headerLines(name: string): string[] {
  // The dashboard name comes after the first two lines so a Python file's first lines never hold workbook text.
  return [
    'Starter skeleton for a Tableau dashboard, generated by tableau-lineage.com.',
    'Keep the slot ids: each one is the id or key of an element below, and a checker looks for it.',
    'Delete each marker line (the comment that starts with TODO(tableau-lineage and a slot id) once that object is built.',
    `Dashboard: ${safeComment(name)}`,
  ];
}

const HIDDEN_LABEL = 'Hidden in the saved file: collapsed or switched off by a show/hide control.';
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
  'from databricks import sql',
  'from databricks.sdk.core import Config',
  '',
  'cfg = Config()  # reads the app\'s own credentials from the environment',
  '# cfg.host is a URL ("https://..."). The SQL connector wants the host name alone.',
  'SERVER_HOSTNAME = (cfg.host or "").removeprefix("https://").removeprefix("http://").rstrip("/")',
  '',
  '',
  'def run_query(query: str):',
  '    # http_path: shown on the SQL warehouse\'s "Connection details" tab.',
  '    with sql.connect(',
  '        server_hostname=SERVER_HOSTNAME,',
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
      code: [framework, 'plotly', 'pandas', 'databricks-sql-connector', 'databricks-sdk'].join('\n') + '\n',
    },
  ];
}

// ── Python values ────────────────────────────────────────────────────────────

const pyStyle = (s: Style): string =>
  '{' + s.map(([k, v]) => `${pyString(camel(k))}: ${typeof v === 'number' ? String(v) : pyString(v)}`).join(', ') + '}';

const pyComment = (text: string): string => '# ' + text;

// ── Streamlit ────────────────────────────────────────────────────────────────

const pyList = (items: string[]): string => '[' + items.map(pyString).join(', ') + ']';

function stControl(o: LayoutObject, key: string): string {
  const label = pyString(o.label);
  const plan = planParam(o);
  const list = plan?.list;
  const num = plan?.num;
  const options = list ? pyList(list.options) : '[]';
  const index = list ? `, index=${Math.max(list.selected, 0)}` : '';
  switch (shapeOf(o)) {
    case 'multi':
    case 'checklist': {
      const dflt = list && list.selected >= 0 ? `, default=${pyList([list.options[list.selected]])}` : '';
      return `st.multiselect(${label}, options=${options}${dflt}, key=${key})`;
    }
    case 'radio':
      return `st.radio(${label}, options=${options}${index}, key=${key})`;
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
    case 'text':
      return plan?.text !== undefined
        ? `st.text_input(${label}, value=${pyString(plan.text)}, key=${key})`
        : `st.text_input(${label}, key=${key})`;
    default:
      return `st.selectbox(${label}, options=${options}${index}, key=${key})`;
  }
}

function stElement(o: LayoutObject, placed: Set<string>): string[] {
  placed.add(o.slot);
  const key = quoted(o.slot);
  const comments = commentLines(o, pyComment);
  const withContainer = (body: string[], height?: number | null): string[] => [
    `with st.container(key=${key}${height != null ? `, height=${height}` : ''}):`,
    ...ind([...comments, ...body], 4),
  ];
  switch (o.kind) {
    case 'sheet':
      return withContainer(['st.empty()'], o.px ? o.px.h : null);
    case 'filter':
    case 'parameter':
      return [...comments, stControl(o, key)];
    case 'title':
    case 'text':
      return withContainer([`st.markdown(${pyString(textOf(o))})`]);
    case 'button':
      return [...comments, `st.button(${pyString(o.label)}, key=${key})`];
    case 'blank':
      return [...comments, `st.container(key=${key})`];
    default:
      return withContainer(['st.empty()']);
  }
}

interface StContext {
  bySlot: Map<string, LayoutObject>;
  placed: Set<string>;
  width: number | null;
  height: number | null;
}

function stNode(node: FlowNode, path: number[], ctx: StContext): string[] {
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
          const px = ctx.height == null ? null : Math.round((child.rect.h * ctx.height) / U);
          if (px != null && px >= 12) lines.push(`# Gap of ${px} px between objects, kept as a spacer.`, `st.container(height=${px})`);
          return;
        }
        lines.push(...stNode(child, [...path, i], ctx));
      });
      return lines;
    }
    default: {
      const name = 'cols_' + (path.length > 0 ? path.join('_') : 'root');
      const widths = node.children.map((c) =>
        Math.max(1, ctx.width != null ? Math.round((c.rect.w * ctx.width) / U) : Math.round(c.share * 1000)),
      );
      const lines = [`${name} = st.columns([${widths.join(', ')}])`];
      node.children.forEach((child, i) => {
        const body = child.type === 'gap' ? ['st.empty()'] : stNode(child, [...path, i], ctx);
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
  const { hidden, noSize } = splitHidden(variant);
  const ctx: StContext = { bySlot, placed: new Set(), width: variant.canvas.width, height: variant.canvas.height };

  const out: string[] = [...headerLines(name).map(pyComment), ''];
  if (databricks) out.push('import os');
  out.push('import streamlit as st');
  if (databricks) out.push('', ...DATABRICKS_HELPER, '', '');
  else out.push('');
  out.push(`st.set_page_config(page_title=${pyString(name)}, layout="wide")`, '');

  const main = stNode(flow.root, [], ctx);
  out.push('# Main layout, top to bottom.', ...(main.length > 0 ? main : ['# This dashboard has no visible objects in the main layout.']), '');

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
      out.push(
        pyComment(
          safeComment(
            `${safeSlot(o.slot)} floats ${where}, at left ${pct2(o.pct.x)}, top ${pct2(o.pct.y)}, width ${pct2(o.pct.w)}, height ${pct2(o.pct.h)} of the canvas.`,
          ),
        ),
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
  if (hidden.length > 0) expander(HIDDEN_LABEL, 'Hidden by default', hidden);
  if (noSize.length > 0) expander(NO_SIZE_LABEL, 'No size in the file', noSize);

  // Safety net: a visible object the flow somehow left out is still listed, so nothing goes missing.
  const missed = variant.objects.filter((o) => isDrawn(o) && !ctx.placed.has(o.slot));
  if (missed.length > 0) {
    out.push('# Not placed by the layout: these objects did not fit the rows and columns above.');
    for (const o of missed) out.push(...stElement(o, ctx.placed));
    out.push('');
  }

  const notes = [...flow.notes];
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

function dashControl(o: LayoutObject, slot: string): string[] {
  const input = quoted(slot, '-input');
  const label = `html.Label(${pyString(o.label)}, htmlFor=${input}),`;
  const plan = planParam(o);
  const list = plan?.list;
  const num = plan?.num;
  const options = list ? pyList(list.options) : '[]';
  const picked = list && list.selected >= 0 ? list.options[list.selected] : null;
  const step = num?.step ? `, step=${num.step}` : '';
  switch (shapeOf(o)) {
    case 'multi':
      return [label, `dcc.Dropdown(id=${input}, options=${options}${picked !== null ? `, value=${pyList([picked])}` : ''}, multi=True),`];
    case 'checklist':
      return [label, `dcc.Checklist(id=${input}, options=${options}${picked !== null ? `, value=${pyList([picked])}` : ''}),`];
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
      return [label, `${o.kind === 'filter' ? 'dcc.DatePickerRange' : 'dcc.DatePickerSingle'}(id=${input}),`];
    case 'text':
      return [label, `dcc.Input(id=${input}, type="text"${plan?.text !== undefined ? `, value=${pyString(plan.text)}` : ''}),`];
    default:
      return [label, `dcc.Dropdown(id=${input}, options=${options}${picked !== null ? `, value=${pyString(picked)}` : ''}),`];
  }
}

function dashElement(o: LayoutObject, style: Style | null): string[] {
  const id = quoted(o.slot);
  const styleArg = style ? `, style=${pyStyle(style)}` : '';
  const comments = commentLines(o, pyComment);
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
  const out: string[] = [...headerLines(name).map(pyComment), '', 'import os', '', 'from dash import Dash, dcc, html'];
  if (databricks) out.push(...DATABRICKS_HELPER, '', '');
  else out.push('', '');
  out.push('app = Dash(__name__)', '', 'app.layout = html.Div(', '    id="tl-canvas",', `    style=${pyStyle(plan.canvas)},`, '    children=[');

  const kids: string[] = [];
  for (const p of plan.placed) kids.push(...dashElement(p.o, p.style));
  const extraSection = (label: string, id: string, objects: LayoutObject[]): void => {
    if (objects.length === 0) return;
    kids.push(pyComment(label), `html.Div(id=${quoted(id)}, style={"display": "none"}, children=[`);
    const inner: string[] = [];
    for (const o of objects) inner.push(...dashElement(o, null));
    kids.push(...ind(inner, 4), ']),');
  };
  extraSection(HIDDEN_LABEL, 'tl-hidden', plan.hidden);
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
  const plan = planParam(o);
  const list = plan?.list;
  const num = plan?.num;
  const select = (extra: string): string[] =>
    list
      ? [
          `<select id=${input}${extra}>`,
          ...list.options.map(
            (v, i) => `  <option value="${htmlEscape(v)}"${i === list.selected ? ' selected' : ''}>${htmlEscape(v)}</option>`,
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
                `  <label><input type="radio" name=${input} value="${htmlEscape(v)}"${i === list.selected ? ' checked' : ''}> ${htmlEscape(v)}</label>`,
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
      const lo = num ? `min="${num.min}" max="${num.max}" value="${num.min}"${step}` : 'min="0" max="100"';
      const hi = num ? `min="${num.min}" max="${num.max}" value="${num.max}"${step}` : 'min="0" max="100"';
      return [
        `<label for=${quoted(slot, '-input-min')}>${htmlEscape(o.label)}</label>`,
        `<input id=${quoted(slot, '-input-min')} type="range" ${lo}>`,
        `<input id=${quoted(slot, '-input-max')} type="range" ${hi}>`,
      ];
    }
    case 'date':
      return [label, `<input id=${input} type="date">`];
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
  const comments = commentLines(o, htmlComment);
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
  for (const p of plan.placed) body.push(...htmlElement(p.o, p.style, p.style[0][0] !== 'position'));
  const extraSection = (label: string, id: string, objects: LayoutObject[]): void => {
    if (objects.length === 0) return;
    body.push(htmlComment(label), `<div id=${quoted(id)} style="display: none">`);
    const inner: string[] = [];
    for (const o of objects) inner.push(...htmlElement(o, null, false));
    body.push(...ind(inner, 2), '</div>');
  };
  extraSection(HIDDEN_LABEL, 'tl-hidden', plan.hidden);
  extraSection(NO_SIZE_LABEL, 'tl-no-size', plan.noSize);

  const out = [
    '<!DOCTYPE html>',
    '<!--',
    ...headerLines(name).map((l) => '  ' + l),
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
  const plan = planParam(o);
  const list = plan?.list;
  const num = plan?.num;
  const picked = list && list.selected >= 0 ? list.options[list.selected] : null;
  const select = (multiple: boolean): string[] => {
    if (!list) return [`<select id=${input}${multiple ? ' multiple' : ''} />`];
    const dflt = picked === null ? '' : multiple ? ` defaultValue={[${jsString(picked)}]}` : ` defaultValue={${jsString(picked)}}`;
    return [
      `<select id=${input}${multiple ? ' multiple' : ''}${dflt}>`,
      ...list.options.map((v) => `  <option value={${jsString(v)}}>{${jsString(v)}}</option>`),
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
                `  <label><input type="radio" name=${input} value={${jsString(v)}}${i === list.selected ? ' defaultChecked' : ''} /> {${jsString(v)}}</label>`,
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
      const lo = num ? `min={${num.min}} max={${num.max}} defaultValue={${num.min}}${step}` : 'min={0} max={100}';
      const hi = num ? `min={${num.min}} max={${num.max}} defaultValue={${num.max}}${step}` : 'min={0} max={100}';
      return [
        `<label htmlFor=${quoted(slot, '-input-min')}>{${jsString(o.label)}}</label>`,
        `<input id=${quoted(slot, '-input-min')} type="range" ${lo} />`,
        `<input id=${quoted(slot, '-input-max')} type="range" ${hi} />`,
      ];
    }
    case 'date':
      return [label, `<input id=${input} type="date" />`];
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
  const comments = commentLines(o, jsxComment);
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
  for (const p of plan.placed) body.push(...reactElement(p.o, p.style));
  const extraSection = (label: string, id: string, objects: LayoutObject[]): void => {
    if (objects.length === 0) return;
    body.push(jsxComment(label), `<div id=${quoted(id)} style={{ display: "none" }}>`);
    const inner: string[] = [];
    for (const o of objects) inner.push(...reactElement(o, null));
    body.push(...ind(inner, 2), '</div>');
  };
  extraSection(HIDDEN_LABEL, 'tl-hidden', plan.hidden);
  extraSection(NO_SIZE_LABEL, 'tl-no-size', plan.noSize);

  const out = [
    ...headerLines(name).map(jsComment),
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
  opts?: { platform?: BriefPlatform; hints?: ReadonlyMap<string, SlotHint> },
): SkeletonResult {
  const platform: BriefPlatform = opts?.platform ?? 'none';
  activeHints = opts?.hints ?? null;
  try {
    switch (framework) {
      case 'streamlit':
        return renderStreamlit(dashboardName, variant, platform);
      case 'dash':
        return renderDash(dashboardName, variant, platform);
      case 'react':
        return renderReact(dashboardName, variant, platform);
      default:
        return renderHtml(dashboardName, variant);
    }
  } finally {
    activeHints = null;
  }
}
