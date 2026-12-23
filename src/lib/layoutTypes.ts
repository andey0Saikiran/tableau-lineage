// Shared types for dashboard layout, worksheet chart specs, interactions and the
// migration brief. Types and plain constants only, so this file is safe to import
// from the browser bundle, the prerender script and the MCP server alike.
//
// Coordinates. Tableau stores every dashboard zone as x, y, w, h in units of
// 1/100000 of the dashboard's width (x, w) or height (y, h). The values are
// absolute on the dashboard however deeply the zone is nested: a zone with
// w=17131 on a 1255px-wide dashboard is 215px wide. Geometry in this codebase
// is done on those integer units; pixel boxes are derived from them and rounded.

export const LAYOUT_UNITS = 100000;

/** A box in layout units (see the note at the top of this file). */
export interface UnitRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A box in whole pixels on the reference canvas. */
export interface PxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

// ── Canvas ───────────────────────────────────────────────────────────────────

/**
 * fixed: one exact pixel size. range: flexes between a minimum and a maximum.
 * automatic: fills the window, so the file holds proportions and no pixel size.
 * vscroll: fits the device width and scrolls vertically (phone layouts).
 */
export type SizingMode = 'fixed' | 'range' | 'automatic' | 'vscroll';

export interface CanvasSize {
  /** Normalised sizing behaviour. */
  sizing: SizingMode;
  /** The sizing-mode attribute exactly as written, or null when the file omits it. */
  declaredSizing: string | null;
  minWidth: number | null;
  minHeight: number | null;
  maxWidth: number | null;
  maxHeight: number | null;
  /**
   * Reference canvas in pixels, used for every px box. Fixed: the real size.
   * Range or vscroll: the largest declared size, falling back to the smallest.
   * Null on an axis the file gives no number for (automatic sizing has neither).
   */
  width: number | null;
  height: number | null;
}

// ── Zones ────────────────────────────────────────────────────────────────────

export type ZoneKind =
  | 'container'
  | 'sheet'
  | 'filter'
  | 'parameter'
  | 'legend'
  | 'highlighter'
  | 'pages'
  | 'title'
  | 'text'
  | 'image'
  | 'web'
  | 'blank'
  | 'button'
  | 'extension'
  | 'story'
  | 'story-nav'
  | 'unknown';

/**
 * tiled: children sit at arbitrary boxes inside the container (layout-basic).
 * horizontal / vertical: children flow left to right / top to bottom (layout-flow).
 */
export type ContainerFlow = 'tiled' | 'horizontal' | 'vertical';

export type LegendType = 'color' | 'size' | 'shape' | 'map';

/** The zone tree, ids only. Look details up in `objects` and `containers` by id. */
export interface ZoneNode {
  id: string;
  kind: ZoneKind;
  children: ZoneNode[];
}

export interface LayoutContainer {
  /** Zone id from the file, unique within one layout. */
  id: string;
  flow: ContainerFlow;
  /** type-v2 or type attribute exactly as written. */
  rawType: string | null;
  rect: UnitRect;
  px: PxRect | null;
  floating: boolean;
  hidden: boolean;
  /** Children are spaced evenly (layout-strategy-id="distribute-evenly"). */
  distributeEvenly: boolean;
  /** Pixel size locked by the author along the parent's flow; null when it flexes. */
  fixedSize: number | null;
  parentId: string | null;
  childIds: string[];
  /** 0 for a top-level zone. */
  depth: number;
  /** Field (a true/false calculation or parameter) that shows and hides this zone, when dynamic zone visibility is set on the zone itself. */
  visibleWhen: string | null;
  /**
   * The show and hide rule that applies to this zone: its own, or the one of the nearest enclosing container
   * that has one. Absent when no rule applies. A zone with a rule is stored as `hidden` when the field was
   * false at the time the file was saved, so `hidden` together with this is a state, not a removal.
   */
  shownWhile?: ShownWhile;
  /** The name the author gave this container in Tableau's item hierarchy (`friendly-name`). Absent when none. */
  name?: string;
  /** zone-style format pairs as written (margin, padding, border-*, background-color). */
  style: Record<string, string>;
}

export interface ButtonInfo {
  /** What the button does, as far as the file says. Null when the file does not make it clear. */
  action: 'navigate' | 'export' | 'toggle' | null;
  /** navigate: the sheet or dashboard it opens. export: pdf, image or powerpoint. toggle: null (see `toggles`). */
  target: string | null;
  caption: string | null;
  tooltip: string | null;
  /** Image path of an image button. */
  image: string | null;
  /** Zone ids a show/hide button shows and hides. */
  toggles: string[];
  /** What each id in `toggles` points at in this layout. Same order as `toggles`. */
  toggleTargets?: ToggleTarget[];
}

/** A zone a show/hide button names, looked up in the layout that holds the button. */
export interface ToggleTarget {
  /** Zone id as the button stores it. */
  zoneId: string;
  /** False when the file has no zone with this id (the zone was deleted after the button was made). */
  found: boolean;
  /** Slots of the objects inside that zone (the zone itself when it is one object), capped. */
  slots: string[];
  /** True when the zone holds more objects than `slots` lists. */
  slotsCut?: boolean;
}

