import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  extractWorksheetSpecsFromTwbx,
  extractWorksheetSpecsFromXml,
  fieldLabel,
  guessChart,
} from '../src/lib/worksheetSpec';
import { extractLayoutFromXml } from '../src/lib/layoutExtractor';
import { canBeSheetZone } from '../src/lib/layoutCore';
import type { FieldRef, WorksheetSpec } from '../src/lib/layoutTypes';

const FIXTURES = path.join(__dirname, 'fixtures');
const DEMO = path.join(__dirname, '..', 'public', 'demo.twbx');

function xml(name: string): WorksheetSpec[] {
  return extractWorksheetSpecsFromXml(fs.readFileSync(path.join(FIXTURES, name), 'utf8'), name);
}
function toBuffer(file: string): ArrayBuffer {
  const b = fs.readFileSync(file);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}
function sheet(all: WorksheetSpec[], name: string): WorksheetSpec {
  const s = all.find((x) => x.name === name);
  if (!s) throw new Error(`fixture has no sheet called ${name}`);
  return s;
}
function ref(over: Partial<FieldRef>): FieldRef {
  return {
    raw: '[d].[x]',
    field: 'X',
    datasource: null,
    derivation: null,
    pill: null,
    role: null,
    dataType: null,
    source: 'field',
    tableCalc: false,
    ...over,
  };
}

const charts = xml('spec-charts.twb');
const fields = xml('spec-fields.twb');
const sheets = xml('spec-sheets.twb');

describe('fieldLabel', () => {
  it('wraps an aggregation or date part around the caption', () => {
    expect(fieldLabel(ref({ field: 'Sales', derivation: 'Sum' }))).toBe('SUM(Sales)');
    expect(fieldLabel(ref({ field: 'Order Date', derivation: 'Year' }))).toBe('YEAR(Order Date)');
  });
  it('leaves plain dimensions and calculations as the bare name', () => {
    expect(fieldLabel(ref({ field: 'Region', derivation: 'None' }))).toBe('Region');
    expect(fieldLabel(ref({ field: 'Net Margin', derivation: 'User' }))).toBe('Net Margin');
    expect(fieldLabel(ref({ field: 'Region', derivation: null }))).toBe('Region');
  });
});

