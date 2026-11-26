// Phase 2 — ProcureNepal PDF viewer + dynamic text extractor workspace.
// © Cuidado Technology Pvt. Ltd.
//
// Three panes: page thumbnails | pdf.js-rendered pages (selectable text layer, highlight overlay)
// | extracted text, outline and search. Toolbar modelled on the Bolpatra viewer (dark #323639,
// filename, page x / n, zoom, rotate, download, print).
//
// Everything runs in the browser; nothing is uploaded. The PDF is the source of truth: extracted
// text carries confidence + warnings and every block links back to where it sits on the page.
// Rotation and zoom are view-only; Download and Print always use the original file.

import {
  Component, ElementRef, Injector, NgZone, OnDestroy, afterNextRender, ViewEncapsulation, computed, effect, inject, input, output, signal, untracked, viewChild,
} from '@angular/core';
import { PdfDocumentHandle, PdfOpenError, PdfBookmark } from '../core/pdf-document';
import { ensurePdfViewerStyles } from './pdf-viewer.styles';
import { PageLayout, PdfRect, SearchHit, TextBlock, OutlineEntry, buildOutline, exportJson, exportText, searchLayouts } from '../core/pdf-text-layout';

const PT_TO_CSS = 96 / 72;
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const MAX_CANVAS_PIXELS = 16_777_216;
const PAGE_GAP = 12;

interface PageSize { w: number; h: number; rotate: number; view: [number, number, number, number]; }
type Fit = 'width' | 'page' | null;
type Panel = 'text' | 'outline' | 'search';
interface Mark { page: number; rect: PdfRect; kind: 'hit' | 'active' | 'focus'; }
interface RenderState { key: string; task: any; textLayer: any; }

