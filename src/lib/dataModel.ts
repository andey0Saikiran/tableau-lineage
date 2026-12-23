// The tables, joins, unions and relationships behind each data source, read
// from the connection's <relation> tree and from the newer logical model
// (object-graph). A published data source keeps its tables on the server, so
// nothing is listed for it.

import { isTopLevelDatasource, readTwbXml, tableNamesIn } from './extractor';
import type { DataColumn, DataJoin, DataModel, DataRelationship, DataTable, DatasourceModel } from './layoutTypes';
import {
  attr,
  childElements,
  descendants,
  firstChild,
  hasAncestor,
  parseRoot,
  PARAMETERS_DATASOURCE,
  plainText,
  stripBrackets,
  TABLE_OBJECT,
} from './xmlHelpers';

const MAX_ITEMS = 200;
const MAX_TEXT = 500;
const MAX_DEPTH = 40;
const MAX_NOTE_NAMES = 5;
const MAX_COLUMNS = 5000;
const MAX_ALIASES = 200;
const MAX_STUBS = 200000;

function clip(s: string): string {
  return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) : s;
}

/**
 * Render a join or relationship condition. Leaves hold the text in "op"
 * ("[Orders].[id]"); inner nodes hold an operator and two or more operands.
 * Returns null when the tree is not in a form we can read.
 */
function renderExpression(el: Element, top: boolean, depth: number): string | null {
  if (depth > 20) return null;
  const op = attr(el, 'op');
  if (op == null || op === '') return null;
  const kids = childElements(el, 'expression');
  if (kids.length === 0) return op;
  const parts: string[] = [];
  for (const k of kids) {
    const r = renderExpression(k, false, depth + 1);
    if (r == null) return null;
    parts.push(r);
  }
  const text = parts.length === 1 ? `${op} ${parts[0]}` : parts.join(` ${op} `);
  const isLogic = op === 'AND' || op === 'OR';
  return !top && isLogic && parts.length > 1 ? `(${text})` : text;
}

function renderCondition(holder: Element | null): string | null {
  if (!holder) return null;
  const expr = firstChild(holder, 'expression');
  if (!expr) return null;
  const text = renderExpression(expr, true, 0);
  return text ? clip(text) : null;
}

interface Collector {
  tables: DataTable[];
  joins: DataJoin[];
  unions: string[];
  extraTables: number;
  extraJoins: number;
  connections: Map<string, string>;
}

function addTable(c: Collector, t: DataTable): void {
  if (c.tables.some((x) => x.name === t.name)) return;
  if (c.tables.length >= MAX_ITEMS) {
    c.extraTables++;
    return;
  }
  c.tables.push(t);
}

/** Walks one <relation> and returns the table names under it. */
function walk(rel: Element, c: Collector, depth: number): string[] {
  if (depth > MAX_DEPTH) return [];
  const type = attr(rel, 'type');
  const kids = childElements(rel, 'relation');
  if (type === 'table') {
    const physical = attr(rel, 'table');
    const name = clip(attr(rel, 'name') || physical || '');
    if (!name) return [];
    const link = attr(rel, 'connection');
    addTable(c, {
      name,
      physical: physical ? clip(physical) : null,
      connection: link ? c.connections.get(link) ?? null : null,
      customSql: false,
    });
    return [name];
  }
  if (type === 'text') {
    const name = clip(attr(rel, 'name') || 'Custom SQL Query');
    const link = attr(rel, 'connection');
    addTable(c, { name, physical: null, connection: link ? c.connections.get(link) ?? null : null, customSql: true });
    return [name];
  }
  const names: string[] = [];
  for (const k of kids) for (const n of walk(k, c, depth + 1)) if (!names.includes(n)) names.push(n);
  if (type === 'join') {
    if (c.joins.length >= MAX_ITEMS) c.extraJoins++;
    else {
      c.joins.push({ type: attr(rel, 'join'), on: renderCondition(firstChild(rel, 'clause')), tables: names });
    }
  } else if (type === 'union') {
    for (const n of names) if (!c.unions.includes(n)) c.unions.push(n);
  }
  return names;
}

/** Names of the tables and queries under one relation, as `walk` names them. Adds nothing to the model. */
function tableNamesUnder(rel: Element, depth = 0, out: string[] = []): string[] {
  if (depth > MAX_DEPTH || out.length >= MAX_ITEMS) return out;
  const type = attr(rel, 'type');
  if (type === 'table' || type === 'text') {
    const name = clip(type === 'table' ? attr(rel, 'name') || attr(rel, 'table') || '' : attr(rel, 'name') || 'Custom SQL Query');
    if (name && !out.includes(name)) out.push(name);
    return out;
  }
  for (const k of childElements(rel, 'relation')) tableNamesUnder(k, depth + 1, out);
  return out;
}