describe('marks and chart guesses', () => {
  it('reads an explicit bar mark, its shelves and its colour field', () => {
    const s = sheet(charts, 'Sales by Region');
    expect(s.mark).toBe('Bar');
    expect(s.rows.fields[0]).toMatchObject({ field: 'Sales', derivation: 'Sum', pill: 'continuous', role: 'measure', source: 'field' });
    expect(s.cols.fields[0]).toMatchObject({ field: 'Region', derivation: 'None', pill: 'discrete', role: 'dimension' });
    expect(s.panes[0].encodings).toHaveLength(1);
    expect(s.chartGuess.type).toBe('bar chart');
    expect(s.chartGuess.reason).not.toMatch(/Inferred/);
    expect(s.notes).toEqual([]);
  });

  it('infers a single number when an Automatic sheet has no shelves and a text field', () => {
    const s = sheet(charts, 'KPI Auto');
    expect(s.mark).toBe('Automatic');
    expect(s.chartGuess.type).toBe('single number (KPI)');
    expect(s.chartGuess.reason.endsWith('Inferred, not stored in the file.')).toBe(true);
    expect(s.notes).toContain('The mark type is Automatic, so the chart type shown here is inferred.');
  });

  it('calls an Automatic sheet with nothing on it plain text', () => {
    expect(sheet(charts, 'Blank Auto').chartGuess.type).toBe('text');
  });

  it('infers a text table when no shelf holds a measure', () => {
    expect(sheet(charts, 'Table Auto').chartGuess.type).toBe('text table');
  });

  it('infers a scatter plot when both shelves hold a measure', () => {
    expect(sheet(charts, 'Scatter Auto').chartGuess.type).toBe('scatter plot');
  });

  it('infers a line chart for a measure against a date', () => {
    const s = sheet(charts, 'Line Auto');
    expect(s.cols.fields[0].derivation).toBe('Month-Trunc');
    expect(s.chartGuess.type).toBe('line chart');
  });

  it('infers a bar chart for a measure against a plain dimension', () => {
    expect(sheet(charts, 'Bar Auto').chartGuess.type).toBe('bar chart');
  });

  it('turns an explicit Circle mark into a scatter plot only when both shelves have a measure', () => {
    expect(sheet(charts, 'Scatter Marks').chartGuess.type).toBe('scatter plot');
    expect(sheet(charts, 'Circle Marks').chartGuess.type).toBe('circle or shape chart');
  });

  it('separates a text table from a single number by the shelves', () => {
    expect(sheet(charts, 'Text Table').chartGuess.type).toBe('text table');
    expect(sheet(charts, 'Heat Table').chartGuess.type).toBe('highlight table or heat map');
  });

  it('gives every chart guess a confidence of high, medium or low', () => {
    expect(sheet(charts, 'Sales by Region').chartGuess.confidence).toBe('high');
    expect(sheet(charts, 'Heat Table').chartGuess.confidence).toBe('high');
    expect(sheet(charts, 'Circle Marks').chartGuess.confidence).toBe('medium');
    expect(sheet(charts, 'Text Table').chartGuess.confidence).toBe('medium');
    expect(sheet(charts, 'Store Map').chartGuess.confidence).toBe('medium');
    expect(sheet(charts, 'Bar Auto').chartGuess.confidence).toBe('low');
    expect(sheet(charts, 'Blank Auto').chartGuess.confidence).toBe('low');
  });

  it('calls a sheet on generated latitude and longitude a map and names them', () => {
    const s = sheet(charts, 'Store Map');
    expect(s.rows.fields[0].source).toBe('generated');
    expect(s.chartGuess.type).toBe('map');
    expect(s.chartGuess.reason).toContain('Latitude (generated)');
    expect(s.chartGuess.reason).toContain('Longitude (generated)');
  });

  it('names other explicit marks in lower case', () => {
    const base = { rows: { expression: '', fields: [] }, cols: { expression: '', fields: [] }, panes: [] };
    expect(guessChart({ ...base, mark: 'PolyLine' }).type).toBe('polyline');
    expect(guessChart({ ...base, mark: 'Pie' }).type).toBe('pie chart');
    expect(guessChart({ ...base, mark: 'GanttBar' }).type).toBe('Gantt chart');
    expect(guessChart({ ...base, mark: 'Multipolygon' }).type).toBe('filled map or polygon');
  });

  it('counts a distinct count of a dimension as a measure axis', () => {
    const countd = ref({ field: 'Customer ID', derivation: 'CountD', pill: 'continuous', role: 'dimension' });
    const sum = ref({ field: 'Sales', derivation: 'Sum', pill: 'continuous', role: 'measure' });
    const g = guessChart({
      mark: 'Automatic',
      rows: { expression: '', fields: [countd] },
      cols: { expression: '', fields: [sum] },
      panes: [],
    });
    expect(g.type).toBe('scatter plot');
  });
});

describe('shelves and fields', () => {
  it('keeps nested dimensions and field names that contain slash and plus', () => {
    const s = sheet(fields, 'Nested Names');
    expect(s.rows.fields.map((f) => f.field)).toEqual(['Region', 'Category', 'Ship/Mode + Type']);
    expect(s.cols.fields.map((f) => fieldLabel(f))).toEqual(['SUM(Sales)', 'SUM(Rate/Margin + Tax)']);
    expect(s.rows.expression.startsWith('((')).toBe(true);
    expect(s.cols.expression).toContain('+');
  });

  it('marks a calculated field as a calculation and a parameter as a parameter', () => {
    const s = sheet(fields, 'Calc And Param');
    expect(s.rows.fields[0]).toMatchObject({ field: 'Net Margin', derivation: 'User', source: 'calculation' });
    expect(fieldLabel(s.rows.fields[0])).toBe('Net Margin');
    const param = s.panes[0].encodings[0].field;
    expect(param).toMatchObject({ field: 'Target Sales', source: 'parameter', datasource: 'Parameters' });
  });

  it('reads colour, size, text, detail and tooltip encodings in order, and a bare channel as null', () => {
    const enc = sheet(charts, 'Encodings').panes[0].encodings;
    expect(enc.map((e) => e.channel)).toEqual(['color', 'size', 'text', 'lod', 'tooltip', 'shape']);
    expect(enc.map((e) => e.field && fieldLabel(e.field))).toEqual([
      'SUM(Profit)',
      'SUM(Sales)',
      'Category',
      'Customer ID',
      'Category',
      null,
    ]);
  });

  it('flags a table calculation and explains it once', () => {
    const s = sheet(fields, 'Table Calc');
    expect(s.rows.fields[0].tableCalc).toBe(true);
    const calcNotes = s.notes.filter((n) => n.startsWith('Uses a table calculation on SUM(Sales).'));
    expect(calcNotes).toHaveLength(1);
    expect(calcNotes[0]).toContain('addressing and partitioning');
  });

  it('lists the measures behind Measure Names and Measure Values', () => {
    const s = sheet(fields, 'Measure Names');
    expect(s.cols.fields[0].source).toBe('measure-names');
    expect(s.panes[0].encodings[0].field?.source).toBe('measure-values');
    expect(s.measureValues).toEqual(['SUM(Sales)', 'SUM(Profit)']);
    expect(s.notes).toContain('Uses Measure Names or Measure Values: several measures share one axis or one column.');
  });

  it('leaves measureValues empty on a sheet that does not use them', () => {
    expect(sheet(fields, 'Nested Names').measureValues).toEqual([]);
  });
});