@Component({
  selector: 'app-pdf-viewer',
  standalone: true,
  encapsulation: ViewEncapsulation.None,
  host: { class: 'pnv', '[style.height]': 'height()', '(keydown)': 'onKey($event)' },
  template: `
    <div class="pnv-toolbar" role="toolbar" aria-label="PDF viewer controls">
      <button class="pnv-ic" (click)="sidebar.set(!sidebar())" [attr.aria-pressed]="sidebar()" title="Toggle page thumbnails" aria-label="Toggle page thumbnails">
        <svg viewBox="0 0 24 24"><path d="M3 6h18M3 12h18M3 18h18"/></svg>
      </button>
      <span class="pnv-name" [title]="file()?.name ?? ''">{{ file()?.name ?? 'No document' }}</span>
      <span class="pnv-sep"></span>
      <button class="pnv-ic" (click)="goTo(page() - 1)" [disabled]="page() <= 1" title="Previous page (←)" aria-label="Previous page">
        <svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>
      </button>
      <input class="pnv-pg" type="text" inputmode="numeric" [value]="page()" (change)="onPageInput($event)" (keydown.enter)="onPageInput($event)" aria-label="Page number" />
      <span class="pnv-of">/ {{ numPages() || '–' }}</span>
      <button class="pnv-ic" (click)="goTo(page() + 1)" [disabled]="page() >= numPages()" title="Next page (→)" aria-label="Next page">
        <svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>
      </button>
      <span class="pnv-sep"></span>
      <button class="pnv-ic" (click)="zoomStep(-1)" title="Zoom out (−)" aria-label="Zoom out"><svg viewBox="0 0 24 24"><path d="M5 12h14"/></svg></button>
      <select class="pnv-zoom" [value]="zoomSelectValue()" (change)="onZoomSelect($event)" aria-label="Zoom">
        <option value="width">Fit width</option>
        <option value="page">Fit page</option>
        @for (z of zoomSteps; track z) { <option [value]="z">{{ pct(z) }}</option> }
        @if (zoomSelectValue() === 'custom') { <option value="custom">{{ pct(zoom()) }}</option> }
      </select>
      <button class="pnv-ic" (click)="zoomStep(1)" title="Zoom in (+)" aria-label="Zoom in"><svg viewBox="0 0 24 24"><path d="M5 12h14M12 5v14"/></svg></button>
      <button class="pnv-ic" (click)="rotate()" title="Rotate view (R) — the file itself is not changed" aria-label="Rotate view">
        <svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 1-2.3-5.6M20 4v5h-5"/></svg>
      </button>
      <span class="pnv-grow"></span>
      <button class="pnv-ic" (click)="download()" [disabled]="!file()" title="Download original PDF" aria-label="Download original PDF">
        <svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>
      </button>
      <button class="pnv-ic" (click)="print()" [disabled]="!file()" title="Print original PDF" aria-label="Print original PDF">
        <svg viewBox="0 0 24 24"><path d="M7 9V4h10v5M7 17H5v-6h14v6h-2M8 14h8v6H8z"/></svg>
      </button>
      <button class="pnv-ic" [class.on]="panelOpen()" (click)="panelOpen.set(!panelOpen())" title="Extracted text, outline and search" aria-label="Toggle extracted text panel" [attr.aria-pressed]="panelOpen()">
        <svg viewBox="0 0 24 24"><path d="M4 5h16M4 10h10M4 15h16M4 20h10"/></svg>
      </button>
    </div>

    <div class="pnv-body">
      @if (sidebar() && numPages()) {
        <nav class="pnv-thumbs" #thumbsEl aria-label="Pages">
          @for (p of pageList(); track p) {
            <button class="pnv-thumb" [class.cur]="p === page()" [attr.data-thumb]="p" (click)="goTo(p)" [attr.aria-label]="'Page ' + p" [attr.aria-current]="p === page() ? 'page' : null">
              <canvas [style.width.px]="thumbW(p)" [style.height.px]="thumbH(p)"></canvas>
              <span>{{ p }}</span>
            </button>
          }
        </nav>
      }

      <div class="pnv-main" #mainEl tabindex="0" aria-label="Document pages" (scroll)="onScroll()">
        @if (loading()) { <div class="pnv-state">Opening the PDF…</div> }
        @if (error(); as err) {
          <div class="pnv-state err" role="alert">
            <p>{{ err }}</p>
            @if (errorKind() === 'password-required' || errorKind() === 'password-incorrect') {
              <form (submit)="$event.preventDefault(); openWithPassword(pw.value)">
                <input #pw type="password" autocomplete="off" placeholder="PDF password" aria-label="PDF password" />
                <button type="submit">Open</button>
              </form>
            }
          </div>
        }
        @if (!file() && !loading()) { <div class="pnv-state">Choose a PDF to view it here.</div> }
        @for (p of pageList(); track p) {
          <div class="pnv-page" [attr.data-page]="p" [style.width.px]="pageW(p)" [style.height.px]="pageH(p)"
               [style.--scale-factor]="cssScale()" [style.--total-scale-factor]="cssScale()" [attr.aria-label]="'Page ' + p">
            <canvas aria-hidden="true"></canvas>
            <div class="textLayer"></div>
            <div class="pnv-marks">
              @for (m of marksByPage().get(p) ?? []; track $index) {
                <div [class]="'pnv-mark ' + m.kind" [style.left.px]="m.box[0]" [style.top.px]="m.box[1]" [style.width.px]="m.box[2]" [style.height.px]="m.box[3]"></div>
              }
            </div>
          </div>
        }
      </div>

      @if (panelOpen() && numPages()) {
        <aside class="pnv-panel" aria-label="Extracted text">
          <div class="pnv-tabs" role="tablist">
            <button role="tab" [class.on]="panel() === 'text'" [attr.aria-selected]="panel() === 'text'" (click)="panel.set('text')">Page text</button>
            <button role="tab" [class.on]="panel() === 'outline'" [attr.aria-selected]="panel() === 'outline'" (click)="openOutline()">Outline</button>
            <button role="tab" [class.on]="panel() === 'search'" [attr.aria-selected]="panel() === 'search'" (click)="panel.set('search')">Search</button>
          </div>

          @if (extracting(); as pr) {
            <div class="pnv-progress">
              Reading all pages… {{ pr.done }} / {{ pr.total }}
              <button class="pnv-link" (click)="cancelExtract()">Stop</button>
              <div class="bar"><i [style.width.%]="(100 * pr.done) / (pr.total || 1)"></i></div>
            </div>
          }

          @switch (panel()) {
            @case ('text') {
              <div class="pnv-pane">
                @if (layout(); as L) {
                  <div class="pnv-meta">
                    Page {{ L.page }} · {{ L.blocks.length }} blocks · {{ L.columns === 2 ? 'two columns' : 'one column' }}
                    @if (L.confidence < 0.9 && !L.textless) { · <b class="warn">read confidence {{ pct(L.confidence) }}</b> }
                    <button class="pnv-link" (click)="copy(L.text)">Copy page text</button>
                  </div>
                  @for (w of L.warnings; track w) { <div class="pnv-warn">⚠️ {{ w }}</div> }
                  @for (b of L.blocks; track b.id) {
                    <div [class]="'pnv-block k-' + b.kind" [class.low]="b.confidence < 0.8" tabindex="0"
                         (mouseenter)="focusBlock(b, false)" (mouseleave)="clearFocus()" (click)="focusBlock(b, true)" (keydown.enter)="focusBlock(b, true)">
                      <div class="pnv-kind">{{ kindLabel(b) }}@if (b.confidence < 0.9) { <span class="warn"> · {{ pct(b.confidence) }}</span> }</div>
                      @if (b.kind === 'table' && b.table) {
                        <table>
                          @if (b.table.headers) { <tr>@for (h of b.table.headers; track $index) { <th>{{ h }}</th> }</tr> }
                          @for (r of b.table.rows; track r.rowIndex) {
                            <tr [class.low]="r.confidence < 0.8">@for (c of r.cells; track c.columnIndex) { <td>{{ c.text }}</td> }</tr>
                          }
                        </table>
                      } @else {
                        <div class="pnv-text">{{ b.text }}</div>
                      }
                      @for (w of b.warnings; track w) { <div class="pnv-warn">⚠️ {{ w }}</div> }
                    </div>
                  }
                } @else {
                  <div class="pnv-meta">Reading page {{ page() }}…</div>
                }
              </div>
            }
            @case ('outline') {
              <div class="pnv-pane">
                @if (bookmarks().length) {
                  <div class="pnv-meta">Bookmarks in the PDF</div>
                  <ul class="pnv-tree">
                    @for (b of bookmarks(); track $index) {
                      <li><a (click)="b.page && goTo(b.page)">{{ b.title }}</a> <small>{{ b.page ?? '' }}</small>
                        @if (b.children.length) {
                          <ul>@for (c of b.children; track $index) { <li><a (click)="c.page && goTo(c.page)">{{ c.title }}</a> <small>{{ c.page ?? '' }}</small></li> }</ul>
                        }
                      </li>
                    }
                  </ul>
                }
                @if (outline(); as O) {
                  <div class="pnv-meta">Headings, clauses and tables found in the text ({{ O.length }})
                    <button class="pnv-link" (click)="exportTxt()">Export .txt</button>
                    <button class="pnv-link" (click)="exportJsonFile()">Export .json</button>
                  </div>
                  <ul class="pnv-tree flat">
                    @for (o of O; track o.blockId) {
                      <li [style.padding-left.px]="o.level > 1 ? 14 : 0" [class]="'o-' + o.kind">
                        <a (click)="goTo(o.page, o.rect)">{{ o.kind === 'table' ? '▦ ' : '' }}{{ o.title }}</a> <small>p.{{ o.page }}</small>
                      </li>
                    }
                  </ul>
                } @else if (!extracting()) {
                  <button class="pnv-btn" (click)="extractAll()">Read all {{ numPages() }} pages to build the outline</button>
                }
              </div>
            }
            @case ('search') {
              <div class="pnv-pane">
                <form class="pnv-search" (submit)="$event.preventDefault(); runSearch(q.value)">
                  <input #q type="search" [value]="query()" placeholder="Search the document" aria-label="Search the document" />
                  <button type="submit">Find</button>
                </form>
                <label class="pnv-opt"><input type="checkbox" [checked]="wholeWord()" (change)="wholeWord.set($any($event.target).checked); rerunSearch()" /> Whole words</label>
                @if (hits(); as H) {
                  <div class="pnv-meta">
                    {{ H.length }}{{ H.length >= 500 ? '+' : '' }} match{{ H.length === 1 ? '' : 'es' }}
                    @if (H.length) {
                      <button class="pnv-link" (click)="stepHit(-1)">‹ Prev</button>
                      {{ hitIndex() + 1 }} / {{ H.length }}
                      <button class="pnv-link" (click)="stepHit(1)">Next ›</button>
                    }
                  </div>
                  @if (textlessPages().length) {
                    <div class="pnv-warn">⚠️ {{ textlessPages().length }} page(s) have no selectable text (scanned) and cannot be searched: {{ textlessPages().slice(0, 12).join(', ') }}{{ textlessPages().length > 12 ? '…' : '' }}</div>
                  }
                  <ol class="pnv-hits">
                    @for (h of H.slice(0, 200); track $index) {
                      <li [class.on]="$index === hitIndex()" (click)="showHit($index)"><b>p.{{ h.page }}</b> {{ h.snippet }}</li>
                    }
                  </ol>
                }
              </div>
            }
          }
        </aside>
      }
    </div>
  `,
})
export class PdfViewer implements OnDestroy {
  /** The PDF to show. Changing it closes the previous document. */
  file = input<File | null>(null);
  /** CSS height of the whole viewer. */
  height = input<string>('80vh');
  /** Emits the page currently in view. */
  pageChange = output<number>();

