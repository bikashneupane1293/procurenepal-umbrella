// Task 37: reading SCANNED PDFs (image-only bidding documents, certificates, norms) with OCR —
// free and open-source (tesseract.js, Apache-2.0), running in YOUR browser: nothing is sent to any
// AI service, no API key, no cost. Each page is drawn with pdf.js and its picture read by Tesseract
// (English — the SBD text, numbers and amounts; Devanagari headings come out as noise and are
// ignored by the requirement reader). Loaded only when a scanned PDF is met.
// © Cuidado Technology Pvt. Ltd.
import * as pdfjs from 'pdfjs-dist';
import { ensurePdfWorker } from './pdf-reader';

/** Task 39: the OCR engine files are served from our own site (/assets/ocr — copied from node_modules
 *  at build time), not from a CDN: some networks and browsers block a worker loaded from another site,
 *  which made OCR hang. Gives up with a clear message after 2 minutes instead of waiting forever. */
async function makeWorker(): Promise<any> {
  const T: any = await import('tesseract.js');
  const createWorker = T.createWorker ?? T.default?.createWorker;
  if (typeof createWorker !== 'function') throw new Error('the OCR library did not load');
  const base = `${location.origin}/assets/ocr`;
  const start = createWorker('eng', 1, { workerPath: `${base}/worker.min.js`, corePath: `${base}/core`, langPath: `${base}/lang`, gzip: true, workerBlobURL: false, logger: () => {} });
  let timer: any;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('the OCR engine did not load within 2 minutes (slow or blocked connection) — try again')), 120_000); });
  try { return await Promise.race([start, timeout]); } finally { clearTimeout(timer); }
}

export interface OcrResult { text: string; pages: number; pagesRead: number; seconds: number; meanConfidence: number; pageTexts?: string[] }
/** Task 40: certificates are small print in table cells — read them sharper (≈300 dpi) and as one
 *  column of variable-size text (Tesseract page-segmentation mode 4), which keeps table rows together. */
export interface OcrOptions { dpi?: number; psm?: string }

/** OCR the first `maxPages` pages (the IFB, BDS and EQC sit in the first ~80 pages of a PPMO SBD). */
export async function ocrPdf(
  file: File | ArrayBuffer,
  maxPages = 80,
  onPage?: (page: number, of: number) => void,
  shouldStop?: () => boolean,
  opts: OcrOptions = {},
): Promise<OcrResult> {
  const t0 = Date.now();
  ensurePdfWorker();
  const worker = await makeWorker();
  await worker.setParameters({ preserve_interword_spaces: '1', ...(opts.psm ? { tessedit_pageseg_mode: opts.psm } : {}) } as any);
  const data = file instanceof ArrayBuffer ? new Uint8Array(file) : new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({ data });
  const doc = await task.promise;
  const n = Math.min(doc.numPages, maxPages);
  const out: string[] = [];
  let confSum = 0, confN = 0, read = 0;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  try {
    for (let p = 1; p <= n; p++) {
      if (shouldStop?.()) break;
      const page = await doc.getPage(p);
      const base = page.getViewport({ scale: 1 });
      // ~200 dpi for an A4 page by default (opts.dpi to change); capped so a huge drawing sheet can't exhaust memory
      const want = (opts.dpi ?? 200) / 72;
      // sharp mode: large scanned sheets keep their full resolution (up to ~32 Mpx — OCR quality drops a lot
      // when a big scan is shrunk); normal mode stays at ≤ 2400 px for long bidding documents
      let scale = opts.dpi && opts.dpi > 200
        ? Math.min(want, Math.sqrt(32e6 / (base.width * base.height)))
        : Math.min(want, 2400 / Math.max(base.width, base.height));
      for (let attempt = 0; ; attempt++) {
        try {
          const vp = page.getViewport({ scale });
          canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
          ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvasContext: ctx, viewport: vp, canvas } as any).promise;
          break;
        } catch (e) {
          if (attempt >= 2) throw e;
          scale *= 0.6; // the device refused a canvas this big (phones) — try smaller
        }
      }
      page.cleanup();
      if (opts.dpi && opts.dpi > 200) cleanTableLines(ctx, canvas.width, canvas.height);
      const r = await worker.recognize(canvas);
      out.push(cleanOcr(r.data.text ?? ''));
      if (typeof r.data.confidence === 'number') { confSum += r.data.confidence; confN++; }
      read = p;
      onPage?.(p, n);
    }
  } finally {
    await worker.terminate();
    canvas.width = canvas.height = 0;
    await task.destroy();
  }
  const text = out.join('\n');
  return { text, pageTexts: out, pages: doc.numPages, pagesRead: read, seconds: Math.round((Date.now() - t0) / 1000), meanConfidence: confN ? Math.round(confSum / confN) : 0 };
}

