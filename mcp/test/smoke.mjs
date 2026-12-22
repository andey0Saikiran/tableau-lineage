// End-to-end smoke test: spawns the built server and speaks real MCP JSON-RPC
// over stdio against the repo's demo workbook. Run: npm test (in mcp/).
import { spawn } from 'node:child_process';
import { zipSync } from 'fflate';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(here, '..', 'dist', 'index.js');
const demoTwbx = path.join(here, '..', '..', 'public', 'demo.twbx');

const child = spawn(process.execPath, [serverPath], { stdio: ['pipe', 'pipe', 'pipe'] });
child.stderr.on('data', () => {}); // banner noise

let buf = '';
const pending = new Map();
child.stdout.on('data', (chunk) => {
  buf += chunk.toString();
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});

let nextId = 1;
function rpc(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 15000);
    pending.set(id, (msg) => {
      clearTimeout(t);
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}
function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
}

let failures = 0;
function check(label, cond, detail = '') {
  console.log(`${cond ? '  ✅' : '  ❌'} ${label}${detail ? ': ' + detail : ''}`);
  if (!cond) failures++;
}
const textOf = (res) => res.content?.[0]?.text ?? '';
const jsonOf = (res) => JSON.parse(textOf(res));

console.log('\n=== tableau-lineage-mcp smoke test ===\n');
try {
  const init = await rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'smoke-test', version: '0.0.0' },
  });
  check('initialize handshake', init.serverInfo?.name === 'tableau-lineage', init.serverInfo?.name);
  notify('notifications/initialized', {});

  const tools = await rpc('tools/list', {});
  const names = tools.tools.map((t) => t.name).sort();
  check(
    'exposes all 16 tools',
    names.length === 16 && ['analyze_workbook', 'audit_workbook', 'diff_workbooks', 'get_field', 'get_lineage_graph', 'list_calculated_fields', 'list_filters', 'list_parameters', 'list_sql_queries', 'list_worksheets', 'trace_dependencies', 'list_dashboards', 'get_dashboard_layout', 'get_worksheet_spec', 'get_migration_brief', 'check_migration']
      .every((n) => names.includes(n)),
    names.join(', '),
  );

  const analysis = jsonOf(await rpc('tools/call', { name: 'analyze_workbook', arguments: { path: demoTwbx } }));
  check('analyze_workbook parses the demo .twbx', analysis.stats?.total_fields > 0, JSON.stringify(analysis.stats));
  check('finds calculated fields', analysis.calculated_fields?.length > 0, `${analysis.calculated_fields?.length} calcs`);
  check('finds parameters', analysis.parameters?.length > 0, `${analysis.parameters?.length} params`);

  const someCalc = analysis.calculated_fields[0];
  const detail = jsonOf(await rpc('tools/call', { name: 'get_field', arguments: { path: demoTwbx, field: `[${someCalc}]` } }));
  check(`get_field("[${someCalc}]") resolves with brackets`, detail.matches?.[0]?.formula?.length > 0);

  const trace = jsonOf(await rpc('tools/call', { name: 'trace_dependencies', arguments: { path: demoTwbx, field: someCalc } }));
  check('trace_dependencies returns an upstream tree', trace.upstream?.field !== undefined, `downstream: ${trace.downstream_count}`);

  const params = jsonOf(await rpc('tools/call', { name: 'list_parameters', arguments: { path: demoTwbx } }));
  check('list_parameters includes used_by', params.parameters?.every((p) => Array.isArray(p.used_by)));
  const target = params.parameters?.find((p) => p.name === 'Survival Target (Months)');
  check('list_parameters returns the bounds of a range parameter',
    target?.domain_type === 'range' && target.range?.min === '12' && target.range?.max === '120' && target.range?.step === '6',
    JSON.stringify(target?.range));

  const graph = jsonOf(await rpc('tools/call', { name: 'get_lineage_graph', arguments: { path: demoTwbx } }));
  check('lineage graph has nodes and edges', graph.node_count > 0 && graph.edge_count > 0, `${graph.node_count} nodes, ${graph.edge_count} edges`);

  const filtered = jsonOf(await rpc('tools/call', { name: 'list_calculated_fields', arguments: { path: demoTwbx, filter: someCalc.slice(0, 4) } }));
  check('list_calculated_fields filter works', filtered.count >= 1, `${filtered.count} match(es)`);

  // ── SQL extraction ──────────────────────────────────────────────────────────
  const sqlFixture = path.join(here, '..', '..', 'test', 'fixtures', 'custom-sql.twbx');
  const sql = jsonOf(await rpc('tools/call', { name: 'list_sql_queries', arguments: { path: sqlFixture } }));
  check('finds the Custom SQL query', sql.custom_sql?.length === 1 && /JOIN\s+customers/i.test(sql.custom_sql[0].sql),
    sql.custom_sql?.[0]?.relation_name);
  check('custom SQL maps to its connection', sql.custom_sql?.[0]?.connection?.class === 'postgres'
    && sql.custom_sql?.[0]?.connection?.dbname === 'analytics');
  check('finds Initial SQL', sql.initial_sql?.length === 1 && /SET search_path/i.test(sql.initial_sql[0].sql));
  check('finds the stored procedure + params', sql.stored_procedures?.[0]?.name === 'sp_monthly_sales'
    && sql.stored_procedures?.[0]?.parameters?.length === 2, JSON.stringify(sql.stored_procedures?.[0]?.parameters));
  check('finds the RAWSQL calculated field', sql.rawsql_calculations?.length === 1
    && /RAWSQLAGG_REAL/.test(sql.rawsql_calculations[0].formula), sql.rawsql_calculations?.[0]?.field_name);
  check('ordinary calc is NOT flagged as RAWSQL', !sql.rawsql_calculations?.some((f) => f.field_name === 'Amount With Tax'));

  const sqlTwb = jsonOf(await rpc('tools/call', { name: 'list_sql_queries', arguments: { path: sqlFixture.replace(/\.twbx$/, '.twb') } }));
  check('same results from the bare .twb', sqlTwb.custom_sql?.length === 1 && sqlTwb.has_sql === true);

  const noSql = jsonOf(await rpc('tools/call', { name: 'list_sql_queries', arguments: { path: demoTwbx } }));
  check('demo workbook reports NO stored SQL (no false positives)', noSql.has_sql === false
    && noSql.custom_sql.length === 0 && noSql.note?.length > 0);

  // ── Filters ─────────────────────────────────────────────────────────────────
  const flt = jsonOf(await rpc('tools/call', { name: 'list_filters', arguments: { path: sqlFixture } }));
  check('finds 4 deduplicated filters', flt.count === 4, flt.fields_used?.join(', '));
  const region = flt.filters?.find((x) => x.field === 'Region');
  check('categorical filter has members + context flag', region?.members?.includes('West')
    && region?.members?.includes('East') && region?.is_context === true);
  check('filter merged across worksheets', region?.worksheets?.length === 2
    && region?.worksheets?.includes('Overview') && region?.worksheets?.includes('Trends'));
  const amount = flt.filters?.find((x) => x.field === 'Amount');
  check('quantitative filter has range', amount?.range?.included_values === 'in-range'
    && amount?.range?.min === '100' && amount?.range?.max === '5000');
  check('data-source filter is marked', flt.filters?.some((x) => x.worksheets?.includes('(data source filter)')));
  check('by_worksheet sub-branching works', Array.isArray(flt.by_worksheet?.Trends)
    && flt.by_worksheet.Trends.length === 2, JSON.stringify(flt.by_worksheet?.Trends));
  const demoFlt = jsonOf(await rpc('tools/call', { name: 'list_filters', arguments: { path: demoTwbx } }));
  check('demo workbook filters found (real-world shape)', demoFlt.count === 6, demoFlt.fields_used?.join(', '));

  // ── Worksheets ──────────────────────────────────────────────────────────────
  const ws = jsonOf(await rpc('tools/call', { name: 'list_worksheets', arguments: { path: sqlFixture } }));
  check('finds both worksheets', ws.count === 2, ws.worksheets?.map((w) => w.name).join(', '));
  const overview = ws.worksheets?.find((w) => w.name === 'Overview');
  check('worksheet lists its fields', overview?.fields?.includes('Amount'), JSON.stringify(overview?.fields));
  check('worksheet lists its filters', overview?.filters?.length === 2
    && overview.filters.some((f) => f.field === 'Region' && f.is_context === true));
  const demoWs = jsonOf(await rpc('tools/call', { name: 'list_worksheets', arguments: { path: demoTwbx } }));
  check('demo workbook has 12 worksheets (real-world shape)', demoWs.count === 12,
    `${demoWs.count} sheets, first: ${demoWs.worksheets?.[0]?.name}`);

  // ── Published-datasource caption regression (keys like Calculation_123…) ────
  const pubFixture = path.join(here, '..', '..', 'test', 'fixtures', 'published-ds.twbx');
  const pubFlt = jsonOf(await rpc('tools/call', { name: 'list_filters', arguments: { path: pubFixture } }));
  check('published-ds filters resolve captions (no Calculation_ keys)',
    pubFlt.filters?.some((x) => x.field === 'Attainment Ratio')
    && pubFlt.filters?.some((x) => x.field === 'Customer Segment')
    && !pubFlt.filters?.some((x) => /^Calculation_\d+/.test(x.field)),
    pubFlt.filters?.map((x) => x.field).join(', '));
  const pubWs = jsonOf(await rpc('tools/call', { name: 'list_worksheets', arguments: { path: pubFixture } }));
  check('published-ds worksheet fields resolve captions',
    pubWs.worksheets?.[0]?.fields?.includes('Attainment Ratio')
    && !pubWs.worksheets?.[0]?.fields?.some((x) => /^Calculation_\d+/.test(x)),
    pubWs.worksheets?.[0]?.fields?.join(', '));

  // ── Audit ───────────────────────────────────────────────────────────────────
  const aud = jsonOf(await rpc('tools/call', { name: 'audit_workbook', arguments: { path: demoTwbx } }));
  check('audit reports unused fields with confidence levels',
    aud.unused_count > 0 && typeof aud.dead_weight_pct === 'number'
    && aud.unused.every((d) => ['unused', 'likely-unused', 'referenced-in-comment'].includes(d.confidence)),
    `${aud.unused_count} unused, ${aud.dead_weight_pct}% dead weight`);
  check('audit reports performance findings with a severity and a fix',
    aud.performance.length > 0 && aud.performance.every((f) => ['high','medium','low'].includes(f.severity)),
    aud.performance.map((f) => f.rule).join(', '));

  // ── Diff ────────────────────────────────────────────────────────────────────
  const v2Fixture = path.join(here, '..', '..', 'test', 'fixtures', 'custom-sql-v2.twbx');
  const d = jsonOf(await rpc('tools/call', { name: 'diff_workbooks', arguments: { before: sqlFixture, after: v2Fixture } }));
  check('diff finds the changed formula with its blast radius',
    d.calculations?.modified?.some((m) => m.name === 'Amount With Tax' && m.impact.includes('Margin Pct')),
    d.headline?.[0]);
  check('diff reports a rename instead of add plus remove',
    d.calculations?.renamed?.some((r) => r.afterName === 'Regional Revenue')
    && !d.calculations?.added?.some((f) => f.field_name === 'Regional Revenue'));
  const same = jsonOf(await rpc('tools/call', { name: 'diff_workbooks', arguments: { before: sqlFixture, after: sqlFixture } }));
  check('diffing a workbook against itself reports no changes', same.identical === true && same.totalChanges === 0);


  // ── Dashboard layout, chart specs, migration ────────────────────────────────
  const call = (name, args) => rpc('tools/call', { name, arguments: args });
  const fixtures = path.join(here, '..', '..', 'test', 'fixtures');

  const dl = jsonOf(await call('list_dashboards', { path: demoTwbx }));
  check('list_dashboards finds the one dashboard with 12 worksheets',
    dl.dashboards?.length === 1 && dl.dashboards[0].worksheets?.length === 12 && dl.dashboards[0].objectCounts?.sheet === 12,
    dl.dashboards?.[0]?.name);
  check('list_dashboards names get_migration_brief and lists orphan sheets',
    /get_migration_brief/.test(dl.hint) && Array.isArray(dl.worksheetsOnNoDashboard));
  const dashName = dl.dashboards[0].name;

  const lay = await call('get_dashboard_layout', { path: demoTwbx });
  const layJson = jsonOf(lay);
  check('get_dashboard_layout returns 23 visible objects',
    layJson.visibleObjects === 23 && layJson.objects.filter((o) => !o.hidden).length === 23, `${layJson.visibleObjects}`);
  check('layout objects carry slot ids and pixel boxes',
    layJson.objects.every((o) => typeof o.slot === 'string' && o.slot.length > 0 && o.px && o.px.w > 0));
  check('layout returns a text wireframe as the second block',
    lay.content.length >= 2 && lay.content[1].type === 'text' && lay.content[1].text.split('\n').length > 5);
  check('layout says what happened to the thumbnail', typeof layJson.thumbnail === 'string' && layJson.thumbnail.length > 0, layJson.thumbnail);
  // No shipped fixture has a dashboard thumbnail, so inject a 1x1 PNG into a copy of one.
  const png1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const thumbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-smoke-thumb-'));
  try {
    const src = fs.readFileSync(path.join(fixtures, 'layout-noroot.twb'), 'utf8');
    const withThumb = path.join(thumbDir, 'thumb.twb');
    fs.writeFileSync(withThumb, src.replace('</workbook>', `<thumbnails><thumbnail height="1" name="No Root" width="1">${png1}</thumbnail></thumbnails></workbook>`));
    const thumbLay = await call('get_dashboard_layout', { path: withThumb, dashboard: 'No Root' });
    check('layout attaches the embedded thumbnail as an image block',
      thumbLay.content.some((c) => c.type === 'image' && c.mimeType === 'image/png' && c.data === png1),
      thumbLay.content.map((c) => c.type).join(','));
    const bigThumb = path.join(thumbDir, 'big.twb');
    const bigPng = png1.slice(0, -4) + 'A'.repeat(450000) + png1.slice(-4);
    fs.writeFileSync(bigThumb, src.replace('</workbook>', `<thumbnails><thumbnail height="1" name="No Root" width="1">${bigPng}</thumbnail></thumbnails></workbook>`));
    const bigLay = await call('get_dashboard_layout', { path: bigThumb, dashboard: 'No Root' });
    check('an oversized thumbnail is left out and the JSON says so',
      !bigLay.content.some((c) => c.type === 'image') && /left out/.test(jsonOf(bigLay).thumbnail), jsonOf(bigLay).thumbnail.slice(0, 60));
  } finally {
    fs.rmSync(thumbDir, { recursive: true, force: true });
  }

  const devFixture = path.join(fixtures, 'layout-devices.twb');
  const devList = jsonOf(await call('list_dashboards', { path: devFixture }));
  const devDash = devList.dashboards.find((d) => d.deviceLayouts.length > 0);
  check('list_dashboards reports device layouts', !!devDash, JSON.stringify(devDash?.deviceLayouts));
  if (devDash) {
    const stackDev = devDash.deviceLayouts.find((v) => v.arrangement === 'stack');
    if (stackDev) {
      const st = jsonOf(await call('get_dashboard_layout', { path: devFixture, dashboard: devDash.name, device: stackDev.name }));
      check('stack device layout returns the order and says positions are not stored',
        Array.isArray(st.stack) && st.stack.length > 0 && /not stored/.test(st.positionsNote) && st.objects.every((o) => o.px === undefined));
    }
    const badDev = await call('get_dashboard_layout', { path: devFixture, dashboard: devDash.name, device: 'No Such Device' });
    check('unknown device is an error that lists the valid names',
      badDev.isError === true && devDash.deviceLayouts.every((v) => textOf(badDev).includes(v.name)), textOf(badDev).slice(0, 80));
  }
  const badDash = await call('get_dashboard_layout', { path: demoTwbx, dashboard: 'No Such Dashboard' });
  check('unknown dashboard is an error that lists the valid names',
    badDash.isError === true && textOf(badDash).includes(dashName), textOf(badDash).slice(0, 80));

  const wsAll = jsonOf(await call('get_worksheet_spec', { path: demoTwbx }));
  check('get_worksheet_spec summary has one row per worksheet',
    wsAll.worksheets?.length === 12 && wsAll.worksheets.every((w) => w.name && w.mark && w.inferredChartType && w.confidence && Array.isArray(w.dashboards)),
    wsAll.worksheets?.[0]?.inferredChartType);
  const firstWs = wsAll.worksheets[0].name;
  const wsOne = jsonOf(await call('get_worksheet_spec', { path: demoTwbx, worksheet: firstWs }));
  check('get_worksheet_spec returns one sheet with an inferred type, its confidence and its reason',
    wsOne.worksheet?.name === firstWs && ['high', 'medium', 'low'].includes(wsOne.worksheet.inferredChartType?.confidence) &&
      wsOne.worksheet.inferredChartType?.reason?.length > 0 && wsOne.worksheet.inferredChartType?.confidenceBasis === undefined && wsOne.worksheet.rows !== undefined);
  const barRow = wsAll.worksheets.find((w) => w.name === 'Patients by Cancer Type');
  const textRow = wsAll.worksheets.find((w) => w.name === 'Total Patients');
  check('confidence comes from the library: high for the Bar sheet, medium for the Text sheet',
    barRow?.confidence === 'high' && textRow?.confidence === 'medium' && barRow.reason?.length > 0, `${barRow?.confidence}, ${textRow?.confidence}`);
  const barOne = jsonOf(await call('get_worksheet_spec', { path: demoTwbx, worksheet: 'Patients by Cancer Type' }));
  const textOne = jsonOf(await call('get_worksheet_spec', { path: demoTwbx, worksheet: 'Total Patients' }));
  check('one-sheet spec reports the same confidence',
    barOne.worksheet?.inferredChartType?.confidence === 'high' && textOne.worksheet?.inferredChartType?.confidence === 'medium');
  const wsDash = jsonOf(await call('get_worksheet_spec', { path: demoTwbx, dashboard: dashName }));
  check('get_worksheet_spec for a dashboard returns its 12 sheets in reading order',
    wsDash.worksheets?.length === 12 && wsDash.worksheets[0].name === dl.dashboards[0].worksheets[0]);
  const badWs = await call('get_worksheet_spec', { path: demoTwbx, worksheet: 'No Such Sheet' });
  check('unknown worksheet is an error that lists valid names', badWs.isError === true && textOf(badWs).includes(firstWs));

  const briefSt = textOf(await call('get_migration_brief', { path: demoTwbx }));
  check('get_migration_brief returns Markdown that starts with "# Migration brief"',
    briefSt.startsWith('# Migration brief') && /## Checklist/.test(briefSt) && /## Starter code/.test(briefSt), `${briefSt.length} chars`);
  check('the demo brief carries the real options and slider bounds in its starter code',
    briefSt.includes('options=["treatment_cost", "survival_months", "age"]') && briefSt.includes('min_value=12, max_value=120'));
  const briefNone = textOf(await call('get_migration_brief', { path: demoTwbx, framework: 'none', platform: 'none' }));
  check('framework none gives a brief with a checklist and no starter code',
    briefNone.startsWith('# Migration brief') && /## Checklist/.test(briefNone) && !/## Starter code/.test(briefNone));
  const briefBad = await call('get_migration_brief', { path: demoTwbx, framework: 'cobol' });
  check('an unknown framework is rejected', briefBad.isError === true);
  const briefBadDash = await call('get_migration_brief', { path: demoTwbx, dashboard: 'Nope' });
  check('brief for an unknown dashboard is an error', briefBadDash.isError === true && textOf(briefBadDash).includes(dashName));

  // A .twbx with no calculated fields: the calculation extractor rejects it, the brief must still work.
  const noCalcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-smoke-nocalc-'));
  try {
    const twbText = fs.readFileSync(path.join(fixtures, 'layout-noroot.twb'));
    const noCalcTwbx = path.join(noCalcDir, 'nocalc.twbx');
    fs.writeFileSync(noCalcTwbx, zipSync({ 'nocalc.twb': new Uint8Array(twbText) }));
    const rejected = await call('analyze_workbook', { path: noCalcTwbx });
    const noCalcBrief = await call('get_migration_brief', { path: noCalcTwbx });
    check('workbook with no calculated fields still produces a brief',
      rejected.isError === true && !noCalcBrief.isError && textOf(noCalcBrief).startsWith('# Migration brief'),
      textOf(rejected).slice(0, 70));
  } finally {
    fs.rmSync(noCalcDir, { recursive: true, force: true });
  }

  // check_migration against a temporary folder.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-smoke-'));
  try {
    const starter = briefSt.slice(briefSt.indexOf('## Starter code'));
    const section = starter.slice(0, starter.indexOf('\n## ', 5) >= 0 ? starter.indexOf('\n## ', 5) : undefined);
    const fileRe = /### `([^`\/\\]+)`\n\n```[a-z]*\n([\s\S]*?)\n```/g;
    const written = [];
    for (const m of section.matchAll(fileRe)) {
      fs.writeFileSync(path.join(tmp, m[1]), m[2] + '\n');
      written.push(m[1]);
    }
    check('starter code was cut out of the brief', written.includes('app.py'), written.join(', '));
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-smoke-empty-'));
    try {
      const fresh = jsonOf(await call('check_migration', { path: demoTwbx, app_path: tmp }));
      const slotFindings = fresh.findings.filter((f) => /^(sheet|filter|param)-/.test(f.id));
      check('fresh starter code: every slot is todo',
        slotFindings.length === 23 && slotFindings.every((f) => f.status === 'todo' && f.where.length > 0),
        JSON.stringify(fresh.summary));
      check('check_migration reports scanned files and skipped counts, no contents',
        fresh.scanned?.includes('app.py') && typeof fresh.skipped === 'object' && fresh.skipped['file-type-not-read']?.count >= 1
        && !JSON.stringify(fresh).includes('import streamlit'), JSON.stringify(fresh.skipped));

      const appPy = path.join(tmp, 'app.py');
      const lines = fs.readFileSync(appPy, 'utf8').split('\n');
      const mi = lines.findIndex((l) => l.includes('TODO(tableau-lineage:sheet-'));
      const doneSlot = /TODO\(tableau-lineage:([^)\s]+)\)/.exec(lines[mi])[1];
      lines.splice(mi, 1);
      fs.writeFileSync(appPy, lines.join('\n'));
      const part = jsonOf(await call('check_migration', { path: demoTwbx, app_path: tmp }));
      const doneF = part.findings.find((f) => f.id === doneSlot);
      const others = part.findings.filter((f) => /^(sheet|filter|param)-/.test(f.id) && f.id !== doneSlot);
      check('removing one marker makes that slot placed and the rest todo',
        doneF?.status === 'placed' && others.every((f) => f.status === 'todo'), `${doneSlot}: ${doneF?.status}`);

      fs.mkdirSync(path.join(tmp, 'node_modules'));
      fs.writeFileSync(path.join(tmp, 'node_modules', 'x.js'), '// ' + doneSlot);
      fs.symlinkSync(appPy, path.join(tmp, 'link.py'));
      const skipRun = jsonOf(await call('check_migration', { path: demoTwbx, app_path: tmp }));
      check('node_modules and symbolic links are skipped and reported',
        skipRun.skipped['skipped-folder']?.examples?.includes('node_modules') && skipRun.skipped['symbolic-link']?.examples?.includes('link.py')
        && !skipRun.scanned.includes('link.py'), JSON.stringify(skipRun.skipped));

      const empty = jsonOf(await call('check_migration', { path: demoTwbx, app_path: emptyDir }));
      const emptySlots = empty.findings.filter((f) => /^(sheet|filter|param)-/.test(f.id));
      check('empty folder: every slot is missing',
        emptySlots.length === 23 && emptySlots.every((f) => f.status === 'missing') && empty.filesScanned === 0, JSON.stringify(empty.summary));
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
    const noApp = await call('check_migration', { path: demoTwbx, app_path: path.join(tmp, 'does-not-exist') });
    check('missing app_path is a clear error', noApp.isError === true && /not found/.test(textOf(noApp)), textOf(noApp).slice(0, 60));
    const badChk = await call('check_migration', { path: demoTwbx, dashboard: 'Nope', app_path: tmp });
    check('check_migration with an unknown dashboard is an error', badChk.isError === true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const missing = await rpc('tools/call', { name: 'get_field', arguments: { path: demoTwbx, field: 'No Such Field Xyz' } });
  check('unknown field returns a clean error', missing.isError === true, textOf(missing).slice(0, 60));

  const badPath = await rpc('tools/call', { name: 'analyze_workbook', arguments: { path: '/nonexistent/nope.twbx' } });
  check('missing file returns a clean error', badPath.isError === true);
} catch (e) {
  console.error('  ❌ FATAL:', e.message);
  failures++;
}

child.kill();
console.log(failures === 0 ? '\nAll smoke checks passed ✅\n' : `\n${failures} check(s) FAILED ❌\n`);
process.exit(failures === 0 ? 0 : 1);
