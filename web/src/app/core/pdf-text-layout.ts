// Phase 2 — Dynamic text layout extractor. © Cuidado Technology Pvt. Ltd.
//
// Turns the raw pdf.js text items of a page into a structured, position-aware page model:
//
//   items → spans (with PDF-space rectangles) → line segments → reading order → blocks
//
// Every span, line and block keeps its rectangle in PDF user space ([x0, yBottom, x1, yTop],
// origin bottom-left, unrotated), so the viewer can map anything extracted back onto the page
// with `viewport.convertToViewportRectangle()` — at any zoom and any rotation.
//
// Design rules (same as Phase 1, see docs/02_PROGRESS.md):
//  - The PDF stays the source of truth. This module only READS; nothing here decides
//    qualification, compliance or readiness.
//  - Never fabricate. Low-quality text is kept as-is and flagged with a warning and a lower
//    confidence, never "repaired" into something the document does not say.
//  - Pure and synchronous: no pdf.js import, no DOM. Unit-testable with captured fixtures.
//
// Reading order uses a recursive XY-cut over line segments:
//  - A horizontal cut (an empty band across the whole region) is read top → bottom.
//  - A vertical cut (an empty gutter down the whole region) is read left → right ONLY when both
//    sides are genuine prose columns. Otherwise (narrow clause-label column beside a paragraph,
//    or a grid of table cells) the two sides are interleaved by vertical position — which reads
//    tables row by row and places "21. Sealing and Marking of Bids" right before its paragraph,
//    the same behaviour pdf-reader.ts already relies on.
// Anchor tables ("No. | Document | Requirement | Remarks") are reconstructed with the Phase 1A
// engine and inserted as a single `table` block; if that engine is not confident it returns null
// and the rows simply stay ordinary text (fail-safe).

import { findAnchorTableOnPage, PdfTextItem, ReconstructedTable } from './pdf-table-reconstruct';

/** The subset of a pdf.js TextItem this module reads. */
export interface RawTextItem {
  str: string;
  transform: number[];
  width?: number;
  height?: number;
  fontName?: string;
  hasEOL?: boolean;
}

/** [x0, yBottom, x1, yTop] in PDF user space (unrotated page, origin bottom-left). */
export type PdfRect = [number, number, number, number];

export interface TextSpan {
  text: string;
  rect: PdfRect;
  fontSize: number;
  fontName: string;
}

export interface TextLine {
  id: string;
  text: string;
  spans: TextSpan[];
  /** Start offset of each span inside `text` (spans may be separated by an inserted space). */
  offsets: number[];
  rect: PdfRect;
  fontSize: number;
}

export type BlockKind = 'heading' | 'clause' | 'list-item' | 'paragraph' | 'table' | 'header' | 'footer' | 'page-number' | 'rotated';

export interface TextBlock {
  id: string;
  page: number;
  kind: BlockKind;
  /** Lines joined with "\n"; cells on the same visual row joined with a tab (reconstructed tables: " | "). */
  text: string;
  lines: TextLine[];
  rect: PdfRect;
  fontSize: number;
  /** "21", "21.1", "ITB 21.1" … when the block starts with a clause number. */
  clauseRef?: string;
  /** Outline depth: 1 for headings / top-level clauses, 2 for 21.1, 3 for 21.1.2 … */
  level?: number;
  /** 0..1 — how much the text of this block can be trusted as read. */
  confidence: number;
  warnings: string[];
  table?: ReconstructedTable;
}