/**
 * The object-graphs of a data source. Tableau writes one as a child of the data source. One that
 * stands inside another is read with the outer one, so every element is read once however deep
 * the nesting.
 */
function objectGraphsOf(ds: Element): Element[] {
  return descendants(ds, 'object-graph').filter((g) => !hasAncestor(g, 'object-graph', ds));
}

/**
 * The logical tables of one data source, by the id the file gives them, each with the name of the
 * table it holds (its own caption when it holds several). An extract of such a data source stores
 * a column's table as that id, which ends in a 32-character code.
 */
function tablesByObjectId(ds: Element): Map<string, string> {
  const out = new Map<string, string>();
  for (const graph of objectGraphsOf(ds)) {
    for (const obj of descendants(graph, 'object')) {
      const id = attr(obj, 'id');
      if (!id || out.has(id) || out.size >= MAX_ITEMS) continue;
      const props = firstChild(obj, 'properties');
      const rel = props ? firstChild(props, 'relation') : null;
      const held = rel ? tableNamesUnder(rel) : [];
      const name = held.length === 1 ? held[0] : attr(obj, 'caption');
      if (name) out.set(id, clip(name));
    }
  }
  return out;
}

function namedConnections(conn: Element): Map<string, string> {
  const out = new Map<string, string>();
  for (const block of childElements(conn, 'named-connections')) {
    for (const nc of childElements(block, 'named-connection')) {
      const name = attr(nc, 'name');
      if (!name) continue;
      const inner = firstChild(nc, 'connection');
      const label = attr(nc, 'caption') || (inner ? attr(inner, 'class') : null);
      if (label) out.set(name, clip(label));
    }
  }
  return out;
}

function readObjectGraphs(ds: Element, c: Collector, relationships: DataRelationship[], notes: string[]): void {
  let extraRel = 0;
  let unknownEnds = 0;
  for (const graph of objectGraphsOf(ds)) {
    const captions = new Map<string, string>();
    for (const obj of descendants(graph, 'object')) {
      const id = attr(obj, 'id');
      const props = firstChild(obj, 'properties');
      const rel = props ? firstChild(props, 'relation') : null;
      const caption = attr(obj, 'caption') || (rel ? attr(rel, 'name') || attr(rel, 'table') : null);
      if (!caption) continue;
      const name = clip(caption);
      if (id) captions.set(id, name);
      // The connection's own relation tree has already listed the tables this logical table holds,
      // under the names the column list and the join clauses use. What the object adds is the name
      // Tableau shows for the logical table. It goes on those entries; a second entry for the same
      // table would read as a second table.
      const held = rel ? tableNamesUnder(rel).map((n) => c.tables.find((t) => t.name === n)) : [];
      const known = held.filter((t): t is DataTable => t !== undefined);
      if (known.length > 0) {
        for (const t of known) if (t.name !== name && t.logicalTable === undefined) t.logicalTable = name;
        continue;
      }
      const link = rel ? attr(rel, 'connection') : null;
      const physical = rel ? attr(rel, 'table') : null;
      addTable(c, {
        name,
        physical: physical ? clip(physical) : null,
        connection: link ? c.connections.get(link) ?? null : null,
        customSql: rel ? attr(rel, 'type') === 'text' : false,
      });
    }
    for (const r of descendants(graph, 'relationship')) {
      const a = firstChild(r, 'first-end-point');
      const b = firstChild(r, 'second-end-point');
      const left = a ? captions.get(attr(a, 'object-id') ?? '') : undefined;
      const right = b ? captions.get(attr(b, 'object-id') ?? '') : undefined;
      if (!left || !right) {
        unknownEnds++;
        continue;
      }
      const on = renderCondition(r);
      if (relationships.some((x) => x.left === left && x.right === right && x.on === on)) continue;
      if (relationships.length >= MAX_ITEMS) extraRel++;
      else relationships.push({ left, right, on });
    }
  }
  if (extraRel > 0) notes.push(`${extraRel} more relationships were left out after the first ${MAX_ITEMS}.`);
  if (unknownEnds > 0) {
    notes.push(
      unknownEnds === 1
        ? '1 relationship names a table the file does not describe and was left out.'
        : `${unknownEnds} relationships name tables the file does not describe and were left out.`,
    );
  }
}

