#!/usr/bin/env node
// MCP server for Tableau workbook lineage. Wraps the same extractor that powers
// tableau-lineage.com, reading .twbx/.twb files from the local disk: the
// workbook is parsed in-process and never leaves the machine.

import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { DOMParser } from '@xmldom/xmldom';

// The extractor calls `new DOMParser()` at runtime: provide one for Node.
(globalThis as unknown as { DOMParser: unknown }).DOMParser = DOMParser;

import { extractFromTwbx, extractFromXml, TableauExtractionError, readTwbXml, cleanXmlText, MAX_TWB_BYTES } from '../../src/lib/extractor';
import { extractSqlFromTwbx, extractSqlFromXml } from '../../src/lib/sqlExtractor';
import type { SqlExtractResult } from '../../src/lib/sqlExtractor';
import {
  extractFiltersFromTwbx,
  extractFiltersFromXml,
  extractWorksheetsFromTwbx,
  extractWorksheetsFromXml,
} from '../../src/lib/filterExtractor';
import type { FilterExtractResult, WorksheetUsage } from '../../src/lib/filterExtractor';
import type { CalculatedField, ExtractResult } from '../../src/lib/types';
import {
  extractDashboardsFromTwbx,
  extractDashboardsFromXml,
  extractProvenanceFromTwbx,
  extractProvenanceFromXml,
} from '../../src/lib/dashboardExtractor';
import { diffWorkbooks, type WorkbookSnapshot } from '../../src/lib/diff';
import { auditWorkbook } from '../../src/lib/audit';
import { extractLayoutFromXml, extractThumbnailsFromXml } from '../../src/lib/layoutExtractor';
import { extractWorksheetSpecsFromXml } from '../../src/lib/worksheetSpec';
import { extractInteractionsFromXml } from '../../src/lib/interactions';
import { extractDataModelFromXml } from '../../src/lib/dataModel';
import { renderWireframeText } from '../../src/lib/layoutWireframe';
import { resolveDashboard, buildManifest, buildMigrationBrief } from '../../src/lib/migrationBrief';
import type { BriefInput } from '../../src/lib/migrationBrief';
import { checkMigration } from '../../src/lib/migrationCheck';
import type { CheckFile } from '../../src/lib/migrationCheck';
import type {
  DashboardLayout,
  DeviceLayout,
  LayoutContainer,
  LayoutObject,
  LayoutVariant,
  WorkbookLayout,
  WorkbookThumbnail,
  WorksheetSpec,
} from '../../src/lib/layoutTypes';
import { version as VERSION } from '../package.json';

// ── Workbook loading (cached by path + mtime + size) ──────────────────────────

const cache = new Map<string, { mtimeMs: number; size: number; result: ExtractResult }>();

function loadWorkbook(inputPath: string): ExtractResult {
  const abs = path.resolve(inputPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`File not found: ${abs}`);
  }
  const st = fs.statSync(abs);
  const hit = cache.get(abs);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.result;

  const lower = abs.toLowerCase();
  let result: ExtractResult;
  if (lower.endsWith('.twb')) {
    result = extractFromXml(fs.readFileSync(abs, 'utf8'), path.basename(abs).replace(/\.twb$/i, ''));
  } else if (lower.endsWith('.twbx')) {
    const buf = fs.readFileSync(abs);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    result = extractFromTwbx(ab, path.basename(abs));
  } else {
    throw new Error(`Unsupported file type (expected .twbx or .twb): ${abs}`);
  }
  cache.set(abs, { mtimeMs: st.mtimeMs, size: st.size, result });
  return result;
}

const sqlCache = new Map<string, { mtimeMs: number; size: number; result: SqlExtractResult }>();

function loadSql(inputPath: string): SqlExtractResult {
  const abs = path.resolve(inputPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`File not found: ${abs}`);
  }
  const st = fs.statSync(abs);
  const hit = sqlCache.get(abs);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.result;

  const lower = abs.toLowerCase();
  let result: SqlExtractResult;
  if (lower.endsWith('.twb')) {
    result = extractSqlFromXml(fs.readFileSync(abs, 'utf8'), path.basename(abs).replace(/\.twb$/i, ''));
  } else if (lower.endsWith('.twbx')) {
    const buf = fs.readFileSync(abs);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    result = extractSqlFromTwbx(ab, path.basename(abs));
  } else {
    throw new Error(`Unsupported file type (expected .twbx or .twb): ${abs}`);
  }
  sqlCache.set(abs, { mtimeMs: st.mtimeMs, size: st.size, result });
  return result;
}

const filterCache = new Map<string, { mtimeMs: number; size: number; result: FilterExtractResult }>();

function loadFilters(inputPath: string): FilterExtractResult {
  const abs = path.resolve(inputPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`File not found: ${abs}`);
  }
  const st = fs.statSync(abs);
  const hit = filterCache.get(abs);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.result;

  const lower = abs.toLowerCase();
  let result: FilterExtractResult;
  if (lower.endsWith('.twb')) {
    result = extractFiltersFromXml(fs.readFileSync(abs, 'utf8'), path.basename(abs).replace(/\.twb$/i, ''));
  } else if (lower.endsWith('.twbx')) {
    const buf = fs.readFileSync(abs);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    result = extractFiltersFromTwbx(ab, path.basename(abs));
  } else {
    throw new Error(`Unsupported file type (expected .twbx or .twb): ${abs}`);
  }
  filterCache.set(abs, { mtimeMs: st.mtimeMs, size: st.size, result });
  return result;
}

const wsCache = new Map<string, { mtimeMs: number; size: number; result: WorksheetUsage[] }>();

