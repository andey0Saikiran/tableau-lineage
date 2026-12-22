// The audit panel sits directly under the connect card. Both describe the same
// dead-weight list, so this pins the panel's wording on the real demo workbook:
// it must hedge wherever the rows do, name parameters when it lists them, and
// never say "nothing references these" about a parameter a calculation uses.

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { extractFromTwbx } from '../src/lib/extractor';
import { extractFiltersFromTwbx, extractWorksheetsFromTwbx } from '../src/lib/filterExtractor';
import { extractSqlFromTwbx } from '../src/lib/sqlExtractor';
import { auditWorkbook, type AuditResult } from '../src/lib/audit';
import { AuditPanel } from '../src/components/AuditPanel';
import { headline } from '../src/components/ConnectCard';

const DEMO = path.join(__dirname, '..', 'public', 'demo.twbx');

function demo() {
  const buf = fs.readFileSync(DEMO);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  const result = extractFromTwbx(ab, 'demo.twbx');
  result.worksheets = extractWorksheetsFromTwbx(ab, 'demo.twbx');
  const filters = extractFiltersFromTwbx(ab, 'demo.twbx');
  const sql = extractSqlFromTwbx(ab, 'demo.twbx');
  return { result, audit: auditWorkbook({ result, filters, sql }) };
}

/** Rendered panel as plain text, tags stripped. */
function panelText(audit: AuditResult, props: Record<string, unknown> = {}): string {
  const html = renderToStaticMarkup(
    createElement(AuditPanel, { audit, toast: () => {}, ...props }),
  );
  return html.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/\s+/g, ' ');
}

const dead = (over: Partial<AuditResult['dead'][number]> = {}) => ({
  name: 'f', datasource: 'ds', kind: 'calculated' as const,
  confidence: 'unused' as const, reason: 'r', hidden: false, ...over,
});

function withDead(list: AuditResult['dead']): AuditResult {
  return {
    dead: list,
    dead_by_confidence: { unused: 0, 'likely-unused': 0, 'referenced-in-comment': 0 },
    dead_weight_pct: 10,
    duplicates: [],
    lint: [],
    lint_by_severity: { high: 0, medium: 0, low: 0 },
    limited: false,
    limitations: [],
  };
}

describe('AuditPanel dead-weight wording', () => {
  it('matches the demo workbook the adversarial review checked', () => {
    const { result, audit } = demo();
    // 4 calculated + 1 column unused, 2 parameters likely unused.
    expect(audit.dead.map((d) => `${d.kind}/${d.confidence}`).sort()).toEqual([
      'calculated/unused', 'calculated/unused', 'calculated/unused', 'calculated/unused',
      'column/unused', 'parameter/likely-unused', 'parameter/likely-unused',
    ]);

    const text = panelText(audit, { workbookHasParameters: result.parameters.length > 0 });
    expect(text).toContain(`7 likely unused (${audit.dead_weight_pct}% of fields and parameters)`);
    expect(text).toContain('Likely unused fields and parameters');
    expect(text).toContain('Nothing that is itself in use references these.');
    expect(text).toContain('Parameters can also be wired to dashboard actions');
    expect(text).not.toContain('Nothing in the workbook references these');
    expect(text).not.toMatch(/\b7 unused\b/);
  });

  it('agrees with the connect card above it', () => {
    const { audit } = demo();
    expect(headline(audit)).toBe('Found 7 likely unused fields and parameters in this workbook.');
  });

  it('says a flat "unused" only when every entry is definite and every section was read', () => {
    const a = withDead([dead(), dead({ name: 'g', kind: 'column' })]);
    const clean = panelText(a);
    expect(clean).toContain('2 unused (10% of fields)');
    expect(clean).toContain('Unused fields');
    expect(clean).not.toContain('dashboard actions');

    expect(panelText(a, { failedSections: ['SQL'] })).toContain('2 likely unused (10% of fields)');
    expect(panelText(withDead([dead({ confidence: 'referenced-in-comment' })]))).toContain(
      '1 likely unused',
    );
  });

  it('counts parameters in the percentage label whenever the workbook has any', () => {
    // dead_weight_pct divides by columns plus parameters, even if no parameter is dead.
    expect(panelText(withDead([dead()]), { workbookHasParameters: true })).toContain(
      '1 unused (10% of fields and parameters)',
    );
  });

  it('calls a parameter-only list parameters', () => {
    const text = panelText(withDead([dead({ kind: 'parameter', confidence: 'likely-unused' })]));
    expect(text).toContain('Likely unused parameters');
    expect(text).toContain('1 likely unused (10% of fields and parameters)');
  });
});
