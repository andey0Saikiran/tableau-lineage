# Changelog

## 1.1.0 (2026-12-23)

Added five MCP tools for rebuilding a Tableau dashboard as a coded app (first target:
Databricks Apps with Streamlit, Dash or React). The server now has 16 tools.

- `list_dashboards`: every dashboard with canvas size, object counts, worksheets, phone and
  tablet layouts and stories, plus worksheets that are on no dashboard.
- `get_dashboard_layout`: stored position and size of every object on one dashboard, floating
  objects, container nesting, the fill, border and spacing stored on objects and containers, the
  dashboard background, a text wireframe and the embedded thumbnail when there is one.
- `get_worksheet_spec`: mark type, rows and columns, encodings, sorts, filters, reference
  lines and an inferred chart type with its confidence.
- `get_migration_brief`: one Markdown document with layout, chart specs, filters, parameters,
  interactions, calculations, data model, starter code and a checklist.
- `check_migration`: compares a rebuilt app's source folder with the dashboard and reports
  which objects are placed, still marked to do, or missing.
- New Claude Code skill `tableau-dashboard-migration`.
- New FAQ entry on the site about moving a dashboard to Databricks Apps or another tool.

Limits: nothing is converted automatically. The tools read the structure stored in the file,
not rendered pixels. The fill, border and spacing stored on layout objects and the dashboard
background are returned. The colors inside the charts, fonts, number formats and tooltip text are
not covered. The chart type is inferred when the mark type is Automatic. `check_migration` shows that an id is
present in the code, not that the result is correct.

Changed and fixed in the tools that already existed:

- The unused-field audit listed fields as unused that are in use. Measured against 1.0.1 on the
  280 of the 283 test workbooks that 1.0.1 can read, it did so for 797 fields in 131 workbooks: a
  worksheet, a formula, a filter or a relationship names 733 of them, and custom SQL names the
  other 64. Three workbooks read 79%, 76% and 60% unused and are 0%. The audit on the website had the
  same errors and is corrected with this release. 1.0.1 and earlier are affected. The causes:
  - A data source built on a CSV or Excel file stores the file's columns first, under their names
    in the file, and after them the column as the author renamed it. The audit kept the file's
    name, which no worksheet uses. A column is now listed once, under the name Tableau shows, with
    the role and the hidden flag the data source stores.
  - A renamed column that custom SQL names by its database name counts as used, as a column that
    was not renamed already did. The audit searched the SQL for the display name only, so a column
    shown as `Channel Id` was listed as unused although the query selects `CHANNEL_ID`.
  - A column whose name starts or ends with a bracket or a sign, such as `Cost (USD)`, is found
    when custom SQL quotes it. The search asked for a letter or a digit next to such a name, so it
    missed the name between quotes.
- The audit no longer lists what Tableau generates itself as an unused column. Neither of the two
  below is a column of the data, and both are left out of the list and out of the count the unused
  share is taken from.
  - The row count of a table. The file stores the table as a column that is named by the table's
    id; in the data source that column has the data type `table`. Tableau's help calls this field
    `TableName(Count)`. The audit listed it under the column's caption, for example
    `netflix-titles.csv`: 123 entries in 66 workbooks.
  - Measure Names, which the file stores as a column once it carries aliases: 4 entries in 4
    workbooks.
- An unused parameter is listed once. A data source can hold a copy of a parameter, and the audit
  listed that copy a second time, as a calculation of the data source: 13 entries in 9 workbooks.
- What these audit fixes add up to on the 280 workbooks: the unused list went from 5,353 entries
  to 4,418. The unused share is lower in 156 workbooks, by 10 points or more in 98 of them. It is
  higher by 1 to 3 points in 9, where a generated field that was counted as in use left the
  count. 1,266 unused columns are listed as before, now under the name Tableau shows. 4 unused
  columns are newly listed: 1.0.1 knew each by its name in the file, and a field in use has that
  name too (in one workbook apart from capital letters).
- Known limit of the audit: it decides by the name Tableau shows. Two columns shown under the same
  name are judged together, so when one of them is in use the other is not listed. 2 unused
  columns in 1 of the test workbooks are not listed for this reason, and 1.0.1 listed them.