describe('panes', () => {
  it('lists every pane and says a dual axis is not determined', () => {
    const s = sheet(charts, 'Two Panes');
    expect(s.panes.map((p) => p.mark)).toEqual(['Automatic', 'Bar', 'Line']);
    expect(s.mark).toBe('Automatic');
    expect(s.dualAxis).toBeNull();
    expect(s.notes[0]).toBe(
      'This sheet has 3 mark panes (several measures or a dual axis). The spec lists each pane; whether two of them share one area as a dual axis is not determined.',
    );
    expect(s.panes[1].yAxisName).toBe('SUM(Sales)');
    expect(s.panes[2].yAxisName).toBe('Profit axis');
  });

  it('gives a sheet with no pane one synthetic Automatic pane', () => {
    const s = sheet(charts, 'Empty Sheet');
    expect(s.panes).toHaveLength(1);
    expect(s.panes[0]).toMatchObject({ mark: 'Automatic', encodings: [], referenceLines: [] });
    expect(s.mark).toBe('Automatic');
  });

  it('never claims a dual axis', () => {
    for (const s of [...charts, ...fields, ...sheets]) expect(s.dualAxis).toBeNull();
  });
});

describe('sorts', () => {
  const s = sheet(fields, 'Sorted Sheet');
  it('reads a computed sort with its direction and the measure it follows', () => {
    expect(s.sorts[0]).toEqual({ field: 'Region', kind: 'computed', direction: 'DESC', by: 'SUM(Sales)', manualOrder: [] });
  });
  it('reads a manual sort order with the quotes removed', () => {
    expect(s.sorts[1]).toMatchObject({ field: 'Category', kind: 'manual', manualOrder: ['Tools', 'Books', 'Toys, Games'] });
  });
  it('reads a shelf sort as a computed sort', () => {
    expect(s.sorts[2]).toEqual({ field: 'Category', kind: 'computed', direction: 'ASC', by: 'Profit', manualOrder: [] });
  });
});

describe('reference lines', () => {
  const lines = sheet(fields, 'Reference Lines').panes[0].referenceLines;
  it('reads a constant line with its value and scope', () => {
    expect(lines[0]).toEqual({ kind: 'line', axisField: 'SUM(Sales)', value: 'constant 500', label: 'automatic', scope: 'per-pane', computedFrom: null });
  });
  it('reads a line that follows a parameter', () => {
    expect(lines[1]).toMatchObject({ kind: 'line', value: 'constant Target Sales', label: 'Goal', scope: 'per-table' });
  });
  it('classifies average, band, distribution and box plot lines', () => {
    expect(lines.map((l) => l.kind)).toEqual(['line', 'line', 'line', 'band', 'distribution', 'boxplot']);
    expect(lines[2].value).toBe('average');
  });
});

describe('filters', () => {
  it('flags a filter that excludes, whichever way the file writes it', () => {
    const byField = (name: string, field: string) => sheet(sheets, name).filters.find((f) => f.field === field);
    expect(byField('Filter Except', 'Category')).toMatchObject({ exclude: true, members: ['Toys'] });
    expect(byField('Filter Exclusive', 'Category')).toMatchObject({ exclude: true, members: ['Books'] });
    expect(byField('Filter Keep', 'Category')).toMatchObject({ exclude: false, members: ['Toys'] });
  });

  it('lists the other sheets that carry the same filter', () => {
    const f = sheet(sheets, 'Shared Sheet').filters.find((x) => x.field === 'Region');
    expect(f?.members).toEqual(['East', 'West']);
    expect(f?.sharedWith.sort()).toEqual(['Filter Except', 'Filter Keep']);
  });

  it('reads a context range filter with its limits', () => {
    const f = sheet(sheets, 'Filter Exclusive').filters.find((x) => x.kind === 'quantitative');
    expect(f).toMatchObject({ field: 'Sales', isContext: true, min: '10', max: '900', members: [] });
  });
});

