// End-to-end smoke test: spawns the built server and speaks real MCP JSON-RPC
// over stdio against the repo's demo workbook. Run: npm test (in mcp/).
import { execFileSync, spawn } from 'node:child_process';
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
  console.log(`${cond ? '  ✅' : '  ❌'} ${label}${detail ? ': ' + String(detail).replace(/\s+/g, ' ') : ''}`);
  if (!cond) failures++;
}
const textOf = (res) => res.content?.[0]?.text ?? '';
const jsonOf = (res) => JSON.parse(textOf(res));

// A small hand-written workbook. Its dashboard, worksheet and device layout names end in a space, a worksheet is
// named like an Object.prototype member, two dashboards differ only in case, and two sheets carry the same filter.
function probeXml() {
  return `<?xml version='1.0' encoding='utf-8' ?>
<workbook version='18.1' xmlns:user='http://www.tableausoftware.com/xml/user'>
  <datasources>
    <datasource name='federated.shop1' caption='Shop Data'>
      <connection class='federated'/>
      <column name='[constructor]' caption='constructor' datatype='string' role='dimension' type='nominal'/>
      <column name='[Region]' datatype='string' role='dimension' type='nominal'/>
      <column name='[Amount]' datatype='real' role='measure' type='quantitative'/>
      <column name='[Double]' datatype='real' role='measure' type='quantitative'><calculation class='tableau' formula='[Amount] * 2'/></column>
    </datasource>
  </datasources>
  <worksheets>
    <worksheet name='Revenue '>
      <table>
        <view>
          <datasources><datasource caption='Shop Data' name='federated.shop1'/></datasources>
          <datasource-dependencies datasource='federated.shop1'>
            <column datatype='string' name='[Region]' role='dimension' type='nominal'/>
            <column datatype='real' name='[Amount]' role='measure' type='quantitative'/>
            <column-instance column='[Region]' derivation='None' name='[none:Region:nk]' pivot='key' type='nominal'/>
            <column-instance column='[Amount]' derivation='Sum' name='[sum:Amount:qk]' pivot='key' type='quantitative'/>
          </datasource-dependencies>
          <filter class='categorical' column='[federated.shop1].[none:Region:nk]'><groupfilter function='member' level='[none:Region:nk]' member='&quot;West&quot;'/></filter>
        </view>
        <panes><pane><mark class='Bar'/></pane></panes>
        <rows>[federated.shop1].[sum:Amount:qk]</rows>
        <cols>[federated.shop1].[none:Region:nk]</cols>
      </table>
    </worksheet>
    <worksheet name='constructor'>
      <table>
        <view>
          <datasources><datasource caption='Shop Data' name='federated.shop1'/></datasources>
          <datasource-dependencies datasource='federated.shop1'>
            <column datatype='string' name='[Region]' role='dimension' type='nominal'/>
            <column datatype='real' name='[Amount]' role='measure' type='quantitative'/>
            <column-instance column='[Region]' derivation='None' name='[none:Region:nk]' pivot='key' type='nominal'/>
            <column-instance column='[Amount]' derivation='Sum' name='[sum:Amount:qk]' pivot='key' type='quantitative'/>
          </datasource-dependencies>
          <filter class='categorical' column='[federated.shop1].[none:Region:nk]'><groupfilter function='member' level='[none:Region:nk]' member='&quot;West&quot;'/></filter>
        </view>
        <panes><pane><mark class='Line'/></pane></panes>
        <rows>[federated.shop1].[sum:Amount:qk]</rows>
        <cols>[federated.shop1].[none:Region:nk]</cols>
      </table>
    </worksheet>
    <worksheet name='Trend'>
      <table>
        <view>
          <datasources><datasource caption='Shop Data' name='federated.shop1'/></datasources>
          <datasource-dependencies datasource='federated.shop1'>
            <column datatype='real' name='[Amount]' role='measure' type='quantitative'/>
            <column-instance column='[Amount]' derivation='Sum' name='[sum:Amount:qk]' pivot='key' type='quantitative'/>
          </datasource-dependencies>
        </view>
        <panes><pane><mark class='Area'/></pane></panes>
        <rows>[federated.shop1].[sum:Amount:qk]</rows>
      </table>
    </worksheet>
  </worksheets>
  <dashboards>
    <dashboard name='Sales '>
      <size maxheight='800' maxwidth='1000' minheight='800' minwidth='1000' sizing-mode='fixed'/>
      <zones>
        <zone id='1' type-v2='layout-flow' param='vert' x='0' y='0' w='100000' h='100000'>
          <zone id='2' name='Revenue ' x='0' y='0' w='50000' h='40000'/>
          <zone id='3' name='constructor' x='50000' y='0' w='50000' h='40000'/>
          <zone id='4' name='Trend' x='0' y='40000' w='100000' h='30000'/>
          <zone id='5' type-v2='text' x='0' y='70000' w='100000' h='10000'>
            <formatted-text><run>Hello&#xE0049;&#x202E; world</run></formatted-text>
          </zone>
          <zone id='6' type-v2='text' x='0' y='80000' w='100000' h='10000'>
            <formatted-text><run>${'L'.repeat(6000)}</run></formatted-text>
          </zone>
          <zone id='7' type-v2='text' x='0' y='90000' w='100000' h='10000'>
            <formatted-text><run>${'N'.repeat(70)} sheet-trend ${'M'.repeat(10)}</run></formatted-text>
          </zone>
        </zone>
      </zones>
      <devicelayouts>
        <devicelayout name='Phone '>
          <size maxheight='1200' minheight='1200' sizing-mode='vscroll'/>
          <zones>
            <zone id='20' type-v2='layout-basic' x='0' y='0' w='100000' h='100000'>
              <zone id='2' name='Revenue ' x='0' y='0' w='100000' h='50000'/>
              <zone id='4' name='Trend' x='0' y='50000' w='100000' h='50000'/>
            </zone>
          </zones>
        </devicelayout>
      </devicelayouts>
    </dashboard>
    <dashboard name='Other'>
      <size maxheight='400' maxwidth='600' minheight='400' minwidth='600' sizing-mode='fixed'/>
      <zones>
        <zone id='1' type-v2='layout-flow' param='vert' x='0' y='0' w='100000' h='100000'>
          <zone id='2' name='Trend' x='0' y='0' w='100000' h='100000'/>
        </zone>
      </zones>
    </dashboard>
    <dashboard name='OTHER'>
      <size maxheight='400' maxwidth='600' minheight='400' minwidth='600' sizing-mode='fixed'/>
      <zones>
        <zone id='1' type-v2='layout-flow' param='vert' x='0' y='0' w='100000' h='100000'>
          <zone id='2' name='Trend' x='0' y='0' w='100000' h='100000'/>
        </zone>
      </zones>
    </dashboard>
  </dashboards>
  <actions>
    <action caption='Region filter' name='[Action1]'>
      <activation auto-clear='true' type='on-select'/>
      <source dashboard='Sales ' type='sheet' worksheet='Revenue '/>
      <command command='tsc:tsl-filter'>
        <param name='exclude' value='Trend'/>
        <param name='special-fields' value='all'/>
        <param name='target' value='Sales '/>
      </command>
    </action>
  </actions>
</workbook>
`;
}