- The other findings of the audit, compared with 1.0.1 on the same 280 workbooks:
  - "Many filters on one worksheet" is reported in 23 workbooks, and in 12 with 1.0.1. A filter
    set to "All Using This Data Source" counts on every sheet it applies to. 1.0.1 did not read
    such a filter, and each of the 11 new workbooks reaches six filters on a sheet only with
    them. Hidden data is not counted as a filter, and neither is a filter that a data source
    stores.
  - "No context filters" is reported in 69 workbooks, and in 52 with 1.0.1: newly in 19, no
    longer in 2. The finding needs five different filters and no context filter among them. A
    field counts once, on however many sheets store a filter on it and whatever members each of
    them selects. It counts again for another date part or aggregation, another kind of filter,
    another Top N rule, condition or relative date, for a field of the same name in another data
    source, and for a filter set to "All Using This Data Source" beside the filter of a sheet.
    Two such filters on one field count twice when they are saved with different values. 1.0.1
    counted a field once per data source and filter type, and 4 of the 19 new workbooks reach
    five this way. The other 15 reach five
    only with filters set to "All Using This Data Source", which 1.0.1 did not read. Not
    counted: hidden data (one workbook had five with it and is no longer reported), and a filter
    that a data source or its extract stores, because Tableau applies those before context
    filters. The finding also needs a worksheet that carries two filters, because a context
    filter is applied before the other filters of its sheet. One workbook has five filters and
    no sheet with more than one of them, and is no longer reported. The number in the sentence
    is the same in 34 of the 50 workbooks that both versions report.
  - "Custom SQL data source" is reported 24 times, and 27 times with 1.0.1, because a query that
    the file stores twice is one finding (see `list_sql_queries` below).
  - Duplicate calculations: 16 findings in 16 workbooks are gone, and none is new. Each of the 16
    paired a calculation with the copy of a parameter that a data source holds, or two such
    copies with each other. A parameter is not a calculation of the data source.
- A formula that counts the rows of a table names the table apart from the fields it depends on.
  The file writes the reference with an internal marker and the table's id,
  `COUNT([__tableau_internal_object_id__].[Orders_1A2B...])`, and the tools returned those as two
  dependencies that are not fields. The table is now in `depends_on_table_row_counts`
  (`list_calculated_fields`) and in `table_row_counts` (`get_field`, and on the nodes of
  `trace_dependencies` and `get_lineage_graph`). It is not in `depends_on_fields`, it is not a
  node of the graph and it is not counted in `raw_fields`. The formula is printed with the table's
  name, `COUNT([Orders])`. The name is the one that the data source of the formula gives the
  table: a copy of a data source keeps the id of a table and can give the table another name.
- A field of another data source in a formula (a blend) is one dependency. The file writes it as
  `[federated.0abc].[Sales]`, with the internal name of the other data source in front, and the
  tools returned that name as a field. The formula now shows the data source by its caption and
  the field by its name in that data source (8 references in 1 of the 283 test workbooks).
- Names in the older tools, compared with 1.0.1 on the same 280 workbooks:
  - A calculated field without a caption is named without the brackets of its stored name,
    `Number of Records` and not `[Number of Records]`: 195 fields in 110 workbooks.
  - `list_worksheets` names a column by the caption it has in the data source the sheet uses.
    1.0.1 took the caption from any data source that stores a column of that name (13 sheets in 6
    workbooks), and in 3 workbooks it listed a renamed column on 25 sheets that only use a
    calculation carrying the column's old name.
  - The row count of a table on a shelf is named by the table. 1.0.1 printed the internal marker
    and the table's id (35 sheets in 14 workbooks).
  - A set or a group on a shelf is named by its caption. 1.0.1 printed its stored name, such as
    `Set 1` (7 sheets in 2 workbooks).
  - A parameter that has the same name as a field keeps its prefix in a formula,
    `[Parameters].[State]`, so the two can be told apart.
- Known limit of `get_lineage_graph` and `trace_dependencies`: fields are matched by name, without
  regard to capital letters and outer spaces. When a column or a parameter has the same name as a
  calculation that uses it, the graph draws the calculation as depending on itself: 22 edges in 20
  of the 283 test workbooks, as many as with 1.0.1. `trace_dependencies` does the same for a column.
  Two calculations of the same name in different data sources are one node of the graph.
- A workbook that starts with a byte-order mark, blank lines or a pasted note before the XML
  declaration now parses. `.twb` files with a byte-order mark failed in the MCP server before.
- `list_sql_queries` and the SQL list on the site show a custom SQL query once. A newer file can
  store a query twice in one data source, inside the connection and again in the data model, and
  it was listed twice: 3 repeated entries in 2 of the 11 test workbooks with custom SQL. A stored
  procedure with the same name and parameters is listed once in the same way. The audit, the
  exports and Compare take their SQL from this list, so they changed with it.
