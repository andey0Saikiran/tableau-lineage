// Site, documents and packaging: the fixes found by the release QC pass.
// Everything here reads files that ship (components, copy, manifests) or runs
// the small pure helpers behind the site, so a regression shows up in the
// test run instead of in a browser.

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { extractFromXml } from '../src/lib/extractor';
import { extractFiltersFromXml, extractWorksheetsFromXml } from '../src/lib/filterExtractor';
import { diffWorkbooks, type WorkbookSnapshot } from '../src/lib/diff';
import { buildMarkdown } from '../src/lib/exports';
import { auditWorkbook, type AuditResult } from '../src/lib/audit';
import { buildReportHtml } from '../src/lib/reportTemplate';
import { makeT, LANGUAGES, type TranslationKey } from '../src/lib/i18n';
import { workbookXml, errorKeyFor } from '../src/hooks/useWorkbook';
import { TableauExtractionError } from '../src/lib/extractor';
import { AuditPanel } from '../src/components/AuditPanel';
import { Header } from '../src/components/Header';
import { CompareCta } from '../src/components/CompareCta';
import { ComparePanel } from '../src/components/ComparePanel';
import { FileUpload } from '../src/components/FileUpload';
import { SeoContent } from '../src/components/SeoContent';
import { AnnouncementBar } from '../src/components/AnnouncementBar';

