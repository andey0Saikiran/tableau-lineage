// The formula rewrite marks what a reference names with three control characters (U+0001 a
// parameter, U+0002 a counted table, U+0003 a data source) and removes them again. A workbook
// must not bring one in: a field whose stored name began with U+0002 was reported as a counted
// table and dropped from the dependencies, and one with U+0003 vanished from every list.
// XML allows none of the three, as a character or as a character reference, so a browser refuses
// such a file. The parser used in Node reads it, so parseXmlDocument refuses it.
// All workbooks here are hand-written.

import { describe, expect, it } from 'vitest';
import { extractFromXml, mayReferenceMarker, parseXmlDocument, TableauExtractionError } from '../src/lib/extractor';
import { extractFiltersFromXml, extractWorksheetsFromXml } from '../src/lib/filterExtractor';
import { extractSqlFromXml } from '../src/lib/sqlExtractor';
import { extractDashboardsFromXml } from '../src/lib/dashboardExtractor';

const MARKERS = /[\u0001-\u0003]/;
const chr = (n: number) => String.fromCharCode(n);

/** A small workbook: `name` is the stored name of a column, `formula` the formula of a calculation that uses it. */
function wb(name: string, formula: string, extra = ''): string {
  return `<?xml version='1.0' encoding='utf-8' ?>
<workbook version='18.1'><datasources>
  <datasource caption='Shop' name='ds.shop'>
    <column caption='Secret Col' datatype='real' name='[${name}]' role='measure' />
    <column datatype='real' name='[Normal]' role='measure' />
    <column caption='My Calc' datatype='real' name='[Calculation_1]'>
      <calculation class='tableau' formula='${formula}' />
    </column>${extra}
  </datasource>
</datasources>
<worksheets><worksheet name='Sheet 1'><table><view>
  <datasource-dependencies datasource='ds.shop'>
    <column caption='My Calc' datatype='real' name='[Calculation_1]' />
  </datasource-dependencies>
</view></table></worksheet></worksheets></workbook>`;
}

/** True when any attribute value or text of the parsed document holds a marker character. */
function holdsMarker(doc: Document): boolean {
  const all = doc.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    const el = all.item(i)!;
    for (let a = 0; a < el.attributes.length; a++) if (MARKERS.test(el.attributes.item(a)!.value)) return true;
    if (MARKERS.test(el.textContent || '')) return true;
  }
  return false;
}

const refuses = (xml: string) => {
  expect(() => parseXmlDocument(xml)).toThrow(TableauExtractionError);
  expect(() => parseXmlDocument(xml)).toThrow(/control character \(U\+0001, U\+0002 or U\+0003\)/);
};

describe('a marker character written into the file', () => {
  it.each([1, 2, 3])('U+000%i in a stored name is refused', (code) => {
    refuses(wb(chr(code) + 'Secret', `[${chr(code)}Secret] + [Normal]`));
  });

  it.each([1, 2, 3])('U+000%i in a caption, a formula or the text of an element is refused', (code) => {
    refuses(wb('Secret', '[Secret] + [Normal]', `<column caption='${chr(code)}Odd' datatype='real' name='[odd]' />`));
    refuses(wb('Secret', `[Secret] + ${chr(code)}[Normal]`));
    refuses(wb('Secret', '[Secret] + [Normal]', `<note>a${chr(code)}b</note>`));
  });

  it('is refused by every reader, with the same message', () => {
    const xml = wb(chr(2) + 'Secret', `[${chr(2)}Secret] + [Normal]`);
    for (const read of [
      () => extractFromXml(xml, 'x'),
      () => extractWorksheetsFromXml(xml, 'x'),
      () => extractFiltersFromXml(xml, 'x'),
      () => extractSqlFromXml(xml, 'x'),
      () => extractDashboardsFromXml(xml, 'x'),
    ]) {
      expect(read).toThrow(TableauExtractionError);
      expect(read).toThrow(/control character/);
    }
  });
});