- A copy of a sheet that a story point or an extension holds is not a worksheet. A story point
  stores the changed state of the sheet it shows, filters included, in a copy of the sheet's
  element, and an extension can keep a worksheet element in its settings. `list_worksheets` listed
  each copy as one more worksheet: 12 entries in 9 of the 283 test workbooks, one sheet name four
  times. The filter selection a story point stores was read as a filter of that sheet: 7 stored
  selections in 4 workbooks. 1.0.1 has both errors, and shows the members a story point selects
  among those of the sheet's own filter. The findings of the audit on the test workbooks are the
  same with and without the copies.
- A filter that a data source stores is named by that data source. Tableau keeps a data source
  filter on the data source and an extract filter inside its extract, not on a worksheet.
  `list_filters` gave the name of the workbook file as the data source of such a filter. It now
  gives the caption of the data source, and in `storedOn` the internal name of the data source
  and whether the filter stands inside its extract. The entry lists `(data source filter)` as its
  worksheet, as before. 13 entries in 6 of the 283 test workbooks: 11 data source filters in 5
  workbooks and 2 extract filters in 1. 1.0.1 has the error, on 12 entries: it listed two of the
  13 as one, a filter on the day and a filter on the month of one date.
- A file that holds one of the control characters U+0001, U+0002 or U+0003 is refused with a
  message, whether it is written as a character or as a character reference such as `&#2;`. XML
  allows none of them, but the parser the MCP server uses reads such a file. The reader uses
  these characters itself to mark what a reference names while it rewrites a formula. 1.0.1 used
  U+0001 for a parameter, and reported a field whose stored name began with it as a parameter.
  1.1.0 uses U+0002 and U+0003 as well, for a counted table and for the data source of a blend.
  None of the 283 test workbooks holds one.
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
  load as an empty workbook. A workbook with more than 150 MB of XML is refused with a message
  that names the 150 MB limit. One with more than 500,000 XML elements is refused with a message
  that gives the count. The largest of the 283 test workbooks has 4,091 elements.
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
- Download and copy messages follow the chosen language, including Hindi, Telugu and Tamil.
  The copy messages in the audit and SQL panels were English only before. The announcement bar says what is new in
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
- The server keeps at most 4 workbooks in memory, and at most 300 MB counted as file size plus
  XML text. The workbook in use is always kept, even when it alone is larger.
- The unused-field audit searches custom SQL for all column names in one pass. A test workbook
  with 50,000 columns and 1 MB of custom SQL took about 10 seconds before and takes about 0.1
  second now. Results are the same on all 283 test workbooks.
- A range filter or range parameter with one open end prints `any` for that end on the site, in
  Compare and in the exports.
- The interactive HTML report no longer carries a source-map comment for vis-network, a file the
  site does not serve.
- A filter's saved members are counted before any list is cut. A filter that stores 162 members
  used to read `keeps 50 members`. Lists now hold up to 500 members and give the stored count when
  they are cut. A manual sort order is counted the same way.
- A filter that keeps every member, an empty selection, and an exclude list with nothing in it are
  each described as the file stores them. They used to read `no member selection stored`, or
  printed an internal id as if it were a member.
- Titles, text objects and labels no longer carry the letter `Æ`. Tableau stores it in front of a
  line break or other whitespace-only piece of formatted text. 27 of the 428 test briefs had it in
  a label, an id or the starter code.
- A percent sign, a hash or a double quote inside a saved filter member, sort value, alias or
  parameter value is printed as the plain character. The file stores it with a backslash in front.
- The role, type and data type of a column are taken from the worksheets when the data source does
  not store them. 105 column rows read `not stored` before.
- A link with inserts (a URL action, a web page object, an image link) shows the caption of each
  field or parameter it is built from, not an internal id.
- The text drawing of a layout explains the numbers in it, and a box too small for a frame is drawn
  as its number.
- The 11 older tools remove invisible and direction-changing characters from every string they
  return, as the five new tools already did. For a workbook without such characters the output is
  the same, byte for byte. A field, worksheet or parameter opens under the name a tool printed.
  Every tool description says that text from the workbook is data, not instructions.
- `check_migration` ignores a slot id or a name inside a comment wherever the comment sits: after
  code on the same line, in a block comment, or in a script or style block of an HTML file. The id
  of a calculation, action or data source in a comment still counts as mentioned, because the brief
  asks for it there.
