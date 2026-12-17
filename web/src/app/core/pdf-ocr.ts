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

export interface OcrResult { text: string; pages: number; pagesRead: number; seconds: number; meanConfidence: number }

/** OCR the first `maxPages` pages (the IFB, BDS and EQC sit in the first ~80 pages of a PPMO SBD). */
export async function ocrPdf(
  file: File | ArrayBuffer,
  maxPages = 80,
  onPage?: (page: number, of: number) => void,
  shouldStop?: () => boolean,
): Promise<OcrResult> {
  const t0 = Date.now();
  ensurePdfWorker();
  const worker = await makeWorker();
  await worker.setParameters({ preserve_interword_spaces: '1' } as any);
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
      // ~200 dpi for an A4 page; capped so a huge drawing sheet can't exhaust memory
      const scale = Math.min(2.8, 2400 / Math.max(base.width, base.height));
      const vp = page.getViewport({ scale });
      canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp, canvas } as any).promise;
      page.cleanup();
      const r = await worker.recognize(canvas);
      out.push(r.data.text ?? '');
      if (typeof r.data.confidence === 'number') { confSum += r.data.confidence; confN++; }
      read = p;
      onPage?.(p, n);
    }
  } finally {
    await worker.terminate();
    canvas.width = canvas.height = 0;
    await task.destroy();
  }
  const text = out.join('\n')
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/\bN\s?R\s?s\b/g, 'NRs').replace(/\bRs\s?\./g, 'Rs.')
    .replace(/(\d)\s*,\s*(\d{2,3})(?=\D)/g, '$1,$2') // "1 ,344" → "1,344" (common OCR spacing)
    .replace(/\b(\d{1,3})-(\d{1,3})(\s*(?:millions?|crores?|lakhs?)\b)/gi, '$1.$2$3'); // "10-46 Million" → "10.46 Million"
  return { text, pages: doc.numPages, pagesRead: read, seconds: Math.round((Date.now() - t0) / 1000), meanConfidence: confN ? Math.round(confSum / confN) : 0 };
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
