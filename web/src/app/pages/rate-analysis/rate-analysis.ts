// Task 43 — Rate Analysis. Bikash (Dec 23): "create a Rate analysis module following norms" (liked
// nepalengineeringtoolbox.com's rate-analysis and district-rates tools). Pick a work item from the norms
// books extracted into the app (2083: Building/DUDBC, Road & Bridge/DoR, Irrigation/DoWRI, Water Supply
// & Sewerage/DWSSM, Trail Bridge/DoLI — plus the older sets), apply a district rate book (labour,
// materials, equipment, transport — DAO rate list or your own), add the sundries the norm's remarks ask
// for (e.g. "3 % of labour for tools"), overhead & profit (15 % by default, as the 2083 norms and DUDBC
// practice use) and VAT 13 %. Save to "Rate analyses", export to Excel, and add missing items to the
// rate book. Norm quantities were read by OCR: items marked ⚠ must be checked against the page shown.
// © Cuidado Technology Pvt. Ltd.
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DecimalPipe } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { DataService } from '../../core/data.service';
import { UI_STYLES } from '../../core/ui-styles';
import { DISTRICTS } from '../../core/nepal-places';

type NRow = [string, string, number, number];
interface NormItem { c: string; s: string; t: string; v: string; r: string; u: string; q?: number; l: NRow[]; m: NRow[]; e: NRow[]; x?: NRow[]; k: string; p: number; ok: number }
interface Dataset { meta: { title: string; source: string; note: string; sections: Record<string, string> }; items: NormItem[] }
type Group = 'LABOUR' | 'MATERIAL' | 'EQUIPMENT' | 'OTHER';
interface Line { group: Group; item: string; unit: string; qty: number | null; rate: number | null; pct?: number | null; pctOf?: string; check?: boolean; fromBook?: boolean }
interface RateLine { category: string; item: string; unit: string; rate: number; remarks?: string }

const GROUP_OF: Record<string, Group> = { l: 'LABOUR', m: 'MATERIAL', e: 'EQUIPMENT', x: 'OTHER' };
const GROUP_LABEL: Record<Group, string> = { LABOUR: 'Labour', MATERIAL: 'Materials', EQUIPMENT: 'Equipment / machinery', OTHER: 'Works / components and sundries' };
const CAT_OF: Record<Group, string> = { LABOUR: 'LABOUR', MATERIAL: 'MATERIAL', EQUIPMENT: 'EQUIPMENT', OTHER: 'OTHER' };
const r2 = (n: number) => Math.round(n * 100) / 100;