  private zone = inject(NgZone);
  private injector = inject(Injector);
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private mainEl = viewChild<ElementRef<HTMLDivElement>>('mainEl');
  private thumbsEl = viewChild<ElementRef<HTMLElement>>('thumbsEl');

  readonly zoomSteps = ZOOM_STEPS;

  handle = signal<PdfDocumentHandle | null>(null);
  numPages = signal(0);
  page = signal(1);
  zoom = signal(1);
  fit = signal<Fit>('width');
  rotation = signal(0);
  sizes = signal<PageSize[]>([]);
  loading = signal(false);
  error = signal('');
  errorKind = signal<string>('');
  sidebar = signal(typeof window === 'undefined' || window.innerWidth > 900);
  panelOpen = signal(typeof window === 'undefined' || window.innerWidth > 1100);
  panel = signal<Panel>('text');
  layout = signal<PageLayout | null>(null);
  extracting = signal<{ done: number; total: number } | null>(null);
  outline = signal<OutlineEntry[] | null>(null);
  bookmarks = signal<PdfBookmark[]>([]);
  textlessPages = signal<number[]>([]);
  query = signal('');
  wholeWord = signal(false);
  hits = signal<SearchHit[] | null>(null);
  hitIndex = signal(0);
  focusMark = signal<Mark | null>(null);