/**
 * True when something the file holds can show this object: a show and hide rule (`shownWhile`) or a show/hide
 * button (`toggledBy`). For an object stored as `hidden` this is the difference between a state the file was
 * saved in and an object nothing brings back. 102 of 3,142 objects in the test workbooks are stored hidden:
 * 86 sit behind a button, 7 behind a rule, and 9 have nothing that shows them.
 */
export function canBeShown(o: { shownWhile?: ShownWhile; toggledBy?: string[] }): boolean {
  return o.shownWhile != null || (o.toggledBy != null && o.toggledBy.length > 0);
}

/** Dynamic zone visibility: Tableau shows the zone while the field is true and hides it otherwise. */
/**
 * False only for an object whose saved state gives no reason to rebuild it: one that is hidden with nothing in the
 * file that shows it, or one stored without a size that is not a collapsed worksheet. Everything else is part of the
 * dashboard, also when it is stored as hidden or with no size. Use this one test; do not write a second.
 */
export function isPartOfDashboard(o: {
  hidden: boolean;
  rect: { w: number; h: number };
  shownWhile?: ShownWhile;
  toggledBy?: string[];
  collapsed?: CollapsedSheet;
}): boolean {
  if (o.hidden) return canBeShown(o);
  return (o.rect.w > 0 && o.rect.h > 0) || o.collapsed != null;
}

/**
 * A worksheet that is shown but stored with no height or no width. Tableau gives a worksheet in a layout container
 * no space while its filters leave it nothing to show, which is how one sheet is swapped for another; the file then
 * stores the size as zero. Two copies of one real workbook, saved in the two states, store the two sheets the other
 * way round. The sheet is part of the dashboard.
 */
export interface CollapsedSheet {
  /** Which size is zero in the file. */
  side: 'height' | 'width' | 'both';
  /** The container the sheet sits in. A worksheet with no size outside a container is not marked. */
  containerId: string;
  /** Slots of the other objects in that container, in reading order. The sheet it is swapped with is among them. */
  with: string[];
  /** True when `with` was cut. */
  withCut?: boolean;
}

export interface ShownWhile {
  /** Caption of the field or parameter. */
  field: string;
  kind: 'parameter' | 'calculation' | 'field';
  /** Caption of the data source the field belongs to, when the file names one that exists. */
  datasource: string | null;
  /** True when the rule is set on this zone, false when it comes from an enclosing container. */
  own: boolean;
  /** Id of the zone that carries the rule. */
  zoneId: string;
}

export interface LayoutObject {
  /** Zone id from the file, unique within one layout. */
  id: string;
  /**
   * Stable, readable id for this object, e.g. "sheet-total-patients",
   * "filter-region", "param-top-n". Derived only from kind and label, so the
   * same object gets the same slot in every device layout. This is the id an
   * element in the rebuilt app should carry, and what the migration check
   * looks for.
   */
  slot: string;
  kind: Exclude<ZoneKind, 'container'>;
  /** type-v2 or type attribute as written. A worksheet zone has none in most files, "worksheet" or "NONE" in some. */
  rawType: string | null;
  /** Human label: sheet name, field caption, text content, image file name. */
  label: string;
  rect: UnitRect;
  px: PxRect | null;
  /** The box as percentages of the canvas, two decimals. */
  pct: { x: number; y: number; w: number; h: number };
  /** Columns covered on a 12-column grid, 1-based and inclusive. */
  col12: { start: number; end: number };
  /** True when the object floats above the tiled layout. */
  floating: boolean;
  /**
   * Stored as hidden (hidden-by-user) on the zone or a container around it. This is the state the file was
   * saved in: see `shownWhile` and `toggledBy` for what shows the object again, and `canBeShown`.
   */
  hidden: boolean;
  /** Position in reading order (top to bottom, then left to right), 1-based. */
  order: number;
  parentId: string | null;
  /** Flow of each enclosing container, outside in, e.g. ["tiled","horizontal","vertical"]. */
  path: ContainerFlow[];
  /** Pixel size locked by the author along the parent's flow; null when it flexes. */
  fixedSize: number | null;

