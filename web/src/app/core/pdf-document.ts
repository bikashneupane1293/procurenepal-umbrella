// Phase 2 — One open PDF, shared by the viewer and the dynamic text extractor.
// © Cuidado Technology Pvt. Ltd.
//
// Owns the pdf.js document for as long as the viewer shows it: pages and extracted page layouts
// are cached, whole-document extraction can be cancelled, and destroy() releases the worker-side
// document. The original File is kept untouched so Download/Print always give the exact file the
// user chose (rotation and zoom are view-only and never rewrite it).
//
// Isolated from pdf-reader.ts / pdf-parse.ts: the existing extraction pipeline is unchanged.

import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { layoutPage, markRunningHeadersFooters, PageLayout, RawTextItem } from './pdf-text-layout';

type PdfJs = typeof import('pdfjs-dist');

let pdfjsPromise: Promise<PdfJs> | null = null;

/** Loads pdf.js on first use and starts its worker once (reusing one another module already set). */
export function loadPdfJs(): Promise<PdfJs> {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist').then((pdfjs) => {
      if (!pdfjs.GlobalWorkerOptions.workerPort && !pdfjs.GlobalWorkerOptions.workerSrc) {
        pdfjs.GlobalWorkerOptions.workerPort = new Worker(new URL('./pdf.worker', import.meta.url), { type: 'module' });
      }
      return pdfjs;
    });
  }
  return pdfjsPromise;
}

/** Where angular.json copies pdf.js data files (CMaps, standard fonts, image-decoder wasm), as an absolute URL. */
const assetBase = () => new URL('assets/pdfjs/', typeof document !== 'undefined' ? document.baseURI : 'http://localhost/').href;

export type PdfOpenErrorKind = 'password-required' | 'password-incorrect' | 'invalid' | 'too-large' | 'unknown';

export class PdfOpenError extends Error {
  constructor(readonly kind: PdfOpenErrorKind, message: string) {
    super(message);
    this.name = 'PdfOpenError';
  }
}

export interface PdfBookmark {
  title: string;
  page: number | null;
  children: PdfBookmark[];
}

export interface ExtractProgress { done: number; total: number; }

/** Hard ceiling so a mistaken multi-GB upload cannot freeze the tab. */
export const MAX_PDF_BYTES = 300 * 1024 * 1024;

export class PdfDocumentHandle {
  private pages = new Map<number, Promise<PDFPageProxy>>();
  private layouts = new Map<number, Promise<PageLayout>>();
  private allLayouts: PageLayout[] | null = null;
  private destroyed = false;

  private constructor(
    readonly pdfjs: PdfJs,
    readonly doc: PDFDocumentProxy,
    readonly file: File,
  ) {}

  static async open(file: File, password?: string): Promise<PdfDocumentHandle> {
    if (file.size > MAX_PDF_BYTES) throw new PdfOpenError('too-large', `This file is ${(file.size / 1048576).toFixed(0)} MB — larger than the ${MAX_PDF_BYTES / 1048576} MB the browser viewer allows.`);
    const pdfjs = await loadPdfJs();
    const data = new Uint8Array(await file.arrayBuffer()); // pdf.js takes ownership of this copy
    const base = assetBase();
    const task = pdfjs.getDocument({
      data,
      password,
      enableXfa: false,
      cMapUrl: base + 'cmaps/',
      cMapPacked: true,
      standardFontDataUrl: base + 'standard_fonts/',
      wasmUrl: base + 'wasm/',
      verbosity: 0,
    });
    try {
      const doc = await task.promise;
      return new PdfDocumentHandle(pdfjs, doc, file);
    } catch (e: any) {
      try { await task.destroy(); } catch { /* already gone */ }
      const name = e?.name ?? '';
      if (name === 'PasswordException') {
        const incorrect = e?.code === pdfjs.PasswordResponses.INCORRECT_PASSWORD;
        throw new PdfOpenError(incorrect ? 'password-incorrect' : 'password-required', incorrect ? 'That password is not correct.' : 'This PDF is password-protected.');
      }
      if (name === 'InvalidPDFException') throw new PdfOpenError('invalid', 'This file is not a valid PDF, or it is damaged.');
      throw new PdfOpenError('unknown', 'Could not open this PDF: ' + (e?.message ?? 'unknown error'));
    }
  }

  get numPages(): number { return this.doc.numPages; }
  get isDestroyed(): boolean { return this.destroyed; }

  page(n: number): Promise<PDFPageProxy> {
    this.assertAlive();
    let p = this.pages.get(n);
    if (!p) {
      p = this.doc.getPage(n);
      this.pages.set(n, p);
      p.catch(() => this.pages.delete(n));
    }
    return p;
  }

  /** Structured text layout of one page (cached). */
  layout(n: number): Promise<PageLayout> {
    this.assertAlive();
    let l = this.layouts.get(n);
    if (!l) {
      l = (async () => {
        const page = await this.page(n);
        const content = await page.getTextContent();
        return layoutPage(content.items as RawTextItem[], page.view as [number, number, number, number], n);
      })();
      this.layouts.set(n, l);
      l.catch(() => this.layouts.delete(n));
    }
    return l;
  }

  /**
   * Extracts every page (sequentially, yielding to the UI between pages) and marks running
   * headers/footers across the document. Cached after the first complete run.
   */
  async extractAll(onProgress?: (p: ExtractProgress) => void, signal?: AbortSignal): Promise<PageLayout[]> {
    if (this.allLayouts) return this.allLayouts;
    const out: PageLayout[] = [];
    const total = this.numPages;
    for (let n = 1; n <= total; n++) {
      if (signal?.aborted || this.destroyed) throw new DOMException('Extraction cancelled', 'AbortError');
      out.push(await this.layout(n));
      onProgress?.({ done: n, total });
      if (n % 5 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    markRunningHeadersFooters(out);
    this.allLayouts = out;
    return out;
  }

  /** Layouts extracted so far by extractAll (null until it has finished once). */
  get extracted(): PageLayout[] | null { return this.allLayouts; }

  /** The PDF's own bookmarks (if the author created any), with resolved page numbers. */
  async bookmarks(): Promise<PdfBookmark[]> {
    const outline = await this.doc.getOutline();
    if (!outline?.length) return [];
    const resolve = async (dest: any): Promise<number | null> => {
      try {
        const explicit = typeof dest === 'string' ? await this.doc.getDestination(dest) : dest;
        const ref = Array.isArray(explicit) ? explicit[0] : null;
        if (ref == null) return null;
        if (typeof ref === 'number') return ref + 1;
        return (await this.doc.getPageIndex(ref)) + 1;
      } catch { return null; }
    };
    const walk = async (items: any[], depth: number): Promise<PdfBookmark[]> =>
      Promise.all(items.map(async (it) => ({
        title: String(it.title ?? '').trim() || '(untitled)',
        page: await resolve(it.dest),
        children: depth < 4 && it.items?.length ? await walk(it.items, depth + 1) : [],
      })));
    return walk(outline, 0);
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    this.pages.clear();
    this.layouts.clear();
    this.allLayouts = null;
    try { await this.doc.loadingTask.destroy(); } catch { /* ignore */ }
  }

  private assertAlive() {
    if (this.destroyed) throw new DOMException('Document closed', 'AbortError');
  }
}