describe('a character reference to a marker character', () => {
  it.each(['&#1;', '&#2;', '&#3;', '&#01;', '&#002;', '&#x1;', '&#x2;', '&#x3;', '&#x0003;', '&#x00000000000000000000000000000000000000002;'])(
    '%s in a stored name is refused',
    (ref) => {
      refuses(wb(ref + 'Secret', `[${ref}Secret] + [Normal]`));
    },
  );

  it('is refused in a caption, in a formula and in the text of an element', () => {
    refuses(wb('Secret', '[Secret] + [Normal]', `<column caption='&#2;Odd' datatype='real' name='[odd]' />`));
    refuses(wb('Secret', '[&#3;Secret] + [Normal]'));
    refuses(wb('Secret', '[Secret] + [Normal]', '<note>a&#2;b</note>'));
  });

  it('is not a reference inside a comment or a CDATA section, so the file is read', () => {
    const xml = wb('Secret', '[Secret] + [Normal]', '<!-- &#2; --><note><![CDATA[a&#2;b &#x3; c]]></note>');
    expect(mayReferenceMarker(xml)).toBe(true); // the text is there, so the tree is checked
    const doc = parseXmlDocument(xml);
    expect(holdsMarker(doc)).toBe(false);
    const r = extractFromXml(xml, 'x');
    const f = r.fields.find((x) => x.field_name === 'My Calc')!;
    expect(f.formula).toBe('[Secret Col] + [Normal]');
    expect(f.ingredients).toEqual(['Normal', 'Secret Col']);
    expect(f.table_row_counts).toBeUndefined();
    expect(f.parameter_dependencies).toEqual([]);
  });
});

describe('what is not a marker', () => {
  it('reads the line breaks, tabs and other references a workbook holds', () => {
    const xml = wb('Secret', '[Secret] +&#13;&#10;&#9;[Normal] // a&#x9;b &#20; &#31; &#x1F; &#x2F; &#x3C; &#100; &#x1a; &#33; &#x30; &#12; &#x10; &#x21;');
    expect(mayReferenceMarker(xml)).toBe(false);
    const r = extractFromXml(xml, 'x');
    const f = r.fields.find((x) => x.field_name === 'My Calc')!;
    expect(f.ingredients).toEqual(['Normal', 'Secret Col']);
    expect(f.formula.startsWith('[Secret Col] +')).toBe(true);
  });

  it.each(['&#2abc;', '&#X2;', '&#0x2;', '&#2 ', '&#2', '&#x2z;', '&#02x;'])(
    'a malformed reference (%s) is looked at, and no marker reaches the document',
    (ref) => {
      const xml = wb('Secret', '[Secret] + [Normal]', `<column caption='${ref}Odd' datatype='real' name='[odd]' />`);
      expect(mayReferenceMarker(xml)).toBe(true);
      let doc: Document | null = null;
      try {
        doc = parseXmlDocument(xml);
      } catch (e) {
        expect(e).toBeInstanceOf(TableauExtractionError);
      }
      if (doc) expect(holdsMarker(doc)).toBe(false);
    },
  );

  it.each([
    ['&#10;', false],
    ['&#13;', false],
    ['&#x9;', false],
    ['&#20;', false],
    ['&#30;', false],
    ['&#x1F;', false],
    ['&#x2a;', false],
    ['&#x3C;', false],
    ['&#100;', false],
    ['&#x10;', false],
    ['&#0;', false],
    ['&#x0;', false],
    ['&#4;', false],
    ['&#;', false],
    ['&amp;#2;', false],
    ['a & b # 2', false],
    ['&#1;', true],
    ['&#2;', true],
    ['&#3;', true],
    ['&#03;', true],
    ['&#x3;', true],
    ['&#X3;', true],
    ['&#0x3;', true],
    ['&#0X03;', true],
    ['&#3', true],
    ['&#3g;', true],
    ['&#x3g;', true],
  ] as [string, boolean][])('mayReferenceMarker(%s) is %s', (text, expected) => {
    expect(mayReferenceMarker('<a b="' + text + '"/>')).toBe(expected);
    expect(mayReferenceMarker(text)).toBe(expected); // also at the end of the text
  });
});

describe('the finding this guards against', () => {
  it('a field is never reported as a counted table, a parameter or nothing because of its name', () => {
    // Before the guard: formula "[Secret] + [Normal]", ingredients ["Normal"], table_row_counts ["Secret"].
    for (const code of [1, 2, 3]) {
      const xml = wb(chr(code) + 'Secret', `[${chr(code)}Secret] + [Normal]`);
      let fields: ReturnType<typeof extractFromXml>['fields'] = [];
      try {
        fields = extractFromXml(xml, 'x').fields;
      } catch (e) {
        expect(e).toBeInstanceOf(TableauExtractionError);
      }
      for (const f of fields) {
        expect(f.table_row_counts ?? []).toEqual([]);
        expect(f.parameter_dependencies).toEqual([]);
      }
      expect(fields).toEqual([]); // the file is refused, so nothing is reported
    }
  });
});