  // Kind-specific. Null when it does not apply.
  /** Worksheet shown (sheet) or owned by (legend, filter, highlighter, pages). */
  sheet: string | null;
  /** Caption-resolved field for a filter, parameter or highlighter. */
  field: string | null;
  /** The param attribute exactly as written. */
  fieldRef: string | null;
  /** Control type exactly as written in the mode attribute. */
  control: string | null;
  /** The control type in plain words, e.g. "multi-select dropdown". */
  controlLabel: string | null;
  legend: LegendType | null;
  /**
   * Text of a text or title zone. Inserts such as a field or parameter are
   * written as <Caption>. Capped at 5000 characters; see `textCutAt`.
   */
  text: string | null;
  /** Set only when `text` was cut: the number of characters kept. */
  textCutAt?: number;
  /** Set only when `text` was cut: the length of the text in the file (after insert captions were resolved). */
  textLength?: number;
  /** Captions of the fields and parameters written into the text as inserts, in order of first use. */
  textInserts?: string[];
  /** Image path or file name of an image zone. */
  image: string | null;
  /** Address of a web page zone, or the link target of an image. */
  url: string | null;
  /** Web page zone or image link: captions of the fields and parameters written into the address as inserts, in order of first use. Absent when none. */
  urlInserts?: string[];
  button: ButtonInfo | null;
  /** show-title / show-caption on a sheet zone; null when the file does not say. */
  showTitle: boolean | null;
  showCaption: boolean | null;
  /** How a sheet fits its box on this dashboard: entire-view, fit-width, fit-height, or null for standard. */
  fit: string | null;
  /** Field (a true/false calculation or parameter) that shows and hides this zone, when dynamic zone visibility is set on the zone itself. */
  visibleWhen: string | null;
  /**
   * The show and hide rule that applies to this zone: its own, or the one of the nearest enclosing container
   * that has one. Absent when no rule applies. A zone with a rule is stored as `hidden` when the field was
   * false at the time the file was saved, so `hidden` together with this is a state, not a removal.
   */
  shownWhile?: ShownWhile;
  /**
   * Slots of the show/hide buttons that show and hide this object, directly or through a container around it.
   * Absent when none. An object stored as `hidden` that a button toggles was collapsed when the file was saved;
   * it is still part of the dashboard.
   */
  toggledBy?: string[];
  /**
   * Set on a worksheet that is shown but stored with no height or no width: the closed side of a sheet swap
   * (see `CollapsedSheet`). It is part of the dashboard and is not left out.
   */
  collapsed?: CollapsedSheet;
  /** The name the author gave this object in Tableau's item hierarchy (`friendly-name`). Absent when none. */
  itemName?: string;
  /**
   * Other control settings exactly as written on the zone: values (database,
   * relevant, cascading, all), show-apply, show-all, custom-title, show-domain,
   * show-null-ctrls.
   */
  options: Record<string, string>;
  /** zone-style format pairs as written (margin, padding, border-*, background-color). */
  style: Record<string, string>;
}

export interface LayoutDiagnostics {
  /** Share of the canvas covered by tiled, visible leaf zones, 0 to 100. Under 100 means margins or gaps. */
  tiledCoveragePct: number;
  /** Share of the canvas where two tiled leaf zones overlap, 0 to 100. Normally 0. */
  tiledOverlapPct: number;
  /** How many objects of each kind. */
  counts: Partial<Record<ZoneKind, number>>;
  /** Plain-language notes about anything unusual in this layout. */
  warnings: string[];
}

/** One arrangement of a dashboard: the default one, or a phone / tablet variant. */
export interface LayoutVariant {
  canvas: CanvasSize;
  /** Top-level zones in document order: the tiled root first when there is one, then floating zones. */
  tree: ZoneNode[];
  /** Every non-container zone in document order. */
  objects: LayoutObject[];
  /** Every container in document order. */
  containers: LayoutContainer[];
  diagnostics: LayoutDiagnostics;
}

export interface DeviceStackItem {
  /** Slot of the object within this device layout. */
  slot: string;
  /** Fixed height in pixels when the file gives one; null when the object sizes itself. */
  heightPx: number | null;
}

export interface DeviceLayout extends LayoutVariant {
  /** Phone, Tablet or Desktop, as written. */
  name: string;
  /** True when Tableau generated it and the author never arranged it by hand. */
  autoGenerated: boolean;
  /**
   * stack: the objects sit one under another, in the order of `stack`. Tableau
   * writes its automatic phone layouts this way and leaves the desktop boxes in
   * the file, so the `rect`, `px` and `pct` of the objects are NOT positions on
   * the device and must not be shown as such.
   * boxes: the author arranged this layout and the stored boxes are real.
   */
  arrangement: 'stack' | 'boxes';
  /** Visible objects top to bottom for a stack arrangement; empty for boxes. */
  stack: DeviceStackItem[];
}

export interface StoryPoint {
  caption: string;
  /** Sheet or dashboard the story point shows, when the file names it. */
  sheet: string | null;
  /**
   * Fields for which the story point stores a filter selection of its own, for the sheet it shows (at
   * most 50). Only the fields are read, not the selection: the filter tools list the filters of a
   * sheet as the sheet stores them. Absent when the story point stores none.
   */
  capturedFilters?: string[];
}

export interface DashboardLayout extends LayoutVariant {
  name: string;
  /** True for a Tableau story (dashboard type="storyboard"). */
  isStory: boolean;
  storyPoints: StoryPoint[];
  /** Worksheets placed on this dashboard, in reading order, each once. */
  worksheets: string[];
  devices: DeviceLayout[];
  /**
   * The background color that the dashboard's own style rules store, as written (#rrggbb, or #rrggbbaa with
   * transparency), and the name of the rule that holds it: "table" in most files, "dashboard" in some.
   * Absent when the file stores none.
   */
  background?: { color: string; rule: string };
}

export interface WorkbookLayout {
  fileLabel: string;
  dashboards: DashboardLayout[];
  /** Every worksheet in the workbook. */
  worksheetNames: string[];
  /** Worksheets that sit on no dashboard. */
  orphanWorksheets: string[];
}

/** Preview image Tableau Desktop saves into the file for a sheet or dashboard. */
export interface WorkbookThumbnail {
  name: string;
  width: number | null;
  height: number | null;
  mimeType: 'image/png';
  base64: string;
}