function loadWorksheets(inputPath: string): WorksheetUsage[] {
  const abs = path.resolve(inputPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`File not found: ${abs}`);
  }
  const st = fs.statSync(abs);
  const hit = wsCache.get(abs);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.result;

  const lower = abs.toLowerCase();
  let result: WorksheetUsage[];
  if (lower.endsWith('.twb')) {
    result = extractWorksheetsFromXml(fs.readFileSync(abs, 'utf8'), path.basename(abs).replace(/\.twb$/i, ''));
  } else if (lower.endsWith('.twbx')) {
    const buf = fs.readFileSync(abs);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    result = extractWorksheetsFromTwbx(ab, path.basename(abs));
  } else {
    throw new Error(`Unsupported file type (expected .twbx or .twb): ${abs}`);
  }
  wsCache.set(abs, { mtimeMs: st.mtimeMs, size: st.size, result });
  return result;
}

// ── Field lookup helpers ───────────────────────────────────────────────────────

/** "[Profit Ratio]" / "profit ratio" → canonical comparable form. */
function norm(name: string): string {
  return name.trim().replace(/^\[|\]$/g, '').toLowerCase();
}

function findFields(r: ExtractResult, name: string): CalculatedField[] {
  const n = norm(name);
  return r.fields.filter((f) => norm(f.field_name) === n);
}

function isRawField(r: ExtractResult, name: string): boolean {
  const n = norm(name);
  return r.rawFields.some((f) => norm(f) === n);
}

function isParameter(r: ExtractResult, name: string): boolean {
  const n = norm(name);
  return r.parameters.some((p) => norm(p.name) === n);
}

interface TraceNode {
  field: string;
  kind: 'calculated' | 'lod' | 'table_calc' | 'raw' | 'parameter' | 'unknown';
  depends_on?: TraceNode[];
}

function traceUpstream(r: ExtractResult, name: string, seen: Set<string>, depth: number): TraceNode {
  const key = norm(name);
  const matches = findFields(r, name);
  const kind: TraceNode['kind'] = matches.length
    ? matches[0].field_type
    : isParameter(r, name)
      ? 'parameter'
      : isRawField(r, name)
        ? 'raw'
        : 'unknown';
  const node: TraceNode = { field: matches[0]?.field_name ?? name.replace(/^\[|\]$/g, ''), kind };
  if (!matches.length || depth <= 0 || seen.has(key)) return node;
  seen.add(key);
  const deps: TraceNode[] = [];
  for (const m of matches) {
    for (const ing of m.ingredients) deps.push(traceUpstream(r, ing, seen, depth - 1));
    for (const p of m.parameter_dependencies) deps.push({ field: p, kind: 'parameter' });
  }
  if (deps.length) node.depends_on = deps;
  return node;
}

/** Every calculated field whose ingredients or parameter deps include `name`. */
function directDependents(r: ExtractResult, name: string): CalculatedField[] {
  const n = norm(name);
  return r.fields.filter(
    (f) =>
      f.ingredients.some((i) => norm(i) === n) ||
      f.parameter_dependencies.some((p) => norm(p) === n),
  );
}

function traceDownstream(r: ExtractResult, name: string, seen: Set<string>): string[] {
  const out: string[] = [];
  const queue = [name];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const dep of directDependents(r, cur)) {
      const key = norm(dep.field_name);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(dep.field_name);
      queue.push(dep.field_name);
    }
  }
  return out;
}

// ── Tool plumbing ──────────────────────────────────────────────────────────────