describe('title, caption, fit, data sources and dashboards', () => {
  it('keeps tokens in a custom title and turns the run separator into a newline', () => {
    const s = sheet(sheets, 'Titled Sheet');
    expect(s.title).toBe('<Sheet Name> vs <Target Sales>\nsecond line');
    expect(s.titleInserts).toEqual(['Target Sales']);
    expect(s.caption).toBe('Source: shop orders');
  });

  it('returns null for a missing or empty title', () => {
    expect(sheet(sheets, 'Empty Title').title).toBeNull();
    expect(sheet(charts, 'Sales by Region').title).toBeNull();
  });

  it('reads the zoom type of the sheet window', () => {
    expect(sheet(sheets, 'Fit Entire').fit).toBe('entire-view');
    expect(sheet(sheets, 'Fit Width').fit).toBe('fit-width');
    expect(sheet(sheets, 'Fit Height').fit).toBe('fit-height');
    expect(sheet(sheets, 'Fit Standard').fit).toBeNull();
    expect(sheet(charts, 'Sales by Region').fit).toBeNull();
  });

  it('names the data source by its caption', () => {
    expect(sheet(charts, 'Sales by Region').datasources).toEqual(['Shop Orders']);
  });

  it('lists every dashboard that places a sheet, ignoring filter and legend zones', () => {
    expect(sheet(sheets, 'Filter Keep').dashboards).toEqual(['Overview', 'Detail']);
    expect(sheet(sheets, 'Shared Sheet').dashboards).toEqual(['Overview']);
    expect(sheet(sheets, 'Fit Entire').dashboards).toEqual([]);
  });
});

describe('inputs', () => {
  it('returns sheets in file order', () => {
    expect(charts[0].name).toBe('Sales by Region');
    expect(charts[charts.length - 1].name).toBe('Empty Sheet');
  });

  it('reads a workbook with no worksheets as an empty list', () => {
    expect(extractWorksheetSpecsFromXml('<workbook><datasources/></workbook>')).toEqual([]);
  });

  it('is allowed to throw only for XML that does not parse', () => {
    expect(() => extractWorksheetSpecsFromXml('<workbook><worksheets>')).toThrow();
  });

  it('survives odd shelf text and a missing table', () => {
    const odd = `<workbook><worksheets>
      <worksheet name="Odd"><table><rows>[a].[b</rows><cols>(+ )</cols></table></worksheet>
      <worksheet name="Bare"/>
    </worksheets></workbook>`;
    const out = extractWorksheetSpecsFromXml(odd);
    expect(out.map((s) => s.name)).toEqual(['Odd', 'Bare']);
    expect(out[1].panes).toHaveLength(1);
  });
});

describe('the demo workbook', () => {
  const demo = extractWorksheetSpecsFromTwbx(toBuffer(DEMO), 'demo.twbx');

  it('has twelve sheets, all placed on the one dashboard', () => {
    expect(demo).toHaveLength(12);
    for (const s of demo) expect(s.dashboards).toEqual(['Dashboard']);
  });

  it('reads Total Patients as a single number built from a calculated field', () => {
    const s = sheet(demo, 'Total Patients');
    expect(s.mark).toBe('Text');
    expect(s.rows.fields).toEqual([]);
    expect(s.cols.fields).toEqual([]);
    expect(s.panes[0].encodings[0].channel).toBe('text');
    expect(s.panes[0].encodings[0].field).toMatchObject({ field: 'Total Patients', derivation: 'User', source: 'calculation' });
    expect(s.chartGuess.type).toBe('single number (KPI)');
  });

  it('reads Patients by Cancer Type as a bar chart of distinct patients', () => {
    const s = sheet(demo, 'Patients by Cancer Type');
    expect(s.mark).toBe('Bar');
    expect(s.rows.fields.map((f) => fieldLabel(f))).toEqual(['COUNTD(patient_id)']);
    expect(s.cols.fields.map((f) => fieldLabel(f))).toEqual(['cancer_type']);
    expect(s.panes[0].encodings.map((e) => e.channel)).toEqual(['color']);
    expect(s.chartGuess.type).toBe('bar chart');
  });

  it('reads the correlation sheet as a scatter plot sized by patient count', () => {
    const s = sheet(demo, 'Treatment Cost vs Survival Correlation');
    expect(s.mark).toBe('Circle');
    expect(s.rows.fields.map((f) => fieldLabel(f))).toEqual(['AVG(survival_months)']);
    expect(s.cols.fields.map((f) => fieldLabel(f))).toEqual(['AVG(treatment_cost)']);
    expect(s.panes[0].encodings.map((e) => e.channel)).toEqual(['color', 'size']);
    expect(s.chartGuess.type).toBe('scatter plot');
  });

  it('reads the pie and the trend line', () => {
    const pie = sheet(demo, 'Patient Distribution by Stage');
    expect(pie.mark).toBe('Pie');
    expect(pie.panes[0].encodings.map((e) => e.channel)).toEqual(['color', 'wedge-size']);
    expect(pie.chartGuess.type).toBe('pie chart');
    const line = sheet(demo, 'Treatment Cost Trends Over Time');
    expect(line.mark).toBe('Line');
    expect(line.rows.fields[0]).toMatchObject({ field: 'Selected Measure', source: 'calculation' });
    expect(line.cols.fields[0].field).toBe('Date Period');
    expect(line.chartGuess.type).toBe('line chart');
  });

  it('rates the demo chart guesses by how the type was found', () => {
    expect(sheet(demo, 'Patients by Cancer Type').chartGuess.confidence).toBe('high');
    expect(sheet(demo, 'Treatment Cost Trends Over Time').chartGuess.confidence).toBe('high');
    // The pie has fields on rows and columns too, so the type is less certain than a bare pie.
    expect(sheet(demo, 'Patient Distribution by Stage').chartGuess.confidence).toBe('medium');
    expect(sheet(demo, 'Treatment Cost vs Survival Correlation').chartGuess.confidence).toBe('medium');
    expect(sheet(demo, 'Total Patients').chartGuess.confidence).toBe('medium');
  });

  it('reads the demo filters from each sheet', () => {
    const s = sheet(demo, 'Total Patients');
    expect(s.filters.map((f) => f.field)).toContain('cancer_type');
    expect(s.filters.find((f) => f.field === 'cancer_type')?.sharedWith.length).toBeGreaterThan(5);
  });
});