  pageList = computed(() => Array.from({ length: this.numPages() }, (_, i) => i + 1));
  cssScale = computed(() => this.zoom() * PT_TO_CSS);
  zoomSelectValue = computed(() => this.fit() ?? (ZOOM_STEPS.includes(this.zoom()) ? String(this.zoom()) : 'custom'));

  /** Highlight boxes per page in CSS px: [left, top, width, height]. */
  marksByPage = computed(() => {
    const marks: Mark[] = [];
    const H = this.hits();
    if (H) H.forEach((h, i) => h.rects.forEach((rect) => marks.push({ page: h.page, rect, kind: i === this.hitIndex() ? 'active' : 'hit' })));
    const f = this.focusMark();
    if (f) marks.push(f);
    const map = new Map<number, { kind: string; box: number[] }[]>();
    for (const m of marks) {
      const s = this.sizeOf(m.page);
      if (!s) continue;
      const box = this.rectToCss(m.rect, s);
      if (!map.has(m.page)) map.set(m.page, []);
      map.get(m.page)!.push({ kind: m.kind, box });
    }
    return map;
  });

  private loadToken = 0;
  private renders = new Map<number, RenderState>();
  private thumbRendered = new Map<number, string>();
  private visible = new Set<number>();
  private pageObserver: IntersectionObserver | null = null;
  private thumbObserver: IntersectionObserver | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private rerenderTimer: any = null;
  private scrollRaf = 0;
  private extractAbort: AbortController | null = null;
  private printUrl: string | null = null;

  constructor() {
    if (typeof document !== 'undefined') ensurePdfViewerStyles(document);
    effect(() => {
      const f = this.file();
      untracked(() => void this.open(f));
    });
    // Re-render visible pages when zoom/rotation change (debounced; CSS scales the old bitmap meanwhile).
    effect(() => {
      this.cssScale(); this.rotation();
      untracked(() => this.scheduleRerender());
    });
    // Load the current page's extracted layout for the text panel.
    effect(() => {
      const h = this.handle(); const p = this.page();
      if (!h) return;
      untracked(() => {
        this.layout.set(null);
        h.layout(p).then((L) => { if (this.handle() === h && this.page() === p) this.layout.set(L); }).catch(() => {});
      });
    });
    // (Re)observe page and thumbnail elements whenever the page list or sidebar changes.
    effect(() => {
      this.pageList(); this.sidebar();
      untracked(() => setTimeout(() => this.observe(), 0));
    });
  }

  ngOnDestroy(): void {
    this.loadToken++;
    this.teardown();
  }

  // ───────────────────────────── open / close

  private async open(file: File | null, password?: string) {
    const token = ++this.loadToken;
    this.teardown();
    this.error.set(''); this.errorKind.set('');
    if (!file) return;
    this.loading.set(true);
    try {
      const h = await PdfDocumentHandle.open(file, password);
      if (token !== this.loadToken) { void h.destroy(); return; }
      const first = await h.page(1);
      const v1 = first.view as [number, number, number, number];
      const s1: PageSize = { w: v1[2] - v1[0], h: v1[3] - v1[1], rotate: first.rotate || 0, view: v1 };
      this.sizes.set(Array.from({ length: h.numPages }, () => s1));
      this.handle.set(h);
      this.numPages.set(h.numPages);
      this.page.set(1);
      this.loading.set(false);
      setTimeout(() => this.applyFit(), 0);
      void this.loadAllSizes(h, token);
      h.bookmarks().then((b) => { if (token === this.loadToken) this.bookmarks.set(b); }).catch(() => {});
    } catch (e: any) {
      if (token !== this.loadToken) return;
      this.loading.set(false);
      this.error.set(e instanceof PdfOpenError ? e.message : 'Could not open this PDF: ' + (e?.message ?? 'unknown error'));
      this.errorKind.set(e instanceof PdfOpenError ? e.kind : 'unknown');
    }
  }