function ok(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

function fail(err: unknown) {
  const msg =
    err instanceof TableauExtractionError
      ? `Not a readable Tableau workbook: ${err.message}`
      : err instanceof Error
        ? err.message
        : String(err);
  return { content: [{ type: 'text' as const, text: `Error: ${msg}` }], isError: true as const };
}

const pathArg = z
  .string()
  .describe('Absolute (or cwd-relative) path to a local Tableau workbook: .twbx or .twb');

const server = new McpServer({ name: 'tableau-lineage', version: VERSION });

server.registerTool(
  'analyze_workbook',
  {
    title: 'Analyze a Tableau workbook',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      'Parse a local Tableau workbook (.twbx or .twb) and return an overview: field counts, datasources, calculated-field names by type, parameter names, and raw fields. Parsing happens locally; the file is never uploaded. Start here, then use the other tools for details.',
    inputSchema: { path: pathArg },
  },
  async ({ path: p }) => {
    try {
      const r = loadWorkbook(p);
      const datasources = [...new Set(r.fields.map((f) => f.datasource))];
      return ok({
        workbook: r.fileLabel,
        stats: r.stats,
        datasources,
        calculated_fields: r.fields
          .filter((f) => f.field_type === 'calculated')
          .map((f) => f.field_name),
        lod_fields: r.fields.filter((f) => f.field_type === 'lod').map((f) => f.field_name),
        table_calcs: r.fields
          .filter((f) => f.field_type === 'table_calc')
          .map((f) => f.field_name),
        parameters: r.parameters.map((p2) => p2.name),
        raw_fields: r.rawFields,
      });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'list_calculated_fields',
  {
    title: 'List calculated fields with formulas',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      'List every calculated field in the workbook with its formula, type (calculated / LOD / table calc), datasource, and what it directly depends on. Optionally filter by a case-insensitive substring of the field name or formula.',
    inputSchema: {
      path: pathArg,
      filter: z
        .string()
        .optional()
        .describe('Optional case-insensitive substring to match against field names and formulas'),
    },
  },
  async ({ path: p, filter }) => {
    try {
      const r = loadWorkbook(p);
      const q = filter?.toLowerCase();
      const fields = r.fields
        .filter(
          (f) =>
            !q || f.field_name.toLowerCase().includes(q) || f.formula.toLowerCase().includes(q),
        )
        .map((f) => ({
          field_name: f.field_name,
          datasource: f.datasource,
          field_type: f.field_type,
          lod_type: f.lod_type,
          is_table_calc: f.is_table_calc,
          formula: f.formula,
          depends_on_fields: f.ingredients,
          depends_on_parameters: f.parameter_dependencies,
        }));
      return ok({ workbook: r.fileLabel, count: fields.length, fields });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'get_field',
  {
    title: 'Get one field in full detail',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      'Full detail for a single field by name (brackets optional, case-insensitive): formula, type, direct dependencies, and every field that directly uses it.',
    inputSchema: {
      path: pathArg,
      field: z.string().describe('Field name, e.g. "Profit Ratio" or "[Profit Ratio]"'),
    },
  },
  async ({ path: p, field }) => {
    try {
      const r = loadWorkbook(p);
      const matches = findFields(r, field);
      if (!matches.length) {
        if (isParameter(r, field)) {
          const prm = r.parameters.find((x) => norm(x.name) === norm(field))!;
          return ok({
            workbook: r.fileLabel,
            kind: 'parameter',
            parameter: prm,
            used_by: directDependents(r, field).map((f) => f.field_name),
          });
        }
        if (isRawField(r, field)) {
          return ok({
            workbook: r.fileLabel,
            kind: 'raw',
            field: field.replace(/^\[|\]$/g, ''),
            used_by: directDependents(r, field).map((f) => f.field_name),
          });
        }
        return fail(new Error(`No field, parameter, or raw column named "${field}" in ${r.fileLabel}`));
      }
      return ok({
        workbook: r.fileLabel,
        matches: matches.map((f) => ({
          ...f,
          used_by: directDependents(r, f.field_name).map((d) => d.field_name),
        })),
      });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'trace_dependencies',
  {
    title: 'Trace a field’s lineage',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      'Trace what a field is built from (upstream, recursive tree down to raw columns and parameters) and everything that would be affected if it changed (downstream, transitive). The impact-analysis tool: use before editing a calculation.',
    inputSchema: {
      path: pathArg,
      field: z.string().describe('Field name, e.g. "Profit Ratio" or "[Profit Ratio]"'),
      max_depth: z
        .number()
        .int()
        .min(1)
        .max(25)
        .optional()
        .describe('Maximum upstream recursion depth (default 10)'),
    },
  },
  async ({ path: p, field, max_depth }) => {
    try {
      const r = loadWorkbook(p);
      if (!findFields(r, field).length && !isParameter(r, field) && !isRawField(r, field)) {
        return fail(new Error(`No field, parameter, or raw column named "${field}" in ${r.fileLabel}`));
      }
      const upstream = traceUpstream(r, field, new Set(), max_depth ?? 10);
      const downstream = traceDownstream(r, field, new Set([norm(field)]));
      return ok({
        workbook: r.fileLabel,
        upstream,
        downstream_affected_fields: downstream,
        downstream_count: downstream.length,
      });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'list_parameters',
  {
    title: 'List parameters',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      'List every parameter in the workbook: current value, datatype, allowed values, and which calculated fields use each one.',
    inputSchema: { path: pathArg },
  },
  async ({ path: p }) => {
    try {
      const r = loadWorkbook(p);
      return ok({
        workbook: r.fileLabel,
        count: r.parameters.length,
        parameters: r.parameters.map((prm) => ({
          ...prm,
          used_by: directDependents(r, prm.name).map((f) => f.field_name),
        })),
      });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'get_lineage_graph',
  {
    title: 'Get the full lineage graph',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      'The complete dependency graph as JSON: one node per field/parameter (with type) and one directed edge per dependency (source feeds target). Suitable for rendering or graph analysis.',
    inputSchema: { path: pathArg },
  },
  async ({ path: p }) => {
    try {
      const r = loadWorkbook(p);
      const nodes = new Map<string, { id: string; type: string }>();
      for (const f of r.fields) nodes.set(norm(f.field_name), { id: f.field_name, type: f.field_type });
      for (const prm of r.parameters) {
        if (!nodes.has(norm(prm.name))) nodes.set(norm(prm.name), { id: prm.name, type: 'parameter' });
      }
      const edges: { source: string; target: string }[] = [];
      for (const f of r.fields) {
        for (const ing of f.ingredients) {
          if (!nodes.has(norm(ing))) nodes.set(norm(ing), { id: ing, type: isRawField(r, ing) ? 'raw' : 'unknown' });
          edges.push({ source: nodes.get(norm(ing))!.id, target: f.field_name });
        }
        for (const prm of f.parameter_dependencies) {
          if (!nodes.has(norm(prm))) nodes.set(norm(prm), { id: prm, type: 'parameter' });
          edges.push({ source: nodes.get(norm(prm))!.id, target: f.field_name });
        }
      }
      return ok({
        workbook: r.fileLabel,
        node_count: nodes.size,
        edge_count: edges.length,
        nodes: [...nodes.values()],
        edges,
      });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'list_sql_queries',
  {
    title: 'List the SQL stored in the workbook',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      'Extract every SQL statement the workbook contains: Custom SQL relations (with the full query text), Initial SQL run when a connection opens, stored-procedure references with their parameters, and RAWSQL_* calculated fields. Each entry names the datasource and the database connection (class, server, dbname) it targets. Note: queries Tableau auto-generates at runtime for live connections are not stored in the file, so they cannot be extracted.',
    inputSchema: { path: pathArg },
  },
  async ({ path: p }) => {
    try {
      const r = loadSql(p);
      return ok({
        workbook: r.fileLabel,
        has_sql: r.has_sql,
        summary: {
          custom_sql_queries: r.custom_sql.length,
          initial_sql_statements: r.initial_sql.length,
          stored_procedures: r.stored_procedures.length,
          rawsql_calculations: r.rawsql_calculations.length,
        },
        custom_sql: r.custom_sql,
        initial_sql: r.initial_sql,
        stored_procedures: r.stored_procedures,
        rawsql_calculations: r.rawsql_calculations,
        note: r.has_sql
          ? undefined
          : 'No stored SQL found. This workbook likely uses direct table relations or extracts; runtime-generated queries for live connections are never stored in the file.',
      });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'list_filters',
  {
    title: 'List the filters in the workbook',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      'Every filter in the workbook, deduplicated across worksheets: the field it acts on (caption-resolved), filter kind (categorical / quantitative / relative-date), whether it is a context filter, which worksheets use it, selected member values when stored, and quantitative ranges. Includes a by_worksheet grouping and the distinct list of fields driving any filter. Data-source filters are marked "(data source filter)".',
    inputSchema: { path: pathArg },
  },
  async ({ path: p }) => {
    try {
      const r = loadFilters(p);
      const byWorksheet: Record<string, { field: string; kind: string; is_context: boolean }[]> = {};
      for (const flt of r.filters) {
        for (const ws of flt.worksheets) {
          (byWorksheet[ws] ??= []).push({ field: flt.field, kind: flt.kind, is_context: flt.is_context });
        }
      }
      return ok({
        workbook: r.fileLabel,
        count: r.count,
        fields_used: r.fields_used,
        filters: r.filters,
        by_worksheet: byWorksheet,
        note: r.count === 0 ? 'No filters found in this workbook.' : undefined,
      });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  'list_worksheets',
  {
    title: 'List worksheets with their fields and filters',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      'Every worksheet in the workbook with the fields it uses (caption-resolved, from its datasource dependencies) and the filters it applies (field, kind, context status). The per-sheet view of the workbook: use it to answer "what does this sheet depend on?" or "where is this field actually displayed?".',
    inputSchema: { path: pathArg },
  },
  async ({ path: p }) => {
    try {
      const ws = loadWorksheets(p);
      return ok({
        count: ws.length,
        worksheets: ws,
        note: ws.length === 0 ? 'No worksheets found in this workbook.' : undefined,
      });
    } catch (e) {
      return fail(e);
    }
  },
);


/**
 * Everything the diff needs about one workbook. Each optional extractor is
 * guarded: a workbook with no dashboards or no SQL still diffs on the rest.
 */
function loadSnapshot(inputPath: string): WorkbookSnapshot {
  const abs = path.resolve(inputPath);
  if (!fs.existsSync(abs)) throw new Error(`File not found: ${abs}`);
  const isTwb = abs.toLowerCase().endsWith('.twb');
  const label = path.basename(abs).replace(/\.twbx?$/i, '');

  const result = loadWorkbook(abs);
  try {
    result.worksheets = loadWorksheets(abs);
  } catch {
    result.worksheets = [];
  }

  const safe = <T,>(fn: () => T): T | null => {
    try {
      return fn();
    } catch {
      return null;
    }
  };
  const readXml = () => fs.readFileSync(abs, 'utf8');
  const readBuf = () => {
    const b = fs.readFileSync(abs);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  };

  return {
    label,
    result,
    filters: safe(() => loadFilters(abs)),
    sql: safe(() => loadSql(abs)),
    dashboards: safe(() =>
      isTwb ? extractDashboardsFromXml(readXml(), label) : extractDashboardsFromTwbx(readBuf(), label),
    ),
    provenance: safe(() =>
      isTwb ? extractProvenanceFromXml(readXml(), label) : extractProvenanceFromTwbx(readBuf(), label),
    ),
  };
}

server.registerTool(
  'diff_workbooks',
  {
    title: 'Compare two workbook versions',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      'Semantic diff between two Tableau workbooks: calculations added, removed, renamed or edited (with the downstream fields each edit affects), plus changed parameters, filters, worksheets, dashboards, data sources and stored SQL. Formula reformatting is ignored, and a field that disappears while an identical formula appears under a new name is reported as a rename. Use this for release notes, code review of a workbook change, or answering "what changed and what does it break?".',
    inputSchema: {
      before: z.string().describe('Path to the earlier .twbx or .twb'),
      after: z.string().describe('Path to the later .twbx or .twb'),
    },
  },
  async ({ before, after }) => {
    try {
      const diff = diffWorkbooks(loadSnapshot(before), loadSnapshot(after));
      return ok(diff);
    } catch (e) {
      return fail(e);
    }
  },
);


server.registerTool(
  'audit_workbook',
  {
    title: 'Audit a workbook for dead weight and performance',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      'Find what is wrong with a workbook: fields and parameters nothing uses (each with a confidence level and the reason), duplicate calculations (identical formulas under different names, and the more dangerous same-name-different-formula case), and performance findings (heavy LODs, nested calculations, deep calculation chains, non-fixed dashboard sizing, live connections, and more). Use it before a cleanup, a migration, or a workbook review. Unused fields are reported with confidence rather than as certainties, because a field can be referenced in ways a file cannot show.',
    inputSchema: { path: pathArg },
  },
  async ({ path: p }) => {
    try {
      const result = loadWorkbook(p);
      try {
        result.worksheets = loadWorksheets(p);
      } catch {
        result.worksheets = [];
      }
      const snap = loadSnapshot(p);
      const audit = auditWorkbook({
        result,
        filters: snap.filters,
        sql: snap.sql,
        dashboards: snap.dashboards,
        provenance: snap.provenance,
      });
      return ok({
        workbook: result.fileLabel,
        dead_weight_pct: audit.dead_weight_pct,
        unused_count: audit.dead.length,
        unused_by_confidence: audit.dead_by_confidence,
        unused: audit.dead,
        duplicates: audit.duplicates,
        performance_by_severity: audit.lint_by_severity,
        performance: audit.lint,
        limited: audit.limited,
        limitations: audit.limitations,
      });
    } catch (e) {
      return fail(e);
    }
  },
);


// ── Layout, chart specs and migration (cached by path + mtime + size) ──────────

interface XmlEntry {
  mtimeMs: number;
  size: number;
  abs: string;
  label: string;
  xml: string;
  memo: Map<string, unknown>;
}

const xmlCache = new Map<string, XmlEntry>();

/** The workbook XML text for a path. One read per file version; derived results hang off the entry. */
function loadXml(inputPath: string): XmlEntry {
  const abs = path.resolve(inputPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`File not found: ${abs}`);
  }
  const st = fs.statSync(abs);
  const hit = xmlCache.get(abs);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit;

  const lower = abs.toLowerCase();
  let xml: string;
  if (lower.endsWith('.twb')) {
    if (st.size > MAX_TWB_BYTES) {
      throw new Error(`The workbook is larger than ${Math.round(MAX_TWB_BYTES / (1024 * 1024))} MB, which is too large to parse: ${abs}`);
    }
    xml = cleanXmlText(fs.readFileSync(abs, 'utf8'));
  } else if (lower.endsWith('.twbx')) {
    const buf = fs.readFileSync(abs);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    xml = readTwbXml(ab);
  } else {
    throw new Error(`Unsupported file type (expected .twbx or .twb): ${abs}`);
  }
  const entry: XmlEntry = { mtimeMs: st.mtimeMs, size: st.size, abs, label: path.basename(abs), xml, memo: new Map() };
  xmlCache.set(abs, entry);
  return entry;
}

function memo<T>(e: XmlEntry, key: string, make: () => T): T {
  if (e.memo.has(key)) return e.memo.get(key) as T;
  const v = make();
  e.memo.set(key, v);
  return v;
}

const getLayout = (e: XmlEntry): WorkbookLayout => memo(e, 'layout', () => extractLayoutFromXml(e.xml, e.label));
const getSpecs = (e: XmlEntry): WorksheetSpec[] => memo(e, 'specs', () => extractWorksheetSpecsFromXml(e.xml, e.label));
const getThumbs = (e: XmlEntry): WorkbookThumbnail[] => memo(e, 'thumbs', () => extractThumbnailsFromXml(e.xml));

function getBriefInput(e: XmlEntry): BriefInput {
  return memo(e, 'brief-input', () => {
    const layout = getLayout(e);
    let workbook: ExtractResult | null = null;
    try {
      workbook = extractFromXml(e.xml, e.label);
    } catch (err) {
      // The calculation extractor rejects a workbook with no calculated fields.
      if (!(err instanceof TableauExtractionError)) throw err;
    }
    let sql: SqlExtractResult | null = null;
    try {
      sql = extractSqlFromXml(e.xml, e.label);
    } catch (err) {
      if (!(err instanceof TableauExtractionError)) throw err;
    }
    return {
      fileLabel: e.label,
      layout,
      specs: getSpecs(e),
      interactions: extractInteractionsFromXml(e.xml, layout),
      dataModel: extractDataModelFromXml(e.xml),
      workbook,
      sql,
    };
  });
}

/** Names for an error message: at most 30, one line each, clipped. */
function nameList(names: string[]): string {
  const clean = (n: string) => {
    const one = n.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').trim();
    return `"${one.length > 80 ? one.slice(0, 80) + '...' : one}"`;
  };
  const shown = names.slice(0, 30).map(clean).join(', ');
  return names.length > 30 ? `${shown}, and ${names.length - 30} more` : shown || '(none)';
}

function pickByName<T extends { name: string }>(items: T[], wanted: string, what: string): T {
  const w = wanted.trim();
  const exact = items.find((i) => i.name === w);
  if (exact) return exact;
  const loose = items.filter((i) => i.name.toLowerCase() === w.toLowerCase());
  if (loose.length === 1) return loose[0];
  throw new Error(`No ${what} is named ${nameList([wanted])}. The ${what}s are: ${nameList(items.map((i) => i.name))}.`);
}

function objectJson(o: LayoutObject, arranged: boolean) {
  const clip = (t: string | null, n: number) => (t !== null && t.length > n ? t.slice(0, n) + '...' : t);
  return {
    slot: o.slot,
    id: o.id,
    kind: o.kind,
    label: o.label,
    order: o.order,
    floating: o.floating,
    hidden: o.hidden,
    ...(arranged ? { px: o.px, pct: o.pct, col12: o.col12 } : {}),
    fixedSize: o.fixedSize,
    parentId: o.parentId,
    path: o.path,
    sheet: o.sheet,
    field: o.field,
    control: o.control,
    controlLabel: o.controlLabel,
    legend: o.legend,
    text: clip(o.text, 500),
    image: o.image,
    url: o.url,
    button: o.button,
    showTitle: o.showTitle,
    showCaption: o.showCaption,
    fit: o.fit,
    visibleWhen: o.visibleWhen,
    options: o.options,
  };
}

function containerJson(c: LayoutContainer, arranged: boolean) {
  return {
    id: c.id,
    flow: c.flow,
    parentId: c.parentId,
    depth: c.depth,
    floating: c.floating,
    hidden: c.hidden,
    distributeEvenly: c.distributeEvenly,
    fixedSize: c.fixedSize,
    visibleWhen: c.visibleWhen,
    ...(arranged ? { px: c.px } : {}),
  };
}

function variantJson(v: LayoutVariant, arranged: boolean) {
  return {
    canvas: v.canvas,
    objects: v.objects.map((o) => objectJson(o, arranged)),
    containerTree: v.tree,
    containers: v.containers.map((c) => containerJson(c, arranged)),
    diagnostics: v.diagnostics,
  };
}

const MAX_IMAGE_BASE64 = 400000;

server.registerTool(
  'list_dashboards',
  {
    title: 'List dashboards for a rebuild',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      'Every dashboard in the workbook with its canvas size, object counts by kind, the worksheets on it, how many objects float or are hidden, its phone and tablet layouts (and whether each is a stack or has stored boxes), and whether it is a story. Also lists worksheets that sit on no dashboard. The starting point for rebuilding a dashboard as a coded app: call it first, then get_dashboard_layout, get_worksheet_spec or get_migration_brief. It reads the structure stored in the file, not rendered pixels.',
    inputSchema: { path: pathArg },
  },
  async ({ path: p }) => {
    try {
      const e = loadXml(p);
      const layout = getLayout(e);
      return ok({
        workbook: e.label,
        dashboardCount: layout.dashboards.length,
        dashboards: layout.dashboards.map((d) => ({
          name: d.name,
          isStory: d.isStory,
          canvas: d.canvas,
          objectCounts: d.diagnostics.counts,
          visibleObjects: d.objects.filter((o) => !o.hidden).length,
          floatingObjects: d.objects.filter((o) => o.floating).length,
          hiddenObjects: d.objects.filter((o) => o.hidden).length,
          worksheets: d.worksheets,
          deviceLayouts: d.devices.map((v) => ({ name: v.name, arrangement: v.arrangement, autoGenerated: v.autoGenerated })),
          storyPoints: d.isStory ? d.storyPoints.length : undefined,
        })),
        worksheetsOnNoDashboard: layout.orphanWorksheets,
        hint: 'Call get_migration_brief for one Markdown document that covers a whole dashboard, or get_dashboard_layout and get_worksheet_spec for the parts.',
      });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'get_dashboard_layout',
  {
    title: 'Get the exact layout of a dashboard',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      'The position and size of every object on one dashboard (charts, filters, parameter controls, legends, text, images, buttons) in pixels and percentages, which objects float, hidden objects, the container nesting, a text wireframe, and the thumbnail image the workbook embeds for the dashboard when it has one. Each object carries a stable slot id to put on the matching element in the rebuilt app. device selects a phone or tablet layout by name: an automatic stack layout returns the stacking order and fixed heights, because positions are not stored for it. Reads stored structure, not rendered pixels, so colours, fonts and number formats are not covered. dashboard may be left out when the workbook has exactly one.',
    inputSchema: {
      path: pathArg,
      dashboard: z.string().optional().describe('Dashboard name. Optional when the workbook has exactly one.'),
      device: z.string().optional().describe('Phone or tablet layout name, as listed by list_dashboards. Omit for the default layout.'),
    },
  },
  async ({ path: p, dashboard, device }) => {
    try {
      const e = loadXml(p);
      const dash: DashboardLayout = resolveDashboard(getLayout(e), dashboard);
      let variant: LayoutVariant = dash;
      let dev: DeviceLayout | null = null;
      if (device !== undefined && device.trim() !== '') {
        if (dash.devices.length === 0) {
          throw new Error(`Dashboard ${nameList([dash.name])} has no phone or tablet layouts.`);
        }
        dev = pickByName(dash.devices, device, 'device layout');
        variant = dev;
      }
      const stacked = dev !== null && dev.arrangement === 'stack';
      const body = variantJson(variant, !stacked);
      const thumb = getThumbs(e).find((t) => t.name === dash.name) ?? null;
      let thumbnailNote: string;
      let image: { type: 'image'; data: string; mimeType: string } | null = null;
      if (dev !== null) thumbnailNote = 'The embedded thumbnail shows the default layout, so it is not attached for a device layout.';
      else if (!thumb) thumbnailNote = 'The workbook has no embedded thumbnail for this dashboard.';
      else if (thumb.base64.length > MAX_IMAGE_BASE64) thumbnailNote = `A thumbnail exists but was left out because it is larger than ${MAX_IMAGE_BASE64} characters of base64.`;
      else {
        thumbnailNote = 'The embedded thumbnail is attached as an image block after the wireframe. It is the picture Tableau saved with the file and may be out of date.';
        image = { type: 'image', data: thumb.base64, mimeType: thumb.mimeType };
      }
      const info = {
        workbook: e.label,
        dashboard: dash.name,
        isStory: dash.isStory,
        device: dev ? { name: dev.name, arrangement: dev.arrangement, autoGenerated: dev.autoGenerated } : null,
        ...(stacked && dev
          ? {
              positionsNote:
                'This device layout is an automatic stack. Positions are not stored for it, so no px or pct boxes are given. Place the objects one under another in the order of "stack"; heightPx is null when the object sizes itself.',
              stack: dev.stack,
            }
          : {}),
        ...(dash.isStory ? { storyPoints: dash.storyPoints } : {}),
        visibleObjects: variant.objects.filter((o) => !o.hidden).length,
        hiddenObjects: variant.objects.filter((o) => o.hidden).length,
        floatingObjects: variant.objects.filter((o) => o.floating).length,
        ...body,
        thumbnail: thumbnailNote,
      };
      let wire: string;
      if (stacked && dev) {
        wire = [
          `${dash.name} (${dev.name}, stacked, top to bottom)`,
          ...dev.stack.map((s, i) => `${i + 1}. ${s.slot}${s.heightPx !== null ? ` (height ${s.heightPx}px)` : ''}`),
        ].join('\n');
      } else {
        wire = renderWireframeText(variant, { title: dev ? `${dash.name} (${dev.name})` : dash.name });
      }
      const content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> = [
        { type: 'text', text: JSON.stringify(info, null, 2) },
        { type: 'text', text: wire },
      ];
      if (image) content.push(image);
      return { content };
    } catch (err) {
      return fail(err);
    }
  },
);

function specJson(s: WorksheetSpec) {
  const markIsAutomatic = s.mark.toLowerCase() === 'automatic';
  return {
    name: s.name,
    title: s.title,
    caption: s.caption,
    datasources: s.datasources,
    mark: s.mark,
    rows: s.rows,
    columns: s.cols,
    panes: s.panes,
    measureValues: s.measureValues,
    dualAxis: s.dualAxis,
    fit: s.fit,
    filters: s.filters,
    sorts: s.sorts,
    referenceLines: s.panes.flatMap((pn) => pn.referenceLines),
    inferredChartType: {
      type: s.chartGuess.type,
      reason: s.chartGuess.reason,
      confidence: markIsAutomatic ? 'low' : 'medium',
      confidenceBasis: markIsAutomatic
        ? 'The mark type is Automatic, so the chart type is inferred from the shelves alone.'
        : 'The mark type is stored in the file; the chart type is still an inference from the mark and the shelves.',
    },
    dashboards: s.dashboards,
    notes: s.notes,
  };
}

server.registerTool(
  'get_worksheet_spec',
  {
    title: 'Get how a chart is built',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      'How a worksheet (chart) is built: mark type, what is on rows and columns, the colour, size, label, detail and tooltip encodings, sorts, filters, reference lines, and an inferred chart type with its confidence. Give worksheet for one sheet, dashboard for every sheet on that dashboard in reading order, or neither for a summary row per worksheet. The chart type is inferred, especially when the mark type is Automatic. Colours, fonts, number formats and tooltip text are not covered.',
    inputSchema: {
      path: pathArg,
      worksheet: z.string().optional().describe('Worksheet name.'),
      dashboard: z.string().optional().describe('Dashboard name: returns the specs of its worksheets in reading order.'),
    },
  },
  async ({ path: p, worksheet, dashboard }) => {
    try {
      const e = loadXml(p);
      const specs = getSpecs(e);
      const hasWs = worksheet !== undefined && worksheet.trim() !== '';
      const hasDash = dashboard !== undefined && dashboard.trim() !== '';
      if (hasWs) {
        const spec = pickByName(specs, worksheet, 'worksheet');
        if (hasDash) {
          const dash = resolveDashboard(getLayout(e), dashboard);
          if (!dash.worksheets.includes(spec.name)) {
            throw new Error(`Worksheet ${nameList([spec.name])} is not on dashboard ${nameList([dash.name])}. Its worksheets are: ${nameList(dash.worksheets)}.`);
          }
        }
        return ok({ workbook: e.label, worksheet: specJson(spec) });
      }
      if (hasDash) {
        const dash = resolveDashboard(getLayout(e), dashboard);
        const byName = new Map(specs.map((s) => [s.name, s]));
        const found = dash.worksheets.map((n) => byName.get(n)).filter((s): s is WorksheetSpec => s !== undefined);
        return ok({
          workbook: e.label,
          dashboard: dash.name,
          worksheetCount: found.length,
          worksheets: found.map(specJson),
        });
      }
      return ok({
        workbook: e.label,
        worksheetCount: specs.length,
        worksheets: specs.map((s) => {
          const j = specJson(s);
          return {
            name: s.name,
            mark: s.mark,
            inferredChartType: j.inferredChartType.type,
            confidence: j.inferredChartType.confidence,
            dashboards: s.dashboards,
          };
        }),
        hint: 'Pass worksheet or dashboard to get the full spec.',
      });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'get_migration_brief',
  {
    title: 'Get a migration brief for rebuilding a dashboard',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      'One Markdown document for rebuilding a dashboard as a coded app: layout, chart specs, filters and parameters, interactions, the calculations the dashboard uses, the data model, starter code with one slot per object, and a checklist. framework: streamlit (default), dash, react, html or none. platform: databricks-apps (default) or none. The workbook is not converted automatically: the brief is the specification and the starter code has TODO markers for a person or an AI assistant to fill in. It reads stored structure, not rendered pixels, so colours, fonts, number formats and tooltip text are not covered, and chart types are inferred. dashboard may be left out when the workbook has exactly one.',
    inputSchema: {
      path: pathArg,
      dashboard: z.string().optional().describe('Dashboard name. Optional when the workbook has exactly one.'),
      framework: z.enum(['streamlit', 'dash', 'react', 'html', 'none']).default('streamlit').describe('Framework for the starter code. none leaves the starter code out.'),
      platform: z.enum(['databricks-apps', 'none']).default('databricks-apps').describe('Deployment platform notes to include.'),
    },
  },
  async ({ path: p, dashboard, framework, platform }) => {
    try {
      const e = loadXml(p);
      const input = getBriefInput(e);
      const brief = buildMigrationBrief(input, dashboard ?? null, { framework, platform });
      return { content: [{ type: 'text' as const, text: brief.markdown }] };
    } catch (err) {
      return fail(err);
    }
  },
);

// check_migration: bounded, read-only walk of the rebuilt app's source folder.

const SCAN_EXTENSIONS = new Set(['.py', '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.html', '.htm', '.vue', '.svelte']);
const SKIP_DIRS = new Set(['node_modules', '.git', '.venv', 'venv', 'env', '__pycache__', 'dist', 'build', '.next', '.databricks', '.cache']);
const MAX_SCAN_FILES = 400;
const MAX_SCAN_FILE_BYTES = 1024 * 1024;
const MAX_SCAN_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_SCAN_DEPTH = 12;
const MAX_WALK_ENTRIES = 50000;

interface SkipLog {
  count: number;
  examples: string[];
}

interface ScanResult {
  files: CheckFile[];
  skipped: Record<string, SkipLog>;
  walkTruncated: boolean;
}

function scanApp(root: string): ScanResult {
  const files: CheckFile[] = [];
  const skipped: Record<string, SkipLog> = {};
  let total = 0;
  let seen = 0;
  let walkTruncated = false;
  const skip = (reason: string, rel: string) => {
    const s = (skipped[reason] ??= { count: 0, examples: [] });
    s.count++;
    if (s.examples.length < 10) s.examples.push(rel);
  };
  const rootStat = fs.lstatSync(root);
  const rootRel = path.basename(root);
  if (rootStat.isSymbolicLink()) throw new Error(`app_path is a symbolic link, which is not followed: ${root}`);

  const visitFile = (abs: string, rel: string, size: number) => {
    if (!SCAN_EXTENSIONS.has(path.extname(abs).toLowerCase())) return skip('file-type-not-read', rel);
    if (size > MAX_SCAN_FILE_BYTES) return skip('file-over-1MB', rel);
    if (files.length >= MAX_SCAN_FILES) return skip('over-400-file-limit', rel);
    if (total + size > MAX_SCAN_TOTAL_BYTES) return skip('over-8MB-total-limit', rel);
    let buf: Buffer;
    try {
      buf = fs.readFileSync(abs);
    } catch {
      return skip('unreadable', rel);
    }
    if (buf.includes(0)) return skip('binary-content', rel);
    total += buf.length;
    files.push({ path: rel, text: buf.toString('utf8') });
  };

  if (rootStat.isFile()) {
    visitFile(root, rootRel, rootStat.size);
    return { files, skipped, walkTruncated };
  }
  if (!rootStat.isDirectory()) throw new Error(`app_path is neither a file nor a folder: ${root}`);

  const walk = (dir: string, relDir: string, depth: number) => {
    let names: string[];
    try {
      names = fs.readdirSync(dir).sort();
    } catch {
      return skip('unreadable', relDir || '.');
    }
    for (const name of names) {
      if (++seen > MAX_WALK_ENTRIES) {
        walkTruncated = true;
        return;
      }
      const abs = path.join(dir, name);
      const rel = relDir ? `${relDir}/${name}` : name;
      let st: fs.Stats;
      try {
        st = fs.lstatSync(abs);
      } catch {
        skip('unreadable', rel);
        continue;
      }
      if (st.isSymbolicLink()) skip('symbolic-link', rel);
      else if (st.isDirectory()) {
        if (SKIP_DIRS.has(name)) skip('skipped-folder', rel);
        else if (name.startsWith('.')) skip('hidden-folder', rel);
        else if (depth >= MAX_SCAN_DEPTH) skip('deeper-than-12-levels', rel);
        else walk(abs, rel, depth + 1);
      } else if (st.isFile()) {
        if (name.startsWith('.')) skip('hidden-file', rel);
        else visitFile(abs, rel, st.size);
      } else skip('not-a-regular-file', rel);
      if (walkTruncated) return;
    }
  };
  walk(root, '', 0);
  return { files, skipped, walkTruncated };
}

server.registerTool(
  'check_migration',
  {
    title: 'Check a rebuilt app against a dashboard',
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      'Compares the source folder of a rebuilt app with a dashboard and reports, for each object, whether it is placed (its slot id is in the code and the TODO marker is gone), still marked to do, or missing. Returns ids, labels, statuses and file:line locations, never file contents. It reads .py, .js, .jsx, .mjs, .cjs, .ts, .tsx, .html, .htm, .vue and .svelte files only (skips node_modules, hidden folders, build output and symbolic links; at most 400 files, 1 MB each, 8 MB total) and lists what it skipped. It does not run the app. "Placed" proves an id is present in the code, not that the chart shows the right data or looks right. Run it after get_migration_brief, once the app has been started. dashboard may be left out when the workbook has exactly one.',
    inputSchema: {
      path: pathArg,
      dashboard: z.string().optional().describe('Dashboard name. Optional when the workbook has exactly one.'),
      app_path: z.string().describe('Path to the rebuilt app: a source file or a folder on this computer.'),
    },
  },
  async ({ path: p, dashboard, app_path }) => {
    try {
      const e = loadXml(p);
      const input = getBriefInput(e);
      const dash = resolveDashboard(input.layout, dashboard ?? null);
      const root = path.resolve(app_path);
      if (!fs.existsSync(root)) throw new Error(`app_path not found: ${root}`);
      const manifest = buildManifest(input, dash.name);
      const scan = scanApp(root);
      const result = checkMigration(manifest, scan.files);
      return ok({
        workbook: e.label,
        appPath: root,
        ...result,
        scanned: scan.files.map((f) => f.path),
        skipped: scan.skipped,
        ...(scan.walkTruncated ? { walkNote: `The folder walk stopped after ${MAX_WALK_ENTRIES} entries, so some files were not looked at.` } : {}),
      });
    } catch (err) {
      return fail(err);
    }
  },
);

// ── Start ──────────────────────────────────────────────────────────────────────

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`tableau-lineage-mcp v${VERSION} ready (stdio). Workbooks are parsed locally; nothing is uploaded.`);
