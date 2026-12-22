# Changelog

## 1.1.0 (2026-12-22)

Added five MCP tools for rebuilding a Tableau dashboard as a coded app (first target:
Databricks Apps with Streamlit, Dash or React). The server now has 16 tools.

- `list_dashboards`: every dashboard with canvas size, object counts, worksheets, phone and
  tablet layouts and stories, plus worksheets that are on no dashboard.
- `get_dashboard_layout`: exact position and size of every object on one dashboard, floating
  objects, container nesting, a text wireframe and the embedded thumbnail when there is one.
- `get_worksheet_spec`: mark type, rows and columns, encodings, sorts, filters, reference
  lines and an inferred chart type with its confidence.
- `get_migration_brief`: one Markdown document with layout, chart specs, filters, parameters,
  interactions, calculations, data model, starter code and a checklist.
- `check_migration`: compares a rebuilt app's source folder with the dashboard and reports
  which objects are placed, still marked to do, or missing.
- New Claude Code skill `tableau-dashboard-migration`.
- New FAQ entry on the site about moving a dashboard to Databricks Apps or another tool.

Limits: nothing is converted automatically. The tools read the structure stored in the file,
not rendered pixels, so colours, fonts, number formats and tooltip text are not covered. The
chart type is inferred when the mark type is Automatic. `check_migration` shows that an id is
present in the code, not that the result is correct.

## Earlier versions

See the [GitHub releases page](https://github.com/andey0Saikiran/tableau-lineage/releases).
