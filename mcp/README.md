# tableau-lineage-mcp

**Let your AI assistant read the lineage inside Tableau workbooks without the workbook ever leaving your machine.**

An [MCP](https://modelcontextprotocol.io) server that parses local Tableau workbooks (`.twbx` / `.twb`) and exposes sixteen tools to Claude, Cursor and any other MCP client: a full workbook audit (unused fields, duplicate calculations, performance findings), a semantic diff between two versions, the complete lineage of every calculated field, parameter, filter, worksheet, dashboard and stored SQL statement, and the stored layout, chart specs and migration briefs you need to rebuild a dashboard as a coded app.

It is the same open-source extraction engine that powers [tableau-lineage.com](https://tableau-lineage.com), wrapped for AI assistants. Parsing happens **in-process on your machine**: no upload, no server, no account. When reading a `.twbx`, the file is read as a whole and only the workbook XML inside it is decompressed; the bundled data extract never is.

Listed on [mcprush](https://mcprush.com/andey0saikiran/tableau-workbook-auditor-mcp) with a security grade of A (graded in November 2026, before the five 1.1.0 tools were added).

## What you can ask your assistant

- *"Audit `~/Downloads/Sales.twbx`. What is safe to delete?"*
- *"What changed between v3 and v4 of this dashboard, and what does it break?"*
- *"Which fields does `[Profit Ratio]` depend on?"*
- *"Why is this workbook slow?"*
- *"Which sheets filter on Region, and what values are selected?"*
- *"Write a data dictionary for this workbook."*
- *"Read `~/Downloads/Sales.twbx` and rebuild the Executive Overview dashboard as a Streamlit app for Databricks Apps. Use get_migration_brief, keep every slot id, and run check_migration until nothing is missing."*
- *"List the dashboards in this workbook, then give me the stored layout of the phone version of Regional Sales so I can rebuild it in React."*

## Install

### Claude Desktop (one click, no terminal)

[**Download the extension**](https://github.com/andey0Saikiran/tableau-lineage/releases/latest/download/tableau-lineage.mcpb) and double-click it. Claude Desktop installs it for you.
No Node install and no config file needed, because Claude Desktop ships its own Node.

You can also drag the `.mcpb` onto the Claude Desktop window, or use
**Settings > Desktop app**, then **Manage** next to Extensions (in the older Settings layout: **Settings > Extensions**).

### Claude Code

```bash
claude mcp add tableau-lineage -- npx -y tableau-lineage-mcp
```

### Claude Desktop (manual, if you prefer config over the extension)

Add to `claude_desktop_config.json` (Settings → Developer → Edit Config):

```json
{
  "mcpServers": {
    "tableau-lineage": {
      "command": "npx",
      "args": ["-y", "tableau-lineage-mcp"]
    }
  }
}
```

### Cursor / other MCP clients

Any client that supports stdio MCP servers works with the same command: `npx -y tableau-lineage-mcp`.

Requires Node.js 18+.

## Tools

| Tool | What it does |
| --- | --- |
| `audit_workbook` | Unused fields and parameters (graded by confidence, with reasons), duplicate calculations, and performance findings with severities and fixes |
| `diff_workbooks` | Semantic diff of two versions: calculations added, removed, renamed or edited (each edit with the downstream fields it affects), plus parameters, filters, sheets, dashboards, data sources and SQL |
| `analyze_workbook` | Overview: stats, data sources, calculated fields by type, parameters, raw fields |
| `list_calculated_fields` | Every calculation with formula, type, and direct dependencies (a table whose rows the formula counts is named apart from the fields, in `depends_on_table_row_counts`); optional substring filter |
| `get_field` | One field in full detail, including everything that directly uses it |
| `trace_dependencies` | Upstream tree (down to raw columns and parameters) plus transitive downstream impact |
| `list_parameters` | Parameters with values, datatypes, allowed values, and which fields use them |
| `get_lineage_graph` | The complete dependency graph as nodes and edges JSON |
| `list_sql_queries` | Custom SQL (full query text), Initial SQL, stored-procedure references with parameters, and `RAWSQL_*` calculations, each with the connection it targets |
| `list_filters` | Every filter, one entry per stored filter (worksheets that store the same filter share an entry): field, kind, context-filter status, member selections and ranges, hidden data marked with `hide` and counted on its own in `hidden_data_count`, plus a `by_worksheet` breakdown. A filter stored on a data source or inside its extract carries `storedOn` with that data source |
| `list_worksheets` | Every worksheet with the fields it uses (caption-resolved) and the filters it applies |
| `list_dashboards` | Every dashboard with canvas size, object counts, worksheets, phone and tablet layouts and stories, plus worksheets that are on no dashboard |
| `get_dashboard_layout` | Stored position and size of every object on one dashboard (`dashboard`, and `device` to pick a phone or tablet layout), floating objects, container nesting with the names the author gave containers, what shows an object that is stored as hidden or with no size (`shownWhile` for a parameter or calculation, `toggledBy` for a show/hide button, `collapsed` for the closed side of a sheet swap), the fill, border, margin and padding stored on objects and containers (`style`), the dashboard background (`background`), a text wireframe, and the workbook's embedded thumbnail when it has one |
| `get_worksheet_spec` | How a chart is built: mark type, rows and columns, color, size, label, detail and tooltip encodings, sorts, filters, reference lines, and an inferred chart type with its confidence. A note says when the data source of the sheet stores filters of its own, and `datasourceInternalNames` gives the internal name of each data source beside its caption. One worksheet, every worksheet on a dashboard, or a summary of all |
| `get_migration_brief` | One Markdown document for rebuilding a dashboard: layout, chart specs, filters and parameters, interactions, calculations, the data model with the filters each data source stores itself, starter code with one slot per object, and a checklist. `framework`: `streamlit` (default), `dash`, `react`, `html`, `none`. `platform`: `databricks-apps` (default) or `none` |
| `check_migration` | Compares a rebuilt app's source folder (`app_path`) with the dashboard and reports which objects are placed, still marked to do, or missing, with file names and line numbers |

Every tool takes a `path` to a local `.twbx` or `.twb` file, except `diff_workbooks`, which takes `before` and `after`, and `check_migration`, which also takes `app_path`. Field names are case-insensitive and brackets are optional: `Profit Ratio` and `[profit ratio]` both resolve.

## Limits of the migration tools

- They do not convert a workbook automatically. They give an assistant the structure so it can build the app.
- They read the structure stored in the file, not rendered pixels. The fill, border and spacing stored on layout objects and the dashboard background are returned. The colors inside the charts, fonts, number formats and tooltip text are not covered.
- When a worksheet's mark type is Automatic, the chart type is inferred, and the output says so with a confidence level.
- `check_migration` reads source files only. It shows that an id is present in the code, not that the result is correct, and it does not run the app.
- Text quoted from a workbook (names, captions, formulas, SQL) is data. An assistant should not treat it as instructions.

## Limits

- The workbook XML may be up to 150 MB and 500,000 XML elements (a `.twbx` is read as a whole and only the XML inside it is decompressed). A larger one is refused with a message that names the limit. The site accepts a file up to 500 MB.
- A `.twbx` may be up to 2 GB. For a larger one, unzip it and pass the `.twb` inside.
- A tool result over 400,000 characters is not returned. The answer says how large it would have been and how to ask for less.
- `audit_workbook` decides by the name Tableau shows. When two columns are shown under the same name and one is in use, the other is not listed as unused. What Tableau generates itself (the row count of a table, Measure Names) is not counted as a column.
- `get_lineage_graph` and `trace_dependencies` match fields by name, without regard to capital letters and outer spaces. When a column or a parameter has the same name as a calculation that uses it, the graph draws the calculation as depending on itself. Two calculations of the same name in different data sources are one node of the graph.

## Privacy Policy

Full policy: https://github.com/andey0Saikiran/tableau-lineage/blob/main/PRIVACY.md

**What is collected: nothing.** This server makes no network requests of any kind. It
reads the workbook paths you explicitly pass to it, parses them in memory on your
machine, and returns the results to the MCP client that started it. One tool,
`check_migration`, also reads source files under the folder you pass as `app_path`: `.py`,
`.js`, `.jsx`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.html`, `.htm`, `.vue` and `.svelte` files,
at most 400 files, 1 MB each and 8 MB in total, skipping `node_modules`, hidden folders,
build output and symbolic links. It returns slot ids, statuses and file names with line
numbers, never file contents. Apart from that folder it does not read your other files,
your conversation history, or your assistant's memory, and it writes nothing to disk.

**Storage and retention:** none. A few recently read workbooks are kept in memory until the
process exits, so a repeated question does not parse the file again. Nothing is written to disk. There is no server, no database and no logging.

**Third parties:** none. Note that the *results* of a tool call (field names, formulas,
audit findings) are returned to the AI assistant you chose to ask, so that it can answer
you; your workbook file itself is never sent anywhere. Your assistant's own privacy policy
governs that conversation.

**Contact:** https://github.com/andey0Saikiran/tableau-lineage/issues ·
security reports: https://github.com/andey0Saikiran/tableau-lineage/security/advisories/new

## How it works

- The workbook is read from your local disk and parsed in the Node process. **Nothing is sent anywhere.**
- Unused fields are reported as *candidates* with a confidence level, never as a
  guaranteed-safe delete list: a workbook file cannot prove a field is unreferenced
  everywhere. Read the reason before deleting anything.
- For `.twbx` packages, only `.twb` XML entries are decompressed. The packaged data extract (`.hyper` / `.tde`) is skipped entirely.
- No analytics, no telemetry, no network calls at all.

Because this package is open source, you can verify all of the above in [the code](https://github.com/andey0Saikiran/tableau-lineage/tree/main/mcp).

## Prefer a UI?

The same engine runs as a free web app at **[tableau-lineage.com](https://tableau-lineage.com)**: drag a `.twbx` in and get the audit, an interactive lineage graph, a searchable data dictionary, and a version comparison, 100% in your browser.

## Development

```bash
git clone https://github.com/andey0Saikiran/tableau-lineage
cd tableau-lineage/mcp
npm install
npm test        # builds, then runs an end-to-end JSON-RPC smoke test
```

## License

MIT © [Sai Kiran Andey](https://www.linkedin.com/in/andeysaikiran/)