function blankToNull(s: string): string | null {
  return s === '' ? null : clip(s);
}

/** Text of a metadata record's child, or null when the child is missing or empty. */
function recordText(rec: Element, tag: string): string | null {
  const el = firstChild(rec, tag);
  return el ? blankToNull(plainText(el)) : null;
}

/**
 * What the worksheets' <datasource-dependencies> stubs store for the columns of
 * one data source: name -> field -> value -> count. A data source often lists a
 * column without a role or type while the worksheets that use it carry both.
 */
type StubVotes = Map<string, { role: Map<string, number>; type: Map<string, number>; datatype: Map<string, number> }>;

function readStubVotes(root: Element): Map<string, StubVotes> {
  const all = new Map<string, StubVotes>();
  const vote = (m: Map<string, number>, v: string | null) => {
    if (v) m.set(v, (m.get(v) ?? 0) + 1);
  };
  let stubs = 0;
  for (const dep of descendants(root, 'datasource-dependencies')) {
    const dsName = attr(dep, 'datasource');
    if (!dsName) continue;
    let votes = all.get(dsName);
    if (!votes) {
      if (all.size >= MAX_ITEMS) continue;
      votes = new Map();
      all.set(dsName, votes);
    }
    for (const el of childElements(dep, 'column')) {
      if (++stubs > MAX_STUBS) return all;
      const raw = attr(el, 'name');
      if (!raw) continue;
      const name = clip(stripBrackets(raw));
      let v = votes.get(name);
      if (!v) {
        if (votes.size >= MAX_COLUMNS) continue;
        v = { role: new Map(), type: new Map(), datatype: new Map() };
        votes.set(name, v);
      }
      const role = attr(el, 'role');
      vote(v.role, role === 'dimension' || role === 'measure' ? role : null);
      vote(v.type, attr(el, 'type'));
      vote(v.datatype, attr(el, 'datatype'));
    }
  }
  return all;
}

/** The most common value; on a tie the one seen first wins, which is stable for one file. */
function mostCommon(m: Map<string, number>): string | null {
  let best: string | null = null;
  let n = 0;
  for (const [k, c] of m) {
    if (c > n) {
      best = k;
      n = c;
    }
  }
  return best;
}

function readAliases(col: Element): { member: string; alias: string }[] | undefined {
  const holder = firstChild(col, 'aliases');
  if (!holder) return undefined;
  const out: { member: string; alias: string }[] = [];
  for (const a of childElements(holder, 'alias')) {
    const member = attr(a, 'key');
    const alias = attr(a, 'value');
    if (member == null || alias == null) continue;
    if (out.length >= MAX_ALIASES) break;
    out.push({ member: clip(member), alias: clip(alias) });
  }
  return out.length ? out : undefined;
}

/**
 * Every column of one data source. The metadata records give the database
 * name and table of a column; the <column> elements give its caption, role,
 * type and member aliases. Calculations have no metadata record, so their
 * database name and table stay null. Nothing is guessed to fill a gap.
 */