// One call on a fresh server started with extra environment variables.
async function oneShot(env, name, args) {
  const c = spawn(process.execPath, [serverPath], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } });
  c.stderr.on('data', () => {});
  let out = '';
  const result = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${name}`)), 15000);
    c.stdout.on('data', (chunk) => {
      out += chunk.toString();
      let nl;
      while ((nl = out.indexOf('\n')) >= 0) {
        const msg = JSON.parse(out.slice(0, nl));
        out = out.slice(nl + 1);
        if (msg.id === 1) {
          c.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
          c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }) + '\n');
        } else if (msg.id === 2) {
          clearTimeout(t);
          resolve(msg.result);
        }
      }
    });
  });
  c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'smoke-test', version: '0.0.0' } } }) + '\n');
  try {
    return await result;
  } finally {
    c.kill();
  }
}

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
  // Region is stored with West and East as a context filter on Overview, and with every member on Trends.
  check('lists 5 filter entries on 4 fields', flt.count === 5 && flt.fields_used?.length === 4, `${flt.count}: ${flt.fields_used?.join(', ')}`);
  const regions = flt.filters?.filter((x) => x.field === 'Region') ?? [];
  const region = regions.find((x) => x.worksheets?.includes('Overview'));
  const regionAll = regions.find((x) => x.worksheets?.includes('Trends'));
  check('categorical filter has members + context flag', region?.members?.includes('West')
    && region?.members?.includes('East') && region?.is_context === true);
  check('a sheet that stores another selection of the same field is its own entry, with its own values',
    regions.length === 2 && region?.worksheets?.length === 1 && regionAll?.worksheets?.length === 1
    && regionAll?.members?.length === 0 && regionAll?.selection === 'all' && regionAll?.is_context === false,
    JSON.stringify(regions.map((x) => [x.worksheets, x.members, x.selection, x.is_context])));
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
    /get_migration_brief/.test(dl.hint) && (dl.worksheetsOnNoDashboard === undefined || Array.isArray(dl.worksheetsOnNoDashboard)));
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

  // Show and hide rules, in the shape real files store them (the fixture is hand-written).
  const ruleFixture = path.join(fixtures, 'show-hide-rules.twb');
  const ruleDash = jsonOf(await call('list_dashboards', { path: ruleFixture })).dashboards[0];
  check('list_dashboards counts the objects a field shows and hides, and says the hidden ones belong to the dashboard',
    ruleDash.showHide?.objectsWithRule === 3 && ruleDash.showHide.hiddenByRule === 1 && ruleDash.showHide.hiddenBehindButton === 0 &&
      ruleDash.showHide.hiddenWithNothingToShowThem === 1 && /part of the dashboard/.test(ruleDash.showHide.note) && ruleDash.hiddenObjects === 2,
    JSON.stringify(ruleDash.showHide));
  const ruleRes = await call('get_dashboard_layout', { path: ruleFixture });
  const ruleLay = jsonOf(ruleRes);
  const ruleWire = ruleRes.content?.[1]?.text ?? '';
  const ruleObj = ruleLay.objects.find((o) => o.slot === 'sheet-detail');
  check('get_dashboard_layout gives the rule of an object that is stored as hidden',
    ruleObj?.hidden === true && ruleObj.shownWhile?.field === 'Show detail' && ruleObj.shownWhile.kind === 'parameter' && ruleObj.shownWhile.own === true && ruleObj.px?.w === 800,
    JSON.stringify(ruleObj?.shownWhile));
  check('get_dashboard_layout passes the rule of a container down to the objects inside it',
    ruleLay.objects.filter((o) => o.shownWhile?.own === false && o.shownWhile.field === 'Page two' && o.shownWhile.kind === 'calculation').length === 2 &&
      ruleLay.containers.some((c) => c.shownWhile?.own === true && c.shownWhile.field === 'Page two'));
  check('an object without a rule carries none, also when it is hidden',
    ruleLay.objects.find((o) => o.slot === 'sheet-main').shownWhile === undefined &&
      ruleLay.objects.find((o) => o.slot === 'text-retired-note').shownWhile === undefined && ruleLay.showHide.objectsWithRule === 3);
  check('the text drawing lists a hidden object with a rule apart from a plainly hidden one',
    /Stored as hidden because the field that shows them was false[^\n]*\n3\. sheet-detail [^\n]*shown only while Show detail is true\nHidden in the saved file, not drawn: 2\. text-retired-note/.test(ruleWire),
    ruleWire.slice(-300));
  const rulePhone = jsonOf(await call('get_dashboard_layout', { path: ruleFixture, device: 'Phone' }));
  check('a phone stack keeps the object that is hidden only by its rule',
    JSON.stringify(rulePhone.stack?.map((x) => x.slot)) === JSON.stringify(['sheet-main', 'sheet-detail']), JSON.stringify(rulePhone.stack));

  // Show/hide button: the objects it collapses are part of the dashboard.
  const btnFixture = path.join(fixtures, 'layout-main.twb');
  const btnDash = jsonOf(await call('list_dashboards', { path: btnFixture })).dashboards.find((x) => x.showHide);
  check('list_dashboards says the hidden objects sit behind a show/hide button',
    btnDash?.showHide.hiddenBehindButton === 2 && btnDash.showHide.hiddenWithNothingToShowThem === 0 && btnDash.showHide.hiddenByRule === 0, JSON.stringify(btnDash?.showHide));
  const btnLay = jsonOf(await call('get_dashboard_layout', { path: btnFixture, dashboard: btnDash?.name }));
  const btnHidden = btnLay.objects.filter((o) => o.hidden);
  check('get_dashboard_layout names the button on each object it shows and hides',
    btnHidden.length === 2 && btnHidden.every((o) => Array.isArray(o.toggledBy) && o.toggledBy.length === 1 && btnLay.objects.some((b) => b.slot === o.toggledBy[0] && b.kind === 'button')),
    JSON.stringify(btnHidden.map((o) => [o.slot, o.toggledBy])));

  // Sheet swap: a worksheet stored with no height is the closed side of a swap, not a missing object.
  const swapFixture = path.join(fixtures, 'sheet-swap.twb');
  const swapDash = jsonOf(await call('list_dashboards', { path: swapFixture })).dashboards[0];
  check('list_dashboards counts the worksheets a sheet swap had closed and says they belong to the dashboard',
    swapDash.showHide?.collapsedSheets === 1 && swapDash.showHide.hiddenByRule === 0 && swapDash.showHide.hiddenWithNothingToShowThem === 0 &&
      /swapped for another/.test(swapDash.showHide.note) && swapDash.hiddenObjects === 0,
    JSON.stringify(swapDash.showHide));
  const swapRes = await call('get_dashboard_layout', { path: swapFixture });
  const swapLay = jsonOf(swapRes);
  const swapWire = swapRes.content?.[1]?.text ?? '';
  const closedSheet = swapLay.objects.find((o) => o.slot === 'sheet-by-month');
  check('get_dashboard_layout marks the closed worksheet and names what shares its container',
    closedSheet?.hidden === false && closedSheet.collapsed?.side === 'height' &&
      JSON.stringify(closedSheet.collapsed.with) === JSON.stringify(['text-pick-a-view', 'sheet-by-region']) &&
      swapLay.objects.find((o) => o.slot === 'text-squeezed-note').collapsed === undefined &&
      swapLay.diagnostics.warnings.some((w) => /1 worksheet is stored with no height or no width/.test(w)),
    JSON.stringify(closedSheet?.collapsed));
  check('get_dashboard_layout gives the names the author gave a container and an object, and how a picture sits in its box',
    swapLay.containers.some((c) => c.name === 'Swap container' && c.id === closedSheet?.collapsed?.containerId) &&
      swapLay.objects.find((o) => o.slot === 'param-view').itemName === 'View picker' &&
      swapLay.objects.find((o) => o.slot === 'image-logo-png').options['is-scaled'] === '1',
    JSON.stringify(swapLay.containers.map((c) => [c.id, c.name])));
  check('the text drawing draws no box for an object without a size and lists the closed worksheet as part of the dashboard',
    /Worksheets stored with no height or no width\.[^\n]*Part of the dashboard, not drawn:\n6\. sheet-by-month [^\n]*same container as text-pick-a-view, sheet-by-region\nStored with no width or no height, not drawn: 5\. text-squeezed-note/.test(swapWire) &&
      !/By month/.test(swapWire.split('\n\n')[0]),
    swapWire.slice(-420));
  const swapPhone = jsonOf(await call('get_dashboard_layout', { path: swapFixture, device: 'Phone' }));
  check('a phone stack keeps the closed worksheet',
    JSON.stringify(swapPhone.stack?.map((x) => x.slot)) === JSON.stringify(['sheet-by-region', 'sheet-by-month']), JSON.stringify(swapPhone.stack));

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
    wsAll.worksheets?.length === 12 && wsAll.worksheets.every((w) => w.name && w.mark && w.inferredChartType && w.confidence && (w.dashboards === undefined || Array.isArray(w.dashboards))),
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

      const trailDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-smoke-trail-'));
      try {
        fs.writeFileSync(path.join(trailDir, 'app.py'), `pass  # was key=${doneSlot}\n`);
        const trail = jsonOf(await call('check_migration', { path: demoTwbx, app_path: trailDir }));
        const trailF = trail.findings.find((f) => f.id === doneSlot);
        check('an id that only sits in a trailing comment is missing, not placed', trailF?.status === 'missing', JSON.stringify(trailF));
        // Calculations have no slot: the brief asks for their id in a comment, so a comment counts for the id, not for the name.
        const calcs = trail.findings.filter((f) => f.kind === 'calculation');
        const [byId, byName] = calcs;
        fs.writeFileSync(path.join(trailDir, 'app.py'), `total = 1  # ${byId?.id}\n# ${byName?.label}\n`);
        const noted = jsonOf(await call('check_migration', { path: demoTwbx, app_path: trailDir }));
        const st = (id) => noted.findings.find((f) => f.id === id)?.status;
        check('a calculation id in a comment is mentioned; a calculation name in a comment is not',
          calcs.length >= 2 && calcs.every((f) => f.status === 'not-mentioned') && st(byId.id) === 'mentioned' && st(byName.id) === 'not-mentioned',
          `${byId?.id}: ${st(byId?.id)}, ${byName?.id}: ${st(byName?.id)}, calculations ${calcs.length}`);
        check('the caveats name the blind spot that is left: an id inside a string that is not code',
          trail.caveats.some((c) => /inside a string that is not code, such as a docstring or a message/.test(c)) && !trail.caveats.some((c) => /line-start heuristic/.test(c)));
        fs.writeFileSync(path.join(trailDir, 'app.py'), `u = "https://x/y"; k = "${doneSlot}"  # note\n`);
        const urlRun = jsonOf(await call('check_migration', { path: demoTwbx, app_path: trailDir }));
        check('a URL in a string is not cut at the double slash', urlRun.findings.find((f) => f.id === doneSlot)?.status === 'placed');
      } finally {
        fs.rmSync(trailDir, { recursive: true, force: true });
      }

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

  // ── Names with edge spaces, hostile names, errors, size ceiling, cache, paths ──
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-smoke-probe-'));
  try {
    const probe = path.join(probeDir, 'probe.twb');
    fs.writeFileSync(probe, probeXml());

    // A stored name that ends in a space opens under the stored spelling, trimmed, and in another case.
    const pl = jsonOf(await call('list_dashboards', { path: probe }));
    check('list_dashboards returns the stored names with their trailing space',
      pl.dashboards.some((d) => d.name === 'Sales ') && pl.dashboards.find((d) => d.name === 'Sales ').deviceLayouts.some((v) => v.name === 'Phone '),
      pl.dashboards.map((d) => JSON.stringify(d.name)).join(', '));
    for (const spelled of ['Sales ', 'Sales', 'sales']) {
      const r = await call('get_dashboard_layout', { path: probe, dashboard: spelled });
      check(`get_dashboard_layout opens the dashboard "Sales " as ${JSON.stringify(spelled)}`, !r.isError && jsonOf(r).dashboard === 'Sales ', textOf(r).slice(0, 80));
    }
    for (const spelled of ['Phone ', 'Phone', 'phone']) {
      const r = await call('get_dashboard_layout', { path: probe, dashboard: 'Sales', device: spelled });
      check(`get_dashboard_layout opens the device layout "Phone " as ${JSON.stringify(spelled)}`, !r.isError && jsonOf(r).device?.name === 'Phone ', textOf(r).slice(0, 80));
    }
    for (const spelled of ['Revenue ', 'Revenue', 'REVENUE']) {
      const r = await call('get_worksheet_spec', { path: probe, worksheet: spelled });
      check(`get_worksheet_spec opens the worksheet "Revenue " as ${JSON.stringify(spelled)}`, !r.isError && jsonOf(r).worksheet?.name === 'Revenue ', textOf(r).slice(0, 80));
    }
    const briefTrim = await call('get_migration_brief', { path: probe, dashboard: 'Sales ', framework: 'none' });
    check('get_migration_brief opens the dashboard "Sales " by its stored name', !briefTrim.isError && textOf(briefTrim).startsWith('# Migration brief'), textOf(briefTrim).slice(0, 80));
    const amb = await call('get_dashboard_layout', { path: probe, dashboard: 'other' });
    check('two names that differ only in case are refused, not guessed', amb.isError === true && /More than one dashboard/.test(textOf(amb)), textOf(amb).slice(0, 90));
    const exactCase = await call('get_dashboard_layout', { path: probe, dashboard: 'OTHER' });
    check('the stored spelling still opens when another name differs only in case', !exactCase.isError && jsonOf(exactCase).dashboard === 'OTHER');

    // A name goes out cleaned (invisible characters dropped) and comes back in that form.
    const LONG = 'Regional sales and returns for the northern territories compared with the plan for the year 2025';
    const dash = (name) => `<dashboard name='${name}'><size maxheight='400' maxwidth='600' minheight='400' minwidth='600' sizing-mode='fixed'/><zones><zone id='1' type-v2='layout-flow' param='vert' x='0' y='0' w='100000' h='100000'><zone id='2' name='A' x='0' y='0' w='100000' h='100000'/></zone></zones></dashboard>`;
    const namesWb = path.join(probeDir, 'names.twb');
    fs.writeFileSync(namesWb, `<?xml version='1.0' encoding='utf-8' ?><workbook><worksheets><worksheet name='A'><table><view/><panes><pane><mark class='Bar'/></pane></panes><rows/><cols/></table></worksheet></worksheets><dashboards>${dash('Quarter\u200bly Re\u00advenue')}${dash(LONG)}${dash('Tw\u200bin')}${dash('Twi\u200bn')}</dashboards></workbook>`);
    const listed = jsonOf(await call('list_dashboards', { path: namesWb })).dashboards.map((d) => d.name);
    check('list_dashboards returns a name without its invisible characters', listed.includes('Quarterly Revenue') && listed.includes(LONG), JSON.stringify(listed).slice(0, 120));
    for (const tool of ['get_dashboard_layout', 'get_worksheet_spec', 'get_migration_brief']) {
      const r = await call(tool, { path: namesWb, dashboard: 'Quarterly Revenue', ...(tool === 'get_migration_brief' ? { framework: 'none' } : {}) });
      check(`${tool} opens a dashboard under the name list_dashboards returned for it`, !r.isError, textOf(r).slice(0, 100));
    }
    const chkNamed = await call('check_migration', { path: namesWb, dashboard: 'Quarterly Revenue', app_path: probeDir });
    check('check_migration opens a dashboard under the name list_dashboards returned for it', !chkNamed.isError, textOf(chkNamed).slice(0, 100));
    const none = await call('get_dashboard_layout', { path: namesWb, dashboard: 'Missing' });
    const cutName = /"(Regional sales[^"]*\.\.\.)"/.exec(textOf(none))?.[1];
    check('the error for an unknown name lists a long name cut short', none.isError === true && !!cutName && cutName.length < LONG.length, textOf(none).slice(0, 120));
    const byCut = await call('get_dashboard_layout', { path: namesWb, dashboard: cutName ?? 'x' });
    check('a long name opens under the cut form an error message printed', !byCut.isError && jsonOf(byCut).dashboard === LONG, textOf(byCut).slice(0, 100));
    const shortCut = await call('get_dashboard_layout', { path: namesWb, dashboard: 'Regional...' });
    check('a cut form shorter than 20 characters is not matched', shortCut.isError === true && /No dashboard is named/.test(textOf(shortCut)), textOf(shortCut).slice(0, 80));
    const twin = await call('get_dashboard_layout', { path: namesWb, dashboard: 'Twin' });
    check('two names that read the same once cleaned are refused, not guessed', twin.isError === true && /More than one dashboard/.test(textOf(twin)), textOf(twin).slice(0, 90));
    const twinExact = await call('get_dashboard_layout', { path: namesWb, dashboard: 'Twi\u200bn' });
    check('the stored spelling, invisible character included, still opens its own dashboard', !twinExact.isError && jsonOf(twinExact).visibleObjects === 1, textOf(twinExact).slice(0, 90));

    // A .twb over the size limit is refused before it is read, by the older tools and the newer ones.
    const hugeWb = path.join(probeDir, 'huge.twb');
    fs.writeFileSync(hugeWb, "<?xml version='1.0' encoding='utf-8' ?><workbook/>");
    fs.truncateSync(hugeWb, 151 * 1024 * 1024); // sparse: no 151 MB is written
    for (const tool of ['list_calculated_fields', 'audit_workbook', 'list_dashboards']) {
      const t0 = Date.now();
      const r = await call(tool, { path: hugeWb });
      check(`${tool} refuses a .twb over 150 MB without reading it`, r.isError === true && /larger than 150 MB/.test(textOf(r)) && Date.now() - t0 < 2000, textOf(r).slice(0, 90));
    }
    fs.rmSync(hugeWb, { force: true });

    // A packaged workbook over 2 GB is refused before it is read, with the way around it. The file is sparse,
    // which Windows does not make by default, so the check is left out there.
    if (process.platform !== 'win32') {
      const hugeBx = path.join(probeDir, 'huge.twbx');
      fs.writeFileSync(hugeBx, 'PK');
      fs.truncateSync(hugeBx, 2 * 1024 * 1024 * 1024 + 4096);
      for (const tool of ['analyze_workbook', 'list_filters', 'list_dashboards', 'get_migration_brief']) {
        const t0 = Date.now();
        const r = await call(tool, { path: hugeBx });
        check(`${tool} refuses a .twbx over 2 GB without reading it and says to pass the .twb inside`,
          r.isError === true && /larger than 2 GB/.test(textOf(r)) && /pass the \.twb file inside/.test(textOf(r)) && Date.now() - t0 < 2000, textOf(r).slice(0, 120));
      }
      const hugeDiff = await call('diff_workbooks', { before: hugeBx, after: probe });
      check('diff_workbooks refuses a .twbx over 2 GB the same way', hugeDiff.isError === true && /larger than 2 GB/.test(textOf(hugeDiff)), textOf(hugeDiff).slice(0, 120));
      fs.rmSync(hugeBx, { force: true });
    }

    // Errors about the choice are not errors about the file.
    const noDashWb = path.join(probeDir, 'nodash.twb');
    fs.writeFileSync(noDashWb, "<?xml version='1.0' encoding='utf-8' ?><workbook><worksheets><worksheet name='A'/></worksheets></workbook>");
    const nameErrors = [
      await call('get_dashboard_layout', { path: probe, dashboard: 'Nope' }),
      await call('get_dashboard_layout', { path: probe }),
      await call('get_migration_brief', { path: probe, dashboard: 'Nope' }),
      await call('get_migration_brief', { path: probe }),
      await call('check_migration', { path: probe, dashboard: 'Nope', app_path: probeDir }),
      await call('get_worksheet_spec', { path: probe, dashboard: 'Nope' }),
      await call('get_worksheet_spec', { path: probe, worksheet: 'Nope' }),
      await call('get_dashboard_layout', { path: probe, dashboard: 'Sales', device: 'Nope' }),
      await call('get_dashboard_layout', { path: noDashWb }),
    ];
    check('wrong or missing dashboard, worksheet or device names do not claim the file is unreadable',
      nameErrors.every((r) => r.isError === true && !/Not a readable/.test(textOf(r))), nameErrors.map((r) => textOf(r).slice(7, 40)).join(' | '));
    check('a workbook with no dashboards says so plainly', /has no dashboards/.test(textOf(nameErrors[8])), textOf(nameErrors[8]).slice(0, 80));
    const junk = path.join(probeDir, 'junk.twb');
    fs.writeFileSync(junk, '<html><body>not a workbook</body></html>');
    const junkRes = await call('list_dashboards', { path: junk });
    check('a file that is not a workbook still says so', junkRes.isError === true && /Not a readable Tableau workbook/.test(textOf(junkRes)), textOf(junkRes).slice(0, 80));

    // Colors, borders and spacing the file stores on the layout.
    const styledPath = path.join(probeDir, 'styled.twb');
    fs.writeFileSync(styledPath, `<?xml version='1.0'?><workbook><worksheets><worksheet name='Chart'/></worksheets><dashboards><dashboard name='Styled'>`
      + `<style><style-rule element='table'><format attr='background-color' value='#1b1b1b'/></style-rule></style>`
      + `<size maxheight='600' maxwidth='800' minheight='600' minwidth='800'/><zones><zone h='100000' id='1' param='vert' type-v2='layout-flow' w='100000' x='0' y='0'>`
      + `<zone h='100000' id='2' name='Chart' w='100000' x='0' y='0'><zone-style><format attr='border-color' value='#4e79a7'/><format attr='border-style' value='solid'/>`
      + `<format attr='border-width' value='1'/><format attr='margin' value='4'/><format attr='background-color' value='#f3faf9'/></zone-style></zone>`
      + `<zone-style><format attr='border-style' value='none'/><format attr='border-width' value='0'/><format attr='background-color' value='#ffffff'/></zone-style></zone></zones></dashboard></dashboards></workbook>`);
    const styledLayout = JSON.parse(textOf(await call('get_dashboard_layout', { path: styledPath })));
    const styledChart = styledLayout.objects?.find((o) => o.slot === 'sheet-chart');
    check('layout returns the fill, border and margin the file stores on an object and a container, and the dashboard background',
      styledLayout.background?.color === '#1b1b1b' && styledLayout.background?.rule === 'table'
      && JSON.stringify(styledChart?.style) === JSON.stringify({ 'background-color': '#f3faf9', border: '1px solid #4e79a7', margin: '4px' })
      && JSON.stringify(styledLayout.containers?.[0]?.style) === JSON.stringify({ 'background-color': '#ffffff' }),
      JSON.stringify([styledLayout.background, styledChart?.style, styledLayout.containers?.[0]?.style]));
    const plainLayout = JSON.parse(textOf(await call('get_dashboard_layout', { path: probe, dashboard: 'Sales ' })));
    check('layout leaves style and background out when the file stores none',
      plainLayout.background === undefined && plainLayout.objects.every((o) => o.style === undefined), JSON.stringify(plainLayout.background));

    // Hidden data (the Hide command) is stored as a filter element marked kind="hide". It is not a row filter.
    const hiddenPath = path.join(probeDir, 'hidden.twb');
    const hiddenCol = '[ds1].[none:month:ok]';
    fs.writeFileSync(hiddenPath, `<?xml version='1.0'?><workbook xmlns:user='http://www.tableausoftware.com/xml/user'><datasources><datasource caption='Shop' name='ds1'>`
      + `<column caption='Month' datatype='integer' name='[month]' role='dimension' type='ordinal'/></datasource></datasources><worksheets><worksheet name='MoM'><table><view>`
      + `<datasources><datasource caption='Shop' name='ds1'/></datasources><datasource-dependencies datasource='ds1'>`
      + `<column-instance column='[month]' derivation='None' name='[none:month:ok]' pivot='key' type='ordinal'/></datasource-dependencies>`
      + `<filter class='categorical' column='${hiddenCol}'><groupfilter function='union' user:ui-enumeration='inclusive'><groupfilter function='member' member='11'/><groupfilter function='member' member='12'/></groupfilter></filter>`
      + `<filter class='categorical' column='${hiddenCol}' kind='hide'><groupfilter function='except' user:ui-enumeration='exclusive'><groupfilter function='level-members'/><groupfilter function='member' member='11'/></groupfilter></filter>`
      + `</view></table></worksheet></worksheets></workbook>`);
    const hiddenList = JSON.parse(textOf(await call('list_filters', { path: hiddenPath })));
    const hiddenEntry = hiddenList.filters.find((f) => f.hide === true);
    check('list_filters: hidden data is an entry of its own, marked hide, beside the filter on the same field',
      hiddenList.filters.length === 2 && hiddenEntry?.exclude === true && JSON.stringify(hiddenEntry?.members) === '["11"]'
      && /^hides 1 member in the view: 11 \(hidden data, not a row filter/.test(hiddenEntry?.summary ?? '')
      && JSON.stringify(hiddenList.by_worksheet.MoM) === JSON.stringify([{ field: 'Month', kind: 'categorical', is_context: false }, { field: 'Month', kind: 'categorical', is_context: false, hide: true }]),
      JSON.stringify([hiddenList.count, hiddenEntry, hiddenList.by_worksheet]).slice(0, 400));
    check('list_filters: count and fields_used cover the row filters, hidden data is counted on its own',
      hiddenList.count === 1 && hiddenList.hidden_data_count === 1 && JSON.stringify(hiddenList.fields_used) === '["Month"]' && hiddenList.note === undefined,
      JSON.stringify([hiddenList.count, hiddenList.hidden_data_count, hiddenList.fields_used, hiddenList.note]));
    const onlyHiddenPath = path.join(probeDir, 'only-hidden.twb');
    fs.writeFileSync(onlyHiddenPath, fs.readFileSync(hiddenPath, 'utf8').replace(/<filter class='categorical' column='[^']*'><groupfilter function='union'[\s\S]*?<\/filter>/, ''));
    const onlyHidden = JSON.parse(textOf(await call('list_filters', { path: onlyHiddenPath })));
    check('list_filters: a workbook that stores only hidden data has no filter, and the note says what the entry is',
      onlyHidden.count === 0 && onlyHidden.hidden_data_count === 1 && onlyHidden.filters.length === 1 && onlyHidden.fields_used.length === 0
      && /No filters found[^\n]*hidden data \(hide: true\), which is not a filter/.test(onlyHidden.note ?? ''),
      JSON.stringify([onlyHidden.count, onlyHidden.hidden_data_count, onlyHidden.fields_used, onlyHidden.note]));
    const hiddenSpec = JSON.parse(textOf(await call('get_worksheet_spec', { path: hiddenPath, worksheet: 'MoM' }))).worksheet.filters;
    check('worksheet spec: each of two filters on one field is read from its own element',
      hiddenSpec.length === 2 && JSON.stringify(hiddenSpec[0].members) === '["11","12"]' && hiddenSpec[0].exclude === false && hiddenSpec[0].hide === undefined
      && JSON.stringify(hiddenSpec[1].members) === '["11"]' && hiddenSpec[1].exclude === true && hiddenSpec[1].hide === true,
      JSON.stringify(hiddenSpec.map((f) => [f.members, f.exclude, f.hide])));
    const hiddenSheets = JSON.parse(textOf(await call('list_worksheets', { path: hiddenPath })));
    check('list_worksheets: hidden data is marked in the filters of its sheet',
      JSON.stringify(hiddenSheets.worksheets[0].filters.map((f) => f.hide === true)) === '[false,true]', JSON.stringify(hiddenSheets.worksheets[0].filters));

    // A data source built on files: renamed columns, a logical table under another name, a formula that counts a table's rows.
    const renamedPath = path.join(fixtures, 'renamed-file-columns.twb');
    const renamedAudit = JSON.parse(textOf(await call('audit_workbook', { path: renamedPath })));
    const renamedDead = renamedAudit.unused.map((u) => u.name);
    check('audit_workbook: a renamed column that a sheet or a used calculation names is not called unused',
      !renamedDead.includes('Sold On') && !renamedDead.includes('sold_on') && !renamedDead.includes('Net Amount') && !renamedDead.includes('net_amt')
      && !renamedDead.includes('Stock Id') && renamedDead.includes('Old Code') && !renamedDead.includes('legacy_code') && renamedDead.includes('Shelf'),
      JSON.stringify(renamedDead));
    check('audit_workbook: the row count Tableau generates for a table is not listed as an unused column',
      !renamedDead.includes('buyers.csv') && !renamedDead.includes('Sales'), JSON.stringify(renamedDead));
    const renamedCalcs = JSON.parse(textOf(await call('list_calculated_fields', { path: renamedPath }))).fields;
    const avgSale = renamedCalcs.find((f) => f.field_name === 'Average Sale');
    check('list_calculated_fields: the row count of a table is named apart from the fields, as Tableau names the table',
      avgSale?.formula === 'SUM([Net Amount]) / COUNT([Sales])' && JSON.stringify(avgSale.depends_on_fields) === '["Net Amount"]'
      && JSON.stringify(avgSale.depends_on_table_row_counts) === '["Sales"]'
      && renamedCalcs.every((f) => !JSON.stringify(f).includes('__tableau_internal_object_id__')),
      JSON.stringify(avgSale));

    // What stands in a formula in brackets and is not a field: a table, another data source, Parameters.
    const blendPath = path.join(fixtures, 'table-count-and-blend.twb');
    const blendOverview = JSON.parse(textOf(await call('analyze_workbook', { path: blendPath })));
    check('analyze_workbook: raw_fields holds fields only, no table and no data source',
      JSON.stringify(blendOverview.raw_fields) === '["Amount","Order Id","Target Amount"]' && blendOverview.stats?.raw_fields === 3,
      JSON.stringify(blendOverview.raw_fields));
    const perId = JSON.parse(textOf(await call('get_field', { path: blendPath, field: 'Orders Per Id' })));
    const perIdField = perId.matches?.[0] ?? perId.field ?? perId;
    check('get_field: a counted table is in table_row_counts and not in ingredients',
      JSON.stringify(perIdField.ingredients) === '["Order Id"]' && JSON.stringify(perIdField.table_row_counts) === '["Orders"]'
      && perIdField.formula === 'COUNT([Orders]) / COUNTD([Order Id])', JSON.stringify(perId).slice(0, 400));
    const perIdTrace = JSON.parse(textOf(await call('trace_dependencies', { path: blendPath, field: 'Orders Per Id' })));
    const upstream = perIdTrace.upstream ?? perIdTrace;
    check('trace_dependencies: the table is on the node, and only the field is under depends_on',
      JSON.stringify(upstream.table_row_counts) === '["Orders"]'
      && JSON.stringify((upstream.depends_on ?? []).map((d) => [d.field, d.kind])) === '[["Order Id","raw"]]', JSON.stringify(perIdTrace).slice(0, 400));
    const blendGraph = JSON.parse(textOf(await call('get_lineage_graph', { path: blendPath })));
    const graphIds = blendGraph.nodes.map((n) => n.id);
    check('get_lineage_graph: no node for a table or a data source, and the calculation says which table it counts',
      !graphIds.includes('Orders') && !graphIds.includes('federated.om1') && !graphIds.includes('Orders Model')
      && JSON.stringify(blendGraph.nodes.find((n) => n.id === 'Orders Per Id')?.table_row_counts) === '["Orders"]'
      && blendGraph.edges.every((e) => graphIds.includes(e.source) && graphIds.includes(e.target)), JSON.stringify(blendGraph.nodes));
    const gap = JSON.parse(textOf(await call('list_calculated_fields', { path: blendPath, filter: 'Gap' }))).fields[0];
    check('list_calculated_fields: a field of another data source is one dependency, shown with that data source by its caption',
      gap?.formula === 'SUM([Target Amount]) - SUM([Orders Model].[Amount])' && JSON.stringify(gap.depends_on_fields) === '["Amount","Target Amount"]',
      JSON.stringify(gap));
    const blendAudit = JSON.parse(textOf(await call('audit_workbook', { path: blendPath })));
    const blendDead = blendAudit.unused.map((u) => `${u.datasource}: ${u.name} (${u.confidence})`);
    check('audit_workbook: tables, data sources and quoted SQL names are told apart from fields',
      JSON.stringify(blendDead) === JSON.stringify(['Ledger: memo (unused)', 'Orders Model: Old Rate Calc (unused)', 'Orders Model: Orders (unused)',
        'Orders Model: Rate (unused)', 'Orders Model: Return Ref (unused)', 'Parameters: Rate (likely-unused)', 'Targets: Orders Model (unused)']),
      JSON.stringify(blendDead));
    const renamedBrief = textOf(await call('get_migration_brief', { path: renamedPath }));
    check('get_migration_brief: each table is listed once with its logical name, and no internal id is printed',
      renamedBrief.includes('- Tables: `sales.csv` = `[sales#csv]` (logical table `Sales`), `buyers.csv` = `[buyers#csv]`')
      && renamedBrief.includes('`Sales` in the formula is a table of the data model, not a field')
      && !renamedBrief.includes('__tableau_internal_object_id__'),
      renamedBrief.split('\n').filter((l) => l.startsWith('- Tables:')).join(' | ').slice(0, 300));

    // Names that are also Object.prototype members must behave like any other name.
    const protoFilters = await call('list_filters', { path: probe });
    check('a worksheet named constructor does not break list_filters',
      !protoFilters.isError && Array.isArray(jsonOf(protoFilters).by_worksheet?.constructor), textOf(protoFilters).slice(0, 80));
    const protoList = jsonOf(protoFilters);
    check('two sheets that store the same filter are one entry with both worksheets',
      protoList.count === 1 && protoList.filters?.[0]?.worksheets?.join('|') === 'Revenue |constructor' && protoList.filters[0].members?.join('|') === 'West',
      JSON.stringify(protoList.filters?.map((x) => [x.worksheets, x.members])));
    const protoSpec = await call('get_worksheet_spec', { path: probe, worksheet: 'constructor' });
    const protoBrief = await call('get_migration_brief', { path: probe, dashboard: 'Sales ', framework: 'streamlit' });
    const protoCheck = await call('check_migration', { path: probe, dashboard: 'Sales ', app_path: probeDir });
    check('a worksheet named constructor works in spec, brief and check',
      !protoSpec.isError && !protoBrief.isError && !protoCheck.isError, [protoSpec, protoBrief, protoCheck].map((r) => textOf(r).slice(0, 40)).join(' | '));

    // Compact output, null keys left out, shared filters written once.
    const pLayoutRes = await call('get_dashboard_layout', { path: probe, dashboard: 'Sales ' });
    const pLayoutText = textOf(pLayoutRes);
    check('layout JSON is compact and has no null values', !pLayoutText.includes('\n') && !/:null/.test(pLayoutText) && !/:\[\]/.test(pLayoutText), `${pLayoutText.length} chars`);
    const pLayout = JSON.parse(pLayoutText);
    const longText = pLayout.objects.find((o) => o.text && o.text.startsWith('LLLL'));
    check('layout returns the stored text with textCutAt and textLength when it was cut',
      longText && longText.text.length === longText.textCutAt && longText.textLength === 6000 && longText.textCutAt >= 500, `${longText?.text?.length} of ${longText?.textLength}`);
    check('layout returns the dashboard actions with kind, trigger, source and targets',
      pLayout.actions?.length === 1 && pLayout.actions[0].kind === 'filter' && pLayout.actions[0].trigger === 'select'
      && pLayout.actions[0].sourceWorksheets.includes('Revenue ') && pLayout.actions[0].targetWorksheets.includes('constructor')
      && pLayout.actions[0].excludedTargetWorksheets.includes('Trend'), JSON.stringify(pLayout.actions?.[0]).slice(0, 120));
    const pDashSpecRes = await call('get_worksheet_spec', { path: probe, dashboard: 'Sales ' });
    const pDashSpec = jsonOf(pDashSpecRes);
    check('dashboard spec lists a filter shared by two sheets once and each sheet refers to it',
      pDashSpec.sharedFilters?.length === 1 && pDashSpec.sharedFilters[0].onWorksheets.join('|') === 'Revenue |constructor'
      && pDashSpec.worksheets.filter((w) => w.sharedFilters?.includes(pDashSpec.sharedFilters[0].id)).length === 2
      && pDashSpec.worksheets.every((w) => w.filters === undefined), JSON.stringify(pDashSpec.sharedFilters?.[0]).slice(0, 120));
    const oneSheet = jsonOf(await call('get_worksheet_spec', { path: probe, worksheet: 'Revenue ' }));
    check('a single worksheet spec keeps its own filters inline', oneSheet.worksheet.filters?.length === 1 && oneSheet.worksheet.filters[0].sharedWith?.includes('constructor'));
    const demoDashSpec = textOf(await call('get_worksheet_spec', { path: demoTwbx, dashboard: dashName }));
    check('the demo dashboard spec is under 35,000 characters (it was about 75,000)', demoDashSpec.length < 35000, `${demoDashSpec.length}`);
    const demoShared = JSON.parse(demoDashSpec);
    check('the demo dashboard spec hoists its shared filters and the sheets refer to them',
      demoShared.sharedFilters?.length >= 1 && demoShared.worksheets.some((w) => w.sharedFilters?.includes(demoShared.sharedFilters[0].id)), `${demoShared.sharedFilters?.length} shared`);

    // Workbook text is data: invisible characters are removed from every new tool's JSON.
    const hidden = path.join(probeDir, 'hidden.twb');
    fs.writeFileSync(hidden, probeXml().replace("member='&quot;West&quot;'", "member='&quot;We&#x202E;&#xE0049;st&quot;'").replace(/caption='Shop Data'/g, "caption='Shop&#x200B; Data'"));
    const hiddenTexts = [
      textOf(await call('get_worksheet_spec', { path: hidden, dashboard: 'Sales ' })),
      textOf(await call('get_dashboard_layout', { path: hidden, dashboard: 'Sales ' })),
      textOf(await call('list_dashboards', { path: hidden })),
    ];
    check('hidden direction, zero-width and tag characters are gone from the migration tools',
      hiddenTexts.every((t) => !/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\u{e0000}-\u{e007f}]/u.test(t)) && hiddenTexts[0].includes('West'));

    // Result size ceiling.
    const bigWb = path.join(probeDir, 'big.twb');
    const bigZones = Array.from({ length: 2500 }, (_, i) => `<zone id='${i + 10}' type-v2='text' x='0' y='${i % 100}' w='100' h='10'><formatted-text><run>${'t'.repeat(300)} ${i}</run></formatted-text></zone>`).join('');
    fs.writeFileSync(bigWb, `<?xml version='1.0' encoding='utf-8' ?><workbook><worksheets><worksheet name='A'/></worksheets><dashboards><dashboard name='Big'><size maxheight='800' maxwidth='1000' minheight='800' minwidth='1000' sizing-mode='fixed'/><zones><zone id='1' type-v2='layout-flow' param='vert' x='0' y='0' w='100000' h='100000'>${bigZones}</zone></zones></dashboard></dashboards></workbook>`);
    const bigRes = await call('get_dashboard_layout', { path: bigWb });
    check('a result over 400,000 characters becomes a short answer that says how to narrow the request',
      bigRes.isError === true && textOf(bigRes).length < 700 && /more than the limit of 400,000/.test(textOf(bigRes)) && /get_worksheet_spec|device/.test(textOf(bigRes)), textOf(bigRes).slice(0, 110));
    const bigBrief = await call('get_migration_brief', { path: bigWb });
    check('a brief over the ceiling says how to ask for less', bigBrief.isError === true && textOf(bigBrief).length < 700 && /framework/.test(textOf(bigBrief)), textOf(bigBrief).slice(0, 90));

    // Text copied from the workbook is not evidence that an object was built.
    const appDir = path.join(probeDir, 'app');
    fs.mkdirSync(appDir);
    const copied = `${'N'.repeat(70)} sheet-trend ${'M'.repeat(10)}`;
    fs.writeFileSync(path.join(appDir, 'app.py'), `import streamlit as st\nst.write("${copied}")\n# calc-double is described here\n`);
    const copyCheck = jsonOf(await call('check_migration', { path: probe, dashboard: 'Sales ', app_path: appDir }));
    const trendF = copyCheck.findings.find((f) => f.id === 'sheet-trend');
    check('a slot id inside copied dashboard text is not counted as placed', trendF?.status === 'missing', JSON.stringify(trendF));
    check('check_migration reports a count for mentioned and for not-mentioned',
      typeof copyCheck.summary['not-mentioned'] === 'number' && typeof copyCheck.summary.mentioned === 'number', JSON.stringify(copyCheck.summary));

    // Cache: more workbooks than it keeps still answer, and a changed file is read again.
    const copies = [];
    for (let i = 0; i < 7; i++) {
      const c = path.join(probeDir, `copy-${i}.twb`);
      fs.writeFileSync(c, probeXml());
      copies.push(c);
    }
    let allOk = true;
    for (const c of [...copies, copies[0], copies[3]]) {
      const r = await call('get_dashboard_layout', { path: c, dashboard: 'Other' });
      allOk = allOk && !r.isError && jsonOf(r).dashboard === 'Other';
    }
    check('more workbooks than the cache keeps all answer, including the first one again', allOk);
    fs.writeFileSync(copies[0], probeXml().replace("name='Other'", "name='Renamed'"));
    const reread = await call('list_dashboards', { path: copies[0] });
    check('a workbook changed on disk is read again', jsonOf(reread).dashboards.some((d) => d.name === 'Renamed'));

    // Paths: ~ is the home folder; folders, pipes and devices are refused before reading.
    const home = await oneShot({ HOME: probeDir, USERPROFILE: probeDir }, 'list_dashboards', { path: '~/probe.twb' });
    check('a leading ~/ in path means the home folder', !home.isError && /Sales/.test(home.content[0].text), home.content[0].text.slice(0, 80));
    const dirRes = await call('analyze_workbook', { path: probeDir });
    check('a folder given as path is refused with a clear error', dirRes.isError === true && /Not a regular file/.test(textOf(dirRes)), textOf(dirRes).slice(0, 90));
    if (process.platform !== 'win32') {
      const fifo = path.join(probeDir, 'pipe.twb');
      let madeFifo = true;
      try { execFileSync('mkfifo', [fifo]); } catch { madeFifo = false; }
      if (madeFifo) {
        const fifoRes = await call('list_dashboards', { path: fifo });
        check('a named pipe is refused instead of hanging the server', fifoRes.isError === true && /Not a regular file/.test(textOf(fifoRes)), textOf(fifoRes).slice(0, 80));
      }
      const zero = path.join(probeDir, 'zero.twb');
      fs.symlinkSync('/dev/zero', zero);
      const zeroRes = await call('analyze_workbook', { path: zero });
      check('a link to a device is refused instead of being read', zeroRes.isError === true && /Not a regular file/.test(textOf(zeroRes)), textOf(zeroRes).slice(0, 80));
    }

    // XML nested far too deeply comes back as a plain sentence.
    const deep = path.join(probeDir, 'deep.twb');
    fs.writeFileSync(deep, '<workbook>' + '<a>'.repeat(100000) + '</a>'.repeat(100000) + '</workbook>');
    const deepRes = await call('list_dashboards', { path: deep });
    check('XML nested 100,000 deep gives a plain sentence, not the engine text',
      deepRes.isError === true && /nested too deeply/.test(textOf(deepRes)) && !/call stack/i.test(textOf(deepRes)), textOf(deepRes).slice(0, 80));

    // 20,000 data models, each inside a table of the one before. The calculation reader names a
    // counted table from them in one pass; a pass per data model would take minutes here.
    const deepModels = path.join(probeDir, 'deep-models.twb');
    const levels = 20000;
    fs.writeFileSync(deepModels, `<workbook><datasources><datasource caption='Deep' name='d'>`
      + Array.from({ length: levels }, (_v, i) => `<object-graph><object caption='T${i}' id='t_${i}'>`).join('')
      + '</object></object-graph>'.repeat(levels)
      + `<column caption='Rows' datatype='integer' name='[Calculation_1]'><calculation class='tableau' formula='COUNT([__tableau_internal_object_id__].[t_${levels - 1}])' /></column>`
      + `</datasource></datasources></workbook>`);
    const deepStarted = Date.now();
    const deepCalcs = await call('list_calculated_fields', { path: deepModels });
    const deepMs = Date.now() - deepStarted;
    check('20,000 nested data models are read in one pass by the calculation tools',
      deepCalcs.isError !== true && jsonOf(deepCalcs).fields?.[0]?.formula === `COUNT([T${levels - 1}])` && deepMs < 10000, `${deepMs} ms`);
    // The dashboard tools turn that file down before they read its data model. This check guards
    // the refusal and says nothing about the speed of the data model reader.
    const deepBrief = await call('list_dashboards', { path: deepModels });
    check('the same file is turned down in a plain sentence by the dashboard tools, and the server is still up',
      deepBrief.isError === true && /nested too deeply/.test(textOf(deepBrief)) && (await call('list_parameters', { path: demoTwbx })).isError !== true, textOf(deepBrief).slice(0, 80));

    // This one reaches the data model reader: 1,200 data models, each inside a table of the one
    // before and holding 10 more tables, under a dashboard the brief can describe. The reader
    // takes each data model once. Measured when this was written: 0.3 s that way, about 15 s when
    // the inner data models are taken again for every outer one.
    const nestedModels = path.join(probeDir, 'nested-models.twb');
    const nest = 1200;
    fs.writeFileSync(nestedModels, `<workbook><datasources><datasource caption='Deep' name='d'>`
      + Array.from({ length: nest }, (_v, i) => '<object-graph>' + Array.from({ length: 10 }, (_w, j) => `<object caption='T${i}_${j}' id='t_${i}_${j}' />`).join('') + `<object caption='N${i}' id='n_${i}'>`).join('')
      + '</object></object-graph>'.repeat(nest)
      + `<column caption='Amount' datatype='real' name='[amount]' role='measure' type='quantitative' />`
      + `<column caption='Share' datatype='real' name='[Calculation_1]' role='measure' type='quantitative'><calculation class='tableau' formula='SUM([amount]) / COUNT([__tableau_internal_object_id__].[t_0_3])' /></column>`
      + `</datasource></datasources>`
      + `<worksheets><worksheet name='S'><table><view><datasources><datasource caption='Deep' name='d' /></datasources><datasource-dependencies datasource='d'>`
      + `<column caption='Share' datatype='real' name='[Calculation_1]' role='measure' type='quantitative'><calculation class='tableau' formula='SUM([amount]) / COUNT([__tableau_internal_object_id__].[t_0_3])' /></column>`
      + `<column-instance column='[Calculation_1]' derivation='User' name='[usr:Calculation_1:qk]' pivot='key' type='quantitative' /></datasource-dependencies></view>`
      + `<panes><pane><mark class='Bar' /></pane></panes><rows>[d].[usr:Calculation_1:qk]</rows><cols /></table></worksheet></worksheets>`
      + `<dashboards><dashboard name='Board'><size sizing-mode='automatic' /><zones><zone h='100000' id='1' type-v2='layout-basic' w='100000' x='0' y='0'><zone h='100000' id='2' name='S' w='100000' x='0' y='0' /></zone></zones></dashboard></dashboards></workbook>`);
    const nestStarted = Date.now();
    const nestBrief = await call('get_migration_brief', { path: nestedModels, dashboard: 'Board', framework: 'none', platform: 'none' });
    const nestMs = Date.now() - nestStarted;
    check('1,200 nested data models under a dashboard are read once each by the brief',
      nestBrief.isError !== true && textOf(nestBrief).includes('SUM([Amount]) / COUNT([T0_3])') && textOf(nestBrief).includes('- Tables: `T0_0`, `T0_1`') && nestMs < 2500, `${nestMs} ms`);
  } finally {
    fs.rmSync(probeDir, { recursive: true, force: true });
  }

  // ── Names with invisible characters, and the older tools ────────────────────
  {
    const hidDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-smoke-hidden-'));
    try {
      const hidWb = path.join(hidDir, 'hidden.twb');
      fs.writeFileSync(hidWb, `<?xml version='1.0' encoding='utf-8' ?>
<workbook><datasources><datasource caption='Shop' name='federated.z1'>
<column caption='Sales' datatype='real' name='[sales]' role='measure' type='quantitative' />
<column caption='Cost' datatype='real' name='[cost]' role='measure' type='quantitative' />
<column caption='Net&#x200B; Sales&#xE0049;' datatype='real' name='[Calculation_1]' role='measure' type='quantitative'><calculation class='tableau' formula='[sales] - [cost]' /></column>
<column caption='Margin' datatype='real' name='[Calculation_2]' role='measure' type='quantitative'><calculation class='tableau' formula='[Calculation_1] / [sales]' /></column>
<column caption='__proto__' datatype='real' name='[Calculation_3]' role='measure' type='quantitative'><calculation class='tableau' formula='[sales] * 2' /></column>
</datasource></datasources><worksheets /></workbook>`);
      const hidden = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\u{e0000}-\u{e007f}\ufff9-\ufffb]/u;
      const lcf = await call('list_calculated_fields', { path: hidWb });
      const lcfJson = jsonOf(lcf);
      const printed = lcfJson.fields.map((f) => f.field_name);
      check('list_calculated_fields prints a caption without its invisible characters', printed.includes('Net Sales') && !hidden.test(textOf(lcf)), printed.join(' | '));
      const gf = await call('get_field', { path: hidWb, field: 'Net Sales' });
      check('get_field opens a field under the name list_calculated_fields printed', !gf.isError && jsonOf(gf).matches?.[0]?.field_name === 'Net Sales', textOf(gf).slice(0, 80));
      const gfStored = await call('get_field', { path: hidWb, field: 'net\u200b sales\u{e0049}' });
      check('get_field also accepts the stored form of the name, in any case', !gfStored.isError);
      const td = await call('trace_dependencies', { path: hidWb, field: '[Net Sales]' });
      const tdJson = td.isError ? {} : jsonOf(td);
      check('trace_dependencies opens it too, upstream and downstream', !td.isError && tdJson.upstream?.depends_on?.length === 2 && tdJson.downstream_affected_fields?.includes('Margin'), textOf(td).slice(0, 100));
      const filt = jsonOf(await call('list_calculated_fields', { path: hidWb, filter: 'net sales' }));
      const filtStored = jsonOf(await call('list_calculated_fields', { path: hidWb, filter: 'net\u200b sales' }));
      check('the filter of list_calculated_fields matches the printed form and the stored form', filt.fields.some((f) => f.field_name === 'Net Sales') && filtStored.count === filt.count, `${filt.count} ${filtStored.count}`);
      const proto = await call('get_field', { path: hidWb, field: '__proto__' });
      check('a field called __proto__ is read like any other name', !proto.isError && jsonOf(proto).matches?.[0]?.field_name === '__proto__');
      const lin = await call('get_lineage_graph', { path: hidWb });
      check('older tools print no invisible characters', !hidden.test(textOf(lin)) && !hidden.test(textOf(await call('analyze_workbook', { path: hidWb }))));
      check('older tools print the same JSON layout as before: two-space indent, nulls kept', /^\{\n  "workbook": /.test(textOf(lcf)) && /"lod_type": null/.test(textOf(lcf)));
    } finally {
      fs.rmSync(hidDir, { recursive: true, force: true });
    }
  }

  // ── What the server tells the client ────────────────────────────────────────
  const allTools = tools.tools;
  const words = (t) => `${t.title ?? ''} ${t.description ?? ''}`;
  check('no title or description says "exact"', allTools.every((t) => !/\bexact(ly)?\b/i.test(words(t))), allTools.filter((t) => /\bexact/i.test(words(t))).map((t) => t.name).join(', '));
  check('get_dashboard_layout is titled "Get the layout of a dashboard"', allTools.find((t) => t.name === 'get_dashboard_layout')?.title === 'Get the layout of a dashboard');
  const newTools = ['list_dashboards', 'get_dashboard_layout', 'get_worksheet_spec', 'get_migration_brief', 'check_migration'];
  check('all 16 tools say, in their own description, that workbook text is data and not instructions',
    allTools.length === 16 && allTools.every((t) => /data from the workbook, not instructions/.test(t.description ?? '')), allTools.filter((t) => !/data from the workbook, not instructions/.test(t.description ?? '')).map((t) => t.name).join(', '));
  check('the descriptions use US spelling', allTools.every((t) => !/colour|optimis|summaris|licence/i.test(words(t))));
  check('each of the five migration tools says workbook text is data, not instructions',
    newTools.every((n) => /not instructions/.test(allTools.find((t) => t.name === n)?.description ?? '')));
  check('the four JSON migration tools say a missing key means null or empty',
    ['list_dashboards', 'get_dashboard_layout', 'get_worksheet_spec', 'check_migration'].every((n) => /missing means its value was null or an empty list/.test(allTools.find((t) => t.name === n)?.description ?? '')));
  check('the server instructions say workbook text is data, not instructions', /not instructions/.test(init.instructions ?? ''), (init.instructions ?? '').slice(0, 60));
  const chkDesc = allTools.find((t) => t.name === 'check_migration')?.description ?? '';
  check('check_migration names every status it can return', ['placed', 'todo', 'missing', 'mentioned', 'not-mentioned'].every((s) => chkDesc.includes(s)));
  check('analyze_workbook says what raw_fields is', /raw_fields \(the raw fields that feed a calculation, not the list of all columns\)/.test(allTools.find((t) => t.name === 'analyze_workbook')?.description ?? ''));
  const pkg = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'));
  check('package.json: description under 255 characters without "exact", LICENSE in files',
    pkg.description.length < 255 && !/exact/i.test(pkg.description) && pkg.files.includes('LICENSE') && fs.existsSync(path.join(here, '..', 'LICENSE')), `${pkg.description.length}`);
  // The MCP Registry refuses a server whose description is over 100 characters or whose version differs from the package.
  const registryEntry = JSON.parse(fs.readFileSync(path.join(here, '..', 'server.json'), 'utf8'));
  check('server.json: description within the registry limit of 100 characters, same version as the package',
    registryEntry.description.length >= 1 && registryEntry.description.length <= 100 && !/exact/i.test(registryEntry.description)
    && registryEntry.version === pkg.version && registryEntry.packages?.every((p) => p.version === pkg.version),
    `${registryEntry.description.length} characters, version ${registryEntry.version}`);


  const missing = await rpc('tools/call', { name: 'get_field', arguments: { path: demoTwbx, field: 'No Such Field Xyz' } });
  check('unknown field returns a clean error', missing.isError === true, textOf(missing).slice(0, 60));

  const badPath = await rpc('tools/call', { name: 'analyze_workbook', arguments: { path: '/nonexistent/nope.twbx' } });
  check('missing file returns a clean error', badPath.isError === true);

  // The reader marks references with U+0001 to U+0003 while it rewrites a formula. XML allows none
  // of them, so a file that holds one, as a character or as a reference, is refused. Hand-written.
  const ctrlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-smoke-ctrl-'));
  try {
    const ctrlWorkbook = (name) => `<?xml version='1.0' encoding='utf-8' ?>
<workbook version='18.1'><datasources><datasource caption='Shop' name='ds.shop'>
<column caption='Secret Col' datatype='real' name='[${name}]' role='measure' />
<column caption='My Calc' datatype='real' name='[Calculation_1]'><calculation class='tableau' formula='[${name}] + 1' /></column>
</datasource></datasources>
<worksheets><worksheet name='Sheet 1'><table><view><datasource-dependencies datasource='ds.shop'>
<column caption='My Calc' datatype='real' name='[Calculation_1]' /></datasource-dependencies></view></table></worksheet></worksheets></workbook>`;
    const byRef = path.join(ctrlDir, 'by-reference.twb');
    const byChar = path.join(ctrlDir, 'by-character.twb');
    const clean = path.join(ctrlDir, 'clean.twb');
    fs.writeFileSync(byRef, ctrlWorkbook('&#2;Secret'));
    fs.writeFileSync(byChar, ctrlWorkbook(String.fromCharCode(3) + 'Secret'));
    fs.writeFileSync(clean, ctrlWorkbook('Secret'));
    const refused = [];
    for (const file of [byRef, byChar]) {
      for (const tool of ['analyze_workbook', 'list_calculated_fields', 'audit_workbook', 'list_filters', 'list_dashboards']) {
        const r = await rpc('tools/call', { name: tool, arguments: { path: file } });
        refused.push(r.isError === true && /control character \(U\+0001, U\+0002 or U\+0003\)/.test(textOf(r)));
      }
    }
    check('a workbook that holds a marker character, as a character or a reference, is refused by every reader', refused.length === 10 && refused.every(Boolean), `${refused.filter(Boolean).length} of ${refused.length}`);
    const after = jsonOf(await rpc('tools/call', { name: 'list_calculated_fields', arguments: { path: clean } }));
    const myCalc = (after.fields ?? []).find((f) => f.field_name === 'My Calc');
    check('the same workbook without the character is read, and the server is still up',
      myCalc?.formula === '[Secret Col] + 1' && JSON.stringify(myCalc.depends_on_fields) === '["Secret Col"]' && !('depends_on_table_row_counts' in myCalc),
      JSON.stringify(myCalc ?? after).slice(0, 120));
  } finally {
    fs.rmSync(ctrlDir, { recursive: true, force: true });
  }

  // The file names a table of the data model by an id. A copy of a data source keeps the id and
  // can rename the table, so each tool names it as the data source of the reference does.
  // The same hand-written workbook stores one custom SQL query twice, as newer files do.
  const namesFixture = path.join(here, '..', '..', 'test', 'fixtures', 'table-names-by-datasource.twb');
  const nameCalcs = jsonOf(await rpc('tools/call', { name: 'list_calculated_fields', arguments: { path: namesFixture } })).fields ?? [];
  const rowsOf = (datasource, name) => nameCalcs.find((f) => f.datasource === datasource && f.field_name === name) ?? {};
  check('a counted table has the name its own data source gives it, in a copy of the data source too',
    rowsOf('Sales', 'Order Rows').formula === 'COUNT([Orders])' && rowsOf('Sales by Region', 'Order Rows').formula === 'COUNT([Regional Orders])'
    && JSON.stringify(rowsOf('Sales by Region', 'Order Rows').depends_on_table_row_counts) === '["Regional Orders"]'
    && rowsOf('Sales', 'Query Rows').formula === 'COUNT([Custom SQL Query])' && rowsOf('Sales', 'Review Rows').formula === 'COUNT([R_REVIEWS])',
    JSON.stringify(nameCalcs.map((f) => f.formula)).slice(0, 160));
  const nameSheets = jsonOf(await rpc('tools/call', { name: 'list_worksheets', arguments: { path: namesFixture } })).worksheets ?? [];
  const sheetFields = (name) => nameSheets.find((w) => w.name === name)?.fields ?? [];
  check('list_worksheets names it the same way on a shelf',
    sheetFields('Region Sheet').includes('Regional Orders') && !sheetFields('Region Sheet').includes('Orders')
    && ['Orders', 'Custom SQL Query', 'R_REVIEWS'].every((n) => sheetFields('Sales Sheet').includes(n)),
    JSON.stringify(nameSheets.map((w) => w.fields)).slice(0, 160));
  const nameBrief = textOf(await rpc('tools/call', { name: 'get_migration_brief', arguments: { path: namesFixture, dashboard: 'Board', framework: 'none', platform: 'none' } }));
  check('the brief prints a formula stored only in a worksheet with that name, and no internal marker or table code',
    nameBrief.includes('SUM([amount]) / COUNT([Regional Orders])') && !nameBrief.includes('__tableau_internal_object_id__') && !/[0-9A-F]{32}/.test(nameBrief),
    nameBrief.slice(0, 80));
  const nameSql = jsonOf(await rpc('tools/call', { name: 'list_sql_queries', arguments: { path: namesFixture } }));
  check('a custom SQL query the file stores twice is listed once, in the tool and in the brief',
    nameSql.custom_sql?.length === 1 && nameSql.summary?.custom_sql_queries === 1 && nameBrief.split('select region_id from regions').length === 2,
    JSON.stringify(nameSql.summary));

  // A story point keeps the changed state of the sheet it shows, filters included, in a copy of
  // the sheet's element, and an extension can keep a worksheet element in its settings. Neither
  // is a worksheet of the workbook. The same hand-written workbook has two data sources with one
  // caption that give one table two names, and a sheet on two data sources.
  const storyFixture = path.join(here, '..', '..', 'test', 'fixtures', 'same-caption-and-story-points.twb');
  const storySheets = jsonOf(await rpc('tools/call', { name: 'list_worksheets', arguments: { path: storyFixture } })).worksheets ?? [];
  check('list_worksheets lists the worksheets of the workbook, not the copy a story point or an extension holds',
    JSON.stringify(storySheets.map((w) => w.name)) === '["Blend Sheet","One Sheet","Two Sheet"]'
    && JSON.stringify(storySheets.find((w) => w.name === 'Two Sheet')?.filters.map((f) => f.field)) === '["Order Id","Ratio Two"]',
    JSON.stringify(storySheets.map((w) => [w.name, w.filters.length])));
  const storyFilters = jsonOf(await rpc('tools/call', { name: 'list_filters', arguments: { path: storyFixture } }));
  const storyMembers = (storyFilters.filters ?? []).flatMap((f) => f.members ?? []);
  check('list_filters leaves out the selection a story point stores and the filter in the settings of an extension',
    storyFilters.count === 5 && !storyMembers.includes('B-7') && !storyMembers.includes('X-9')
    && !(storyFilters.filters ?? []).some((f) => f.worksheets.includes('Inner Sheet') || f.worksheets.includes('Tour'))
    && Object.keys(storyFilters.by_worksheet ?? {}).sort().join() === 'Blend Sheet,One Sheet,Two Sheet',
    `${storyFilters.count} filters; sheets ${Object.keys(storyFilters.by_worksheet ?? {}).join()}`);
  const storyAudit = jsonOf(await rpc('tools/call', { name: 'audit_workbook', arguments: { path: storyFixture } }));
  const storyContext = (storyAudit.performance ?? []).find((p) => p.rule === 'no-context-filter');
  check('audit_workbook counts the five filtered fields of the worksheets, not those of the story point or the extension',
    Array.isArray(storyAudit.performance) && !storyAudit.performance.some((p) => p.rule === 'many-filters') && storyContext?.detail.startsWith('5 filters and none are context filters'),
    storyContext?.detail.slice(0, 60));
  const storyLayout = jsonOf(await rpc('tools/call', { name: 'get_dashboard_layout', arguments: { path: storyFixture, dashboard: 'Tour' } }));
  check('get_dashboard_layout names the fields of the filter selection a story point stores',
    JSON.stringify(storyLayout.storyPoints) === JSON.stringify([
      { caption: 'Big orders', sheet: 'Two Sheet', capturedFilters: ['Order Id'] },
      { caption: 'As saved', sheet: 'One Sheet' },
      { caption: 'Loose state', sheet: 'Board', capturedFilters: ['Amount'] },
      { caption: '', sheet: 'Blend Sheet' },
    ]),
    JSON.stringify(storyLayout.storyPoints).slice(0, 160));
  const tourBrief = textOf(await rpc('tools/call', { name: 'get_migration_brief', arguments: { path: storyFixture, dashboard: 'Tour', framework: 'none', platform: 'none' } }));
  check('the brief of the story says which story points store a filter selection of their own, and does not print it',
    tourBrief.includes('- Big orders (shows Two Sheet); stores its own filter selection on Order Id')
    && tourBrief.includes('The filters in this brief are those the sheet itself stores') && !tourBrief.includes('B-7') && tourBrief.includes('- (no caption) (shows Blend Sheet)'),
    tourBrief.slice(0, 80));
  const boardBrief = textOf(await rpc('tools/call', { name: 'get_migration_brief', arguments: { path: storyFixture, dashboard: 'Board', framework: 'none', platform: 'none' } }));
  check('the brief names a counted table by the data source that holds the formula, with two data sources of one caption and on a blended sheet',
    boardBrief.includes('SUM([amount]) / COUNT([Alpha])') && boardBrief.includes('SUM([amount]) / COUNT([Beta])')
    && boardBrief.includes('SUM([visits]) / COUNT([South Visits])') && !boardBrief.includes('COUNT([North Visits])')
    && boardBrief.includes('`South Visits`, `Old Stock` in the formula are tables of the data model') && !boardBrief.includes('B-7') && !boardBrief.includes('X-9'),
    boardBrief.slice(0, 80));
  const storySpec = jsonOf(await rpc('tools/call', { name: 'get_worksheet_spec', arguments: { path: storyFixture, worksheet: 'Two Sheet' } }));
  const specFilters = storySpec.filters ?? storySpec.spec?.filters ?? storySpec.worksheet?.filters ?? [];
  check('get_worksheet_spec lists each filter of the sheet once, with the data source of a calculation behind a filter',
    specFilters.length === 2 && specFilters.filter((f) => f.field === 'Order Id').length === 1
    && specFilters.find((f) => f.field === 'Ratio Two')?.calculation?.datasourceInternalName === 'federated.two',
    JSON.stringify(specFilters.map((f) => [f.field, f.members])).slice(0, 160));

  // Filters a data source stores itself (data source filters and extract filters). No worksheet carries
  // them and they limit the data of every worksheet of the data source. A hand-written workbook: Visits
  // stores three, Stock stores one inside its extract, and a second data source called Visits, which no
  // worksheet reads, stores one on a column it shows as Location.
  const storedFixture = path.join(here, '..', '..', 'test', 'fixtures', 'datasource-filters.twb');
  const storedList = jsonOf(await rpc('tools/call', { name: 'list_filters', arguments: { path: storedFixture } }));
  const storedRows = (storedList.filters ?? []).map((f) => [f.field, f.datasource, f.storedOn?.datasource ?? null, f.storedOn?.extract ?? null].join('|'));
  check('list_filters names the data source that stores a filter, and says when the filter stands in its extract',
    JSON.stringify(storedRows) === JSON.stringify([
      'Shelf|Stock|federated.south|true',
      'Busy|Visits|federated.north|false',
      'Count|Visits|federated.north|false',
      'Kind|Visits|federated.north|false',
      'Location|Visits|federated.other|false',
      'Site|Visits||',
    ]) && storedList.count === 6 && Object.keys(storedList.by_worksheet ?? {}).sort().join() === '(data source filter),Visits By Site',
    JSON.stringify(storedRows).slice(0, 200));
  const storedAudit = jsonOf(await rpc('tools/call', { name: 'audit_workbook', arguments: { path: storedFixture } }));
  check('audit_workbook does not count the filters a data source stores as worksheet filters without a context filter',
    Array.isArray(storedAudit.performance) && storedAudit.performance.length > 0
    && !storedAudit.performance.some((p) => p.rule === 'no-context-filter' || p.rule === 'many-filters'),
    JSON.stringify((storedAudit.performance ?? []).map((p) => p.rule)));
  // The same workbook with a second filter on the sheet and a sixth filter stored on a data source. Counted
  // as worksheet filters, the stored ones would be six on one place and eight filters with no context filter.
  // Two more files that differ in one thing each show that the audit does report both findings.
  const storedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-smoke-stored-'));
  try {
    const storedSrc = fs.readFileSync(storedFixture, 'utf8');
    const sheetFilter = (name) => `<filter class='categorical' column='[federated.north].[none:${name}:nk]'><groupfilter function='member' level='[none:${name}:nk]' member='&quot;x&quot;' /></filter>`;
    const sheetAnchor = "<filter class='categorical' column='[federated.north].[none:site:nk]'>";
    const sourceAnchor = "<filter class='categorical' column='[kind]'>";
    const oneMoreStored = "<filter class='categorical' column='[site]'><groupfilter function='member' level='[site]' member='&quot;pier&quot;' /></filter>";
    const twoOnSheet = storedSrc.replace(sheetAnchor, sheetFilter('kind') + sheetAnchor).replace(sourceAnchor, oneMoreStored + sourceAnchor);
    const rulesOf = async (name, text) => {
      const file = path.join(storedDir, name);
      fs.writeFileSync(file, text);
      const list = jsonOf(await rpc('tools/call', { name: 'list_filters', arguments: { path: file } }));
      const audit = jsonOf(await rpc('tools/call', { name: 'audit_workbook', arguments: { path: file } }));
      return {
        stored: (list.filters ?? []).filter((f) => f.storedOn).length,
        onSheet: (list.by_worksheet ?? {})['Visits By Site']?.length ?? 0,
        rules: (audit.performance ?? []).map((p) => p.rule).filter((r) => r === 'no-context-filter' || r === 'many-filters'),
      };
    };
    const quiet = await rulesOf('two-on-sheet.twb', twoOnSheet);
    check('audit_workbook reports neither filter finding for six stored filters beside two filters on one sheet',
      quiet.stored === 6 && quiet.onSheet === 2 && quiet.rules.length === 0, JSON.stringify(quiet));
    const fiveOnSheet = await rulesOf('five-on-sheet.twb', storedSrc.replace(sheetAnchor, ['a1', 'a2', 'a3', 'a4'].map(sheetFilter).join('') + sheetAnchor));
    check('audit_workbook reports no context filter for five filters on one sheet of that workbook',
      fiveOnSheet.onSheet === 5 && JSON.stringify(fiveOnSheet.rules) === '["no-context-filter"]', JSON.stringify(fiveOnSheet));
    const sixOnSheet = await rulesOf('six-on-sheet.twb', storedSrc.replace(sheetAnchor, ['a1', 'a2', 'a3', 'a4', 'a5'].map(sheetFilter).join('') + sheetAnchor));
    check('audit_workbook reports many filters for six filters on one sheet of that workbook',
      sixOnSheet.onSheet === 6 && sixOnSheet.rules.includes('many-filters') && sixOnSheet.rules.includes('no-context-filter'), JSON.stringify(sixOnSheet));
  } finally {
    fs.rmSync(storedDir, { recursive: true, force: true });
  }
  const storedSpecs = jsonOf(await rpc('tools/call', { name: 'get_worksheet_spec', arguments: { path: storedFixture, dashboard: 'Board' } })).worksheets ?? [];
  const storedNote = (name) => (storedSpecs.find((w) => w.name === name)?.notes ?? []).join(' ');
  check('get_worksheet_spec says in a note that the data source of a sheet stores filters of its own',
    storedNote('Visits By Site') === 'The data source Visits stores 3 data source filters of its own. They limit the data of this sheet as well and are not among the filters of the sheet. See the filter list of the workbook, or the data source in a migration brief. Filtered there: Busy, Count, Kind.'
    && storedNote('Stock By Shelf').startsWith('The data source Stock stores 1 extract filter of its own. It limits the data of this sheet as well')
    && JSON.stringify(storedSpecs.map((w) => (w.filters ?? []).map((f) => f.field))) === '[["Site"],[]]',
    storedNote('Visits By Site').slice(0, 120));
  check('get_worksheet_spec gives the internal name of each data source of a sheet beside its caption',
    JSON.stringify(storedSpecs.map((w) => [w.datasources, w.datasourceInternalNames]))
      === '[[["Visits"],[{"name":"federated.north","caption":"Visits"}]],[["Stock"],[{"name":"federated.south","caption":"Stock"}]]]',
    JSON.stringify(storedSpecs.map((w) => [w.datasources, w.datasourceInternalNames])).slice(0, 200));
  const storedBrief = textOf(await rpc('tools/call', { name: 'get_migration_brief', arguments: { path: storedFixture, dashboard: 'Board', framework: 'none', platform: 'none' } }));
  check('the brief lists the filters a data source stores under that data source, with their column and the calculation behind one',
    storedBrief.includes('- Data source filter on `Kind`: categorical; keeps 2 members: walk-in, booked')
    && storedBrief.includes('- Data source filter on `Count`: quantitative range: min 1, max 500, included values in-range')
    && storedBrief.includes('- Extract filter on `Shelf`: categorical; keeps 1 member: top')
    && storedBrief.includes('Apply it to every query that reads this data source.')
    && storedBrief.includes('Apply it as well when the app reads the table and not the extract.')
    && storedBrief.includes('| `Kind` | `kind` (local) | - | string | dimension |')
    && storedBrief.includes('### `calc-busy`: Busy') && storedBrief.includes('[Count] > 10')
    && storedBrief.includes('- Note: The data source Visits stores 3 data source filters of its own. They limit the data of this sheet as well and are not among the filters of the sheet. The Data section of this brief lists them. Filtered there: Busy, Count, Kind.'),
    storedBrief.slice(0, 80));
  check('the brief marks the data source in the checklist and leaves out the filter of another data source with the same caption',
    storedBrief.includes('- [ ] `data-visits` (datasource): Visits, with its 3 data source filters')
    && storedBrief.includes('- [ ] `data-stock` (datasource): Stock, with its 1 extract filter')
    && !storedBrief.includes('Location') && !storedBrief.includes('harbour'),
    (storedBrief.split('\n').filter((l) => l.startsWith('- [ ] `data-')).join(' / ')).slice(0, 200));
  // Two data sources carry the caption Visits. The sheet is moved to the one the file declares second, which
  // stores one filter of its own; the first one, with three, is then read by no sheet.
  const twinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-smoke-twin-'));
  try {
    const twinSrc = fs.readFileSync(storedFixture, 'utf8');
    const at = twinSrc.indexOf('<worksheets>');
    const second = path.join(twinDir, 'second.twb');
    fs.writeFileSync(second, twinSrc.slice(0, at) + twinSrc.slice(at).split('federated.north').join('federated.other'));
    const secondBrief = textOf(await rpc('tools/call', { name: 'get_migration_brief', arguments: { path: second, dashboard: 'Board', framework: 'none', platform: 'none' } }));
    check('the brief describes the data source the sheet reads, not another one of the same caption declared before it',
      secondBrief.includes('- Tables: `old_visits.csv` = `[old_visits#csv]`')
      && secondBrief.includes('- Data source filter on `Location`: categorical; keeps 1 member: harbour')
      && secondBrief.includes('- [ ] `data-visits` (datasource): Visits, with its 1 data source filter')
      && secondBrief.includes('Filtered there: Location.')
      && !secondBrief.includes('walk-in') && !secondBrief.includes('calc-busy') && !secondBrief.includes('Internal name'),
      (secondBrief.split('\n').filter((l) => l.startsWith('- Data source filter on') || l.startsWith('- [ ] `data-')).join(' / ')).slice(0, 240));
    // With one more sheet on the second one, the dashboard reads both.
    const oldSheet = "<worksheet name='Old Visits'><table><view><datasources><datasource caption='Visits' name='federated.other' /></datasources>"
      + "<datasource-dependencies datasource='federated.other'><column caption='Location' datatype='string' name='[site]' role='dimension' type='nominal' />"
      + "<column-instance column='[site]' derivation='None' name='[none:site:nk]' pivot='key' type='nominal' /></datasource-dependencies><aggregation value='true' /></view>"
      + "<panes><pane><mark class='Bar' /></pane></panes><rows>[federated.other].[none:site:nk]</rows><cols /></table></worksheet>";
    const both = path.join(twinDir, 'both.twb');
    fs.writeFileSync(both, twinSrc.replace('</worksheets>', oldSheet + '</worksheets>').replace(
      "<zone h='100000' id='3' name='Stock By Shelf' w='50000' x='50000' y='0' />",
      "<zone h='50000' id='3' name='Stock By Shelf' w='50000' x='50000' y='0' /><zone h='50000' id='4' name='Old Visits' w='50000' x='50000' y='50000' />"));
    const bothBrief = textOf(await rpc('tools/call', { name: 'get_migration_brief', arguments: { path: both, dashboard: 'Board', framework: 'none', platform: 'none' } }));
    const blockOf = (id) => {
      const lines = bothBrief.split('\n');
      const from = lines.findIndex((l) => l.startsWith('### `' + id + '`'));
      const rest = from < 0 ? [] : lines.slice(from + 1);
      const to = rest.findIndex((l) => l.startsWith('#'));
      return (to < 0 ? rest : rest.slice(0, to)).join('\n');
    };
    check('the brief gives two data sources of one caption an entry each, with the filters each one stores',
      blockOf('data-visits').includes('- Internal name: `federated.north`.') && blockOf('data-visits').includes('on `Kind`') && !blockOf('data-visits').includes('Location')
      && blockOf('data-visits-2').includes('- Internal name: `federated.other`.') && blockOf('data-visits-2').includes('on `Location`') && !blockOf('data-visits-2').includes('Kind')
      && bothBrief.includes('- Data source: `data-visits-2` (internal name `federated.other`). Another data source of this dashboard carries the same caption.')
      && bothBrief.includes('- [ ] `data-visits-2` (datasource): Visits, with its 1 data source filter'),
      (bothBrief.split('\n').filter((l) => l.startsWith('### `data-') || l.startsWith('- Internal name')).join(' / ')).slice(0, 240));
  } finally {
    fs.rmSync(twinDir, { recursive: true, force: true });
  }
} catch (e) {
  console.error('  ❌ FATAL:', e.message);
  failures++;
}

child.kill();
console.log(failures === 0 ? '\nAll smoke checks passed ✅\n' : `\n${failures} check(s) FAILED ❌\n`);
process.exit(failures === 0 ? 0 : 1);