// ── Derived geometry ─────────────────────────────────────────────────────────

export interface GridTrack {
  /** Bounds along the axis, in layout units. */
  start: number;
  end: number;
  /** Share of the canvas along the axis, 0 to 1. */
  share: number;
  /** Pixels on the reference canvas; null when the canvas has no size on this axis. */
  px: number | null;
  /** True when no tiled object covers any part of this track: a gap or margin. */
  empty: boolean;
}

/** CSS grid lines, 1-based; `end` is the line after the last track covered. */
export interface GridPlacement {
  slot: string;
  id: string;
  colStart: number;
  colEnd: number;
  rowStart: number;
  rowEnd: number;
}

/**
 * The tiled objects as one flat grid: every distinct object edge becomes a grid
 * line, so any tiling is reproduced exactly, including ones no row/column
 * nesting can express. Floating objects are not in the grid.
 */
export interface LayoutGrid {
  cols: GridTrack[];
  rows: GridTrack[];
  placements: GridPlacement[];
  /** Largest move, in layout units, applied to a real edge to snap it onto a shared line. */
  maxSnap: number;
  /** Slots whose boxes overlap another tiled box in the file itself. */
  overlapping: string[];
}

/**
 * The tiled objects as nested rows and columns, for targets with no grid
 * (Streamlit, flexbox). `share` is the fraction of the parent taken along the
 * parent's split axis: height for a child of 'rows', width for a child of
 * 'columns'. The root has share 1.
 */
export type FlowNode = FlowSplit | FlowSlot | FlowGap | FlowUnsplittable;

export interface FlowSplit {
  /** rows: children are stacked top to bottom. columns: children sit left to right. */
  type: 'rows' | 'columns';
  rect: UnitRect;
  share: number;
  children: FlowNode[];
}

export interface FlowSlot {
  type: 'slot';
  rect: UnitRect;
  share: number;
  slot: string;
  id: string;
}

/** Empty space between or around objects. */
export interface FlowGap {
  type: 'gap';
  rect: UnitRect;
  share: number;
}

/** Objects no straight cut can separate (a pinwheel, or boxes that overlap in the file). */
export interface FlowUnsplittable {
  type: 'unsplittable';
  rect: UnitRect;
  share: number;
  slots: string[];
}

/** Where a floating object sits relative to the objects in the flow. */
export interface FloatAnchor {
  slot: string;
  id: string;
  /** Slot of the flow object whose box contains this object's centre; null when it sits over a gap. */
  over: string | null;
}

export interface LayoutFlow {
  root: FlowNode;
  /**
   * tiled: built from the tiled objects, the normal case. all: the dashboard is
   * laid out mostly with floating objects, so the flow was built from every
   * visible object by position.
   */
  source: 'tiled' | 'all';
  /** Floating objects that are not part of the flow, with what they sit over. */
  floating: FloatAnchor[];
  /** Slots of background objects (an image or blank panel behind other objects) left out of the flow. */
  backdrops: string[];
  /** Deepest nesting of 'columns' inside 'columns' (0 = no columns, 1 = columns never nested). */
  columnDepth: number;
  /** True when boxes that overlap in the file were split at the middle of their overlap. */
  approximate: boolean;
  notes: string[];
}

export type SkeletonFramework = 'html' | 'react' | 'dash' | 'streamlit';

/**
 * What the workbook knows about one slot, for the starter code to carry so the
 * person or model filling it in does not have to look it up. Every field is
 * optional and every string is untrusted workbook text.
 */
export interface SlotHint {
  /** One line on what to build here, e.g. "bar chart: rows AVG(Sales); columns Region; color Segment". */
  summary?: string;
  /** Allowed values of a list parameter, in the workbook's order, without the quotes Tableau stores around strings. */
  options?: string[];
  /** The value the workbook was saved with, without surrounding quotes. */
  value?: string;
  /** Bounds and step of a range parameter, as written in the file. */
  min?: string;
  max?: string;
  step?: string;
  /** Tableau data type: string, integer, real, date, datetime or boolean. */
  datatype?: string;
  /** For a filter control: the kind the file stores (categorical, quantitative, relative-date). */
  filterKind?: string;
  /** For a quantitative filter: the saved ends of the range. Either may be missing. */
  rangeLow?: string;
  rangeHigh?: string;
  /** Visible text for each entry of options (the workbook's aliases), in the same order. Used when it differs from the value. */
  optionLabels?: string[];
  /** For a categorical filter: the saved members (capped by the caller). */
  members?: string[];
  /** How many members the workbook stores, set only when `members` holds fewer than that. */
  membersTotal?: number;
  /** True when the saved members are the ones left out. */
  excludeMembers?: boolean;
  /**
   * For a categorical filter without a member list: what the workbook stores as the saved selection.
   * `all` is every member, `empty` is no member, `mixed` is different selections on different sheets.
   */
  selection?: 'all' | 'empty' | 'listed' | 'mixed';
}

export interface SkeletonFile {
  /** Suggested file name, e.g. "app.py" or "Dashboard.jsx". */
  path: string;
  /** Language tag for a fenced code block: python, jsx, html. */
  language: string;
  code: string;
}

