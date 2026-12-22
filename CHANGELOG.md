# Changelog

## 1.1.0 (2026-12-22)

Added five MCP tools for rebuilding a Tableau dashboard as a coded app (first target:
Databricks Apps with Streamlit, Dash or React). The server now has 16 tools.

- `list_dashboards`: every dashboard with canvas size, object counts, worksheets, phone and
  tablet layouts and stories, plus worksheets that are on no dashboard.
- `get_dashboard_layout`: stored position and size of every object on one dashboard, floating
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
not rendered pixels, so colors, fonts, number formats and tooltip text are not covered. The
chart type is inferred when the mark type is Automatic. `check_migration` shows that an id is
present in the code, not that the result is correct.

Changed and fixed in the tools that already existed:

- A workbook that starts with a byte-order mark, blank lines or a pasted note before the XML
  declaration now parses. `.twb` files with a byte-order mark failed in the MCP server before.
- `list_parameters` returns the bounds and step of a range parameter.
- The dashboard reader finds phone and tablet layouts. It looked for the wrong tag name.
- The audit panel and the landing page say only what the audit established ("likely unused"
  where a section could not be read).

Fixed before release (found by testing the five new tools on 283 public workbooks):

- Filters: a filter shared across sheets now shows on every sheet it applies to. Filters on one
  field with different derivations or Top N settings are listed separately. Field names match
  across tools: `Measure Names` has no leading colon, and sets, groups and table calculations
  show their caption.
- Parameters are listed once. Copies of a parameter inside a data source no longer count as
  calculated fields, and the data source count now includes every data source except Parameters.
- A file whose root element is not `<workbook>` is refused with a message that says so. It used to
  load as an empty workbook. A workbook with more than 150 MB of XML or more than 500,000 XML
  elements is refused with a message that gives the count. The largest of the 283 test workbooks
  has 4,093 elements.
- Dashboard text and title objects can hold up to 5000 characters, and data inserts show the
  field caption instead of an internal id. Actions with long exclude lists keep every sheet.
- Streamlit starter code: date filters are date ranges, every container sets `border=False`, and
  deeply nested columns are flattened with a note. `check_migration` no longer counts a name in a
  comment as a mention.
- The site and the handover document now agree: both say "likely unused" when a section of the
  workbook could not be read, and both count the share against fields and parameters. The audit
  panel heading, row labels and copied list follow the same rule, and the closed panel no longer
  says "Nothing to flag" when the unused-field check could not run.
- The site accepts `.twb` as well as `.twbx` in the file picker and in Compare. A file that is not a
  workbook gets a clear error.
- Compare prints a filter range as `range 100 to 5000` instead of using a dash.
- Header buttons have names for screen readers on narrow screens. The results and Compare views
  have a top heading and no skipped heading levels. Keyboard focus on "Choose file" is visible.
- Download and copy messages follow the chosen language. The announcement bar says what is new in
  this release.
- The Claude Code plugin starts `tableau-lineage-mcp@1.1.0`. It used to accept any 1.x version, so
  people with a cached 1.0 server kept 11 tools.
- `PRIVACY.md` and the MCP README now say that `check_migration` reads source files in the folder
  you give it, which types and limits it uses, and that it returns ids and line numbers only.
- Wording: layout is now described as the stored position and size of every object, because
  automatic sizing stores proportions and no pixels. The landing page no longer says Tableau cannot
  find unused fields.
- Filters set to "All Using This Data Source" are read, with the sheets they reach. The brief used
  to say that such a filter card controlled no worksheet. Where the file stores no filter for a
  card, the brief now says that the file does not show what the card controls.
- Filters keep what the file stores about them: Top N (count, field and direction), conditions,
  relative dates, ranges and the saved selection. The brief prints them next to each control.
- The brief lists the columns a dashboard reads with their names in the data, the text and title
  objects, what a parameter action sets a parameter from, and whether mark labels are shown.
- A dashboard, worksheet or device layout opens under the name the server returned for it, also
  when the stored name has spaces at its ends or invisible characters. Two names that read the
  same are refused with a message, not guessed.
- A result over 400,000 characters is not returned. The answer says how large it was and how to
  ask for less. `get_worksheet_spec` returns compact JSON, about a quarter of the earlier size for
  the demo dashboard.
- The server keeps at most 4 workbooks and 300 MB of workbook text in memory.
- The unused-field audit searches custom SQL for all column names in one pass. A test workbook
  with 50,000 columns and 1 MB of custom SQL took about 10 seconds before and takes about 0.1
  second now. Results are the same on all 283 test workbooks.
- A range filter or range parameter with one open end prints `any` for that end on the site, in
  Compare and in the exports.
- The MCP server depends on zod 4. `npm audit` reported no known vulnerabilities on the release
  date.

## Earlier versions

See the [GitHub releases page](https://github.com/andey0Saikiran/tableau-lineage/releases).