/** Task 39: OCR a photo / scan image (JPG, PNG, WEBP …) of a certificate, guarantee or notice. */
export async function ocrImage(file: File): Promise<OcrResult> {
  const t0 = Date.now();
  const worker = await makeWorker();
  try {
    await worker.setParameters({ preserve_interword_spaces: '1' } as any);
    const r = await worker.recognize(file);
    return { text: cleanOcr(r.data.text ?? ''), pages: 1, pagesRead: 1, seconds: Math.round((Date.now() - t0) / 1000), meanConfidence: Math.round(r.data.confidence ?? 0) };
  } finally { await worker.terminate(); }
}

/** Same clean-up the PDF OCR applies (kept as a function for images). */
export function cleanOcr(s: string) {
  return s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/\bN\s?R\s?s\b/g, 'NRs').replace(/\bRs\s?\./g, 'Rs.')
    .replace(/(\d)\s*,\s*(\d{2,3})(?=\D)/g, '$1,$2')
    .replace(/\b(\d{1,3})-(\d{1,3})(\s*(?:millions?|crores?|lakhs?)\b)/gi, '$1.$2$3');
}

/** Task 40: table borders and shaded cells confuse Tesseract (certificate quantity tables came out as
 *  noise). Turn the page black-on-white (Otsu threshold) and erase long horizontal / vertical lines,
 *  leaving the text. Tested on real CamScanner certificates: rows become readable again. */
export function cleanTableLines(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const n = w * h;
  const g = new Uint8Array(n);
  const hist = new Float64Array(256);
  for (let i = 0, j = 0; i < n; i++, j += 4) { const v = (d[j] * 299 + d[j + 1] * 587 + d[j + 2] * 114) / 1000 | 0; g[i] = v; hist[v]++; }
  // Otsu
  let sum = 0; for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0, wB = 0, best = 0, thr = 160;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue; const wF = n - wB; if (!wF) break;
    sumB += t * hist[t]; const mB = sumB / wB, mF = (sum - sumB) / wF; const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; thr = t; }
  }
  const dark = new Uint8Array(n);
  for (let i = 0; i < n; i++) dark[i] = g[i] < thr ? 1 : 0;
  const keep = dark.slice();
  const L = Math.floor(w / 12), V = Math.floor(h / 25);
  for (let y = 0; y < h; y++) {
    let x = 0; const row = y * w;
    while (x < w) {
      if (dark[row + x]) { const x0 = x; while (x < w && dark[row + x]) x++; if (x - x0 >= L) keep.fill(0, row + x0, row + x); }
      else x++;
    }
  }
  for (let x = 0; x < w; x++) {
    let y = 0;
    while (y < h) {
      if (dark[y * w + x]) { const y0 = y; while (y < h && dark[y * w + x]) y++; if (y - y0 >= V) for (let k = y0; k < y; k++) keep[k * w + x] = 0; }
      else y++;
    }
  }
  for (let i = 0, j = 0; i < n; i++, j += 4) { const v = keep[i] ? 0 : 255; d[j] = d[j + 1] = d[j + 2] = v; d[j + 3] = 255; }
  ctx.putImageData(img, 0, 0);
}