export interface SkeletonResult {
  framework: SkeletonFramework;
  files: SkeletonFile[];
  /** Things the framework cannot reproduce, or choices made, in plain words. */
  notes: string[];
}

// ── Worksheet chart spec ─────────────────────────────────────────────────────

export interface FieldRef {
  /** The reference exactly as written, e.g. "[federated.0abc].[sum:Sales:qk]". */
  raw: string;
  /** Caption-resolved field name, e.g. "Sales". */
  field: string;
  /** Caption of the data source the reference names, when it names one. */
  datasource: string | null;
  /**
   * Aggregation or date part applied on the shelf, exactly as the file's
   * `derivation` says: Sum, Avg, CountD, Year, Month-Trunc, User (aggregation
   * lives inside the calculation), None (a plain dimension). Null when unknown.
   */
  derivation: string | null;
  /** Discrete (blue pill) or continuous (green pill). */
  pill: 'discrete' | 'continuous' | null;
  role: 'dimension' | 'measure' | null;
  dataType: string | null;
  /**
   * Where the field comes from. generated covers Tableau's own fields:
   * Latitude and Longitude (generated), Number of Records, and the row count of
   * a table (TableName(Count) in Tableau's help, shown here as COUNT of the table's name).
   */
  source:
    | 'field'
    | 'calculation'
    | 'parameter'
    | 'set-or-group'
    | 'measure-names'
    | 'measure-values'
    | 'generated'
    | 'unknown';
  /** True when the shelf instance carries a table calculation. */
  tableCalc: boolean;
}

export interface ShelfSpec {
  /** The shelf expression exactly as written. Empty string for an empty shelf. */
  expression: string;
  /** Fields on the shelf, left to right. */
  fields: FieldRef[];
}

export interface EncodingSpec {
  /**
   * Marks-card channel as written in the file: color, size, text (label), lod
   * (detail), tooltip, shape, path, wedge-size (angle), and so on.
   */
  channel: string;
  field: FieldRef | null;
  /** For a viz-extension encoding: the role the extension gave it (for example "level" or "edge"), as stored. */
  customType?: string | null;
}

/** The viz extension a sheet draws with, as the worksheet stores it. */
export interface VizExtensionSpec {
  /** The extension's id as stored, for example "com.example.extension.name"; null when the file has none. */
  id: string | null;
  /** Where the extension is loaded from, as stored. */
  url: string | null;
  version: string | null;
}

export interface ReferenceLineSpec {
  /** line, band, distribution or boxplot, as far as the file says. */
  kind: string | null;
  /** Axis or field it is drawn against. */
  axisField: string | null;
  /** constant, average, median, parameter name, and so on. */
  value: string | null;
  label: string | null;
  /** How far the line is computed, as stored: per-pane, per-table or per-cell. Null when the file does not say. */
  scope: string | null;
  /** The field the line is computed from (its value column), for example "AVG(Sales)". Null for a constant line. */
  computedFrom?: string | null;
}

export interface PaneSpec {
  id: string | null;
  /** Mark type as written in <mark class>: Automatic, Bar, Line, Area, Circle, Square, Shape, Text, Pie, GanttBar, Polygon, Multipolygon, Heatmap. */
  mark: string;
  encodings: EncodingSpec[];
  /** Axis this pane draws on, when the file names one (multi-measure and dual-axis views). */
  xAxisName: string | null;
  yAxisName: string | null;
  referenceLines: ReferenceLineSpec[];
}

export interface SortSpec {
  /** Field being sorted. */
  field: string;
  /** computed (by another field), manual (a fixed order), alphabetic, or as written. */
  kind: string;
  direction: 'ASC' | 'DESC' | null;
  /** Field the order is computed from, for a computed sort. */
  by: string | null;
  /** The fixed order, for a manual sort (capped at 500 members; see manualOrderCount). */
  manualOrder: string[];
  /** How many members the file stores in the fixed order. Greater than manualOrder.length when the list was cut. */
  manualOrderCount?: number;
  /**
   * For a manual sort on Measure Names: the fields its members name, as stored. The order is only a
   * stored list; a member that is not on the sheet's Measure Names filter is not shown by the sheet.
   */
  usesFields?: FieldRef[];
}

/** Top N or Bottom N: a <groupfilter function="end"> with its ordering. Words are as stored. */
export interface FilterTopN {
  /** "top" or "bottom" as stored; null when the file does not say. */
  end: string | null;
  /** The count as stored (a number), or null when it reads a parameter. */
  count: string | null;
  /** Caption of the parameter the count reads, when it reads one. */
  countParameter: string | null;
  /** What the count counts, as stored (for example "records"). */
  units: string | null;
  /** The by-expression as stored, for example COUNTD([show_id]). */
  by: string | null;
  /** The same expression with field names replaced by captions; set only when it differs from `by`. */
  byNamed?: string;
  /** Direction of the ordering as stored (ASC or DESC). */
  direction: string | null;
}

/** Relative date filter, as stored. */
export interface FilterRelativeDate {
  /** Period type as stored (year, quarter, month, ...). */
  period: string | null;
  firstPeriod: string | null;
  lastPeriod: string | null;
  includeFuture: string | null;
  includeNull: string | null;
  /** The anchor, when the file stores one. */
  anchor: string | null;
}

