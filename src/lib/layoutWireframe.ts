// Wireframe drawings of one layout variant: a plain ASCII picture for a
// terminal or a model, and a small self-contained SVG for a person. Pure
// functions of a LayoutVariant. Workbook text is untrusted, so everything that
// reaches the SVG is escaped and control characters never reach either output.

import { LAYOUT_UNITS } from './layoutTypes';
import type { LayoutObject, LayoutVariant, ZoneKind } from './layoutTypes';
import { stripInvisible } from './textSafety';

const U = LAYOUT_UNITS;

/** Control characters, including the two XML cannot hold. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\ufffe\uffff]/g;

/**
 * A label made safe to draw: invisible and direction-changing characters are
 * removed first, then newlines and tabs become spaces so it stays on one line.
 */
function oneLine(text: string): string {
  return stripInvisible(text).replace(CONTROL, ' ');
}

function xmlEscape(text: string): string {
  return stripInvisible(text)
    .replace(CONTROL, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Cut a string to a number of characters, marking the cut. */
function fit(text: string, max: number): string {
  const chars = Array.from(text);
  if (max <= 0) return '';
  if (chars.length <= max) return text;
  if (max <= 2) return chars.slice(0, max).join('');
  return chars.slice(0, max - 2).join('') + '..';
}

/** A box with fewer free characters than this counts as small. */
const SMALL_BOX = 20;

const drawable = (o: LayoutObject): boolean => !o.hidden;

/**
 * Bottom to top. A floating object stored before the first tiled one (a
 * background picture, say) sits under the layout in Tableau too, so it is
 * painted first. The tiled objects come next and the other floating objects
 * last, on top.
 */
function paintOrder(variant: LayoutVariant): LayoutObject[] {
  const shown = variant.objects.filter(drawable);
  const firstTiled = shown.findIndex((o) => !o.floating);
  if (firstTiled < 0) return shown;
  const under = shown.filter((o, i) => o.floating && i < firstTiled);
  const over = shown.filter((o, i) => o.floating && i > firstTiled);
  return [...under, ...shown.filter((o) => !o.floating), ...over];
}

// ── Text ─────────────────────────────────────────────────────────────────────

function sizeText(o: LayoutObject): string {
  return o.px ? `${o.px.w}x${o.px.h}` : '';
}

function boxText(o: LayoutObject): string {
  if (o.px) return `at ${o.px.x},${o.px.y} size ${o.px.w}x${o.px.h}`;
  return `at ${o.pct.x}%,${o.pct.y}% size ${o.pct.w}%x${o.pct.h}%`;
}

export function renderWireframeText(variant: LayoutVariant, opts?: { title?: string; width?: number }): string {
  const title = oneLine(opts?.title ?? 'Dashboard');
  const asked = opts?.width;
  const width = Math.min(160, Math.max(40, Number.isFinite(asked) ? Math.round(asked as number) : 100));
  const { canvas } = variant;
  const known = canvas.width != null && canvas.height != null && canvas.width > 0 && canvas.height > 0;
  const ratio = known ? (canvas.height as number) / (canvas.width as number) : 0.75;
  const height = Math.min(60, Math.max(12, Math.round(width * ratio * 0.5)));

  const grid: string[][] = Array.from({ length: height }, () => new Array<string>(width).fill(' '));
  const put = (r: number, c: number, ch: string): void => {
    if (r >= 0 && r < height && c >= 0 && c < width) grid[r][c] = ch;
  };

  for (const o of paintOrder(variant)) {
    const c0 = Math.min(width - 2, Math.max(0, Math.round((o.rect.x / U) * width)));
    let c1 = Math.min(width - 1, Math.max(0, Math.round(((o.rect.x + o.rect.w) / U) * width) - 1));
    const r0 = Math.min(height - 2, Math.max(0, Math.round((o.rect.y / U) * height)));
    let r1 = Math.min(height - 1, Math.max(0, Math.round(((o.rect.y + o.rect.h) / U) * height) - 1));
    if (c1 < c0 + 1) c1 = c0 + 1;
    if (r1 < r0 + 1) r1 = r0 + 1;
    const h = o.floating ? '=' : '-';
    const v = o.floating ? ':' : '|';
    // A picture never wipes out what is under it: only its frame is drawn.
    const seeThrough = o.kind === 'image';
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const edgeR = r === r0 || r === r1;
        const edgeC = c === c0 || c === c1;
        if (seeThrough && !edgeR && !edgeC) continue;
        put(r, c, edgeR && edgeC ? '+' : edgeR ? h : edgeC ? v : ' ');
      }
    }
    const inner = c1 - c0 - 1;
    const rowsInside = r1 - r0 - 1;
    // One space of padding inside the frame when the box is wide enough to spare it.
    const pad = inner > 4 ? 1 : 0;
    const write = (r: number, text: string): void => {
      const chars = Array.from(fit(text, inner - pad));
      chars.forEach((ch, i) => {
        const col = c0 + 1 + pad + i;
        if (seeThrough && grid[r]?.[col] !== ' ') return;
        put(r, col, ch);
      });
    };
    // A box too short to have a row inside (a 48 px control on an 800 px
    // canvas) still shows its name: the label is written into the top edge.
    if (inner > 0) {
      const label = oneLine(o.label);
      const number = String(o.order);
      const labelRow = rowsInside >= 1 ? r0 + 1 : r0;
      // In a small box that cannot hold the whole label, the number from the list under the drawing goes in front of what fits.
      const room = inner - pad;
      if (Array.from(label).length <= room || room >= SMALL_BOX || inner < number.length) write(labelRow, label);
      else if (inner - pad >= number.length + 3) write(labelRow, `${number} ${label}`);
      else write(labelRow, number);
    }
    if (inner > 0 && rowsInside >= 2) write(r0 + 2, sizeText(o) ? `${o.kind} ${sizeText(o)}` : o.kind);
  }

  const lines: string[] = [title, known ? `${canvas.width} x ${canvas.height} px, ${canvas.sizing}` : 'no pixel size, automatic'];
  for (const row of grid) lines.push(row.join('').replace(/\s+$/, ''));
  lines.push('');

  const ordered = variant.objects.filter(drawable).sort((a, b) => a.order - b.order);
  for (const o of ordered) {
    const parts = [`${o.order}. ${oneLine(o.slot)}`, o.kind, oneLine(o.label), boxText(o)];
    if (o.controlLabel) parts.push(oneLine(o.controlLabel));
    if (o.floating) parts.push('floating');
    if (o.fixedSize != null) parts.push(`fixed size ${o.fixedSize}px`);
    lines.push(parts.join(' | '));
  }
  const hidden = variant.objects.filter((o) => o.hidden);
  if (hidden.length > 0) lines.push(`Hidden in the saved file: ${hidden.map((o) => oneLine(o.slot)).join(', ')}`);
  return lines.join('\n');
}