describe('every fixture parses', () => {
  const files = [
    ...fs.readdirSync(FIXTURES).filter((f) => f.endsWith('.twb') || f.endsWith('.twbx')).map((f) => path.join(FIXTURES, f)),
    DEMO,
  ];
  for (const file of files) {
    it(`reads ${path.basename(file)} without throwing`, () => {
      const specs = file.endsWith('.twbx')
        ? extractWorksheetSpecsFromTwbx(toBuffer(file), path.basename(file))
        : extractWorksheetSpecsFromXml(fs.readFileSync(file, 'utf8'), path.basename(file));
      for (const s of specs) {
        expect(s.panes.length).toBeGreaterThan(0);
        expect(s.chartGuess.type.length).toBeGreaterThan(0);
        expect(s.dualAxis).toBeNull();
      }
    });
  }
});

describe('chart facts: viz extensions, mixed marks, grain, labels, inserts', () => {
  const facts = xml('spec-chartfacts.twb');

  it('reads a viz extension from the .true twin and lists its encodings once', () => {
    const s = sheet(facts, 'Extension Sheet');
    expect(s.mark).toBe('VizExtension');
    expect(s.vizExtension).toEqual({
      id: 'com.example.extension.flowmap',
      url: 'https://extensions.example.test/flowmap/index.html',
      version: '1.5.0',
    });
    expect(s.chartGuess.type).toBe('viz extension (com.example.extension.flowmap)');
    expect(s.panes[0].encodings.map((e) => [e.channel, e.customType ?? null, e.field?.field])).toEqual([
      ['custom', 'level', 'Region'],
      ['custom', 'edge', 'Sales'],
      ['tooltip', null, 'Profit'],
    ]);
    expect(s.markGrain).toBeUndefined();
    expect(s.notes.join(' ')).toContain('viz extension');
  });

  it('pairs the viz extension twins by column when the file writes no encoding id', () => {
    const s = sheet(facts, 'Extension No Ids');
    expect(s.panes[0].encodings.map((e) => e.channel)).toEqual(['custom', 'custom', 'tooltip']);
  });

  it('leaves vizExtension null on an ordinary sheet', () => {
    expect(sheet(facts, 'Combo').vizExtension).toBeNull();
  });

  it('names Pie plus Circle on a repeated measure a donut chart', () => {
    const g = sheet(facts, 'Donut').chartGuess;
    expect(g.type).toBe('donut chart');
    expect(g.confidence).toBe('medium');
  });

  it('calls different marks on several panes a combination chart', () => {
    const g = sheet(facts, 'Combo').chartGuess;
    expect(g.type).toBe('combination chart');
    expect(g.confidence).toBe('medium');
    expect(g.reason).toContain('Bar, Line');
  });

  it('takes the explicit mark of another pane when the default pane is Automatic, with less trust', () => {
    const s = sheet(facts, 'Area On Second Pane');
    expect(s.mark).toBe('Automatic');
    expect(s.chartGuess.type).toBe('area chart');
    expect(s.chartGuess.confidence).toBe('medium');
  });

  it('does not call a Pie plus Circle without a repeated measure a donut', () => {
    const panes = [
      { id: null, mark: 'Pie', encodings: [], xAxisName: null, yAxisName: null, referenceLines: [] },
      { id: '1', mark: 'Circle', encodings: [], xAxisName: null, yAxisName: null, referenceLines: [] },
    ];
    const empty = { expression: '', fields: [] };
    const g = guessChart({ mark: 'Pie', rows: empty, cols: empty, panes });
    expect(g.type).toBe('pie chart');
    expect(g.confidence).toBe('low');
  });

  it('keeps an Automatic sheet with no explicit mark on the shelf-based guess', () => {
    expect(sheet(charts, 'KPI Auto').chartGuess.confidence).toBe('low');
  });

  it('lowers the confidence of a pie that also has fields on rows or columns, and says why', () => {
    const shelves = sheet(facts, 'Pie With Shelves').chartGuess;
    expect(shelves.type).toBe('pie chart');
    expect(shelves.confidence).toBe('medium');
    expect(shelves.reason).toContain('rows or columns');
    expect(sheet(facts, 'Pie Plain').chartGuess.confidence).toBe('high');
  });

  it('reads whether the view aggregates', () => {
    expect(sheet(facts, 'Combo').aggregated).toBe(true);
    expect(sheet(facts, 'Disaggregated').aggregated).toBe(false);
    expect(sheet(sheets, 'Titled Sheet').aggregated).toBeNull();
  });

  it('lists the fields that split the marks and leaves out measures and tooltip', () => {
    expect(sheet(facts, 'Grain').markGrain).toEqual(['Region', 'MONTH(Order Date)', 'Category', 'MONTH-TRUNC(Order Date)']);
    expect(sheet(facts, 'One Mark').markGrain).toEqual([]);
  });

  it('keeps date parts and date truncations apart', () => {
    const labels = sheet(facts, 'Grain').markGrain ?? [];
    expect(labels).toContain('MONTH(Order Date)');
    expect(labels).toContain('MONTH-TRUNC(Order Date)');
  });

  it('counts Measure Names as splitting marks and measures as splitting only when the view does not aggregate', () => {
    expect(sheet(facts, 'Measure Names Sort').markGrain).toEqual(['Measure Names']);
    expect(sheet(facts, 'Disaggregated').markGrain).toEqual(['Sales', 'Profit']);
  });

  it('reads mark labels as on, off or not said', () => {
    expect(sheet(facts, 'Labels On').labelsShown).toBe(true);
    expect(sheet(facts, 'Labels Off').labelsShown).toBe(false);
    expect(sheet(facts, 'Labels Unsaid').labelsShown).toBeNull();
  });

  it('resolves inserts in the title and caption to field labels and lists them', () => {
    const s = sheet(facts, 'Inserts');
    expect(s.title).toBe('Total <SUM(Sales)> for <Sheet Name> at <Target Sales> and <SUM(Sales)> <[broken');
    expect(s.caption).toBe('By <Region>');
    expect(s.titleInserts).toEqual(['SUM(Sales)', 'Target Sales', 'Region']);
    expect(sheet(facts, 'Combo').titleInserts).toEqual([]);
  });

  it('prints Measure Names members of a manual sort as field labels, and other members as written', () => {
    const s = sheet(facts, 'Measure Names Sort');
    expect(s.sorts[0].manualOrder).toEqual(['SUM(Profit)', 'SUM(Sales)']);
    expect(s.sorts[1].manualOrder).toEqual(['[18,24]', 'East']);
  });

  it('says what a reference line is computed from and its scope as stored', () => {
    const lines = sheet(facts, 'Reference Lines').panes[0].referenceLines;
    expect(lines[0]).toMatchObject({ value: 'average', scope: 'per-pane', computedFrom: 'SUM(Sales)' });
    expect(lines[1]).toMatchObject({ value: 'constant 500', scope: 'per-table', computedFrom: null });
  });

  it('survives a column, a sheet and a mark class named like Object methods', () => {
    const s = sheet(facts, 'constructor');
    expect(s.cols.fields[0].field).toBe('constructor');
    expect(s.cols.fields[0].source).toBe('field');
    expect(s.markGrain).toEqual(['constructor']);
    expect(typeof s.chartGuess.type).toBe('string');
    expect(typeof sheet(facts, 'Proto Mark').chartGuess.type).toBe('string');
  });

  it('clips long strings the file controls and never throws on them', () => {
    const long = 'x'.repeat(20000);
    const src = fs
      .readFileSync(path.join(FIXTURES, 'spec-chartfacts.twb'), 'utf8')
      .replace('<mark class="Pie"/><encodings><wedge-size', `<mark class="${long}"/><encodings><wedge-size`)
      .split('<datasource caption="Shop Orders"')
      .join(`<datasource caption="${long}"`);
    const out = extractWorksheetSpecsFromXml(src, 'long');
    for (const s of out) {
      expect(JSON.stringify(s).length).toBeLessThan(60000);
    }
    expect(out.find((s) => s.name === 'Pie With Shelves')?.mark.length).toBe(500);
    expect(out[0].datasources[0].length).toBe(500);
  });

  it('keeps the demo working with the new facts', () => {
    const demo = extractWorksheetSpecsFromTwbx(toBuffer(DEMO), 'demo.twbx');
    expect(demo).toHaveLength(12);
    for (const s of demo) {
      expect(typeof s.aggregated === 'boolean' || s.aggregated === null).toBe(true);
      expect(Array.isArray(s.markGrain)).toBe(true);
    }
  });
});