export interface PageLayout {
  page: number;
  /** pdf.js page.view: [x0, y0, x1, y1] of the page box in PDF user space. */
  view: [number, number, number, number];
  width: number;
  height: number;
  blocks: TextBlock[];
  /** Reading-order text of the page (headers/footers/page numbers included, blocks separated by a blank line). */
  text: string;
  /** Number of prose columns detected in the main body (1 or 2+). */
  columns: number;
  charCount: number;
  /** True when the page has (almost) no selectable text — likely a scanned image. */
  textless: boolean;
  confidence: number;
  warnings: string[];
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Text cleanup (display-safe: keeps the characters the document uses, removes PDF artifacts)

const LIGATURES: Record<string, string> = { 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl', 'ﬅ': 'st', 'ﬆ': 'st' };

export function cleanText(s: string): string {
  return s
    .replace(/­/g, '')
    .replace(/[  -   　]/g, ' ')
    .replace(/[​-‍﻿]/g, '')
    .replace(/[ﬀ-ﬆ]/g, (m) => LIGATURES[m] ?? m);
}

/** One-to-one character folding used for search: same length in, same length out. */
function foldChar(ch: string, caseSensitive: boolean): string {
  if (ch === '‘' || ch === '’' || ch === 'ʼ') return "'";
  if (ch === '“' || ch === '”') return '"';
  if (ch === '–' || ch === '—' || ch === '−') return '-';
  if (/\s/.test(ch)) return ' ';
  if (caseSensitive) return ch;
  const l = ch.toLowerCase();
  return l.length === 1 ? l : ch;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Geometry helpers

const rectUnion = (rects: PdfRect[]): PdfRect => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rects) {
    if (r[0] < x0) x0 = r[0];
    if (r[1] < y0) y0 = r[1];
    if (r[2] > x1) x1 = r[2];
    if (r[3] > y1) y1 = r[3];
  }
  return [x0, y0, x1, y1];
};

const median = (xs: number[], fallback = 0): number => {
  if (!xs.length) return fallback;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Stage 1 — items → spans

interface Span extends TextSpan {
  baseline: number;
  rotated: boolean;
}

interface NormalizeResult {
  spans: Span[];
  duplicatesDropped: number;
}

function normalize(items: RawTextItem[]): NormalizeResult {
  const spans: Span[] = [];
  const seen = new Set<string>();
  let duplicatesDropped = 0;
  for (const it of items) {
    if (!it || typeof it.str !== 'string' || !it.transform) continue;
    const text = cleanText(it.str);
    if (!text.trim()) continue; // whitespace-only runs distort gap maths (see Phase 1A notes)
    const [a, b, c, d, e, f] = it.transform;
    const rotated = Math.abs(b) > 1e-3 || Math.abs(c) > 1e-3 || a < 0;
    const fontSize = Math.hypot(c, d) || Math.hypot(a, b) || 10;
    const width = it.width && it.width > 0 ? it.width : fontSize * 0.5 * Math.max(1, text.length);
    // "Fake bold" (the same run painted twice, slightly offset) duplicates every word.
    const key = `${text}|${Math.round(e)}|${Math.round(f)}`;
    if (seen.has(key)) { duplicatesDropped++; continue; }
    seen.add(key);
    let rect: PdfRect;
    if (!rotated) {
      rect = [e, f - 0.22 * fontSize, e + width, f + 0.8 * fontSize];
    } else {
      // Approximate box of a rotated run: corners of the run's own (width × fontSize) box.
      const len = Math.hypot(a, b) || 1;
      const ux = a / len, uy = b / len; // text direction
      const vx = -uy, vy = ux; // "up" direction
      const pts = [
        [e, f],
        [e + ux * width, f + uy * width],
        [e + vx * fontSize, f + vy * fontSize],
        [e + ux * width + vx * fontSize, f + uy * width + vy * fontSize],
      ];
      rect = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
    }
    spans.push({ text, rect, fontSize, fontName: it.fontName ?? '', baseline: f, rotated });
  }
  return { spans, duplicatesDropped };
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Stage 2 — spans → line segments (same baseline, no column-sized gap inside)

interface Segment {
  spans: Span[];
  rect: PdfRect;
  baseline: number;
  fontSize: number;
}

function makeSegment(spans: Span[]): Segment {
  const sorted = [...spans].sort((p, q) => p.rect[0] - q.rect[0]);
  const fs = median(sorted.map((s) => s.fontSize), 10);
  return { spans: sorted, rect: rectUnion(sorted.map((s) => s.rect)), baseline: median(sorted.map((s) => s.baseline)), fontSize: fs };
}

function segmentsFromSpans(spans: Span[]): Segment[] {
  const sorted = [...spans].sort((p, q) => q.baseline - p.baseline || p.rect[0] - q.rect[0]);
  // Cluster by baseline with a tolerance relative to font size (not a fixed bucket, which splits
  // a line whose baseline happens to straddle a bucket boundary).
  const rows: Span[][] = [];
  let cur: Span[] = [];
  let curBase = NaN;
  let curFs = 10;
  for (const s of sorted) {
    if (cur.length && Math.abs(curBase - s.baseline) <= 0.4 * Math.min(curFs, s.fontSize)) {
      cur.push(s);
    } else {
      if (cur.length) rows.push(cur);
      cur = [s];
      curBase = s.baseline;
      curFs = s.fontSize;
    }
  }
  if (cur.length) rows.push(cur);

  const segs: Segment[] = [];
  for (const row of rows) {
    row.sort((p, q) => p.rect[0] - q.rect[0]);
    let part: Span[] = [];
    let prevEnd = -Infinity;
    for (const s of row) {
      const fs = Math.max(s.fontSize, part.length ? part[part.length - 1].fontSize : 0);
      const gap = s.rect[0] - prevEnd;
      // A gap wider than ~3 em is a column/cell gutter, not a word space.
      if (part.length && gap > Math.max(3 * fs, 20)) {
        segs.push(makeSegment(part));
        part = [];
      }
      part.push(s);
      prevEnd = Math.max(prevEnd, s.rect[2]);
    }
    if (part.length) segs.push(makeSegment(part));
  }
  return segs;
}

function segmentLine(seg: Segment, id: string): TextLine {
  let text = '';
  const offsets: number[] = [];
  let prev: Span | null = null;
  for (const s of seg.spans) {
    if (prev) {
      const gap = s.rect[0] - prev.rect[2];
      const charW = (prev.rect[2] - prev.rect[0]) / Math.max(1, prev.text.length);
      const spaced = /\s$/.test(text) || /^\s/.test(s.text);
      // Same rule as pdf-reader.ts joinRow: only a real gap is a word break (Word→PDF exports split
      // words into several runs with no gap between them).
      if (!spaced && gap > Math.max(1, Math.min(charW, prev.fontSize * 0.5) * 0.45)) text += ' ';
    }
    offsets.push(text.length);
    text += s.text;
    prev = s;
  }
  return {
    id,
    text,
    offsets,
    spans: seg.spans.map(({ text: t, rect, fontSize, fontName }) => ({ text: t, rect, fontSize, fontName })),
    rect: seg.rect,
    fontSize: seg.fontSize,
  };
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Stage 3 — reading order (recursive XY-cut)

interface Gap { at: number; size: number; }

function largestGap(intervals: [number, number][]): Gap | null {
  if (intervals.length < 2) return null;
  const s = [...intervals].sort((p, q) => p[0] - q[0]);
  let end = s[0][1];
  let best: Gap | null = null;
  for (let i = 1; i < s.length; i++) {
    const [a, b] = s[i];
    if (a > end) {
      const size = a - end;
      if (!best || size > best.size) best = { at: (a + end) / 2, size };
    }
    end = Math.max(end, b);
  }
  return best;
}

function isProseColumn(segs: Segment[], left: number, right: number): boolean {
  const w = right - left;
  if (w <= 0 || segs.length < 2) return false;
  const widths = segs.map((s) => s.rect[2] - s.rect[0]);
  return median(widths) >= 0.6 * w;
}

interface CutStats { twoColumnCuts: number; }

function xyCut(segs: Segment[], stats: CutStats, depth = 0): Segment[] {
  if (segs.length <= 1 || depth > 60) return orderLeaf(segs);
  const region = rectUnion(segs.map((s) => s.rect));
  const fs = median(segs.map((s) => s.fontSize), 10);

  const h = largestGap(segs.map((s) => [s.rect[1], s.rect[3]] as [number, number]));
  const v = largestGap(segs.map((s) => [s.rect[0], s.rect[2]] as [number, number]));
  const vOk = v && v.size >= Math.max(6, 0.6 * fs);
  const hOk = h && h.size > 0.5;

  const cutV = (): Segment[] => {
    const left = segs.filter((s) => (s.rect[0] + s.rect[2]) / 2 < v!.at);
    const right = segs.filter((s) => (s.rect[0] + s.rect[2]) / 2 >= v!.at);
    const L = xyCut(left, stats, depth + 1);
    const R = xyCut(right, stats, depth + 1);
    const regionW = region[2] - region[0];
    const lw = rectUnion(left.map((s) => s.rect));
    const rw = rectUnion(right.map((s) => s.rect));
    const wide = (r: PdfRect) => r[2] - r[0] >= Math.max(0.3 * regionW, 12 * fs);
    const twoProse =
      left.length >= 4 && right.length >= 4 && wide(lw) && wide(rw) &&
      isProseColumn(left, lw[0], lw[2]) && isProseColumn(right, rw[0], rw[2]);
    if (twoProse) { stats.twoColumnCuts++; return [...L, ...R]; }
    // Beside a prose column (clause labels, list markers) whole runs move together; in a grid of
    // short cells every row is interleaved on its own so the table reads row by row.
    const proseSide = (wide(rw) && isProseColumn(right, rw[0], rw[2])) || (wide(lw) && isProseColumn(left, lw[0], lw[2]));
    return mergeByY(L, R, proseSide);
  };

  if (vOk && (!hOk || v!.size >= h!.size)) return cutV();
  if (hOk) {
    const top = segs.filter((s) => (s.rect[1] + s.rect[3]) / 2 > h!.at);
    const bottom = segs.filter((s) => (s.rect[1] + s.rect[3]) / 2 <= h!.at);
    if (top.length && bottom.length) return [...xyCut(top, stats, depth + 1), ...xyCut(bottom, stats, depth + 1)];
  }
  if (vOk) return cutV();
  return orderLeaf(segs);
}

function orderLeaf(segs: Segment[]): Segment[] {
  return [...segs].sort((p, q) => {
    const tol = 0.4 * Math.min(p.fontSize, q.fontSize);
    if (Math.abs(p.baseline - q.baseline) > tol) return q.baseline - p.baseline;
    return p.rect[0] - q.rect[0];
  });
}

/**
 * Split an ordered side into runs of vertically adjacent segments (a wrapped label, a paragraph,
 * a multi-line table cell). Runs move as a unit when the two sides are interleaved, so a clause
 * label "21. Sealing and / Marking of Bids" is not cut in half by its neighbouring paragraph.
 */
function runsOf(segs: Segment[]): Segment[][] {
  const runs: Segment[][] = [];
  for (const s of segs) {
    const run = runs[runs.length - 1];
    const prev = run?.[run.length - 1];
    if (prev && s.rect[3] <= prev.rect[3] + 0.3 * s.fontSize && prev.rect[1] - s.rect[3] <= 0.8 * Math.max(s.fontSize, prev.fontSize)) run.push(s);
    else runs.push([s]);
  }
  return runs;
}

/** Interleave two ordered lists by the top edge of their runs (left side first on ties). Keeps each side's own order. */
function mergeByY(L: Segment[], R: Segment[], byRuns: boolean): Segment[] {
  const A = byRuns ? runsOf(L) : L.map((s) => [s]);
  const B = byRuns ? runsOf(R) : R.map((s) => [s]);
  const out: Segment[] = [];
  let i = 0, j = 0;
  while (i < A.length || j < B.length) {
    if (j >= B.length) { out.push(...A[i++]); continue; }
    if (i >= A.length) { out.push(...B[j++]); continue; }
    const tol = 0.5 * Math.min(A[i][0].fontSize, B[j][0].fontSize);
    if (A[i][0].rect[3] >= B[j][0].rect[3] - tol) out.push(...A[i++]);
    else out.push(...B[j++]);
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Stage 4 — lines → blocks

const CLAUSE_RE = /^(?:(ITB|GCC|SCC|BDS|PCC|SCC|IFB)\s*)?(\d{1,2}(?:\.\d{1,3}){0,3})\s*[.)]?\s+(?=[A-Za-z(“"'‘ऀ-ॿ])/;
const LIST_RE = /^(?:\(\s*[a-z]{1,3}\s*\)|[a-z]\)|\(?[ivxlc]{1,6}[.)]|[•●▪◦■□➢►\-–]\s|\(\d{1,2}\))\s*/i;
const SECTION_RE = /^(section|part|chapter|appendix|annex|schedule|volume)\s+[\dIVXLC]+\b/i;
const PAGE_NO_RE = /^(?:page\s*[|:]?\s*)?[-–]?\s*\d{1,4}\s*[-–]?(?:\s*(?:of|\/)\s*\d{1,4})?$/i;

function upperRatio(s: string): number {
  const letters = s.replace(/[^A-Za-z]/g, '');
  if (letters.length < 4) return 0;
  return letters.replace(/[^A-Z]/g, '').length / letters.length;
}

function textQuality(text: string): { confidence: number; warnings: string[] } {
  const warnings: string[] = [];
  let confidence = 1;
  const nonSpace = text.replace(/\s/g, '');
  if (!nonSpace.length) return { confidence: 0, warnings: ['empty'] };
  const bad = (nonSpace.match(/[�-\u0000-\u0008\u000E-\u001F]/g) ?? []).length;
  if (bad / nonSpace.length > 0.05) {
    confidence = Math.min(confidence, 0.4);
    warnings.push('Some characters could not be decoded (unmapped font glyphs) — check this text against the page.');
  }
  const tokens = text.split(/\s+/).filter(Boolean);
  const singles = tokens.filter((t) => t.length === 1 && /[A-Za-z]/.test(t)).length;
  if (tokens.length >= 6 && singles / tokens.length > 0.5) {
    confidence = Math.min(confidence, 0.7);
    warnings.push('Letter-spaced text (e.g. "B I D") — words may be split.');
  }
  return { confidence, warnings };
}

interface BlockDraft { lines: TextLine[]; kind: BlockKind; clauseRef?: string; level?: number; }

function sameRow(a: TextLine, b: TextLine): boolean {
  const ba = a.rect[1] + 0.22 * a.fontSize, bb = b.rect[1] + 0.22 * b.fontSize;
  return Math.abs(ba - bb) <= 0.4 * Math.min(a.fontSize, b.fontSize);
}

/** Lines joined with "\n"; cells of the same visual row joined with a tab. */
function joinLines(lines: TextLine[]): string {
  let s = '';
  lines.forEach((l, i) => {
    if (i > 0) s += sameRow(lines[i - 1], l) && l.rect[0] > lines[i - 1].rect[2] ? '\t' : '\n';
    s += l.text;
  });
  return s;
}

function classifyFirstLine(line: TextLine, bodyFs: number, pageH: number, view: [number, number, number, number]): Pick<BlockDraft, 'kind' | 'clauseRef' | 'level'> {
  const t = line.text.trim();
  const relTop = (line.rect[3] - view[1]) / (pageH || 1);
  const relBottom = (line.rect[1] - view[1]) / (pageH || 1);
  if (PAGE_NO_RE.test(t) && (relTop > 0.9 || relBottom < 0.1)) return { kind: 'page-number' };
  const m = CLAUSE_RE.exec(t);
  if (m && !/^\d{1,2}\s+(?:days?|months?|years?|weeks?|%|percent)\b/i.test(t)) {
    const num = m[2];
    const ref = m[1] ? `${m[1].toUpperCase()} ${num}` : num;
    return { kind: 'clause', clauseRef: ref, level: num.split('.').length };
  }
  const big = line.fontSize >= bodyFs * 1.15;
  const shortish = t.length <= 100 && !/[.,;]$/.test(t);
  if ((big && shortish) || (SECTION_RE.test(t) && t.length <= 120) || (shortish && t.length >= 4 && upperRatio(t) > 0.85)) {
    return { kind: 'heading', level: 1 };
  }
  if (LIST_RE.test(t)) return { kind: 'list-item' };
  return { kind: 'paragraph' };
}

function buildBlocks(lines: TextLine[], bodyFs: number, page: number, view: [number, number, number, number]): BlockDraft[] {
  const pageH = view[3] - view[1];
  const drafts: BlockDraft[] = [];
  let cur: BlockDraft | null = null;
  for (const line of lines) {
    const cls = classifyFirstLine(line, bodyFs, pageH, view);
    const last = cur?.lines[cur.lines.length - 1];
    // Another cell of the same visual row (same baseline, further right) stays in the row's block.
    if (cur && last && cur.kind !== 'page-number' && cls.kind !== 'page-number' && sameRow(last, line) && line.rect[0] > last.rect[2]) {
      cur.lines.push(line);
      continue;
    }
    const startsNew = cls.kind !== 'paragraph';
    let breakHere = !cur || startsNew;
    if (cur && !breakHere) {
      const prev = cur.lines[cur.lines.length - 1];
      const gap = prev.rect[1] - line.rect[3]; // positive = line is below prev
      const fsRatio = line.fontSize / (prev.fontSize || 1);
      const movedUp = line.rect[3] > prev.rect[3] + 0.3 * prev.fontSize; // new column / cell
      const em = Math.max(line.fontSize, prev.fontSize);
      // Hanging-indent continuations sit to the RIGHT of a list/clause marker, never left of it;
      // a paragraph's continuation lines may sit left of an indented first line, but not left of
      // its other continuation lines.
      const leftOfBlock =
        line.rect[2] < cur.lines[0].rect[0] ||
        ((cur.kind === 'list-item' || cur.kind === 'clause') && line.rect[0] < cur.lines[0].rect[0] - 1.5 * em) ||
        (cur.lines.length >= 2 && line.rect[0] < Math.min(...cur.lines.slice(1).map((l) => l.rect[0])) - 1.5 * em);
      const rightOfBlock = line.rect[0] > Math.max(...cur.lines.map((l) => l.rect[2]));
      if (gap > 0.9 * Math.max(line.fontSize, prev.fontSize) || fsRatio > 1.15 || fsRatio < 0.87 || movedUp || leftOfBlock || rightOfBlock) breakHere = true;
      // A heading continues onto a second line only if it is the same size and directly below.
      if (cur.kind === 'heading' && (cur.lines.length >= 3 || gap > 0.6 * line.fontSize)) breakHere = true;
      if (cur.kind === 'page-number') breakHere = true;
    }
    if (breakHere) {
      cur = { lines: [line], ...cls };
      drafts.push(cur);
    } else {
      cur!.lines.push(line);
    }
  }
  return drafts;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Tables (Phase 1A engine, fail-safe)

interface FoundTable { table: ReconstructedTable; rect: PdfRect; bandTop: number; bandBottom: number; }

function findTables(items: RawTextItem[], maxTables = 4): FoundTable[] {
  const found: FoundTable[] = [];
  let remaining = items.filter((i) => i && typeof i.str === 'string' && i.str) as PdfTextItem[];
  for (let k = 0; k < maxTables; k++) {
    let res;
    try { res = findAnchorTableOnPage(remaining); } catch { break; }
    // Only accept a table whose header row split cleanly into the same columns as the body, or
    // that is highly confident. Otherwise its rows stay ordinary text (never a guessed grid).
    if (!res.table || !(res.table.headers?.length || res.table.confidence >= 0.9)) break;
    const t = res.table;
    const words = t.rows.flatMap((r) => r.cells.flatMap((c) => c.words));
    if (!words.length) break;
    const rect: PdfRect = [
      Math.min(...words.map((w) => w.x)),
      Math.min(...words.map((w) => w.y - 0.3 * w.h)),
      Math.max(...words.map((w) => w.end)),
      Math.max(...words.map((w) => w.y + w.h)),
    ];
    // Include the header line (it sits just above the first row and is not part of `words`).
    const rowPitch = Math.max(...words.map((w) => w.h)) * 3;
    const headerItem = remaining
      .filter((it) => it.transform[5] > rect[3] - 1 && it.transform[5] <= rect[3] + rowPitch && it.str.trim())
      .sort((a, b) => a.transform[5] - b.transform[5])[0];
    const bandTop = headerItem ? headerItem.transform[5] + 1 : rect[3];
    const bandBottom = rect[1];
    if (headerItem) rect[3] = headerItem.transform[5] + Math.hypot(headerItem.transform[2], headerItem.transform[3]) * 0.8;
    found.push({ table: t, rect, bandTop, bandBottom });
    remaining = remaining.filter((it) => {
      const y = it.transform[5];
      return !(y <= bandTop && y >= bandBottom && it.transform[4] >= rect[0] - 2 && it.transform[4] <= rect[2] + 2);
    });
  }
  return found;
}

function tableBlock(ft: FoundTable, page: number, idx: number): TextBlock {
  const t = ft.table;
  const lines: TextLine[] = [];
  const rows: string[] = [];
  if (t.headers?.length) rows.push(t.headers.join(' | '));
  else if (t.headerText) rows.push(t.headerText);
  t.rows.forEach((r, ri) => {
    const spans: TextSpan[] = [];
    const offsets: number[] = [];
    let text = '';
    r.cells.forEach((c, ci) => {
      if (ci > 0) text += ' | ';
      // One span per source word (cells wrap over several lines), so search highlights land on
      // the exact words rather than a proportional guess across the whole cell.
      const ws = c.words.length ? c.words : [];
      if (!ws.length) {
        offsets.push(text.length);
        spans.push({ text: '', rect: [ft.rect[0], ft.rect[1], ft.rect[0], ft.rect[1]], fontSize: 9, fontName: '' });
        return;
      }
      ws.forEach((w, wi) => {
        if (wi > 0) text += ' ';
        const wt = w.s.replace(/\s+/g, ' ').trim();
        offsets.push(text.length);
        spans.push({ text: wt, rect: [w.x, w.y - 0.22 * w.h, w.end, w.y + 0.8 * w.h], fontSize: w.h, fontName: '' });
        text += wt;
      });
    });
    rows.push(text);
    lines.push({ id: `p${page}-t${idx}-r${ri}`, text, spans, offsets, rect: rectUnion(spans.map((s) => s.rect)), fontSize: spans[0]?.fontSize ?? 9 });
  });
  return {
    id: `p${page}-t${idx}`,
    page,
    kind: 'table',
    text: rows.join('\n'),
    lines,
    rect: ft.rect,
    fontSize: lines[0]?.fontSize ?? 9,
    confidence: t.confidence,
    warnings: [...t.warnings],
    table: t,
  };
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Public: one page

export interface LayoutOptions {
  /** Reconstruct "No. | … " anchor tables with the Phase 1A engine (default true). */
  tables?: boolean;
}

export function layoutPage(items: RawTextItem[], view: [number, number, number, number], page = 1, opts: LayoutOptions = {}): PageLayout {
  const width = view[2] - view[0];
  const height = view[3] - view[1];
  const warnings: string[] = [];

  const tables = opts.tables === false ? [] : findTables(items);
  const inTable = (it: RawTextItem) =>
    tables.some((t) => it.transform[5] <= t.bandTop && it.transform[5] >= t.bandBottom && it.transform[4] >= t.rect[0] - 2 && it.transform[4] <= t.rect[2] + 2);
  const flowItems = tables.length ? items.filter((it) => !inTable(it)) : items;

  const { spans, duplicatesDropped } = normalize(flowItems);
  if (duplicatesDropped > 3) warnings.push(`${duplicatesDropped} duplicated text runs ignored (bold drawn twice).`);
  const upright = spans.filter((s) => !s.rotated);
  const rotated = spans.filter((s) => s.rotated);

  const bodyFs = (() => {
    const w: number[] = [];
    for (const s of upright) for (let i = 0; i < Math.min(s.text.length, 200); i++) w.push(Math.round(s.fontSize * 10) / 10);
    return median(w, 10);
  })();

  const stats: CutStats = { twoColumnCuts: 0 };
  const ordered = xyCut(segmentsFromSpans(upright), stats);
  const lines = ordered.map((seg, i) => segmentLine(seg, `p${page}-l${i}`));
  const drafts = buildBlocks(lines, bodyFs, page, view);

  const blocks: TextBlock[] = drafts.map((d, i) => {
    const text = joinLines(d.lines);
    const q = textQuality(text);
    // A row of table cells is not a heading even if its first cell is in capitals.
    if (d.kind === 'heading' && text.includes('\t')) d.kind = 'paragraph';
    return {
      id: `p${page}-b${i}`,
      page,
      kind: d.kind,
      text,
      lines: d.lines,
      rect: rectUnion(d.lines.map((l) => l.rect)),
      fontSize: median(d.lines.map((l) => l.fontSize), bodyFs),
      clauseRef: d.clauseRef,
      level: d.level,
      confidence: q.confidence,
      warnings: q.warnings,
    };
  });

  // Insert tables by vertical position (before the first block that starts below the table top).
  tables.forEach((ft, ti) => {
    const tb = tableBlock(ft, page, ti);
    const at = blocks.findIndex((b) => b.rect[3] < tb.rect[3] - 1 && b.kind !== 'header');
    if (at < 0) blocks.push(tb); else blocks.splice(at, 0, tb);
  });

  if (rotated.length) {
    const segs = segmentsFromSpans(rotated);
    const rl = segs.map((s, i) => segmentLine(s, `p${page}-r${i}`));
    blocks.push({
      id: `p${page}-rot`, page, kind: 'rotated', text: rl.map((l) => l.text).join('\n'), lines: rl,
      rect: rectUnion(rl.map((l) => l.rect)), fontSize: median(rl.map((l) => l.fontSize), 10),
      confidence: 0.6, warnings: ['Rotated or vertical text (stamp, watermark or side label) — reading order not guaranteed.'],
    });
  }

  const charCount = blocks.reduce((n, b) => n + b.text.replace(/\s/g, '').length, 0);
  const textless = charCount < 20;
  if (textless) warnings.push('No selectable text on this page (scanned image or drawing). Read it from the page image — OCR is not enabled.');
  const confidence = charCount
    ? blocks.reduce((n, b) => n + b.confidence * b.text.replace(/\s/g, '').length, 0) / charCount
    : 0;

  return {
    page,
    view,
    width,
    height,
    blocks,
    text: blocks.map((b) => b.text).join('\n\n'),
    columns: stats.twoColumnCuts > 0 ? 2 : 1,
    charCount,
    textless,
    confidence,
    warnings,
  };
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Public: whole document helpers

const headerSignature = (t: string) => t.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();

/**
 * Marks running headers/footers: text in the top/bottom 8% of the page that repeats (digits
 * ignored) on at least 3 pages and ≥ 30% of the pages. Mutates and returns the given pages.
 */
export function markRunningHeadersFooters(pages: PageLayout[]): PageLayout[] {
  if (pages.length < 3) return pages;
  const counts = new Map<string, number>();
  const zone = (p: PageLayout, b: TextBlock): 'header' | 'footer' | null => {
    const top = (b.rect[3] - p.view[1]) / (p.height || 1);
    const bottom = (b.rect[1] - p.view[1]) / (p.height || 1);
    if (bottom >= 0.9) return 'header';
    if (top <= 0.1) return 'footer';
    return null;
  };
  for (const p of pages) {
    const seen = new Set<string>();
    for (const b of p.blocks) {
      if (b.kind === 'table' || !zone(p, b)) continue;
      const sig = headerSignature(b.text);
      if (sig.length < 2 || seen.has(sig)) continue;
      seen.add(sig);
      counts.set(sig, (counts.get(sig) ?? 0) + 1);
    }
  }
  const min = Math.max(3, Math.ceil(pages.length * 0.3));
  for (const p of pages) {
    for (const b of p.blocks) {
      const z = b.kind === 'table' ? null : zone(p, b);
      if (z && (counts.get(headerSignature(b.text)) ?? 0) >= min && b.kind !== 'page-number') {
        b.kind = z;
        delete b.clauseRef;
        delete b.level;
      }
    }
  }
  return pages;
}

export interface OutlineEntry {
  page: number;
  blockId: string;
  title: string;
  kind: 'heading' | 'clause' | 'table';
  ref?: string;
  level: number;
  rect: PdfRect;
}

/** Headings, numbered clauses and tables in reading order — a navigable table of contents. */
export function buildOutline(pages: PageLayout[], maxClauseLevel = 2): OutlineEntry[] {
  const out: OutlineEntry[] = [];
  for (const p of pages) {
    for (const b of p.blocks) {
      if (b.kind === 'heading' || (b.kind === 'clause' && (b.level ?? 1) <= maxClauseLevel) || b.kind === 'table') {
        // A wrapped clause label ("21. Sealing and / Marking of Bids") reads as one title.
        const first = b.kind === 'table'
          ? (b.table?.headerText ?? 'Table')
          : b.lines.length > 1 && b.lines.length <= 3 && b.text.length <= 120 ? b.text.replace(/\s+/g, ' ') : b.lines[0]?.text ?? '';
        const title = first.length > 120 ? first.slice(0, 117) + '…' : first;
        out.push({ page: p.page, blockId: b.id, title, kind: b.kind, ref: b.clauseRef, level: b.kind === 'heading' ? 0 : b.level ?? 1, rect: b.rect });
      }
    }
  }
  return out;
}

export interface SearchOptions { caseSensitive?: boolean; wholeWord?: boolean; maxHits?: number; }

export interface SearchHit {
  page: number;
  blockId: string;
  /** Rectangles to highlight (one per line the match spans). */
  rects: PdfRect[];
  /** Text around the match, for a result list. */
  snippet: string;
  matchStart: number;
  matchEnd: number;
  /** Rect x-positions inside a span are estimated by character share (exact only at span edges). */
  approximate: boolean;
}

/**
 * Searches block text (matches may run across line breaks inside a block). Whitespace and quote
 * styles are normalised on both sides; rectangles come from the original spans.
 */
export function searchLayouts(pages: PageLayout[], query: string, opts: SearchOptions = {}): SearchHit[] {
  const cs = !!opts.caseSensitive;
  const maxHits = opts.maxHits ?? 500;
  const q = Array.from(query.trim().replace(/\s+/g, ' ')).map((c) => foldChar(c, cs)).join('');
  if (!q) return [];
  const hits: SearchHit[] = [];
  for (const p of pages) {
    for (const b of p.blocks) {
      // Flatten the block into one folded string with a map back to (line, char).
      const chars: string[] = [];
      const origin: [number, number][] = [];
      b.lines.forEach((l, li) => {
        if (li > 0 && chars.length && chars[chars.length - 1] !== ' ') { chars.push(' '); origin.push([li - 1, b.lines[li - 1].text.length]); }
        const arr = Array.from(l.text);
        let idx = 0;
        for (const ch of arr) {
          const f = foldChar(ch, cs);
          if (!(f === ' ' && chars.length && chars[chars.length - 1] === ' ')) { chars.push(f); origin.push([li, idx]); }
          idx += ch.length;
        }
      });
      const hay = chars.join('');
      let from = 0;
      while (from <= hay.length - q.length) {
        const at = hay.indexOf(q, from);
        if (at < 0) break;
        from = at + Math.max(1, q.length);
        if (opts.wholeWord) {
          const before = hay[at - 1], after = hay[at + q.length];
          if ((before && /[\p{L}\p{N}]/u.test(before)) || (after && /[\p{L}\p{N}]/u.test(after))) continue;
        }
        const { rects, approximate } = rectsForRange(b, origin, at, at + q.length);
        const s0 = Math.max(0, at - 50), s1 = Math.min(hay.length, at + q.length + 50);
        const snippet = (s0 > 0 ? '…' : '') + b.text.replace(/\s+/g, ' ').slice(s0, s1) + (s1 < hay.length ? '…' : '');
        hits.push({ page: p.page, blockId: b.id, rects, snippet, matchStart: at, matchEnd: at + q.length, approximate });
        if (hits.length >= maxHits) return hits;
      }
    }
  }
  return hits;
}

function rectsForRange(b: TextBlock, origin: [number, number][], start: number, end: number): { rects: PdfRect[]; approximate: boolean } {
  const perLine = new Map<number, [number, number]>();
  for (let k = start; k < end; k++) {
    const [li, ci] = origin[k];
    const r = perLine.get(li);
    if (!r) perLine.set(li, [ci, ci + 1]); else r[1] = ci + 1;
  }
  const rects: PdfRect[] = [];
  let approximate = false;
  for (const [li, [c0, c1]] of perLine) {
    const line = b.lines[li];
    if (!line) continue;
    const parts: PdfRect[] = [];
    line.spans.forEach((s, si) => {
      const s0 = line.offsets[si], s1 = s0 + s.text.length;
      const a = Math.max(c0, s0), z = Math.min(c1, s1);
      if (a >= z) return;
      const w = s.rect[2] - s.rect[0];
      const n = Math.max(1, s.text.length);
      if (a > s0 || z < s1) approximate = true;
      parts.push([s.rect[0] + (w * (a - s0)) / n, s.rect[1], s.rect[0] + (w * (z - s0)) / n, s.rect[3]]);
    });
    if (parts.length) rects.push(rectUnion(parts));
  }
  return { rects, approximate };
}

/** Plain-text export in reading order. Running headers/footers and page numbers are left out by default. */
export function exportText(pages: PageLayout[], opts: { includeFurniture?: boolean } = {}): string {
  const skip = new Set<BlockKind>(opts.includeFurniture ? [] : ['header', 'footer', 'page-number']);
  return pages
    .map((p) => {
      const body = p.textless
        ? '[No selectable text on this page]'
        : p.blocks.filter((b) => !skip.has(b.kind)).map((b) => b.text).join('\n\n');
      return `===== Page ${p.page} =====\n${body}`;
    })
    .join('\n\n');
}

/** Compact JSON export (no per-span geometry) for review or debugging. */
export function exportJson(pages: PageLayout[]): string {
  return JSON.stringify(
    pages.map((p) => ({
      page: p.page,
      columns: p.columns,
      confidence: Math.round(p.confidence * 100) / 100,
      textless: p.textless,
      warnings: p.warnings,
      blocks: p.blocks.map((b) => ({
        id: b.id,
        kind: b.kind,
        clauseRef: b.clauseRef,
        level: b.level,
        rect: b.rect.map((v) => Math.round(v * 10) / 10),
        confidence: Math.round(b.confidence * 100) / 100,
        warnings: b.warnings.length ? b.warnings : undefined,
        text: b.text,
      })),
    })),
    null,
    1,
  );
}