- "Hidden" and "no size" in the file are a saved state, not a missing object. Of the 3,142 objects
  in the 283 test workbooks, 102 are stored hidden: 86 sit behind a show/hide button that was
  closed when the file was saved (45 of them filter and parameter controls, on one dashboard every
  control it has), 7 behind a show and hide rule whose field was false, and 9 have nothing that
  shows them. 6 more are worksheets stored with no height because a sheet swap had them closed.
  The brief treated all of them as optional, so a rebuild could drop a filter panel or a swapped
  view and still pass the check. They are now required checklist items, and the brief and the
  layout tools name what shows them: the button (`toggledBy`), the field (`shownWhile`), or the
  container a closed worksheet shares with the one it is swapped with (`collapsed`). Only the 9
  objects nothing shows stay optional.
- The Streamlit starter no longer writes a height of zero. Streamlit refuses that value, so the
  app stopped with an error on a dashboard with a closed sheet swap.
- The text drawing no longer draws an object that has no size. It used to paint a strip over the
  bottom edge of the object next to it.
- The layout tools and the brief give the names the author gave containers and objects in
  Tableau's item hierarchy, and how a picture sits in its box (its fit and center options).
- Show and hide rules (dynamic zone visibility) are read from real files. The reader looked for the
  dashboard's id in the wrong element, so it found the rules only in its own test file: 15 rules in
  5 of the 283 test workbooks were dropped. The brief names the parameter or calculation that shows
  each object, and lists that calculation with the others.
- A parameter that accepts any value reads `Any value is accepted.` in the brief. The file stores
  the word `any` for it, which was not recognized.
- The MCP server no longer copies a packaged workbook in memory while reading it. A `.twbx` over
  2 GB is refused with a message that says to unzip it and pass the `.twb` file inside.
- The site refuses a plain `.twb` over 150 MB, the limit that already applied to the XML inside a
  `.twbx`. The first step on the landing page now names both file types.
- Reading every worksheet of a 21 MB test workbook with 3,204 sheets took 16.7 seconds and takes
  2.3 seconds now. The worksheet reader walked every dashboard once per worksheet.
- The MCP server depends on zod 4. `npm audit` reported no known vulnerabilities on the release
  date.
- `list_filters` lists one entry per stored filter. Worksheets that store the same filter share an
  entry. A worksheet that filters the same field with another selection, range or context setting
  gets its own entry. An entry used to join the members or the bounds of several worksheets into a
  value that none of them stores.
- Hidden data is no longer read as a filter. Tableau's Hide command stores the hidden members in a
  filter element marked `hide`. 19 of them sit in 9 of the 283 test workbooks, 12 on worksheets
  with table calculations. They were reported as exclude filters, so a rebuild would have removed
  the rows and changed a running total, a difference from the previous value or a percent of
  total. `list_filters`, `list_worksheets` and `get_worksheet_spec` mark them with `hide: true`,
  the brief says to keep the rows in the data and leave the members out of what is drawn, and a
  filter card is no longer said to control them. A worksheet with a filter and hidden data on the
  same field reports each from its own element.
- The audit does not count hidden data as a filter in its "Many filters on one worksheet" and "No
  context filters" findings.
- Compare tells more filter changes apart: keep against exclude, hidden data, Top N, conditions,
  relative dates, a selection of the whole level, and whether null values are included. A year
  filter and a month filter on one date field of one worksheet are compared separately. One used
  to overwrite the other.
- The Filters panel on the site and the Markdown handover say `excludes` for an exclude filter and
  `hides` for hidden data. Both used to print the members after an equals sign.
- A worksheet whose dashboard zone is stored as type `worksheet` or `NONE` lists the dashboards
  that place it. 4 of the 283 test workbooks store zones that way.
- String parameter values and list values are returned as plain text, without the quotes and
  backslashes the file stores, by every tool and on the site.
- The fill color, border, margin and padding that the file stores on objects and containers, and
  the dashboard background, are now returned. 544 objects and containers in 52 of the 283 test
  workbooks store a fill, 211 store a border, and 71 of the 428 dashboards store a background
  color. The readers kept these and no tool returned them. `get_dashboard_layout` gives them as
  `style` and `background`, the brief lists them under Layout, and the HTML, React and Dash
  starters write them, with one box behind the objects for each container that stores a fill or a
  border. A floating object or a container box is drawn inside its stored margin. The Streamlit
  starter writes `border=True` for a stored border and says in a comment what else the file
  stores, because Streamlit needs custom CSS for a fill. Every value is checked before it goes
  into generated code.
- Every blank object has a checklist item. One that stores a fill or a border is a required item,
  because authors use them as colored panels and divider lines. A blank object that only takes up
  space stays optional.
- `list_filters`: `count` and `fields_used` cover the row filters only. Hidden data is counted in
  the new `hidden_data_count` and stays in the list, marked `hide: true`. The Filters number on the
  site and in the Markdown handover follows the same rule.
