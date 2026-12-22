// A workbook that starts with a byte-order mark, a blank line or a pasted note
// is still a workbook. Every extractor must read it, and every extractor must
// report text that is not XML with the same error.

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { TableauExtractionError, cleanXmlText, extractFromXml } from '../src/lib/extractor';
import { extractSqlFromXml } from '../src/lib/sqlExtractor';
import { extractFiltersFromXml, extractWorksheetsFromXml } from '../src/lib/filterExtractor';
import { extractDashboardsFromXml } from '../src/lib/dashboardExtractor';
import { extractLayoutFromXml } from '../src/lib/layoutExtractor';
import { extractWorksheetSpecsFromXml } from '../src/lib/worksheetSpec';
import { extractActionsFromXml } from '../src/lib/interactions';
import { extractDataModelFromXml } from '../src/lib/dataModel';

const demoXml = (() => {
  const zipped = fs.readFileSync(path.join(__dirname, '..', 'public', 'demo.twbx'));
  const entries = unzipSync(new Uint8Array(zipped), { filter: (f) => f.name.toLowerCase().endsWith('.twb') });
  return strFromU8(entries[Object.keys(entries)[0]]);
})();

const readers: [string, (xml: string) => unknown][] = [
  ['calculated fields', (x) => extractFromXml(x, 'demo').stats.calculated_fields],
  ['stored SQL', (x) => extractSqlFromXml(x, 'demo').has_sql],
  ['filters', (x) => extractFiltersFromXml(x, 'demo').filters.length],
  ['worksheets', (x) => extractWorksheetsFromXml(x).length],
  ['dashboards', (x) => extractDashboardsFromXml(x).dashboards.length],
  ['layout', (x) => extractLayoutFromXml(x, 'demo').dashboards[0].objects.length],
  ['chart specs', (x) => extractWorksheetSpecsFromXml(x, 'demo').length],
  ['actions', (x) => extractActionsFromXml(x).length],
  ['data model', (x) => extractDataModelFromXml(x).datasources.length],
];

const prefixes: [string, string][] = [
  ['a byte-order mark', '\uFEFF'],
  ['blank lines', '\r\n\r\n  '],
  ['a pasted note', 'link to dashboard: https://example.com/viz\r\n\r\n'],
];

describe('text before the XML declaration', () => {
  for (const [what, prefix] of prefixes) {
    for (const [name, read] of readers) {
      it(`${name}: reads a workbook that starts with ${what}`, () => {
        expect(read(prefix + demoXml)).toEqual(read(demoXml));
      });
    }
  }

  it('leaves text that holds no tag alone, so the parser can refuse it', () => {
    expect(cleanXmlText('just some words')).toBe('just some words');
    expect(cleanXmlText('')).toBe('');
    expect(cleanXmlText('<workbook/>')).toBe('<workbook/>');
  });

  for (const [name, read] of readers) {
    it(`${name}: reports text that is not XML with the one error type`, () => {
      expect(() => read('this is not a workbook')).toThrow(TableauExtractionError);
      expect(() => read('<workbook><dashboards></workbook>')).toThrow(TableauExtractionError);
    });
  }
});