function readColumns(ds: Element, notes: string[], stubs: StubVotes): DataColumn[] {
  const byName = new Map<string, DataColumn>();
  const tableOfId = tablesByObjectId(ds);
  let extra = 0;
  const blank = (name: string): DataColumn => ({
    name,
    caption: null,
    remoteName: null,
    table: null,
    datatype: null,
    role: null,
    type: null,
    isCalculation: false,
    isParameter: false,
    hidden: false,
  });
  const slot = (name: string): DataColumn | null => {
    const known = byName.get(name);
    if (known) return known;
    if (byName.size >= MAX_COLUMNS) {
      extra++;
      return null;
    }
    const made = blank(name);
    byName.set(name, made);
    return made;
  };

  for (const records of descendants(ds, 'metadata-records')) {
    for (const rec of childElements(records, 'metadata-record')) {
      const kind = attr(rec, 'class');
      if (kind !== 'column' && kind !== 'measure') continue;
      const local = recordText(rec, 'local-name');
      if (!local) continue;
      const name = clip(stripBrackets(local));
      if (byName.has(name)) continue;
      const col = slot(name);
      if (!col) continue;
      col.remoteName = recordText(rec, 'remote-name');
      const parent = recordText(rec, 'parent-name');
      const table = parent ? stripBrackets(parent) : null;
      col.table = table ? clip(tableOfId.get(table) ?? table) : null;
      col.datatype = recordText(rec, 'local-type');
      col.caption = recordText(rec, 'caption');
    }
  }

  for (const el of childElements(ds, 'column')) {
    const raw = attr(el, 'name');
    if (!raw) continue;
    // The row count Tableau generates for a logical table (TableName(Count) in its help) is stored as a column
    // whose name is the table's id. It is not a column of the data, so it is not listed as one.
    if (raw.startsWith(`[${TABLE_OBJECT}].`)) continue;
    const col = slot(clip(stripBrackets(raw)));
    if (!col) continue;
    const caption = attr(el, 'caption');
    if (caption) col.caption = clip(caption);
    const role = attr(el, 'role');
    if (role === 'dimension' || role === 'measure') col.role = role;
    const type = attr(el, 'type');
    if (type) col.type = clip(type);
    const datatype = attr(el, 'datatype');
    if (datatype) col.datatype = clip(datatype);
    col.hidden = attr(el, 'hidden') === 'true';
    col.isCalculation = firstChild(el, 'calculation') != null;
    col.isParameter = attr(el, 'param-domain-type') != null;
    const aliases = readAliases(el);
    if (aliases) col.aliases = aliases;
  }

  // The data source says nothing about a role or type: use what the worksheets store for it.
  for (const col of byName.values()) {
    const v = stubs.get(col.name);
    if (!v) continue;
    if (col.role == null) {
      const r = mostCommon(v.role);
      if (r === 'dimension' || r === 'measure') col.role = r;
    }
    if (col.type == null) col.type = mostCommon(v.type);
    if (col.datatype == null) col.datatype = mostCommon(v.datatype);
  }

  if (extra > 0) notes.push(`${extra} more columns were left out after the first ${MAX_COLUMNS}.`);
  return [...byName.values()];
}

function readDatasource(ds: Element, name: string, stubs: StubVotes): DatasourceModel {
  const label = attr(ds, 'caption') || name;
  const conn = firstChild(ds, 'connection');
  const published = conn != null && attr(conn, 'class') === 'sqlproxy';
  const model: DatasourceModel = { name, label, published, tables: [], joins: [], relationships: [], unions: [], notes: [] };
  model.columns = readColumns(ds, model.notes, stubs);
  // The same list the other readers name a counted table from, so a formula in the brief and the
  // calculation tools give a table one name.
  const ids = [...tableNamesIn(ds)].slice(0, MAX_ITEMS);
  if (ids.length > 0) model.tableIds = ids.map(([id, tableName]) => ({ id, name: clip(tableName) }));
  if (published) {
    model.notes.push('Published data source: its tables and joins live on the server, not in this file.');
    return model;
  }
  const c: Collector = {
    tables: [],
    joins: [],
    unions: [],
    extraTables: 0,
    extraJoins: 0,
    connections: conn ? namedConnections(conn) : new Map(),
  };
  if (conn) for (const rel of childElements(conn, 'relation')) walk(rel, c, 0);
  readObjectGraphs(ds, c, model.relationships, model.notes);

  model.tables = c.tables;
  model.joins = c.joins;
  model.unions = c.unions.slice(0, MAX_ITEMS);
  if (c.unions.length > 0) {
    const shown = c.unions.slice(0, MAX_NOTE_NAMES).join(', ');
    const more = c.unions.length > MAX_NOTE_NAMES ? ' and more' : '';
    model.notes.push(`A union stacks these tables: ${shown}${more}.`);
  }
  if (c.extraTables > 0) model.notes.push(`${c.extraTables} more tables were left out after the first ${MAX_ITEMS}.`);
  if (c.extraJoins > 0) model.notes.push(`${c.extraJoins} more joins were left out after the first ${MAX_ITEMS}.`);
  return model;
}

export function extractDataModelFromXml(xmlString: string): DataModel {
  const root = parseRoot(xmlString);
  const datasources: DatasourceModel[] = [];
  const stubs = readStubVotes(root);
  for (const ds of descendants(root, 'datasource')) {
    if (!isTopLevelDatasource(ds, root)) continue;
    const name = attr(ds, 'name') || '';
    if (!name || name === PARAMETERS_DATASOURCE) continue;
    datasources.push(readDatasource(ds, name, stubs.get(name) ?? new Map()));
  }
  return { datasources };
}

export function extractDataModelFromTwbx(buffer: ArrayBuffer): DataModel {
  return extractDataModelFromXml(readTwbXml(buffer));
}
