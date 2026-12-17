// Task 37: every table in the app gets two small icons at its top-right corner —
//   − / +  : fold the table away / open it again (toggle only; remembered for this visit per page)
//   🖨      : print just that table (with its heading), not the whole page.
// Works on every page without touching each one: it watches the page for `.table-wrap` blocks
// (the wrapper all our tables use) and adds the icons once. © Cuidado Technology Pvt. Ltd.

const DONE = 'pnTools';
const folded = new Set<string>();

function titleFor(wrap: HTMLElement): string {
  // nearest heading before the table inside the same panel/section, else the page's h1
  let el: Element | null = wrap;
  while (el && el !== document.body) {
    let sib: Element | null = el.previousElementSibling;
    while (sib) {
      if (/^H[1-4]$/.test(sib.tagName)) return sib.textContent?.trim() ?? '';
      const h = sib.querySelector?.('h1,h2,h3,h4');
      if (h && sib.tagName !== 'TABLE') return h.textContent?.trim() ?? '';
      sib = sib.previousElementSibling;
    }
    el = el.parentElement;
  }
  return document.querySelector('h1')?.textContent?.trim() ?? 'ProcureNepal';
}

function keyFor(wrap: HTMLElement, i: number) {
  return location.pathname + location.search + '#' + i + ':' + titleFor(wrap).slice(0, 60);
}

function printTable(wrap: HTMLElement) {
  const title = titleFor(wrap);
  const table = wrap.querySelector('table');
  if (!table) return;
  const clone = table.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('button, input[type=checkbox], .no-print, select').forEach((n) => n.remove());
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  const now = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kathmandu', dateStyle: 'medium', timeStyle: 'short' });
  doc.open();
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${title.replace(/</g, '&lt;')}</title><style>
    body{font:11px/1.35 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#111;margin:14mm 10mm}
    h1{font-size:15px;margin:0 0 2px} .sub{color:#555;margin:0 0 10px;font-size:10px}
    table{border-collapse:collapse;width:100%} th,td{border:1px solid #999;padding:4px 6px;text-align:left;vertical-align:top}
    th{background:#eef1f5} td.num,th.num{text-align:right} tr.tot td{font-weight:700;background:#f6f6f6}
    a{color:inherit;text-decoration:none} .help{color:#555;font-size:10px}
    @page{size:auto;margin:10mm}
  </style></head><body><h1>${title.replace(/</g, '&lt;')}</h1><p class="sub">ProcureNepal · printed ${now} (Nepal Time) · © Cuidado Technology Pvt. Ltd.</p>${clone.outerHTML}</body></html>`);
  doc.close();
  setTimeout(() => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 1500);
  }, 150);
}

function enhance() {
  const wraps = Array.from(document.querySelectorAll<HTMLElement>('.table-wrap'));
  wraps.forEach((wrap, i) => {
    if (wrap.dataset[DONE] || !wrap.querySelector('table')) return;
    wrap.dataset[DONE] = '1';
    const key = keyFor(wrap, i);
    const bar = document.createElement('div');
    bar.className = 'pn-tt no-print';
    const fold = document.createElement('button');
    fold.type = 'button'; fold.className = 'pn-tt-b';
    const sync = () => {
      const hidden = folded.has(key);
      wrap.classList.toggle('pn-folded', hidden);
      fold.textContent = hidden ? '+' : '−';
      fold.title = hidden ? 'Show this table' : 'Minimize this table';
      fold.setAttribute('aria-label', fold.title);
    };
    fold.onclick = () => { folded.has(key) ? folded.delete(key) : folded.add(key); sync(); };
    const pr = document.createElement('button');
    pr.type = 'button'; pr.className = 'pn-tt-b'; pr.textContent = '🖨'; pr.title = 'Print this table'; pr.setAttribute('aria-label', 'Print this table');
    pr.onclick = () => printTable(wrap);
    bar.append(fold, pr);
    wrap.parentElement?.insertBefore(bar, wrap);
    sync();
  });
}

export function installTableTools() {
  if (typeof document === 'undefined' || (window as any).__pnTableTools) return;
  (window as any).__pnTableTools = true;
  const style = document.createElement('style');
  style.textContent = `
    .pn-tt{display:flex;justify-content:flex-end;gap:4px;margin:0 0 -2px;position:relative;z-index:1}
    .pn-tt-b{min-width:26px;height:24px;padding:0 6px;border:1px solid #d0d5dd;border-radius:6px;background:#fff;color:#344054;
      font:600 14px/1 system-ui,sans-serif;cursor:pointer}
    .pn-tt-b:hover{background:#f2f4f7}
    .table-wrap.pn-folded{display:none!important}
    @media print{.pn-tt{display:none!important}}`;
  document.head.appendChild(style);
  let pending = false;
  const run = () => { pending = false; try { enhance(); } catch { /* never break a page */ } };
  new MutationObserver(() => { if (!pending) { pending = true; requestAnimationFrame(run); } })
    .observe(document.body, { childList: true, subtree: true });
  run();
}