- The brief lists each table of a data source once. A workbook with relationships stores a table
  under the file's name and again as a logical table, and the brief printed both, so a data source
  with 4 files read as 8 tables. The data section of 10 of the 428 test dashboards listed more
  tables than the data source has. A table now carries the name of its logical table beside it,
  and the brief says which of the two names the relationships and the column list use.
- The brief no longer lists the row count Tableau generates for a table as a column of the data,
  with an internal id as its name (10 test dashboards). A calculation that uses such a row count
  says that the name in its formula is a table, not a field. A formula the brief has only as the
  file stores it (a calculation behind a filter that is not in the workbook's list of
  calculations) prints the row count with the table's name. The name is the one that the data
  source holding the formula gives the table, also when two data sources carry one caption and
  when the sheet uses two data sources. A table that no data source describes is printed by its
  id without the 32-character code at the end, and by the whole id when the id is nothing but
  that code. The caption of a calculation typed on a shelf is printed as the file stores it. A
  column whose table an extract stores as an internal id is listed with the table's name (2 test
  dashboards).
- A story point that stores a filter selection of its own says so. `get_dashboard_layout` lists
  the fields in `capturedFilters` of the story point. The brief of the story names them and says
  that it lists the filters of a sheet as the sheet stores them. The selection itself is not
  read. 6 of the 117 story points in the test workbooks store one. A story point without a
  caption is printed as `(no caption)` in the brief.
- A calculation behind a filter carries the internal name of its data source in
  `datasourceInternalName` (`list_filters`, `get_worksheet_spec`).
- `get_worksheet_spec` says in a note when a data source of the sheet stores filters of its own:
  how many data source filters and extract filters, and on which fields. They limit the data of
  the sheet and are not among the filters of the sheet. 35 worksheets in 6 of the test workbooks
  carry the note.
- `get_worksheet_spec` gives the internal name of each data source a sheet reads, beside its
  caption, in `datasourceInternalNames`. It is the name `storedOn` of a filter gives, and it
  tells two data sources apart that carry one caption. Known limit: a filter that a worksheet
  stores carries the caption of its data source and not the internal name. Where two data
  sources carry one caption, `list_filters` lists the same filter of two sheets as one entry,
  and the audit counts a field that both filter once.
- The brief lists the filters a data source stores under that data source and says where to
  apply them: a data source filter in every query that reads the data source, an extract filter
  as well when the app reads the table and not the extract. The checklist line of the data
  source names them, the filtered column is in the column table, a calculation behind such a
  filter is in the list of calculations, and each chart of the data source carries a note. 4 of
  the test workbooks have a dashboard on such a data source.
- The brief finds the data source of a chart by the internal name the chart gives. Two data
  sources that carry one caption are an entry each in the Data section, with the tables, the
  columns and the stored filters of each, and a chart on one of them says which it reads. None
  of the 283 test workbooks has two data sources of one caption, so this is tested on
  hand-written files only. Known limit: custom SQL and calculations are matched to a data
  source by its caption. Where a dashboard shows two such data sources under one caption, a
  query is printed under each, a column that a calculation reads is listed under each that has
  it, and the brief says so. Where the worksheets show them under two captions, the brief has
  no such note: a query is printed under both, and a column that a calculation reads is listed
  under one of them at most. For each name it reads, the calculation is taken to belong to the
  one shown under its caption or, where no data source shown under the caption has a field of
  that name, to the first of the two in the Data section that has one. The Data section goes
  sheet by sheet: the sheets in their reading order on the dashboard (top to bottom, then left
  to right), and the data sources of a sheet in the order the sheet lists them. It does not
  follow the order of the data sources in the file. Where the caption of a calculation fits no
  data source of the dashboard, a column it reads is listed under every data source that has a
  column of that name.
- The brief spells out the members a filter keeps or excludes, up to 60 of them and 2,400
  characters, and names `list_filters` for the rest. It named the first five and gave the number
  of the others, so a selection of ten could not be rebuilt from the brief. Members that the
  file stores beside a Top N rule, a condition, a relative date or a range of members are listed
  too, as stored. How such a rule and the listed members combine is not read, so the brief gives
  both and does not say. 46 filter lines on 35 dashboards in 32 of the test workbooks, 12 of
  them beside a rule.
- The MCP Registry description is within the registry's 100 character limit, with a test for it.
  The test runner is vitest 4.1.12, which clears its advisory.

## Earlier versions

See the [GitHub releases page](https://github.com/andey0Saikiran/tableau-lineage/releases).