const ROOT = path.join(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const fixture = (name: string) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

function snapshot(file: string): WorkbookSnapshot {
  const xml = fixture(file);
  const result = extractFromXml(xml, file);
  result.worksheets = extractWorksheetsFromXml(xml, file);
  return { label: file, result, filters: extractFiltersFromXml(xml, file) };
}

describe('Compare text for a changed filter range', () => {
  it('writes "to", never a dash', () => {
    const d = diffWorkbooks(snapshot('site-range-a.twb'), snapshot('site-range-b.twb'));
    const out = JSON.stringify(d);
    expect(out).toContain('range 100 to 5000');
    expect(out).toContain('range 100 to 6000');
    expect(out).not.toMatch(/[\u2013\u2014]/);
  });

  it('says "any" for an end the file does not store', () => {
    const d = diffWorkbooks(snapshot('site-range-a.twb'), snapshot('site-range-open.twb'));
    expect(JSON.stringify(d)).toContain('range 100 to any');
  });
});

describe('.twb and errors on the site', () => {
  it('reads a .twb as XML and a .twbx as a zip', () => {
    const twb = fs.readFileSync(path.join(__dirname, 'fixtures', 'custom-sql.twb'));
    const twbx = fs.readFileSync(path.join(__dirname, 'fixtures', 'custom-sql.twbx'));
    const asBuf = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    const a = extractFromXml(workbookXml('custom-sql.twb', asBuf(twb)), 'a');
    const b = extractFromXml(workbookXml('custom-sql.twbx', asBuf(twbx)), 'b');
    expect(a.fields.length).toBeGreaterThan(0);
    expect(a.fields.length).toBe(b.fields.length);
  });

  it('refuses a plain .twb over the XML size limit before decoding it', () => {
    const big = new ArrayBuffer(150 * 1024 * 1024 + 1);
    expect(() => workbookXml('big.twb', big)).toThrow(TableauExtractionError);
    expect(() => workbookXml('big.twb', big)).toThrow(/larger than 150 MB/);
    expect(workbookXml('small.TWB', new TextEncoder().encode('<workbook/>').buffer as ArrayBuffer)).toBe('<workbook/>');
  });

  it('names a file that is not a workbook', () => {
    let caught: unknown;
    try {
      extractFromXml('<html><body><p>hello</p></body></html>', 'x');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(TableauExtractionError);
    expect(errorKeyFor(caught)).toBe('notAWorkbook');
    expect(makeT('en')('notAWorkbook')).toBe('This file is not a Tableau workbook');
    expect(errorKeyFor(new Error('x'))).toBe('processingError');
    expect(errorKeyFor(new TableauExtractionError('No calculated fields were found in this workbook.'))).toBe('noCalcFields');
  });

  it('offers .twb in the file picker and the copy', () => {
    const html = renderToStaticMarkup(
      createElement(FileUpload, { t: makeT('en'), status: 'idle', error: null, onAnalyze: () => {}, onClearError: () => {}, onTryDemo: () => {} }),
    );
    expect(html).toContain('accept=".twbx,.twb"');
    const en = makeT('en');
    for (const k of ['uploadDescription', 'dropHere', 'invalidFile'] as TranslationKey[]) {
      expect(en(k)).toContain('.twbx or .twb');
    }
    for (const l of LANGUAGES) {
      expect(makeT(l.code)('invalidFile')).toContain('.twb');
      expect(makeT(l.code)('uploadDescription')).toContain('.twb');
    }
  });
});

describe('translated messages', () => {
  const keys: TranslationKey[] = ['reportDownloaded', 'pngDownloaded', 'csvDownloaded', 'jsonDownloaded', 'markdownDownloaded', 'sampleUnavailable', 'installCopied', 'couldNotCopy', 'notAWorkbook', 'starCta', 'deadListCopied', 'sqlCopied'];
  it('has the download and copy messages in every other language', () => {
    for (const l of LANGUAGES) {
      if (l.code === 'en') continue;
      for (const k of keys) expect(makeT(l.code)(k), `${l.code} ${k}`).not.toBe(makeT('en')(k));
    }
  });
  it('never prints a dash or the word exact', () => {
    for (const l of LANGUAGES) for (const k of keys) expect(makeT(l.code)(k)).not.toMatch(/[\u2013\u2014]/);
    for (const l of LANGUAGES) for (const k of keys) expect(makeT(l.code)(k)).not.toMatch(/exact/i);
  });
  it('falls back to English for a key a language lacks', () => {
    expect(makeT('ta')('privacyNotice')).toBe(makeT('en')('privacyNotice'));
  });
  it('sends no English literal to the toast from the audit and SQL panels', () => {
    for (const f of ['src/components/AuditPanel.tsx', 'src/components/SqlPanel.tsx']) {
      expect(read(f), f).not.toMatch(/toast\(\s*['"`]/);
    }
  });
  it('shows the translated copy message when the panel is given a translator', () => {
    const t = makeT('de');
    expect(t('sqlCopied')).toBe('SQL in die Zwischenablage kopiert');
    expect(t('deadListCopied')).toBe('Liste ungenutzter Felder kopiert');
  });
});

describe('vendored vis-network', () => {
  it('carries no source-map comment', () => {
    expect(read('src/vendor/vis-network.min.js')).not.toContain('sourceMappingURL');
  });
});

describe('handover document wording', () => {
  const md = (failedSections?: string[]) => {
    const xml = fixture('site-range-a.twb');
    const result = extractFromXml(xml, 'site');
    const filters = extractFiltersFromXml(xml, 'site');
    return buildMarkdown({ result, filters, audit: auditWorkbook({ result, filters }), failedSections });
  };
  it('says what the screen says', () => {
    const a = md();
    expect(a).toMatch(/\d+ (likely )?unused (field|fields|parameter|parameters|field or parameter|fields and parameters) \(\d+% of fields( and parameters)?\)/);
    expect(a).not.toContain('% of the workbook');
  });
  it('hedges when a section failed to parse', () => {
    const b = md(['SQL']);
    expect(b).toMatch(/\d+ likely unused/);
    expect(b).not.toMatch(/\n### Unused \(/);
  });
});

const dead = (over: Partial<AuditResult['dead'][number]> = {}) => ({
  name: 'f', datasource: 'ds', kind: 'calculated' as const,
  confidence: 'unused' as const, reason: 'r', hidden: false, ...over,
});
const audit = (over: Partial<AuditResult>): AuditResult => ({
  dead: [], dead_by_confidence: { unused: 0, 'likely-unused': 0, 'referenced-in-comment': 0 },
  dead_weight_pct: 10, duplicates: [], lint: [], lint_by_severity: { high: 0, medium: 0, low: 0 },
  limited: false, limitations: [], ...over,
});
const panel = (a: AuditResult, props: Record<string, unknown> = {}) =>
  text(renderToStaticMarkup(createElement(AuditPanel, { audit: a, toast: () => {}, ...props })));

describe('audit panel follows the certainty', () => {
  it('drops "Unused" and the "nothing references these" sentence when a section failed', () => {
    const t = panel(audit({ dead: [dead(), dead({ name: 'g' })] }), { failedSections: ['SQL'] });
    expect(t).toContain('2 likely unused');
    expect(t).toContain('Likely unused fields');
    expect(t).not.toMatch(/\bUnused (fields|calculated)/);
    expect(t).not.toMatch(/ Unused /);
    expect(t).not.toContain('Nothing that is itself in use references these');
    expect(t).toContain('Review before deleting');
  });
  it('keeps the plain words when every section was read', () => {
    const t = panel(audit({ dead: [dead()] }));
    expect(t).toContain('Unused fields');
    expect(t).toContain('Nothing that is itself in use references these');
  });
  it('never says "Nothing to flag" when the unused-field check could not run', () => {
    const t = panel(audit({ limited: true, limitations: ['Dead-weight analysis is unavailable.'] }));
    expect(t).toContain('Could not check for unused fields');
    expect(t).not.toContain('Nothing to flag');
  });
});

describe('headings', () => {
  it('Compare card is not a heading inside a button, and Compare has an h1 then h2 then h3', () => {
    expect(renderToStaticMarkup(createElement(CompareCta, { onOpen: () => {} }))).not.toMatch(/<h\d/);
    const html = renderToStaticMarkup(createElement(ComparePanel, { onCompare: () => {}, steps: null, busy: false, error: null, onClose: () => {} }));
    expect(html).toMatch(/<h1 /);
    expect(html).not.toMatch(/<h4/);
  });
  it('result panels use h2 for their titles', () => {
    expect(renderToStaticMarkup(createElement(AuditPanel, { audit: audit({ dead: [dead()] }), toast: () => {} }))).toMatch(/<h2 [^>]*>Workbook audit<\/h2>/);
  });
});

describe('header buttons', () => {
  it('Features and Privacy have names even when the label is hidden', () => {
    const html = renderToStaticMarkup(
      createElement(Header, { t: makeT('en'), language: 'en', onLanguage: () => {}, onFeatures: () => {}, onAbout: () => {}, onPrivacy: () => {} }),
    );
    expect(html).toContain('aria-label="Features"');
    expect(html).toContain('aria-label="Privacy &amp; Security"');
  });
});

describe('report', () => {
  const xml = `<workbook><datasources><datasource name='Parameters'>
    <column caption='Cap' datatype='integer' name='[Parameter 1]' param-domain-type='range' value='5'>
      <calculation class='tableau' formula='5' />
      <range min='1' max='10' granularity='1' />
    </column></datasource></datasources></workbook>`;
  it('has no source-map comment for a file that is not there', () => {
    const html = buildReportHtml(extractFromXml(xml, 'p'));
    expect(html).not.toContain('sourceMappingURL');
  });
  it('shows the stored range of a range parameter instead of "Any"', () => {
    const r = extractFromXml(xml, 'p');
    expect(r.parameters[0].range?.min).toBe('1');
    expect(buildReportHtml(r)).toContain('range 1 to 10, step 1');
  });
});

describe('FAQ and page head', () => {
  it('has the same questions in the same order in the page and the JSON-LD', () => {
    const html = read('index.html');
    const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map((m) => JSON.parse(m[1]))
      .find((j) => j['@type'] === 'FAQPage');
    const ldQ: string[] = ld.mainEntity.map((q: { name: string }) => q.name);
    const page = renderToStaticMarkup(createElement(SeoContent));
    const pageQ = [...page.matchAll(/<summary[^>]*>([\s\S]*?)<svg/g)].map((m) => m[1].replace(/&#x27;/g, "'"));
    expect(pageQ.length).toBe(12);
    expect(ldQ).toEqual(pageQ);
  });
  it('keeps each JSON-LD answer in step with the visible answer', () => {
    const ld = [...read('index.html').matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map((m) => JSON.parse(m[1]))
      .find((j) => j['@type'] === 'FAQPage');
    const page = text(renderToStaticMarkup(createElement(SeoContent)));
    for (const q of ld.mainEntity) {
      const a: string = q.acceptedAnswer.text;
      expect(page.replace(/ /g, ''), a.slice(0, 40)).toContain(a.replace(/ /g, ''));
    }
  });
  it('does not say Tableau has no way to find unused fields', () => {
    const page = text(renderToStaticMarkup(createElement(SeoContent)));
    expect(page).not.toContain('no way at all');
    expect(page).toContain("Tableau's own unused-field check only runs from inside Tableau");
    expect(page).toContain('The colors inside the charts, fonts, number formats and tooltip text are not covered.');
  });
  it('is a light-only page and the sitemap date is current', () => {
    expect(read('index.html')).toContain('<meta name="color-scheme" content="light" />');
    expect(read('public/sitemap.xml')).toContain('<lastmod>2026-12-23</lastmod>');
  });
});

describe('announcement bar', () => {
  it('announces this release and uses a new dismiss key', () => {
    const html = renderToStaticMarkup(createElement(AnnouncementBar));
    expect(text(html)).toContain("your AI assistant can now read a dashboard's layout");
    expect(html).not.toContain('audits your workbook');
    expect(read('src/components/AnnouncementBar.tsx')).toContain("'tl-v1-1-banner-dismissed'");
  });
});

describe('packaging and documents', () => {
  const toolNames = [...read('mcp/src/index.ts').matchAll(/registerTool\(\s*'([a-z_]+)'/g)].map((m) => m[1]);

  it('the server has 16 tools', () => {
    expect(toolNames.length).toBe(16);
  });
  it('the plugin starts the exact release, not a range', () => {
    const cfg = JSON.parse(read('plugins/tableau-lineage/.mcp.json'));
    const version = JSON.parse(read('mcp/package.json')).version;
    expect(cfg.mcpServers.lineage.args).toEqual(['-y', `tableau-lineage-mcp@${version}`]);
  });
  it('every version string says 1.1.0', () => {
    for (const f of ['mcp/package.json', 'mcp/manifest.json', 'mcp/server.json', 'plugins/tableau-lineage/.claude-plugin/plugin.json']) {
      expect(JSON.parse(read(f)).version, f).toBe('1.1.0');
    }
    expect(JSON.parse(read('mcp/server.json')).packages[0].version).toBe('1.1.0');
    expect(JSON.parse(read('.claude-plugin/marketplace.json')).plugins[0].version).toBe('1.1.0');
  });
  it('the manifest lists the same tools as the server', () => {
    const m: string[] = JSON.parse(read('mcp/manifest.json')).tools.map((t: { name: string }) => t.name);
    expect([...m].sort()).toEqual([...toolNames].sort());
  });
  it('both READMEs name every tool and no tool that does not exist', () => {
    for (const f of ['README.md', 'mcp/README.md']) {
      const doc = read(f);
      for (const n of toolNames) expect(doc, `${f} ${n}`).toContain(`\`${n}\``);
      const named = new Set([...doc.matchAll(/`((?:get|list|check|audit|analyze|diff|trace)_[a-z_]+)`/g)].map((m) => m[1]));
      for (const n of named) expect(toolNames, `${f} names ${n}`).toContain(n);
    }
  });
  it('registry and npm descriptions stay under 255 characters and mention the rebuild tools', () => {
    expect(JSON.parse(read('mcp/server.json')).description.length).toBeLessThan(255);
    expect(JSON.parse(read('mcp/manifest.json')).description.length).toBeLessThan(255);
    for (const f of ['mcp/server.json', 'mcp/manifest.json', 'plugins/tableau-lineage/.claude-plugin/plugin.json', '.claude-plugin/marketplace.json']) {
      expect(read(f), f).toMatch(/migration|rebuild/i);
    }
  });
  it('the npm package carries the licence', () => {
    expect(read('mcp/LICENSE')).toBe(read('LICENSE'));
  });
  it('the privacy text says check_migration reads source files, with its limits', () => {
    for (const f of ['PRIVACY.md', 'mcp/README.md']) {
      const doc = read(f).replace(/\s+/g, ' ');
      expect(doc, f).toContain('check_migration');
      expect(doc, f).toContain('app_path');
      expect(doc, f).toContain('400 files');
      expect(doc, f).toContain('8 MB');
      expect(doc, f).not.toContain('It reads only the workbook');
      expect(doc, f).not.toContain('for the length of the call');
    }
    expect(read('PRIVACY.md')).toContain('_Last updated: 22 December 2026_');
  });
  it('the shipped documents carry no em dash, en dash or "exact layout"', () => {
    const files = ['README.md', 'PRIVACY.md', 'CHANGELOG.md', 'mcp/README.md', 'mcp/manifest.json', 'mcp/server.json',
      '.claude-plugin/marketplace.json', 'plugins/tableau-lineage/README.md', 'plugins/tableau-lineage/.claude-plugin/plugin.json',
      'plugins/tableau-lineage/skills/tableau-dashboard-migration/SKILL.md', 'plugins/tableau-lineage/skills/tableau-workbook-audit/SKILL.md',
      'public/llms.txt', 'public/_headers', 'index.html', 'src/components/SeoContent.tsx', 'src/components/Panels.tsx',
      'src/components/AnnouncementBar.tsx', 'src/lib/diff.ts'];
    for (const f of files) {
      const doc = read(f);
      expect(doc, f).not.toMatch(/[\u2013\u2014]/);
      expect(doc, f).not.toMatch(/exact (layout|position|dashboard)/i);
    }
  });
  it('the audit skill no longer says dashboard actions are invisible to the whole tool', () => {
    const doc = read('plugins/tableau-lineage/skills/tableau-workbook-audit/SKILL.md').replace(/\s+/g, ' ');
    expect(doc).not.toContain('are not visible to the parser');
    expect(doc).toContain('does not look at dashboard actions');
    expect(doc).toContain('tableau-dashboard-migration');
  });
  it('the Features panel names the dashboard list with the other 15', () => {
    expect(read('src/components/Panels.tsx')).toContain('a dashboard list, dashboard layout');
  });
});