  openWithPassword(pw: string) {
    if (pw) void this.open(this.file(), pw);
  }

  private teardown() {
    this.pageObserver?.disconnect(); this.pageObserver = null;
    this.thumbObserver?.disconnect(); this.thumbObserver = null;
    this.resizeObserver?.disconnect(); this.resizeObserver = null;
    this.extractAbort?.abort(); this.extractAbort = null;
    clearTimeout(this.rerenderTimer);
    for (const st of this.renders.values()) { try { st.task?.cancel(); } catch {} try { st.textLayer?.cancel(); } catch {} }
    this.renders.clear(); this.thumbRendered.clear(); this.visible.clear();
    const h = this.handle();
    if (h) void h.destroy();
    if (this.printUrl) { URL.revokeObjectURL(this.printUrl); this.printUrl = null; }
    this.handle.set(null); this.numPages.set(0); this.sizes.set([]); this.layout.set(null);
    this.outline.set(null); this.bookmarks.set([]); this.hits.set(null); this.focusMark.set(null);
    this.extracting.set(null); this.textlessPages.set([]);
  }

  /** Real page sizes (documents mix A4 text with A3 drawings), loaded in the background. */
  private async loadAllSizes(h: PdfDocumentHandle, token: number) {
    const out = [...this.sizes()];
    for (let n = 1; n <= h.numPages; n++) {
      if (token !== this.loadToken) return;
      try {
        const pg = await h.page(n);
        const v = pg.view as [number, number, number, number];
        out[n - 1] = { w: v[2] - v[0], h: v[3] - v[1], rotate: pg.rotate || 0, view: v };
      } catch { /* keep the page-1 size */ }
      if (n % 40 === 0 || n === h.numPages) this.sizes.set([...out]);
    }
  }

  // ───────────────────────────── geometry

  private sizeOf(p: number): PageSize | undefined { return this.sizes()[p - 1]; }

  private totalRotation(s: PageSize) { return (((s.rotate + this.rotation()) % 360) + 360) % 360; }

  pageW(p: number): number {
    const s = this.sizeOf(p); if (!s) return 0;
    const r = this.totalRotation(s);
    return Math.floor((r % 180 ? s.h : s.w) * this.cssScale());
  }

  pageH(p: number): number {
    const s = this.sizeOf(p); if (!s) return 0;
    const r = this.totalRotation(s);
    return Math.floor((r % 180 ? s.w : s.h) * this.cssScale());
  }

  thumbW(_p: number) { return 110; }
  thumbH(p: number) {
    const s = this.sizeOf(p); if (!s) return 0;
    const r = this.totalRotation(s);
    return Math.round((110 * (r % 180 ? s.w : s.h)) / (r % 180 ? s.h : s.w));
  }

  /** PDF-space rect → [left, top, width, height] in CSS px on the rendered (rotated) page. */
  private rectToCss(rect: PdfRect, s: PageSize): number[] {
    const k = this.cssScale();
    const W = s.w * k, H = s.h * k;
    const pts = [[rect[0], rect[1]], [rect[2], rect[3]]].map(([x, y]) => {
      const u = (x - s.view[0]) * k, v = (s.view[3] - y) * k;
      switch (this.totalRotation(s)) {
        case 90: return [H - v, u];
        case 180: return [W - u, H - v];
        case 270: return [v, W - u];
        default: return [u, v];
      }
    });
    const l = Math.min(pts[0][0], pts[1][0]), t = Math.min(pts[0][1], pts[1][1]);
    return [l - 1, t - 1, Math.abs(pts[0][0] - pts[1][0]) + 2, Math.abs(pts[0][1] - pts[1][1]) + 2];
  }

  // ───────────────────────────── navigation

  goTo(p: number, rect?: PdfRect) {
    const n = this.numPages();
    if (!n) return;
    p = Math.max(1, Math.min(n, Math.round(p)));
    const main = this.mainEl()?.nativeElement;
    const el = main?.querySelector<HTMLElement>(`[data-page="${p}"]`);
    if (main && el) {
      let top = el.offsetTop - PAGE_GAP;
      const s = this.sizeOf(p);
      if (rect && s) top = el.offsetTop + this.rectToCss(rect, s)[1] - main.clientHeight / 3;
      main.scrollTo({ top: Math.max(0, top) });
    }
    this.setPage(p);
  }

  private setPage(p: number) {
    if (p !== this.page()) { this.page.set(p); this.pageChange.emit(p); }
    this.scrollThumbIntoView(p);
  }