// ── Sorts on Measure Names, dashboards and zoom looked up once per document (fixture prefix w1-) ──

const w1 = xml('w1-filters.twb');

/** A sheet with one manual sort of `n` buckets, plus one dashboard that places it. */
function sortedSheet(n: number, name = 'S'): string {
  const buckets: string[] = [];
  for (let i = 0; i < n; i++) buckets.push(`<bucket>&quot;V${i}&quot;</bucket>`);
  return `<?xml version="1.0"?><workbook><datasources><datasource caption="Shop" name="ds1"><column caption="City" datatype="string" name="[city]" role="dimension" type="nominal"/></datasource></datasources>
<worksheets><worksheet name="${name}"><table><view><datasources><datasource caption="Shop" name="ds1"/></datasources>
<datasource-dependencies datasource="ds1"><column-instance column="[city]" derivation="None" name="[none:city:nk]" pivot="key" type="nominal"/></datasource-dependencies>
<manual-sort column="[ds1].[none:city:nk]" direction="ASC"><dictionary>${buckets.join('')}</dictionary></manual-sort>
</view><panes><pane><mark class="Bar"/></pane></panes><rows></rows><cols>[ds1].[none:city:nk]</cols></table></worksheet></worksheets>
<dashboards><dashboard name="D"><zones><zone id="1" name="${name}"/></zones></dashboard></dashboards>
<windows><window class="worksheet" name="${name}"><viewpoint><zoom type="entire-view"/></viewpoint></window></windows></workbook>`;
}

