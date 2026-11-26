// Styles for shared/pdf-viewer.ts, injected once at runtime so they load with the viewer's lazy
// chunk (not the initial bundle) and reach pdf.js's text layer, which is built outside Angular's
// view encapsulation. © Cuidado Technology Pvt. Ltd.
export const PDF_VIEWER_CSS = `
/* ProcureNepal PDF viewer (shared/pdf-viewer.ts). Global because pdf.js builds the text layer
   outside Angular's view encapsulation. © Cuidado Technology Pvt. Ltd. */

.pnv { display: flex; flex-direction: column; min-height: 360px; border: 1px solid #1f2326; border-radius: 10px; overflow: hidden; background: #525659; font-family: Inter, system-ui, sans-serif; }
.pnv:focus-within { outline: 2px solid #d4a017; outline-offset: 1px; }

/* Toolbar — modelled on the Bolpatra viewer */
.pnv-toolbar { display: flex; align-items: center; gap: 4px; min-height: 44px; padding: 0 8px; background: #323639; color: #f1f1f1; font-size: 13px; flex-wrap: wrap; box-shadow: 0 1px 3px rgb(0 0 0 / .4); z-index: 2; }
.pnv-ic { display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px; border: 0; border-radius: 50%; background: transparent; color: inherit; cursor: pointer; padding: 0; }
.pnv-ic svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.pnv-ic:hover:not(:disabled), .pnv-ic.on { background: rgb(255 255 255 / .12); }
.pnv-ic:disabled { opacity: .35; cursor: default; }
.pnv-ic:focus-visible, .pnv-zoom:focus-visible, .pnv-pg:focus-visible { outline: 2px solid #d4a017; }
.pnv-name { max-width: 28ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin: 0 6px; font-weight: 500; }
.pnv-sep { width: 1px; height: 20px; background: rgb(255 255 255 / .2); margin: 0 6px; }
.pnv-grow { flex: 1; }
.pnv-pg { width: 44px; height: 26px; padding: 0 4px; text-align: center; background: #191b1c; color: #fff; border: 1px solid #5f6368; border-radius: 4px; font-size: 13px; box-sizing: border-box; }
.pnv-of { margin: 0 4px 0 2px; color: #c4c7c5; white-space: nowrap; }
.pnv-zoom { height: 26px; width: auto; padding: 0 4px; background: #191b1c; color: #fff; border: 1px solid #5f6368; border-radius: 4px; font-size: 13px; }

.pnv-body { flex: 1; display: flex; min-height: 0; position: relative; }

/* Thumbnails */
.pnv-thumbs { width: 150px; flex: none; overflow-y: auto; background: #3b3f42; padding: 10px 0; }
.pnv-thumb { display: flex; flex-direction: column; align-items: center; gap: 4px; width: 100%; padding: 6px 0; background: none; border: 0; color: #e8eaed; font-size: 12px; cursor: pointer; }
.pnv-thumb canvas { background: #fff; box-shadow: 0 1px 3px rgb(0 0 0 / .5); border: 3px solid transparent; }
.pnv-thumb.cur canvas { border-color: #8ab4f8; }
.pnv-thumb:hover canvas { border-color: rgb(138 180 248 / .5); }

/* Pages */
.pnv-main { flex: 1; overflow: auto; position: relative; padding: 12px 0; outline: none; }
.pnv-page { position: relative; margin: 0 auto 12px; background: #fff; box-shadow: 0 2px 6px rgb(0 0 0 / .45); --user-unit: 1; --scale-round-x: 1px; --scale-round-y: 1px; }
.pnv-page > canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
.pnv-marks { position: absolute; inset: 0; pointer-events: none; z-index: 3; }
.pnv-mark { position: absolute; border-radius: 2px; mix-blend-mode: multiply; }
.pnv-mark.hit { background: rgb(255 214 0 / .45); }
.pnv-mark.active { background: rgb(255 140 0 / .6); outline: 2px solid #e65100; }
.pnv-mark.focus { background: rgb(66 133 244 / .14); outline: 2px solid rgb(66 133 244 / .8); }
.pnv-state { margin: 40px auto; max-width: 420px; padding: 16px 20px; background: #fff; border-radius: 8px; color: #1f2937; text-align: center; font-size: 14px; }
.pnv-state.err { color: #b91c1c; }
.pnv-state form { display: flex; gap: 8px; margin-top: 10px; }
.pnv-state input { flex: 1; padding: 6px 8px; border: 1px solid #d1d5db; border-radius: 6px; }
.pnv-state button, .pnv-search button, .pnv-btn { padding: 6px 12px; border: 0; border-radius: 6px; background: #0a1f3d; color: #fff; font-weight: 600; cursor: pointer; }

/* Extracted text / outline / search panel */
.pnv-panel { width: 380px; flex: none; display: flex; flex-direction: column; background: #fff; border-left: 1px solid #d1d5db; min-height: 0; font-size: 13px; color: #1f2937; }
.pnv-tabs { display: flex; border-bottom: 1px solid #e5e7eb; }
.pnv-tabs button { flex: 1; padding: 10px 6px; border: 0; background: none; font-weight: 600; color: #4b5563; cursor: pointer; border-bottom: 3px solid transparent; }
.pnv-tabs button.on { color: #0a1f3d; border-bottom-color: #d4a017; }
.pnv-pane { flex: 1; overflow-y: auto; padding: 10px 12px; }
.pnv-meta { color: #6b7280; font-size: 12px; margin: 4px 0 8px; }
.pnv-link { background: none; border: 0; color: #b8860b; font-weight: 600; cursor: pointer; padding: 0 4px; font-size: 12px; }
.pnv-warn { margin: 4px 0; padding: 4px 8px; background: #fef5e0; color: #8a6508; border-radius: 6px; font-size: 12px; }
.warn { color: #b45309; }
.pnv-progress { padding: 8px 12px; background: #f8fafc; border-bottom: 1px solid #e5e7eb; font-size: 12px; }
.pnv-progress .bar { height: 4px; background: #e5e7eb; border-radius: 2px; margin-top: 6px; overflow: hidden; }
.pnv-progress .bar i { display: block; height: 100%; background: #d4a017; }
.pnv-block { padding: 6px 8px; margin: 0 0 6px; border-radius: 6px; border: 1px solid transparent; cursor: pointer; }
.pnv-block:hover, .pnv-block:focus { border-color: #8ab4f8; background: #f5f9ff; outline: none; }
.pnv-block.low { border-left: 3px solid #f59e0b; }
.pnv-block.k-header, .pnv-block.k-footer, .pnv-block.k-page-number { opacity: .55; }
.pnv-block.k-heading .pnv-text { font-weight: 700; color: #0a1f3d; }
.pnv-block.k-clause .pnv-kind { color: #0a1f3d; }
.pnv-kind { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: #9ca3af; margin-bottom: 2px; }
.pnv-text { white-space: pre-wrap; tab-size: 4; line-height: 1.45; word-break: break-word; }
.pnv-block table { border-collapse: collapse; width: 100%; font-size: 12px; }
.pnv-block th, .pnv-block td { border: 1px solid #e5e7eb; padding: 3px 5px; text-align: left; vertical-align: top; }
.pnv-block th { background: #e8eef6; }
.pnv-block tr.low td { background: #fff7ed; }
.pnv-tree { list-style: none; padding-left: 0; margin: 0 0 10px; }
.pnv-tree ul { list-style: none; padding-left: 14px; }
.pnv-tree li { margin: 3px 0; }
.pnv-tree a { color: #1e3a5f; cursor: pointer; }
.pnv-tree a:hover { text-decoration: underline; }
.pnv-tree small { color: #9ca3af; }
.pnv-tree li.o-heading a { font-weight: 700; color: #0a1f3d; }
.pnv-search { display: flex; gap: 6px; }
.pnv-search input { flex: 1; padding: 6px 8px; border: 1px solid #d1d5db; border-radius: 6px; font-size: 13px; }
.pnv-opt { display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 400; margin: 6px 0; color: #4b5563; }
.pnv-opt input { width: auto; }
.pnv-hits { padding-left: 0; list-style: none; margin: 0; }
.pnv-hits li { padding: 6px 8px; border-radius: 6px; cursor: pointer; line-height: 1.4; }
.pnv-hits li:hover { background: #f5f9ff; }
.pnv-hits li.on { background: #fff3cd; }

@media (max-width: 900px) {
  .pnv-thumbs { position: absolute; left: 0; top: 0; bottom: 0; z-index: 4; box-shadow: 2px 0 8px rgb(0 0 0 / .4); }
  .pnv-panel { position: absolute; right: 0; top: 0; bottom: 0; width: min(380px, 92%); z-index: 4; box-shadow: -2px 0 8px rgb(0 0 0 / .3); }
  .pnv-name { max-width: 14ch; }
}
@media (max-width: 560px) {
  .pnv-toolbar { gap: 0; padding: 0 4px; }
  .pnv-sep { display: none; }
  .pnv-ic { width: 30px; height: 30px; }
  .pnv-name { max-width: 9ch; margin: 0 2px; }
}

/* pdf.js text layer (subset of pdfjs-dist/web/pdf_viewer.css, v6) — transparent, selectable text over the canvas */
.pnv .textLayer { position: absolute; text-align: initial; inset: 0; overflow: clip; opacity: 1; line-height: 1; z-index: 2;
  -webkit-text-size-adjust: none; text-size-adjust: none; forced-color-adjust: none; transform-origin: 0 0; caret-color: CanvasText;
  --min-font-size: 1; --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size)); --min-font-size-inv: calc(1 / var(--min-font-size)); }
.pnv .textLayer :is(span, br) { color: transparent; position: absolute; white-space: pre; cursor: text; transform-origin: 0% 0%; user-select: text; }
.pnv .textLayer > :not(.markedContent), .pnv .textLayer .markedContent span:not(.markedContent) {
  z-index: 1; --font-height: 0; font-size: calc(var(--text-scale-factor) * var(--font-height));
  --scale-x: 1; --rotate: 0deg; transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv)); }
.pnv .textLayer .markedContent { display: contents; }
.pnv .textLayer span[role="img"] { user-select: none; cursor: default; }
.pnv .textLayer ::selection { background: rgb(0 0 255 / .25); color: transparent; }
.pnv .textLayer br::selection { background: transparent; }
.pnv .textLayer .endOfContent { display: block; position: absolute; inset: 100% 0 0; z-index: 0; cursor: default; user-select: none; }
.pnv .textLayer.selecting .endOfContent { top: 0; }
.pnv [data-main-rotation="90"] { transform: rotate(90deg) translateY(-100%); }
.pnv [data-main-rotation="180"] { transform: rotate(180deg) translate(-100%, -100%); }
.pnv [data-main-rotation="270"] { transform: rotate(270deg) translateX(-100%); }

@media print { .pnv { display: none !important; } }
`;

export function ensurePdfViewerStyles(doc: Document): void {
  if (doc.getElementById('pnv-styles')) return;
  const el = doc.createElement('style');
  el.id = 'pnv-styles';
  el.textContent = PDF_VIEWER_CSS;
  doc.head.appendChild(el);
}
