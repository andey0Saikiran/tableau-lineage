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
  /** Field (a true/false calculation or parameter) that shows and hides this zone, when dynamic zone visibility is set. */
  visibleWhen: string | null;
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
  /** type-v2 or type attribute exactly as written; null for a worksheet zone. */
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
  /** hidden-by-user: in the file, but collapsed or switched off by a show/hide control. */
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
  /** Full text of a text or title zone (capped at 2000 characters). */
  text: string | null;
  /** Image path or file name of an image zone. */
  image: string | null;
  /** Address of a web page zone, or the link target of an image. */
  url: string | null;
  button: ButtonInfo | null;
  /** show-title / show-caption on a sheet zone; null when the file does not say. */
  showTitle: boolean | null;
  showCaption: boolean | null;
  /** How a sheet fits its box on this dashboard: entire-view, fit-width, fit-height, or null for standard. */
  fit: string | null;
  /** Field (a true/false calculation or parameter) that shows and hides this zone, when dynamic zone visibility is set. */
  visibleWhen: string | null;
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
}

export interface DashboardLayout extends LayoutVariant {
  name: string;
  /** True for a Tableau story (dashboard type="storyboard"). */
  isStory: boolean;
  storyPoints: StoryPoint[];
  /** Worksheets placed on this dashboard, in reading order, each once. */
  worksheets: string[];
  devices: DeviceLayout[];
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
   * a table ("Orders (Count)", shown here as COUNT of the table's name).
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
}

export interface ReferenceLineSpec {
  /** line, band, distribution or boxplot, as far as the file says. */
  kind: string | null;
  /** Axis or field it is drawn against. */
  axisField: string | null;
  /** constant, average, median, parameter name, and so on. */
  value: string | null;
  label: string | null;
  scope: string | null;
}

export interface PaneSpec {
  id: string | null;
  /** Mark type exactly as written in <mark class>: Automatic, Bar, Line, Area, Circle, Square, Shape, Text, Pie, GanttBar, Polygon, Multipolygon, Heatmap. */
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
  /** The fixed order, for a manual sort (capped at 50 members). */
  manualOrder: string[];
}

export interface WorksheetFilterSpec {
  field: string;
  /** categorical, quantitative, relative-date, or as written. */
  kind: string;
  isContext: boolean;
  /** Selected members for a categorical filter (capped at 50). */
  members: string[];
  /** True when the filter excludes the members instead of keeping them. */
  exclude: boolean;
  min: string | null;
  max: string | null;
  /** Other worksheets that carry the same filter (same field and kind). */
  sharedWith: string[];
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
  rows: ShelfSpec;
  cols: ShelfSpec;
  panes: PaneSpec[];
  /** Mark type of the first pane, as written. */
  mark: string;
  chartGuess: ChartGuess;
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
  sourceDashboard: string | null;
  /** Sheets that fire the action. Empty with a sourceDashboard means every sheet on it. */
  sourceWorksheets: string[];
  excludedSourceWorksheets: string[];
  targetDashboard: string | null;
  targetWorksheets: string[];
  excludedTargetWorksheets: string[];
  /** Fields the action filters or highlights on. Empty means all fields. */
  fields: string[];
  url: string | null;
  /** Parameter or set changed by a parameter or set action. */
  parameter: string | null;
  set: string | null;
  /** What clearing the selection does, when the file records it. */
  onClear: string | null;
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
