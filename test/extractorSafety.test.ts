import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import {
  MAX_TWB_BYTES,
  MAX_XML_ELEMENTS,
  TableauExtractionError,
  countXmlElements,
  extractFromXml,
  parseXmlDocument,
  readTwbXml,
} from '../src/lib/extractor';
import { extractDataModelFromXml } from '../src/lib/dataModel';

const WORKBOOK = `<workbook><datasources><datasource name='d'><column name='[x]' datatype='string'/></datasources></workbook>`;

function zip(entries: Record<string, string>): ArrayBuffer {
  const files: Record<string, Uint8Array> = {};
  for (const k of Object.keys(entries)) files[k] = strToU8(entries[k]);
  const out = zipSync(files);
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
}

describe('loading a workbook', () => {
  it('refuses a file whose root element is not <workbook>, and names the root', () => {
    expect(() => extractFromXml('<html><body><p>hello</p></body></html>')).toThrow(/root element is <html>/);
    expect(() => extractDataModelFromXml('<rss version="2.0"><channel/></rss>')).toThrow(TableauExtractionError);
  });

  it('keeps an empty <workbook/> loading', () => {
    const r = extractFromXml('<workbook/>');
    expect(r.fields).toEqual([]);
    expect(r.stats.datasources).toBe(0);
    expect(extractDataModelFromXml('<workbook/>').datasources).toEqual([]);
  });

  it('does not print hostile root text raw in the message', () => {
    expect(() => parseXmlDocument('<a\u202eb\u0001/>')).toThrow(TableauExtractionError);
    try {
      parseXmlDocument('<evil\u202e/>');
    } catch (e) {
      expect((e as Error).message).not.toContain('\u202e');
    }
  });

  it('counts element start tags and ignores closing tags, comments and declarations', () => {
    expect(countXmlElements(`<?xml version='1.0'?><!-- c --><a><b/><c></c></a>`)).toBe(3);
  });

  it('does not count a "<" inside CDATA or a comment as an element', () => {
    const xml = `<workbook><a><![CDATA[<b/><c/> and <d>]]></a><!-- <e/><f/> --><g/></workbook>`;
    expect(countXmlElements(xml)).toBe(3);
    expect(countXmlElements(xml)).toBe(new DOMParser().parseFromString(xml, 'application/xml').getElementsByTagName('*').length);
  });

  it('still counts elements after an unclosed comment or CDATA section, so it cannot hide them', () => {
    expect(countXmlElements('<a><!-- <b/><c/>')).toBe(3);
    expect(countXmlElements('<a><![CDATA[ <b/><c/>')).toBe(3);
    expect(countXmlElements('<a><!--x--><![CDATA[y]]><b/></a>')).toBe(2);
  });

  it('says a too-large archived workbook is too large to parse, without mentioning a browser', () => {
    const buf = zip({ 'big.twb': ' '.repeat(MAX_TWB_BYTES + 1024) });
    let message = '';
    try {
      readTwbXml(buf);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/is larger than 150 MB, which is too large to parse\. This is a limit/);
    expect(message).not.toMatch(/browser/);
  });

  it('refuses a document with more elements than the limit, with the count and the limit in the message', () => {
    const xml = '<workbook>' + '<a/>'.repeat(MAX_XML_ELEMENTS + 5) + '</workbook>';
    expect(() => parseXmlDocument(xml)).toThrow(/500,006 XML elements, more than the limit of 500,000/);
  });

  it('shares one parsed document between readers of the same text', () => {
    const xml = `<workbook><datasources/></workbook>`;
    expect(parseXmlDocument(xml)).toBe(parseXmlDocument(xml));
    expect(parseXmlDocument(xml)).not.toBe(parseXmlDocument(`<workbook><datasources/><worksheets/></workbook>`));
  });

  it('reads only the first .twb of an archive', () => {
    const buf = zip({ 'first.twb': WORKBOOK, 'second.twb': '<workbook><second/></workbook>', 'Data/x.csv': 'a,b' });
    expect(readTwbXml(buf)).toBe(WORKBOOK);
  });

  it('does not inflate a second .twb that is over the size limit', () => {
    const big = '<workbook>' + ' '.repeat(MAX_TWB_BYTES + 1024) + '</workbook>';
    const buf = zip({ 'a.twb': WORKBOOK, 'b.twb': big });
    expect(readTwbXml(buf)).toBe(WORKBOOK);
  });

  it('lowers the size limit to 150 MB', () => {
    expect(MAX_TWB_BYTES).toBe(150 * 1024 * 1024);
  });
});