/** What the file stores about a filter beyond its members, shared by the workbook list and the sheet spec. */
export interface FilterDetail {
  /** Derivation of the filtered field as stored on its column instance (Year, Month-Trunc, None, ...). */
  derivation?: string | null;
  /**
   * "datasource" when a worksheet filter is stored once for every sheet that uses the data source ("All
   * Using This Data Source"), "worksheet" when a sheet stores it. Not set for a filter that the data source
   * or its extract stores (`storedOn` in the workbook list).
   */
  scope?: 'worksheet' | 'datasource';
  /** Caption of the data source, when scope is "datasource". */
  scopeDatasource?: string;
  /**
   * The calculation behind the filtered field, when the field is a calculated field. `formula` is the
   * formula as stored. `datasourceInternalName` is the internal name of the data source that holds the
   * calculation, when the filter's column reference names one.
   */
  calculation?: { name: string; internalName: string; formula: string; datasourceInternalName?: string };
  topN?: FilterTopN;
  /** Condition filter expression as stored. */
  condition?: string;
  /** The same expression with field names replaced by captions; set only when it differs. */
  conditionNamed?: string;
  /** From and to of a categorical range filter, as stored. */
  rangeFrom?: string | null;
  rangeTo?: string | null;
  relativeDate?: FilterRelativeDate;
  /** The included-values attribute of a quantitative filter, as stored (in-range, non-null, ...). */
  includedValues?: string | null;
  /** How many members the file stores for a categorical filter, counted before any cut. Set when the file stores members. */
  memberCount?: number;
  /** True when `members` holds fewer than `memberCount` (the list was cut at the ceiling of 500). */
  membersCut?: boolean;
  /**
   * What a categorical filter with no listed member stores. all: the whole level (every member is kept).
   * empty: an empty selection. listed: members are listed. Absent when the filter stores no group filter
   * at all, or is not categorical.
   */
  selection?: 'all' | 'empty' | 'listed';
  /** For an empty manual selection: whether the file says it shows all members when empty. */
  allWhenEmpty?: boolean;
  /** A plain sentence for `selection`, built only from what is stored. */
  selectionDetail?: string;
  /**
   * True when the file stores this as hidden data (a filter element marked kind="hide"): the members are left
   * out of what the view shows, and their rows still feed the table calculations of the view. It is not a row
   * filter, and no filter card controls it.
   */
  hide?: boolean;
  /** One sentence built only from the stored facts above. */
  summary?: string;
}

export interface WorksheetFilterSpec extends FilterDetail {
  field: string;
  /** categorical, quantitative, relative-date, or as written. */
  kind: string;
  isContext: boolean;
  /** Selected members for a categorical filter (capped at 500; see memberCount). */
  members: string[];
  /** True when the filter excludes the members instead of keeping them. */
  exclude: boolean;
  min: string | null;
  max: string | null;
  /** Other worksheets that store the same filter (same field, kind and stored selection), at most 200. */
  sharedWith: string[];
  /** How many other worksheets carry it, set only when that is more than the 200 listed. */
  sharedWithCount?: number;
  /**
   * Fields the filter reads besides the filtered field: the ones named inside a Top N "by" expression or a
   * condition expression, and the fields named by the members of a Measure Names filter. Each is resolved
   * like a shelf field; `raw` is the reference as stored. When an expression names no data source, the
   * data source is the filter's own (inferred, not stored). Absent when there are none.
   */
  usesFields?: FieldRef[];
}

export interface ChartGuess {
  /** Plain-language chart type, e.g. "bar chart", "line chart", "single number (KPI)", "text table", "map". */
  type: string;
  /** Why, in one sentence. This is a reading aid inferred from mark and shelves, not a fact stored in the file. */
  reason: string;
  /**
   * How far to trust the type.
   * high: the file stores a mark type that names the chart (Bar, Line, Area, Pie, Gantt bar, Polygon).
   * medium: the mark type is stored but the chart also depends on the shelves (Circle or Shape as a
   *   scatter plot, Text as one number or a table), or it is a map read from the generated
   *   latitude and longitude fields.
   * low: the mark type is Automatic, so the type is worked out from the shelves alone.
   */
  confidence: 'high' | 'medium' | 'low';
}