// ── SVG ──────────────────────────────────────────────────────────────────────

const PALETTE: Record<ZoneKind, { fill: string; stroke: string }> = {
  container: { fill: '#f3f4f6', stroke: '#9ca3af' },
  sheet: { fill: '#dbeafe', stroke: '#3b82f6' },
  filter: { fill: '#fef3c7', stroke: '#d97706' },
  parameter: { fill: '#ffedd5', stroke: '#ea580c' },
  legend: { fill: '#ede9fe', stroke: '#7c3aed' },
  highlighter: { fill: '#fce7f3', stroke: '#db2777' },
  pages: { fill: '#e0e7ff', stroke: '#4f46e5' },
  title: { fill: '#e5e7eb', stroke: '#4b5563' },
  text: { fill: '#f3f4f6', stroke: '#6b7280' },
  image: { fill: '#dcfce7', stroke: '#16a34a' },
  web: { fill: '#cffafe', stroke: '#0891b2' },
  blank: { fill: '#fafafa', stroke: '#d1d5db' },
  button: { fill: '#fee2e2', stroke: '#dc2626' },
  extension: { fill: '#ecfccb', stroke: '#65a30d' },
  story: { fill: '#e0f2fe', stroke: '#0284c7' },
  'story-nav': { fill: '#e0f2fe', stroke: '#0369a1' },
  unknown: { fill: '#f5f5f4', stroke: '#78716c' },
};

export function renderWireframeSvg(variant: LayoutVariant, opts?: { title?: string }): string {
  const title = opts?.title ?? 'Dashboard';
  const cw = variant.canvas.width != null && variant.canvas.width > 0 ? variant.canvas.width : null;
  const ch = variant.canvas.height != null && variant.canvas.height > 0 ? variant.canvas.height : null;
  const W = cw ?? (ch != null ? Math.round((ch * 4) / 3) : 1000);
  const H = ch ?? (cw != null ? Math.round((cw * 3) / 4) : 750);

  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" font-family="sans-serif">`,
    `<title>${xmlEscape(title)}</title>`,
  ];
  for (const o of paintOrder(variant)) {
    if (o.rect.w <= 0 || o.rect.h <= 0) continue;
    const x = Math.round((o.rect.x / U) * W);
    const y = Math.round((o.rect.y / U) * H);
    const w = Math.max(1, Math.round(((o.rect.x + o.rect.w) / U) * W) - x);
    const h = Math.max(1, Math.round(((o.rect.y + o.rect.h) / U) * H) - y);
    const colors = PALETTE[o.kind] ?? PALETTE.unknown;
    const extra = (o.floating ? ' stroke-dasharray="6 3"' : '') + (o.kind === 'image' ? ' fill-opacity="0.35"' : '');
    out.push(`<g data-slot="${xmlEscape(o.slot)}" data-kind="${xmlEscape(o.kind)}">`);
    out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${colors.fill}" stroke="${colors.stroke}" stroke-width="1"${extra}/>`);
    if (w >= 30 && h >= 16) {
      const label = fit(oneLine(o.label), Math.max(1, Math.floor((w - 8) / 7)));
      out.push(`<text x="${x + 4}" y="${y + 14}" font-size="12" fill="#111827">${xmlEscape(label)}</text>`);
      if (h >= 34) {
        const kind = fit(o.kind, Math.max(1, Math.floor((w - 8) / 6)));
        out.push(`<text x="${x + 4}" y="${y + 28}" font-size="10" fill="#4b5563">${xmlEscape(kind)}</text>`);
      }
    }
    out.push('</g>');
  }
  out.push('</svg>');
  return out.join('\n');
}