describe('a manual sort order', () => {
  it('keeps the stored count when the list is cut at 500', () => {
    const s = extractWorksheetSpecsFromXml(sortedSheet(620), 'x')[0].sorts[0];
    expect(s.manualOrder).toHaveLength(500);
    expect(s.manualOrderCount).toBe(620);
  });

  it('sets the count equal to the list when nothing is cut', () => {
    const s = extractWorksheetSpecsFromXml(sortedSheet(12), 'x')[0].sorts[0];
    expect([s.manualOrder.length, s.manualOrderCount]).toEqual([12, 12]);
  });

  it('prints a percent sign, a hash and a quote in a sort value as the value holds them', () => {
    const escaped = sortedSheet(3)
      .replace('&quot;V0&quot;', '&quot;Charge (Start \\%)&quot;')
      .replace('&quot;V1&quot;', '&quot;Flat \\#4&quot;')
      .replace('&quot;V2&quot;', '&quot;ERROR: column \\&quot;boink\\&quot; does not exist&quot;');
    const s = extractWorksheetSpecsFromXml(escaped, 'x')[0].sorts[0];
    expect(s.manualOrder).toEqual(['Charge (Start %)', 'Flat #4', 'ERROR: column "boink" does not exist']);
  });

  it('names the fields of a manual sort on Measure Names as captions, and says when a field is not defined in the file', () => {
    const s = sheet(w1, 'Measures').sorts[0];
    expect(s.manualOrder).toEqual(['Calculation_9999 (not defined in this file)', 'SUM(Margin)', 'SUM(Sales)']);
    expect(s.manualOrderCount).toBe(3);
    expect(s.usesFields?.map((u) => [u.field, u.source])).toEqual([
      ['Calculation_9999', 'unknown'],
      ['Margin', 'calculation'],
      ['Sales', 'field'],
    ]);
  });

  it('reads no fields from a manual sort on an ordinary field', () => {
    expect(extractWorksheetSpecsFromXml(sortedSheet(3), 'x')[0].sorts[0].usesFields).toBeUndefined();
  });
});