export interface WorksheetSpec {
  name: string;
  /** Custom title text; null when the sheet keeps the default title (its own name). */
  title: string | null;
  caption: string | null;
  /** Captions of the data sources the sheet reads. */
  datasources: string[];
  /**
   * The same data sources by the internal name the file gives each, with its caption. Two data sources
   * can carry one caption, and the internal name tells them apart. It is the name `storedOn.datasource`
   * of a filter gives. A data source the sheet lists without a name is not in this list.
   */
  datasourceInternalNames: Array<{ name: string; caption: string }>;
  rows: ShelfSpec;
  cols: ShelfSpec;
  panes: PaneSpec[];
  /** Mark type of the first pane, as written. */
  mark: string;
  /** Set when the sheet draws with a viz extension; the chart is then whatever the extension draws. */
  vizExtension?: VizExtensionSpec | null;
  chartGuess: ChartGuess;
  /**
   * Whether the view aggregates measures (Analysis > Aggregate Measures), as stored in the worksheet's
   * view. Null when the file does not say.
   */
  aggregated?: boolean | null;
  /**
   * Labels of the fields that split the marks, in shelf order: every field on rows, columns and the
   * marks-card channels color, size, shape, text, label, detail (lod) and path that is not aggregated
   * (a dimension, a date part or truncation, Measure Names). A field on tooltip does not split marks.
   * An empty list means one mark per pane. INFERRED from the stored shelves and encodings, not a stored
   * fact, and absent on a viz-extension sheet, where the extension decides what a mark is.
   */
  markGrain?: string[];
  /** Mark labels switched on, from the worksheet's style rules. True when any pane or the sheet shows them; null when the file does not say. */
  labelsShown?: boolean | null;
  /** Labels of the field and parameter inserts in the title and caption, in order of first use. */
  titleInserts?: string[];
  filters: WorksheetFilterSpec[];
  sorts: SortSpec[];
  /** Measures shown through Measure Values, when the sheet uses it. */
  measureValues: string[];
  /** True when two measures share one pane area on a dual axis; null when the file does not make it clear. */
  dualAxis: boolean | null;
  /** How the view fits its box: entire-view, fit-width, fit-height, or null for standard. */
  fit: string | null;
  /** Dashboards that place this sheet. */
  dashboards: string[];
  /** Honest caveats about this spec, in plain words. */
  notes: string[];
}

// ── Interactions ─────────────────────────────────────────────────────────────

export type ActionKind = 'filter' | 'highlight' | 'url' | 'go-to-sheet' | 'parameter' | 'set' | 'unknown';

export interface WorkbookAction {
  /** Internal name attribute. */
  name: string;
  /** Caption the author gave the action. */
  caption: string;
  kind: ActionKind;
  /** The command attribute exactly as written, e.g. "tsc:brush". */
  command: string | null;
  /** select, hover or menu, from the activation element. */
  trigger: string | null;
  /** all, datasource or sheet, from the source element's type attribute. */
  sourceScope: string | null;
  /**
   * The dashboard the action starts from, as the source element names it. Null
   * only when the file names none: the action then fires from its source
   * sheets, or its data source, wherever they appear.
   */
  sourceDashboard: string | null;
  /**
   * INFERRED, not stored. Set only when the file names no source dashboard but
   * names source sheets: the dashboards in this workbook that hold one of those
   * sheets, and so the ones the action can fire from.
   */
  sourceDashboardsInferred?: string[];
  /** Sheets that fire the action. Empty with a sourceDashboard means every sheet on it. */
  sourceWorksheets: string[];
  excludedSourceWorksheets: string[];
  targetDashboard: string | null;
  targetWorksheets: string[];
  excludedTargetWorksheets: string[];
  /** Fields the action filters or highlights on. Empty means all fields. For a parameter action: the source field. */
  fields: string[];
  url: string | null;
  /** URL action: captions of the fields and parameters written into the link as inserts, in order of first use. Absent when none. */
  urlInserts?: string[];
  /** Parameter or set changed by a parameter or set action. */
  parameter: string | null;
  set: string | null;
  /** What clearing the selection does, when the file records it. */
  onClear: string | null;
  /** Parameter action: the field whose value is assigned to the parameter, as a caption. */
  sourceField?: string | null;
  /** Parameter action: how the source field is aggregated (agg-type), as written. */
  aggregation?: string | null;
  /** Parameter action: the value assigned when the selection is cleared (clear-option value), as written. */
  onClearValue?: string | null;
  /** Filter and highlight actions: the auto-clear attribute of the activation, as stored. Null when absent. */
  autoClear?: boolean | null;
  /** Set action: the add-or-remove-marks value, as written. */
  addOrRemove?: string | null;
  /** URL action: url-action-type as written ("browser", "specific-zone"); null when the file stores none. */
  urlActionType?: string | null;
  /** URL action: url-action-target as written, the id of a zone on the source dashboard. */
  urlTargetZone?: string | null;
  /** URL action: slot of that zone in the source dashboard's layout, when it can be found. */
  urlTargetSlot?: string | null;
  /** URL action: a plain note when the target zone cannot be resolved. */
  urlTargetNote?: string | null;
  /** URL action: the caption of the link as it shows in the menu, when it differs from the action caption. */
  linkCaption?: string | null;
  /** Every <param name value> of the command, as written. */
  params: Record<string, string>;
}

export interface FilterScope {
  dashboard: string;
  /** Slot of the filter control on the dashboard. */
  slot: string;
  field: string;
  /** Sheet whose filter card the control is. */
  ownerSheet: string | null;
  /** Sheets on this dashboard that carry a filter on the same field. */
  appliesTo: string[];
  /** Sheets on this dashboard that do not. */
  notAppliedTo: string[];
}

export interface WorkbookInteractions {
  actions: WorkbookAction[];
  filterScopes: FilterScope[];
  /** Plain-language caveats. */
  notes: string[];
}

// ── Data model ───────────────────────────────────────────────────────────────