/** "skilled labour" ↔ "Skilled", "Coarse sand" ↔ "course sand", "Cement (OPC)" ↔ "cement" … */
export function normName(s: string): string {
  return String(s ?? '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/course/g, 'coarse').replace(/labou?r(er)?s?/g, '')
    .replace(/[^a-z0-9]+/g, ' ').replace(/\b(the|of|and|for|with|a|an)\b/g, ' ').replace(/\s+/g, ' ').trim();
}
/** The norm quantity and unit: "15 m3" → 15, "m3"; "100 sqm" → 100; "m" → 1. */
export function normPer(it: { u: string; q?: number }): { qty: number; unit: string } {
  if (it.q && it.q > 0) return { qty: it.q, unit: it.u };
  const m = String(it.u ?? '').trim().match(/^(\d+(?:\.\d+)?)\s*(.*)$/);
  return m ? { qty: Number(m[1]) || 1, unit: m[2] || it.u } : { qty: 1, unit: it.u || '' };
}

@Component({
  selector: 'app-rate-analysis',
  standalone: true,
  imports: [FormsModule, DecimalPipe, RouterLink],
  template: `
    <div class="page-head">
      <h1>🧮 Rate Analysis</h1>
      <p class="sub">Norms (2083) × district rates + overhead + VAT. Saved analyses and rate books are under <a class="link" routerLink="/m/project.rates">District Rate Books</a>.</p>
    </div>

    <div class="panel">
      <h2>1 · Work item from the norms</h2>
      @if (!sources().length) { <p class="help">No norms book is available yet. A Super Admin publishes them in 📚 Resources &amp; Norms.</p> }
      @else {
        <div class="filters">
          <select [ngModel]="srcId()" (ngModelChange)="pickSource($event)">
            @for (s of sources(); track s.id) { <option [value]="s.id">{{ s.title }}{{ s.live ? '' : ' (testing)' }}</option> }
          </select>
          <input [ngModel]="q()" (ngModelChange)="q.set($event)" placeholder="Search — e.g. M20 RCC, brick masonry 1:4, gabion, earthwork excavation, 13 mm plaster" />
        </div>
        @if (loading()) { <p class="help">Loading norms…</p> }
        @if (q().trim() && ds()) {
          <div class="hits">
            @for (it of hits(); track $index) {
              <button class="hit" [class.on]="item() === it" (click)="pickItem(it)">
                <span class="code">{{ it.c }}</span> {{ it.t }}@if (it.v) { <span class="muted"> — {{ it.v }}</span> }
                <span class="muted"> · per {{ it.u || '?' }} · p.{{ it.p }}</span>@if (!it.ok) { <span class="warn"> ⚠</span> }
              </button>
            } @empty { <p class="help">Nothing matches.</p> }
          </div>
        }
      }
    </div>

    <div class="panel">
      <h2>2 · Rates</h2>
      <div class="filters">
        <select [ngModel]="bookId()" (ngModelChange)="pickBook($event)">
          <option value="">— no rate book (type the rates) —</option>
          @for (b of books(); track b.id) { <option [value]="b.id">{{ b.data.name }}{{ b.data.district ? ' · ' + b.data.district : '' }}{{ b.data.fiscalYear ? ' · ' + b.data.fiscalYear : '' }} ({{ (b.lines ?? []).length }} rates)</option> }
        </select>
        <button class="btn light" (click)="newBookOpen.set(!newBookOpen())">+ New rate book</button>
        <label class="btn light file">⬆ Import rates from Excel<input type="file" accept=".xlsx,.xls,.csv" (change)="importRates($event)" hidden /></label>
        <button class="btn light" (click)="exportBook()" [disabled]="!book()">⬇ Rate book to Excel</button>
      </div>
      @if (newBookOpen()) {
        <div class="filters">
          <input [(ngModel)]="nb.name" placeholder="Name — e.g. Kathmandu 2083/84 (DAO)" />
          <input list="districts" [(ngModel)]="nb.district" placeholder="District" />
          <datalist id="districts">@for (d of districts; track d) { <option [value]="d"></option> }</datalist>
          <input [(ngModel)]="nb.fiscalYear" placeholder="Fiscal year" style="max-width:120px" />
          <input [(ngModel)]="nb.source" placeholder="Source — DAO rate list, page …" />
          <button class="btn" (click)="createBook()" [disabled]="!nb.name.trim() || busy()">Create</button>
        </div>
      }
      <p class="help">Rates exclude VAT. Use the District Administration Office's approved rate list for the project's district and fiscal year (or your own quotations). Excel import: columns <strong>Category</strong> (Labour / Material / Equipment / Transport), <strong>Item</strong>, <strong>Unit</strong>, <strong>Rate</strong> — added to the chosen rate book (or a new one). Rates you type below can be saved into the rate book with one click.</p>
      @if (msg()) { <div class="msg info">{{ msg() }}</div> }
      @if (err()) { <div class="msg error">{{ err() }}</div> }
    </div>

    @if (item(); as it) {
      <div class="panel">
        <h2>3 · Analysis — {{ it.c }} {{ it.t }}@if (it.v) { — {{ it.v }} }</h2>
        <p class="help">Norm: per <strong>{{ per().qty }} {{ per().unit }}</strong> · {{ srcTitle() }}, page {{ it.p }}@if (it.r) { · Ref. SS {{ it.r }} }.
          @if (!it.ok) { <span class="warn">⚠ Some values of this item were hard to read — check them against page {{ it.p }} of the norms book.</span> }</p>
        @if (it.k) { <div class="msg info">Remarks in the norms: {{ it.k }}</div> }
        <div class="table-wrap"><table class="ra">
          <thead><tr><th>Item</th><th>Unit</th><th class="num">Quantity</th><th class="num">Rate (NPR)</th><th class="num">Amount (NPR)</th><th></th></tr></thead>
          <tbody>
            @for (g of groups; track g) {
              @if (linesOf(g).length || g === 'OTHER') {
                <tr class="gh"><td colspan="6">{{ groupLabel(g) }}</td></tr>
                @for (l of linesOf(g); track $index) {
                  <tr [class.chk]="l.check">
                    <td><input [(ngModel)]="l.item" (ngModelChange)="touch()" />@if (l.check) { <span class="warn" title="Read with low confidence — check the norms page"> ⚠</span> }</td>
                    <td><input class="sm" [(ngModel)]="l.unit" (ngModelChange)="touch()" /></td>
                    @if (l.pct != null) {
                      <td class="num" colspan="2"><input class="sm num" type="number" [(ngModel)]="l.pct" (ngModelChange)="touch()" /> % of
                        <select [(ngModel)]="l.pctOf" (ngModelChange)="touch()"><option value="LABOUR">labour</option><option value="UNSKILLED">unskilled labour</option><option value="MATERIAL">materials</option><option value="DIRECT">labour + materials + equipment</option></select></td>
                    } @else {
                      <td class="num"><input class="sm num" type="number" [(ngModel)]="l.qty" (ngModelChange)="touch()" /></td>
                      <td class="num"><input class="sm num" type="number" [(ngModel)]="l.rate" (ngModelChange)="touch()" [class.miss]="l.rate == null" [title]="l.fromBook ? 'from the rate book' : 'type the rate'" /></td>
                    }
                    <td class="num">{{ amount(l) | number: '1.2-2' }}</td>
                    <td><button class="btn tiny light" (click)="remove(l)">✕</button></td>
                  </tr>
                }
                <tr class="sub"><td colspan="4">Total {{ groupLabel(g).toLowerCase() }}</td><td class="num">{{ groupTotal(g) | number: '1.2-2' }}</td><td></td></tr>
              }
            }
            <tr><td colspan="6">
              <button class="btn tiny light" (click)="addLine('MATERIAL')">+ material</button>
              <button class="btn tiny light" (click)="addLine('LABOUR')">+ labour</button>
              <button class="btn tiny light" (click)="addLine('EQUIPMENT')">+ equipment</button>
              <button class="btn tiny light" (click)="addPct()">+ % line (tools, water, sundries)</button>
              <button class="btn tiny light" (click)="addSsf()" title="SBD (Revised December 2026), ITB / GCC 33A: minimum remuneration and SSF contributions are deemed included in the rates">+ employer SSF on labour</button>
            </td></tr>
            <tr class="sub"><td colspan="4">A · Direct cost for {{ per().qty }} {{ per().unit }}</td><td class="num">{{ direct() | number: '1.2-2' }}</td><td></td></tr>
            <tr><td colspan="4">B · Overhead &amp; profit <input class="sm num" type="number" [(ngModel)]="overhead" (ngModelChange)="touch()" /> % of A</td><td class="num">{{ ohAmt() | number: '1.2-2' }}</td><td></td></tr>
            <tr class="sub"><td colspan="4">C · Total for {{ per().qty }} {{ per().unit }} (A + B)</td><td class="num">{{ total() | number: '1.2-2' }}</td><td></td></tr>
            <tr class="big"><td colspan="4">Rate per 1 {{ per().unit || 'unit' }} (excluding VAT)</td><td class="num">{{ ratePer() | number: '1.2-2' }}</td><td></td></tr>
            <tr><td colspan="4">VAT <input class="sm num" type="number" [(ngModel)]="vat" (ngModelChange)="touch()" /> %</td><td class="num">{{ ratePer() * vat / 100 | number: '1.2-2' }}</td><td></td></tr>
            <tr class="big"><td colspan="4">Rate per 1 {{ per().unit || 'unit' }} (including VAT)</td><td class="num">{{ ratePer() * (1 + vat / 100) | number: '1.2-2' }}</td><td></td></tr>
          </tbody>
        </table></div>
        @if (missing().length) { <p class="help warn">No rate yet for: {{ missing().join(', ') }}.</p> }
        <div class="actions">
          <select [(ngModel)]="projectId"><option value="">— project (optional) —</option>@for (p of projects(); track p.id) { <option [value]="p.id">{{ p.name }}</option> }</select>
          <button class="btn" (click)="save()" [disabled]="busy()">💾 Save analysis</button>
          <button class="btn light" (click)="saveRatesToBook()" [disabled]="busy() || !book()">Save typed rates to the rate book</button>
          <button class="btn light" (click)="exportOne()">⬇ Excel</button>
        </div>
      </div>
    }

    <div class="panel">
      <h2>Saved rate analyses</h2>
      @if (saved().length) {
        <div class="table-wrap"><table>
          <thead><tr><th>Work item</th><th>Norm</th><th>Unit</th><th class="num">Rate excl. VAT</th><th class="num">Incl. VAT</th><th>Rate book</th><th></th></tr></thead>
          <tbody>
            @for (a of saved(); track a.id) {
              <tr><td>{{ a.data.title }}</td><td>{{ a.data.normBook }} {{ a.data.normCode }}</td><td>{{ a.data.normUnit }}</td>
                <td class="num">{{ a.data.ratePerUnit | number: '1.2-2' }}</td><td class="num">{{ a.data.ratePerUnitVat | number: '1.2-2' }}</td>
                <td>{{ bookName(a.data.rateBook) }}</td>
                <td><button class="btn tiny light" (click)="open(a)">Open</button> <button class="btn tiny light" (click)="del(a)">Delete</button></td></tr>
            }
          </tbody>
        </table></div>
        <div class="actions"><button class="btn light" (click)="exportAll()">⬇ All analyses to Excel</button></div>
      } @else { <p class="help">None yet.</p> }
    </div>
  `,
  styles: [UI_STYLES, `
    .filters { display: flex; gap: 8px; margin: 8px 0; flex-wrap: wrap; align-items: center; } .filters input { flex: 1; min-width: 200px; }
    .hits { display: flex; flex-direction: column; gap: 4px; max-height: 340px; overflow: auto; }
    .hit { text-align: left; border: 1px solid #e5e7eb; background: #fff; border-radius: 6px; padding: 6px 10px; cursor: pointer; font-size: 13px; }
    .hit.on, .hit:hover { border-color: #2563eb; background: #eff6ff; }
    .code { font-weight: 700; color: #1e3a8a; margin-right: 4px; } .warn { color: #b45309; }
    table.ra input { width: 100%; box-sizing: border-box; } table.ra input.sm { width: 90px; } input.num { text-align: right; }
    table.ra input.miss { background: #fff7ed; border-color: #f59e0b; }
    tr.gh td { background: #f1f5f9; font-weight: 700; } tr.sub td { font-weight: 600; border-top: 1px solid #cbd5e1; }
    tr.big td { font-weight: 800; font-size: 15px; background: #ecfdf5; } tr.chk td { background: #fffbeb; }
    .file { cursor: pointer; } .btn.tiny { padding: 2px 8px; font-size: 12px; }
    .actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; align-items: center; }
  `],
})
export class RateAnalysisPage {
  private data = inject(DataService);
  private route = inject(ActivatedRoute);
  groups: Group[] = ['LABOUR', 'MATERIAL', 'EQUIPMENT', 'OTHER'];
  districts = DISTRICTS.map((d) => d[0]);

  sources = signal<{ id: string; title: string; link: string; live: boolean }[]>([]);
  srcId = signal('');
  ds = signal<Dataset | null>(null);
  loading = signal(false);
  q = signal('');
  item = signal<NormItem | null>(null);
  lines = signal<Line[]>([]);
  version = signal(0);
  overhead = 15;
  vat = 13;
  books = signal<any[]>([]);
  bookId = signal('');
  book = computed(() => this.books().find((b) => b.id === this.bookId()) ?? null);
  saved = signal<any[]>([]);
  projects = signal<any[]>([]);
  projectId = '';
  editingId: string | null = null;
  newBookOpen = signal(false);
  nb = { name: '', district: '', fiscalYear: '2083/84', source: '' };
  busy = signal(false);
  msg = signal('');
  err = signal('');
  private cache = new Map<string, Dataset>();

  srcTitle = computed(() => this.ds()?.meta.title ?? '');
  per = computed(() => { const it = this.item(); return it ? normPer(it) : { qty: 1, unit: '' }; });
  hits = computed(() => {
    const d = this.ds(); const words = this.q().toLowerCase().replace(/\bm\s?(\d{2})\b/g, 'm$1').split(/\s+/).filter(Boolean);
    if (!d || !words.length) return [];
    const hay = (i: NormItem) => `${i.c} ${i.t} ${i.v} ${i.s}`.toLowerCase().replace(/\bm\s?(\d{2})\b/g, 'm$1');
    return d.items.filter((i) => { const h = hay(i); return words.every((w) => h.includes(w)); }).slice(0, 60);
  });

  constructor() { this.load(); }

  private async load() {
    try {
      const r = await this.data.getResources();
      const src = (r.items ?? []).filter((x: any) => x.category === 'Norms datasets' && String(x.link).startsWith('/assets/norms/'))
        .map((x: any) => ({ id: x.id, title: x.title, link: x.link, live: !!x.live }))
        .sort((a: any, b: any) => Number(/2083/.test(b.title)) - Number(/2083/.test(a.title)));
      this.sources.set(src);
      const want = this.route.snapshot.queryParamMap.get('ds');
      const first = src.find((s: any) => s.link === want) ?? src[0];
      if (first) await this.pickSource(first.id);
    } catch { this.err.set('Could not load the norms books.'); }
    await this.loadBooks();
    await this.loadSaved();
    try { this.projects.set((await firstValueFrom(this.data.erpOptions('project'))).map((p: any) => ({ id: p.id ?? p.value, name: p.label ?? p.name }))); } catch { /* no project module */ }
  }
  async loadBooks() { try { this.books.set(await firstValueFrom(this.data.erpList('project.ratebook'))); } catch { this.books.set([]); } }
  async loadSaved() { try { this.saved.set(await firstValueFrom(this.data.erpList('project.rateanalysis'))); } catch { this.saved.set([]); } }

  async pickSource(id: string) {
    this.srcId.set(id);
    const s = this.sources().find((x) => x.id === id); if (!s) return;
    if (this.cache.has(s.link)) { this.ds.set(this.cache.get(s.link)!); return; }
    this.loading.set(true); this.ds.set(null);
    try { const d = await (await fetch(s.link)).json(); this.cache.set(s.link, d); this.ds.set(d); } catch { this.err.set('Could not load this norms book.'); }
    this.loading.set(false);
  }
  pickBook(id: string) { this.bookId.set(id); this.applyRates(); }

  pickItem(it: NormItem) {
    this.item.set(it); this.editingId = null;
    const out: Line[] = [];
    for (const k of ['l', 'm', 'e', 'x'] as const) for (const r of it[k] ?? []) out.push({ group: GROUP_OF[k], item: r[0] || '?', unit: r[1] || '', qty: Number.isFinite(r[2]) ? r[2] : null, rate: null, check: !!r[3] });
    // sundries the remarks ask for: "Add 3% of unskilled labour cost for tools", "2.5 % of labour cost"
    const re = /(\d+(?:\.\d+)?)\s*(?:%|per\s*cent)\s*(?:of\s*)?(?:the\s*)?(unskilled|skilled)?\s*(labou?r|material)/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(it.k ?? ''))) {
      const of = /material/i.test(m[3]) ? 'MATERIAL' : /unskilled/i.test(m[2] ?? '') ? 'UNSKILLED' : 'LABOUR';
      out.push({ group: 'OTHER', item: `Tools / sundries (${m[0].trim()})`, unit: 'LS', qty: null, rate: null, pct: Number(m[1]), pctOf: of });
    }
    this.lines.set(out);
    this.applyRates();
  }

  /** Fill empty rates from the rate book by name (and the category of the line). */
  applyRates() {
    const b = this.book(); if (!b) { this.touch(); return; }
    const idx = new Map<string, RateLine>();
    for (const r of (b.lines ?? []) as RateLine[]) idx.set(normName(r.item), r);
    const find = (l: Line) => {
      const n = normName(l.item);
      if (idx.has(n)) return idx.get(n)!;
      let best: RateLine | null = null, bestScore = 0;
      const nw = new Set(n.split(' '));
      for (const [k, r] of idx) {
        if (CAT_OF[l.group] !== 'OTHER' && r.category && r.category !== CAT_OF[l.group] && !(l.group === 'MATERIAL' && r.category === 'TRANSPORT')) continue;
        const kw = k.split(' '); const common = kw.filter((w) => nw.has(w)).length;
        // every word of the norm's name found in the rate-book item ("Sand" ↔ "Coarse sand") counts as a good match
        const score = common === nw.size && common > 0 ? Math.max(0.7, common / kw.length) : common / Math.max(kw.length, nw.size);
        if (score > bestScore) { bestScore = score; best = r; }
      }
      return bestScore >= 0.6 ? best : null;
    };
    for (const l of this.lines()) if (l.pct == null && (l.rate == null || l.fromBook)) { const r = find(l); if (r) { l.rate = Number(r.rate); l.fromBook = true; } }
    this.touch();
  }

  touch() { this.version.update((v) => v + 1); }
  groupLabel(g: Group) { return GROUP_LABEL[g]; }
  linesOf(g: Group) { this.version(); return this.lines().filter((l) => l.group === g); }
  private sumOf(pred: (l: Line) => boolean) { return this.lines().filter((l) => l.pct == null && pred(l)).reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.rate) || 0), 0); }
  amount(l: Line): number {
    this.version();
    if (l.pct == null) return r2((Number(l.qty) || 0) * (Number(l.rate) || 0));
    const base = l.pctOf === 'UNSKILLED' ? this.sumOf((x) => x.group === 'LABOUR' && /unskill|helper|porter|labou?rer/i.test(x.item))
      : l.pctOf === 'MATERIAL' ? this.sumOf((x) => x.group === 'MATERIAL')
      : l.pctOf === 'DIRECT' ? this.sumOf(() => true) : this.sumOf((x) => x.group === 'LABOUR');
    return r2(base * (Number(l.pct) || 0) / 100);
  }
  groupTotal(g: Group) { this.version(); return r2(this.lines().filter((l) => l.group === g).reduce((s, l) => s + this.amount(l), 0)); }
  direct = computed(() => { this.version(); return r2(this.groups.reduce((s, g) => s + this.groupTotal(g), 0)); });
  ohAmt = computed(() => { this.version(); return r2(this.direct() * (Number(this.overhead) || 0) / 100); });
  total = computed(() => r2(this.direct() + this.ohAmt()));
  ratePer = computed(() => r2(this.total() / (this.per().qty || 1)));
  missing = computed(() => { this.version(); return this.lines().filter((l) => l.pct == null && l.rate == null && (l.qty ?? 0) > 0).map((l) => l.item); });

  addLine(g: Group) { this.lines.update((ls) => [...ls, { group: g, item: '', unit: '', qty: null, rate: null }]); }
  addPct() { this.lines.update((ls) => [...ls, { group: 'OTHER', item: 'Tools and plants', unit: 'LS', qty: null, rate: null, pct: 3, pctOf: 'LABOUR' }]); }
  /** SBD (Revised Dec 2026): SSF contributions are deemed included in the rates. Employer SSF is 20 % of the basic
   *  salary; GoN minimum remuneration 2082: basic Rs 12,170 of Rs 19,550 (62.25 %) → 20 % × 62.25 % ≈ 12.45 % of the labour cost. */
  addSsf() {
    if (this.lines().some((l) => /SSF/.test(l.item))) return;
    this.lines.update((ls) => [...ls, { group: 'OTHER', item: 'Employer SSF on labour (20 % of basic; basic = 62.25 % of minimum wage)', unit: 'LS', qty: null, rate: null, pct: 12.45, pctOf: 'LABOUR' }]);
  }
  remove(l: Line) { this.lines.update((ls) => ls.filter((x) => x !== l)); }

  private analysisBody() {
    const it = this.item()!;
    const per = this.per();
    return {
      data: { title: `${it.t}${it.v ? ' — ' + it.v : ''}`.slice(0, 250), project: this.projectId || null, normBook: this.srcTitle().slice(0, 120), normCode: it.c,
        normUnit: per.unit, normQty: per.qty, rateBook: this.bookId() || null, overheadPct: Number(this.overhead) || 0, vatPct: Number(this.vat) || 0,
        ratePerUnit: this.ratePer(), ratePerUnitVat: r2(this.ratePer() * (1 + (Number(this.vat) || 0) / 100)),
        notes: `Norms page ${it.p}${it.r ? ', Ref. SS ' + it.r : ''}. Direct cost for ${per.qty} ${per.unit}: ${this.direct()}; overhead ${this.ohAmt()}.` },
      lines: this.lines().filter((l) => l.item.trim()).map((l) => ({ group: l.group, item: (l.pct != null ? `${l.item} — ${l.pct}% of ${String(l.pctOf).toLowerCase()}` : l.item).slice(0, 250),
        unit: l.unit || null, qty: l.pct != null ? null : (l.qty ?? null), rate: l.pct != null ? null : (l.rate ?? null), amount: this.amount(l) })),
    };
  }
  async save() {
    if (!this.item()) return;
    this.busy.set(true); this.err.set(''); this.msg.set('');
    try {
      const body = this.analysisBody();
      if (this.editingId) await firstValueFrom(this.data.erpUpdate('project.rateanalysis', this.editingId, body));
      else this.editingId = (await firstValueFrom(this.data.erpCreate('project.rateanalysis', body)))?.id ?? null;
      this.msg.set('✅ Rate analysis saved.');
      await this.loadSaved();
    } catch (e: any) { this.err.set('Could not save: ' + (e?.error?.message ?? e?.message ?? 'error')); }
    this.busy.set(false);
  }
  open(a: any) {
    this.editingId = a.id;
    this.item.set({ c: a.data.normCode ?? '', s: '', t: a.data.title, v: '', r: '', u: a.data.normUnit ?? '', q: Number(a.data.normQty) || 1, l: [], m: [], e: [], k: '', p: 0, ok: 1 });
    this.overhead = Number(a.data.overheadPct ?? 15); this.vat = Number(a.data.vatPct ?? 13); this.projectId = a.data.project ?? '';
    if (a.data.rateBook) this.bookId.set(a.data.rateBook);
    this.lines.set((a.lines ?? []).map((l: any) => {
      const pm = String(l.item).match(/^(.*) — (\d+(?:\.\d+)?)% of (labour|unskilled|material|direct)$/i);
      return pm ? { group: l.group, item: pm[1], unit: l.unit ?? '', qty: null, rate: null, pct: Number(pm[2]), pctOf: pm[3].toUpperCase() }
        : { group: l.group, item: l.item, unit: l.unit ?? '', qty: l.qty ?? null, rate: l.rate ?? null };
    }));
    this.touch();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  async del(a: any) {
    if (!confirm(`Delete the rate analysis "${a.data.title}"?`)) return;
    try { await firstValueFrom(this.data.erpDelete('project.rateanalysis', a.id)); await this.loadSaved(); } catch (e: any) { this.err.set('Could not delete: ' + (e?.error?.message ?? e?.message)); }
  }
  bookName(id: string) { return this.books().find((b) => b.id === id)?.data?.name ?? ''; }

  async createBook(lines: RateLine[] = []) {
    this.busy.set(true); this.err.set('');
    try {
      const r = await firstValueFrom(this.data.erpCreate('project.ratebook', { data: { name: this.nb.name.trim() || 'Rate book', district: this.nb.district || null, fiscalYear: this.nb.fiscalYear || null, source: this.nb.source || null }, lines }));
      await this.loadBooks(); this.bookId.set(r.id); this.newBookOpen.set(false); this.applyRates();
      this.msg.set(`✅ Rate book "${r.data?.name}" created${lines.length ? ' with ' + lines.length + ' rates' : ''}.`);
    } catch (e: any) { this.err.set('Could not create the rate book: ' + (e?.error?.message ?? e?.message)); }
    this.busy.set(false);
  }
  private async putBookLines(b: any, lines: RateLine[]) {
    await firstValueFrom(this.data.erpUpdate('project.ratebook', b.id, { data: {}, lines }));
    await this.loadBooks(); this.applyRates();
  }
  /** Rates typed in the analysis that the rate book doesn't have yet → added to the rate book. */
  async saveRatesToBook() {
    const b = this.book(); if (!b) return;
    const have = new Set(((b.lines ?? []) as RateLine[]).map((r) => normName(r.item)));
    const add = this.lines().filter((l) => l.pct == null && l.rate != null && !l.fromBook && l.item.trim() && !have.has(normName(l.item)))
      .map((l) => ({ category: CAT_OF[l.group], item: l.item.trim(), unit: l.unit || '', rate: Number(l.rate) }));
    if (!add.length) { this.msg.set('Nothing new to add — every rate came from the rate book.'); return; }
    this.busy.set(true);
    try { await this.putBookLines(b, [...(b.lines ?? []), ...add]); this.msg.set(`✅ ${add.length} rate(s) added to "${b.data.name}".`); }
    catch (e: any) { this.err.set('Could not update the rate book: ' + (e?.error?.message ?? e?.message)); }
    this.busy.set(false);
  }
  async importRates(ev: Event) {
    const file = (ev.target as HTMLInputElement).files?.[0]; (ev.target as HTMLInputElement).value = '';
    if (!file) return;
    this.err.set(''); this.msg.set('');
    try {
      const XLSX: any = await import('xlsx');
      const wb = XLSX.read(await file.arrayBuffer());
      const rows: any[] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
      const key = (r: any, ...names: string[]) => { for (const k of Object.keys(r)) if (names.some((n) => k.toLowerCase().includes(n))) return r[k]; return ''; };
      const lines: RateLine[] = rows.map((r) => {
        const cat = String(key(r, 'categ', 'type', 'group')).toUpperCase();
        return { category: /LAB/.test(cat) ? 'LABOUR' : /EQUIP|MACH|PLANT/.test(cat) ? 'EQUIPMENT' : /TRANS|CARR|DHUWANI|ढुवानी/.test(cat) ? 'TRANSPORT' : /OTHER/.test(cat) ? 'OTHER' : 'MATERIAL',
          item: String(key(r, 'item', 'description', 'name', 'particular')).trim(), unit: String(key(r, 'unit')).trim(),
          rate: Number(String(key(r, 'rate', 'price', 'amount')).replace(/[^\d.]/g, '')) };
      }).filter((l) => l.item && l.rate > 0);
      if (!lines.length) { this.err.set('No rows found — the sheet needs columns Category, Item, Unit and Rate.'); return; }
      const b = this.book();
      if (b) {
        const byName = new Map(((b.lines ?? []) as RateLine[]).map((r) => [normName(r.item), r]));
        for (const l of lines) byName.set(normName(l.item), l); // the sheet's rate replaces the old one
        const merged = [...byName.values()].slice(0, 1000);
        this.busy.set(true); await this.putBookLines(b, merged); this.busy.set(false);
        this.msg.set(`✅ ${lines.length} rate(s) imported into "${b.data.name}"${merged.length === 1000 ? ' (a rate book holds up to 1,000 rates)' : ''}.`);
      } else {
        this.nb.name = this.nb.name || file.name.replace(/\.[^.]+$/, '');
        await this.createBook(lines.slice(0, 1000));
      }
    } catch (e: any) { this.busy.set(false); this.err.set('Could not read the file: ' + (e?.message ?? 'error')); }
  }

  private analysisRows(title: string, per: { qty: number; unit: string }, lines: { group: string; item: string; unit: string; qty: any; rate: any; amount: number }[], oh: number, vat: number) {
    const rows: any[] = [{ A: title }, { A: `Analysed for ${per.qty} ${per.unit}` }, {}, { A: 'Group', B: 'Item', C: 'Unit', D: 'Quantity', E: 'Rate', F: 'Amount' }];
    let direct = 0;
    for (const l of lines) { rows.push({ A: GROUP_LABEL[l.group as Group] ?? l.group, B: l.item, C: l.unit, D: l.qty ?? '', E: l.rate ?? '', F: l.amount }); direct += l.amount; }
    direct = r2(direct);
    const ohA = r2(direct * oh / 100), tot = r2(direct + ohA), rate = r2(tot / (per.qty || 1));
    rows.push({}, { B: 'A · Direct cost', F: direct }, { B: `B · Overhead & profit ${oh}%`, F: ohA }, { B: 'C · Total (A + B)', F: tot },
      { B: `Rate per 1 ${per.unit} excl. VAT`, F: rate }, { B: `VAT ${vat}%`, F: r2(rate * vat / 100) }, { B: `Rate per 1 ${per.unit} incl. VAT`, F: r2(rate * (1 + vat / 100)) });
    return rows;
  }
  async exportOne() {
    const it = this.item(); if (!it) return;
    const XLSX: any = await import('xlsx');
    const b = this.analysisBody();
    const rows = this.analysisRows(`${it.c} ${b.data.title} — ${this.srcTitle()} p.${it.p}`, this.per(), b.lines as any, Number(this.overhead) || 0, Number(this.vat) || 0);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows, { skipHeader: true }), 'Rate analysis');
    XLSX.writeFile(wb, `Rate_analysis_${(it.c || 'item').replace(/[^A-Za-z0-9]+/g, '_')}.xlsx`);
  }
  async exportAll() {
    const XLSX: any = await import('xlsx');
    const wb = XLSX.utils.book_new();
    const summary = this.saved().map((a) => ({ 'Work item': a.data.title, 'Norms book': a.data.normBook, 'Norm no.': a.data.normCode, Unit: a.data.normUnit,
      'Rate excl. VAT': Number(a.data.ratePerUnit), 'Rate incl. VAT': Number(a.data.ratePerUnitVat), 'Rate book': this.bookName(a.data.rateBook) }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summary), 'Summary');
    this.saved().slice(0, 150).forEach((a, i) => {
      const rows = this.analysisRows(`${a.data.normCode ?? ''} ${a.data.title}`, { qty: Number(a.data.normQty) || 1, unit: a.data.normUnit ?? '' },
        (a.lines ?? []).map((l: any) => ({ ...l, amount: Number(l.amount) || 0 })), Number(a.data.overheadPct) || 0, Number(a.data.vatPct) || 0);
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows, { skipHeader: true }), `${i + 1} ${String(a.data.normCode || 'item').replace(/[\\/?*[\]:]/g, ' ')}`.slice(0, 31));
    });
    XLSX.writeFile(wb, `Rate_analyses_${new Date().toISOString().slice(0, 10)}.xlsx`);
  }
  async exportBook() {
    const b = this.book(); if (!b) return;
    const XLSX: any = await import('xlsx');
    const rows = ((b.lines ?? []) as RateLine[]).map((r) => ({ Category: r.category, Item: r.item, Unit: r.unit, Rate: Number(r.rate), Remarks: r.remarks ?? '' }));
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Rates');
    XLSX.writeFile(wb, `Rates_${String(b.data.name).replace(/[^A-Za-z0-9]+/g, '_')}.xlsx`);
  }
}
