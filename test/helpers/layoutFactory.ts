// Builds LayoutVariant values by hand for tests, through the same finishVariant
// the real extractor uses, so slots, boxes and reading order follow one rule.

import { finishVariant, type RawLayoutObject } from '../../src/lib/layoutCore';
import { LAYOUT_UNITS } from '../../src/lib/layoutTypes';
import type {
  CanvasSize,
  DashboardLayout,
  LayoutObject,
  LayoutVariant,
  SizingMode,
  WorkbookLayout,
  ZoneNode,
} from '../../src/lib/layoutTypes';

export function makeCanvas(width: number | null, height: number | null, sizing: SizingMode = 'fixed'): CanvasSize {
  return {
    sizing,
    declaredSizing: sizing,
    minWidth: width,
    minHeight: height,
    maxWidth: width,
    maxHeight: height,
    width,
    height,
  };
}

export interface ObjectSpec extends Partial<Omit<RawLayoutObject, 'rect' | 'kind' | 'label' | 'id'>> {
  kind?: LayoutObject['kind'];
  label: string;
  /** Box in canvas pixels. On a canvas with no pixel size, give layout units (0 to 100000) instead. */
  x: number;
  y: number;
  w: number;
  h: number;
  id?: string;
}

/**
 * A variant whose objects all sit directly under one tiled root (floating ones
 * sit beside it). Boxes are given in pixels of the canvas and converted to
 * layout units.
 */
export function makeVariant(canvas: CanvasSize, specs: ObjectSpec[]): LayoutVariant {
  const ux = (v: number) => (canvas.width == null ? v : Math.round((v / canvas.width) * LAYOUT_UNITS));
  const uy = (v: number) => (canvas.height == null ? v : Math.round((v / canvas.height) * LAYOUT_UNITS));
  const rootId = 'root';
  const hasTiled = specs.some((s) => !s.floating);

  const objects: RawLayoutObject[] = specs.map((s, i) => {
    const { kind, label, x, y, w, h, id, ...rest } = s;
    const floating = rest.floating ?? false;
    return {
      id: id ?? String(i + 2),
      kind: kind ?? 'sheet',
      rawType: null,
      label,
      rect: { x: ux(x), y: uy(y), w: ux(x + w) - ux(x), h: uy(y + h) - uy(y) },
      floating,
      hidden: false,
      parentId: floating ? null : rootId,
      path: floating ? [] : ['tiled'],
      fixedSize: null,
      sheet: (kind ?? 'sheet') === 'sheet' ? label : null,
      field: null,
      fieldRef: null,
      control: null,
      controlLabel: null,
      legend: null,
      text: null,
      image: null,
      url: null,
      button: null,
      showTitle: null,
      showCaption: null,
      fit: null,
      visibleWhen: null,
      options: {},
      style: {},
      ...rest,
    };
  });

  const tiledIds = objects.filter((o) => !o.floating).map((o) => o.id);
  const tree: ZoneNode[] = [];
  if (hasTiled) {
    tree.push({
      id: rootId,
      kind: 'container',
      children: objects.filter((o) => !o.floating).map((o) => ({ id: o.id, kind: o.kind, children: [] })),
    });
  }
  for (const o of objects.filter((x) => x.floating)) tree.push({ id: o.id, kind: o.kind, children: [] });

  return finishVariant(
    canvas,
    tree,
    objects,
    hasTiled
      ? [
          {
            id: rootId,
            flow: 'tiled',
            rawType: 'layout-basic',
            rect: { x: 0, y: 0, w: LAYOUT_UNITS, h: LAYOUT_UNITS },
            floating: false,
            hidden: false,
            distributeEvenly: false,
            fixedSize: null,
            parentId: null,
            childIds: tiledIds,
            depth: 0,
            visibleWhen: null,
            style: {},
          },
        ]
      : [],
  );
}

/** The 23 objects of public/demo.twbx (1000 x 800, fixed), as read from the file. */
export function demoDashboard(): LayoutVariant {
  const f = (label: string, x: number, y: number, control: string): ObjectSpec => ({
    kind: 'filter', label, x, y, w: 200, h: 56, control, field: label, sheet: 'Total Patients',
  });
  const p = (label: string, x: number, y: number, w: number, control: string): ObjectSpec => ({
    kind: 'parameter', label, x, y, w, h: 48, control, field: label,
  });
  const s = (label: string, x: number, y: number, w: number, h: number): ObjectSpec => ({ label, x, y, w, h });
  return makeVariant(makeCanvas(1000, 800), [
    s('Total Patients', 0, 176, 175, 96),
    s('Average Treatment Cost', 175, 176, 150, 96),
    s('Remission Rate', 325, 176, 175, 96),
    s('Average Survival Months', 500, 176, 175, 96),
    s('Total Treatment Cost', 675, 176, 150, 96),
    s('Early Stage Detection Rate', 825, 176, 175, 96),
    s('Treatment Cost Trends Over Time', 0, 280, 325, 260),
    s('Patients by Cancer Type', 325, 280, 350, 260),
    s('Survival Months by Treatment Type', 675, 280, 325, 260),
    s('Patient Distribution by Stage', 0, 540, 325, 260),
    s('Treatment Cost vs Survival Correlation', 325, 540, 350, 260),
    s('Hospital Performance Metrics', 675, 540, 325, 260),
    f('cancer_type', 0, 0, 'checkdropdown'),
    f('treatment_type', 200, 0, 'checkdropdown'),
    f('hospital', 400, 0, 'checkdropdown'),
    f('diagnosis_date', 600, 0, 'datetime'),
    f('stage', 800, 0, 'checkdropdown'),
    f('gender', 0, 56, 'list'),
    f('age', 200, 56, 'slider'),
    p('Select Measure', 400, 56, 200, 'compact'),
    p('Date Granularity', 600, 56, 200, 'compact'),
    p('Survival Target (Months)', 800, 56, 200, 'slider'),
    p('Cost Alert Threshold', 0, 112, 1000, 'slider'),
  ]);
}

/** Wrap a variant as a named dashboard; its worksheets are the sheet objects in reading order. */
export function makeDashboard(name: string, variant: LayoutVariant): DashboardLayout {
  const worksheets: string[] = [];
  for (const o of [...variant.objects].sort((a, b) => a.order - b.order)) {
    if (o.kind === 'sheet' && o.sheet && !worksheets.includes(o.sheet)) worksheets.push(o.sheet);
  }
  return { ...variant, name, isStory: false, storyPoints: [], worksheets, devices: [] };
}

export function makeWorkbookLayout(dashboards: DashboardLayout[], extraWorksheets: string[] = []): WorkbookLayout {
  const placed = new Set(dashboards.flatMap((d) => d.worksheets));
  return {
    fileLabel: 'Test workbook',
    dashboards,
    worksheetNames: [...placed, ...extraWorksheets],
    orphanWorksheets: extraWorksheets.filter((w) => !placed.has(w)),
  };
}