export interface DataTable {
  /** Display name, e.g. "Orders.csv" or "orders". */
  name: string;
  /** Physical table reference as written, e.g. "[dbo].[orders]" or "[Orders#csv]"; null when the file gives none. */
  physical: string | null;
  /** Caption or class of the connection the table comes from, when the file links one. */
  connection: string | null;
  /** True when the "table" is a Custom SQL query; the SQL itself is in the SQL extractor's output. */
  customSql: boolean;
  /**
   * Name Tableau shows for the logical table that holds this one, when the file's data model has
   * one under another name ("Orders" for the table "Orders.csv"). Relationships name logical tables;
   * the column list and join clauses name the tables inside them.
   */
  logicalTable?: string;
}

export interface DataJoin {
  /** inner, left, right, full, or as written. */
  type: string | null;
  /** The join condition as written, when the file holds one. */
  on: string | null;
  tables: string[];
}

export interface DataRelationship {
  /** Display names of the two related tables. */
  left: string;
  right: string;
  /** The relationship condition as written, when the file holds one. */
  on: string | null;
}

/** One column of a data source, with the names it goes by in Tableau and in the database. */
export interface DataColumn {
  /** Column name inside the workbook, without brackets: "Sales", or "Calculation_123" for a calculation. */
  name: string;
  /** Caption shown in Tableau; null when the column has none. */
  caption: string | null;
  /** Column name in the database or file, from the data source's metadata; null when the file does not store one. */
  remoteName: string | null;
  /** Table the metadata says the column comes from, without brackets; null when the file does not store one. */
  table: string | null;
  /** Data type as stored on the column, else the type in the metadata; null when neither is stored. */
  datatype: string | null;
  role: 'dimension' | 'measure' | null;
  /** nominal, ordinal or quantitative, as written; null when not stored. */
  type: string | null;
  /** True when the column holds a calculation. */
  isCalculation: boolean;
  /** True for the data source's copy of a parameter (older workbooks); the parameter itself is listed with the parameters. */
  isParameter: boolean;
  hidden: boolean;
  /** Display names for members of the column, as stored: the member is written with its quotes for text values. Absent when none. */
  aliases?: { member: string; alias: string }[];
}

export interface DatasourceModel {
  /** Internal name, e.g. "federated.0abc123". */
  name: string;
  /** Caption when there is one, else the internal name. */
  label: string;
  /** True when the workbook connects to a data source published on Tableau Server or Cloud; its tables are not in the file. */
  published: boolean;
  tables: DataTable[];
  joins: DataJoin[];
  /** Relationships of the newer logical model (object-graph), when present. */
  relationships: DataRelationship[];
  unions: string[];
  notes: string[];
  /** Every column of the data source, from its metadata records and column elements. */
  columns?: DataColumn[];
  /**
   * The ids the file uses for the tables of this data source's data model, each with the name
   * the data source gives the table. A formula names the row count of a table by its id, and a
   * copy of a data source keeps the ids while its tables can be renamed. Absent when there are none.
   */
  tableIds?: { id: string; name: string }[];
}

export interface DataModel {
  datasources: DatasourceModel[];
}

// ── Migration manifest and check ─────────────────────────────────────────────

export type ManifestKind =
  | 'sheet'
  | 'filter'
  | 'parameter'
  | 'legend'
  | 'title'
  | 'text'
  | 'image'
  | 'web'
  | 'button'
  | 'extension'
  | 'highlighter'
  | 'pages'
  | 'story'
  | 'calculation'
  | 'action'
  | 'datasource'
  /** A blank object. It is required only when the file stores a fill or a border on it. */
  | 'blank'
  /** A dashboard object of a kind this tool does not recognise. */
  | 'other';

export interface ManifestItem {
  /** Slot id for a layout object; "calc-…", "action-…", "data-…" for the rest. */
  id: string;
  kind: ManifestKind;
  label: string;
  /**
   * slot: an element carrying this id must exist in the app's code.
   * name: the label should be mentioned somewhere in the app's code (weaker evidence).
   */
  evidence: 'slot' | 'name';
  /** False for things a rebuild may reasonably drop (a chart library draws its own legend). */
  required: boolean;
  detail: string | null;
}

export interface MigrationManifest {
  workbook: string;
  dashboard: string;
  items: ManifestItem[];
}

export type CheckStatus = 'placed' | 'todo' | 'missing' | 'mentioned' | 'not-mentioned';

export interface CheckFinding {
  id: string;
  kind: ManifestKind;
  label: string;
  required: boolean;
  /**
   * placed: an element with this slot id exists and its TODO marker is gone.
   * todo: the slot exists but its TODO marker is still there.
   * missing: the slot id appears nowhere.
   * mentioned / not-mentioned: for name evidence only.
   */
  status: CheckStatus;
  /** Up to three "file:line" locations. */
  where: string[];
}

export interface MigrationCheckResult {
  dashboard: string;
  filesScanned: number;
  summary: Record<CheckStatus, number>;
  findings: CheckFinding[];
  /** What this check can and cannot prove, in plain words. */
  caveats: string[];
}

export type BriefFramework = SkeletonFramework | 'none';
export type BriefPlatform = 'databricks-apps' | 'none';

export interface MigrationBrief {
  dashboard: string;
  framework: BriefFramework;
  platform: BriefPlatform;
  /** The whole brief as one Markdown document. */
  markdown: string;
  manifest: MigrationManifest;
}