describe('Measure Values members', () => {
  it('undoes the file escape of a percent sign, so the field resolves', () => {
    expect(sheet(w1, 'Measures').measureValues).toEqual(['SUM(Sales)', 'COUNT(Orders)', 'SUM(Discount (row))']);
  });
});

describe('dashboards and zoom are read once per document', () => {
  it('lists every dashboard that places a sheet, in the order of the dashboards', () => {
    expect(sheet(w1, 'ByExpr').dashboards).toEqual(['First', 'Second']);
    expect(sheet(w1, 'Measures').dashboards).toEqual(['First']);
  });

  it('does not count a typed zone (a filter or legend) as placing the sheet', () => {
    expect(sheet(w1, 'Loose').dashboards).toEqual([]);
  });

  it('reads the zoom of the first window of a sheet, and null when the window has none', () => {
    expect(sheet(w1, 'ByExpr').fit).toBe('fit-width');
    expect(sheet(w1, 'Measures').fit).toBeNull();
    expect(sheet(w1, 'Shapes').fit).toBeNull();
  });

  it('treats a sheet named like an Object property as any other name', () => {
    for (const name of ['constructor', '__proto__', 'toString']) {
      const s = extractWorksheetSpecsFromXml(sortedSheet(1, name), 'x')[0];
      expect([s.dashboards, s.fit], name).toEqual([['D'], 'entire-view']);
    }
  });

  it('keeps a dashboard name once however many of its zones place the sheet', () => {
    const doc = sortedSheet(1).replace('<zone id="1" name="S"/>', '<zone id="1" name="S"/><zone id="2" name="S"/>');
    expect(extractWorksheetSpecsFromXml(doc, 'x')[0].dashboards).toEqual(['D']);
  });
});

// A worksheet zone is stored with no type in most files, with type-v2="worksheet" in some and
// type-v2="NONE" in others. The sheet reader and the layout reader must agree on all three.
describe('which dashboards place a worksheet', () => {
  const dash = (name: string, zone: string) =>
    `<dashboard name='${name}'><size maxheight='600' maxwidth='800' minheight='600' minwidth='800'/><zones><zone h='100000' id='1' type-v2='layout-basic' w='100000' x='0' y='0'>${zone}</zone></zones></dashboard>`;
  const doc =
    `<workbook><datasources><datasource caption='Shop' name='ds1'><column caption='City' datatype='string' name='[city]' role='dimension' type='nominal'/></datasource></datasources>` +
    `<worksheets><worksheet name='S'><table><view><datasources><datasource caption='Shop' name='ds1'/></datasources></view><rows/><cols/></table></worksheet></worksheets>` +
    `<dashboards>` +
    dash('Plain', `<zone h='100000' id='2' name='S' w='100000' x='0' y='0'/>`) +
    dash('Typed', `<zone h='100000' id='2' name='S' type-v2='worksheet' w='100000' x='0' y='0'/>`) +
    dash('None', `<zone h='100000' id='2' name='S' type-v2='NONE' w='100000' x='0' y='0'/>`) +
    dash('Only a filter card', `<zone h='100000' id='2' name='S' param='[ds1].[none:city:nk]' type-v2='filter' w='100000' x='0' y='0'/>`) +
    dash('Only a legend', `<zone h='100000' id='2' name='S' pane-specification-id='0' param='[ds1].[none:city:nk]' type-v2='color' w='100000' x='0' y='0'/>`) +
    `</dashboards></workbook>`;

  it('counts a worksheet zone stored with no type, with "worksheet" or with "NONE"', () => {
    expect(extractWorksheetSpecsFromXml(doc, 'x')[0].dashboards).toEqual(['Plain', 'Typed', 'None']);
  });

  it('agrees with the layout reader on every dashboard', () => {
    const placing = extractLayoutFromXml(doc, 'x')
      .dashboards.filter((d) => d.worksheets.includes('S'))
      .map((d) => d.name);
    expect(placing).toEqual(extractWorksheetSpecsFromXml(doc, 'x')[0].dashboards);
  });

  it('rules out containers, legends, controls and other dashboard objects by their type', () => {
    for (const t of [null, 'worksheet', 'NONE', 'something-new']) expect(canBeSheetZone(t), String(t)).toBe(true);
    for (const t of ['layout-basic', 'layout-flow', 'dashboard-object', 'color', 'size', 'shape', 'map', 'filter', 'paramctrl', 'title', 'text', 'bitmap', 'web', 'empty', 'add-in']) {
      expect(canBeSheetZone(t), t).toBe(false);
    }
  });
});