  private scrollThumbIntoView(p: number) {
    const t = this.thumbsEl()?.nativeElement.querySelector<HTMLElement>(`[data-thumb="${p}"]`);
    const box = this.thumbsEl()?.nativeElement;
    if (t && box && (t.offsetTop < box.scrollTop || t.offsetTop + t.offsetHeight > box.scrollTop + box.clientHeight)) {
      box.scrollTo({ top: t.offsetTop - box.clientHeight / 2 });
    }
  }

  onPageInput(ev: Event) {
    const el = ev.target as HTMLInputElement;
    const n = parseInt(el.value, 10);
    if (Number.isFinite(n)) this.goTo(n); else el.value = String(this.page());
  }

  onScroll() {
    if (this.scrollRaf) return;
    this.scrollRaf = requestAnimationFrame(() => {
      this.scrollRaf = 0;
      const main = this.mainEl()?.nativeElement;
      if (!main || this.anchorPage != null) return; // mid re-layout: keep the anchored page
      const probe = main.scrollTop + main.clientHeight * 0.3;
      const els = main.querySelectorAll<HTMLElement>('[data-page]');
      let lo = 0, hi = els.length - 1, best = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (els[mid].offsetTop <= probe) { best = mid; lo = mid + 1; } else hi = mid - 1;
      }
      if (els.length) this.setPage(best + 1);
    });
  }

  onKey(ev: KeyboardEvent) {
    const tag = (ev.target as HTMLElement)?.tagName;
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'f' && this.numPages()) {
      ev.preventDefault();
      this.panelOpen.set(true); this.panel.set('search');
      setTimeout(() => this.host.nativeElement.querySelector<HTMLInputElement>('.pnv-search input')?.focus(), 0);
      return;
    }
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const map: Record<string, () => void> = {
      ArrowRight: () => this.goTo(this.page() + 1), ArrowLeft: () => this.goTo(this.page() - 1),
      n: () => this.goTo(this.page() + 1), p: () => this.goTo(this.page() - 1),
      Home: () => this.goTo(1), End: () => this.goTo(this.numPages()),
      '+': () => this.zoomStep(1), '=': () => this.zoomStep(1), '-': () => this.zoomStep(-1),
      '0': () => this.setFit('width'), r: () => this.rotate(),
    };
    const fn = map[ev.key];
    if (fn) { ev.preventDefault(); fn(); }
  }

  // ───────────────────────────── zoom / rotate

  pct(z: number) { return Math.round(z * 100) + '%'; }

  zoomStep(dir: 1 | -1) {
    const z = this.zoom();
    const next = dir > 0 ? ZOOM_STEPS.find((s) => s > z + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1] : [...ZOOM_STEPS].reverse().find((s) => s < z - 0.001) ?? ZOOM_STEPS[0];
    this.setZoom(next);
  }

  setZoom(z: number) {
    const p = this.page();
    this.fit.set(null);
    this.zoom.set(Math.max(0.1, Math.min(6, z)));
    this.afterLayout(() => this.goTo(p));
  }

  /** Runs once Angular has applied the new page sizes to the DOM (so offsets are current). */
  private afterLayout(fn: () => void) {
    afterNextRender(fn, { injector: this.injector });
  }

  setFit(f: Exclude<Fit, null>) {
    this.fit.set(f);
    this.applyFit();
  }

  onZoomSelect(ev: Event) {
    const v = (ev.target as HTMLSelectElement).value;
    if (v === 'width' || v === 'page') this.setFit(v);
    else if (v !== 'custom') this.setZoom(parseFloat(v));
  }

  private applyFit() {
    const f = this.fit();
    const main = this.mainEl()?.nativeElement;
    const s = this.sizeOf(this.page()) ?? this.sizeOf(1);
    if (!f || !main || !s) return;
    const r = this.totalRotation(s);
    const w = (r % 180 ? s.h : s.w) * PT_TO_CSS, h = (r % 180 ? s.w : s.h) * PT_TO_CSS;
    const availW = main.clientWidth - 2 * PAGE_GAP - 4, availH = main.clientHeight - 2 * PAGE_GAP;
    let z = availW / w;
    if (f === 'page') z = Math.min(z, availH / h);
    z = Math.max(0.1, Math.min(6, Math.floor(z * 100) / 100));
    if (Math.abs(z - this.zoom()) > 0.004) {
      const p = this.anchorPage ?? this.page();
      this.zoom.set(z);
      this.afterLayout(() => this.goTo(p));
    }
  }

  private anchorPage: number | null = null;
  private anchorTimer: any = null;

  rotate() {
    // Keep the same page in view across quick repeated rotations (scroll events during the
    // re-layout would otherwise move the "current page").
    const p = this.anchorPage ?? this.page();
    this.anchorPage = p;
    clearTimeout(this.anchorTimer);
    this.anchorTimer = setTimeout(() => (this.anchorPage = null), 600);
    this.rotation.set((this.rotation() + 90) % 360);
    this.thumbRendered.clear();
    if (this.fit()) this.applyFit();
    this.afterLayout(() => { this.goTo(p); this.observe(); });
  }

  // ───────────────────────────── rendering

  private observe() {
    const main = this.mainEl()?.nativeElement;
    if (!main || !this.handle()) return;
    this.zone.runOutsideAngular(() => {
      this.pageObserver?.disconnect();
      this.pageObserver = new IntersectionObserver((entries) => {
        for (const e of entries) {
          const p = Number((e.target as HTMLElement).dataset['page']);
          if (e.isIntersecting) { this.visible.add(p); void this.renderPage(p, e.target as HTMLElement); }
          else { this.visible.delete(p); this.releasePage(p, e.target as HTMLElement); }
        }
      }, { root: main, rootMargin: '150% 0px' });
      main.querySelectorAll('[data-page]').forEach((el) => this.pageObserver!.observe(el));

      this.thumbObserver?.disconnect();
      const thumbs = this.thumbsEl()?.nativeElement;
      if (thumbs) {
        this.thumbObserver = new IntersectionObserver((entries) => {
          for (const e of entries) {
            const p = Number((e.target as HTMLElement).dataset['thumb']);
            const canvas = (e.target as HTMLElement).querySelector('canvas')!;
            if (e.isIntersecting) void this.renderThumb(p, canvas);
            else if (this.thumbRendered.has(p)) { canvas.width = 0; canvas.height = 0; this.thumbRendered.delete(p); }
          }
        }, { root: thumbs, rootMargin: '300px 0px' });
        thumbs.querySelectorAll('[data-thumb]').forEach((el) => this.thumbObserver!.observe(el));
      }

      if (!this.resizeObserver) {
        this.resizeObserver = new ResizeObserver(() => { if (this.fit()) this.zone.run(() => this.applyFit()); });
        this.resizeObserver.observe(main);
      }
    });
  }

  private scheduleRerender() {
    clearTimeout(this.rerenderTimer);
    this.rerenderTimer = setTimeout(() => {
      const main = this.mainEl()?.nativeElement;
      if (!main) return;
      for (const p of this.visible) {
        const el = main.querySelector<HTMLElement>(`[data-page="${p}"]`);
        if (el) void this.renderPage(p, el);
      }
    }, 150);
  }

  private async renderPage(p: number, el: HTMLElement) {
    const h = this.handle();
    if (!h) return;
    const dprWanted = window.devicePixelRatio || 1;
    const key = `${this.cssScale().toFixed(4)}|${this.rotation()}|${dprWanted}`;
    const prev = this.renders.get(p);
    if (prev && prev.key === key) return;
    try { prev?.task?.cancel(); } catch {}
    try { prev?.textLayer?.cancel(); } catch {}
    const st: RenderState = { key, task: null, textLayer: null };
    this.renders.set(p, st);
    try {
      const page = await h.page(p);
      if (this.renders.get(p) !== st) return;
      const viewport = page.getViewport({ scale: this.cssScale(), rotation: (page.rotate + this.rotation()) % 360 });
      let dpr = dprWanted;
      if (viewport.width * viewport.height * dpr * dpr > MAX_CANVAS_PIXELS) dpr = Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height));
      // Render into a fresh canvas and swap it in when done, so zooming never flashes a blank page.
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.setAttribute('aria-hidden', 'true');
      st.task = page.render({ canvas, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined });
      await st.task.promise;
      if (this.renders.get(p) !== st) return;
      el.querySelector('canvas')?.replaceWith(canvas);

      const tl = el.querySelector<HTMLElement>('.textLayer');
      if (tl) {
        tl.replaceChildren();
        st.textLayer = new h.pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: tl, viewport });
        await st.textLayer.render();
      }
    } catch (e: any) {
      if (e?.name !== 'RenderingCancelledException' && e?.name !== 'AbortException') {
        if (this.renders.get(p) === st) this.renders.delete(p);
      }
    }
  }

  private releasePage(p: number, el: HTMLElement) {
    const st = this.renders.get(p);
    if (!st) return;
    try { st.task?.cancel(); } catch {}
    try { st.textLayer?.cancel(); } catch {}
    this.renders.delete(p);
    const c = el.querySelector('canvas');
    if (c) { c.width = 0; c.height = 0; }
    el.querySelector('.textLayer')?.replaceChildren();
  }

  private async renderThumb(p: number, canvas: HTMLCanvasElement) {
    const h = this.handle();
    const key = String(this.rotation());
    if (!h || this.thumbRendered.get(p) === key) return;
    this.thumbRendered.set(p, key);
    try {
      const page = await h.page(p);
      const rot = (page.rotate + this.rotation()) % 360;
      const base = page.getViewport({ scale: 1, rotation: rot });
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const vp = page.getViewport({ scale: (this.thumbW(p) * dpr) / base.width, rotation: rot });
      canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
      await page.render({ canvas, viewport: vp }).promise;
    } catch {
      this.thumbRendered.delete(p);
    }
  }

  // ───────────────────────────── extracted text panel

  kindLabel(b: TextBlock): string {
    const k: Record<string, string> = { heading: 'Heading', clause: 'Clause', 'list-item': 'List item', paragraph: 'Text', table: 'Table', header: 'Running header', footer: 'Running footer', 'page-number': 'Page number', rotated: 'Rotated text' };
    return (k[b.kind] ?? b.kind) + (b.clauseRef ? ' ' + b.clauseRef : '');
  }

  focusBlock(b: TextBlock, scroll: boolean) {
    this.focusMark.set({ page: b.page, rect: b.rect, kind: 'focus' });
    if (scroll) this.goTo(b.page, b.rect);
  }

  clearFocus() { this.focusMark.set(null); }

  copy(text: string) { void navigator.clipboard?.writeText(text); }

  async extractAll(): Promise<PageLayout[] | null> {
    const h = this.handle();
    if (!h) return null;
    if (h.extracted) return h.extracted;
    this.extractAbort?.abort();
    const ac = new AbortController();
    this.extractAbort = ac;
    this.extracting.set({ done: 0, total: h.numPages });
    try {
      const pages = await h.extractAll((pr) => this.extracting.set(pr), ac.signal);
      if (this.handle() !== h) return null;
      this.outline.set(buildOutline(pages));
      this.textlessPages.set(pages.filter((p) => p.textless).map((p) => p.page));
      // Page layouts gain header/footer marks after the whole-document pass; refresh the panel.
      const cur = pages[this.page() - 1];
      if (cur) this.layout.set({ ...cur });
      return pages;
    } catch {
      return null;
    } finally {
      if (this.extractAbort === ac) { this.extracting.set(null); this.extractAbort = null; }
    }
  }

  cancelExtract() { this.extractAbort?.abort(); }

  openOutline() {
    this.panel.set('outline');
    if (!this.outline() && !this.extracting() && this.numPages() <= 150) void this.extractAll();
  }

  async runSearch(q: string) {
    this.query.set(q.trim());
    if (!this.query()) { this.hits.set(null); return; }
    const pages = await this.extractAll();
    if (!pages) return;
    this.hits.set(searchLayouts(pages, this.query(), { wholeWord: this.wholeWord(), maxHits: 500 }));
    this.hitIndex.set(0);
    if (this.hits()!.length) this.showHit(0);
  }

  rerunSearch() { if (this.query()) void this.runSearch(this.query()); }

  stepHit(d: 1 | -1) {
    const H = this.hits();
    if (!H?.length) return;
    this.showHit((this.hitIndex() + d + H.length) % H.length);
  }

  showHit(i: number) {
    const h = this.hits()?.[i];
    if (!h) return;
    this.hitIndex.set(i);
    this.goTo(h.page, h.rects[0]);
  }

  exportTxt() {
    const pages = this.handle()?.extracted;
    if (pages) this.saveBlob(new Blob([exportText(pages)], { type: 'text/plain;charset=utf-8' }), this.baseName() + '.txt');
  }

  exportJsonFile() {
    const pages = this.handle()?.extracted;
    if (pages) this.saveBlob(new Blob([exportJson(pages)], { type: 'application/json' }), this.baseName() + '.layout.json');
  }

  private baseName() { return (this.file()?.name ?? 'document').replace(/\.pdf$/i, ''); }

  // ───────────────────────────── download / print (always the original file)

  download() {
    const f = this.file();
    if (f) this.saveBlob(f, f.name || 'document.pdf');
  }

  private saveBlob(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  print() {
    const f = this.file();
    if (!f) return;
    if (this.printUrl) URL.revokeObjectURL(this.printUrl);
    const url = URL.createObjectURL(f.type === 'application/pdf' ? f : new Blob([f], { type: 'application/pdf' }));
    this.printUrl = url;
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    frame.src = url;
    frame.onload = () => {
      try {
        frame.contentWindow?.focus();
        frame.contentWindow?.print();
      } catch {
        window.open(url, '_blank', 'noopener');
      }
      setTimeout(() => frame.remove(), 60_000);
    };
    document.body.appendChild(frame);
  }
}
