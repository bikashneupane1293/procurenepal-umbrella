// Task 42: Norms library — rate-analysis norms extracted from the official PDFs (MoEWRI 2081, DoI) and
// shipped as data with the app (/assets/norms/*.json). Search a work item, see labour / material /
// machinery per unit, export to Excel, and the source page to verify. Values were read by OCR from
// scanned pages: anything marked ⚠ must be checked against the page. © Cuidado Technology Pvt. Ltd.
import { Component, computed, input, signal, effect } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DecimalPipe } from '@angular/common';

type Row = [string, string, number, number]; // type, unit, qty, check
interface NormItem { c: string; s: string; t: string; v: string; r: string; u: string; q?: number; l: Row[]; m: Row[]; e: Row[]; x?: Row[]; k: string; p: number; ok: number }
interface Dataset { meta: { title: string; source: string; extracted: string; note: string; sections: Record<string, string> }; items: NormItem[] }
export interface NormSource { id: string; title: string; link: string; live: boolean }

@Component({
  selector: 'app-norms-library',
  standalone: true,
  imports: [FormsModule, DecimalPipe],
  template: `
    <div class="panel">
      <h2>📐 Norms library <span class="muted">(rate-analysis norms, extracted)</span></h2>
      @if (!sources().length) { <p class="help">No norms dataset is published yet.</p> }
      @else {
        <div class="filters">
          <select [ngModel]="srcId()" (ngModelChange)="pick($event)">
            @for (s of sources(); track s.id) { <option [value]="s.id">{{ s.title }}{{ s.live ? '' : ' (testing)' }}</option> }
          </select>
          <input [ngModel]="q()" (ngModelChange)="q.set($event); limit.set(40)" placeholder="Search work item — e.g. M20, PCC, gabion, excavation hard rock, plaster 1:4" />
          <select [ngModel]="sec()" (ngModelChange)="sec.set($event); limit.set(40)">
            <option value="">All sections</option>
            @for (s of sectionList(); track s[0]) { <option [value]="s[0]">{{ s[0] }} — {{ s[1] }}</option> }
          </select>
          <label class="only"><input type="checkbox" [ngModel]="onlyOk()" (ngModelChange)="onlyOk.set($event)" /> only fully read</label>
          <button class="btn light" (click)="exportExcel()" [disabled]="!filtered().length">⬇ Excel ({{ filtered().length }})</button>
        </div>
        @if (ds(); as d) {
          <p class="help">{{ d.meta.note }} <a class="link" [href]="d.meta.source" target="_blank" rel="noopener">Official source ↗</a></p>
          <div class="muted">{{ filtered().length }} of {{ d.items.length }} entries</div>
          @for (it of shown(); track $index) {
            <div class="norm" [class.chk]="!it.ok">
              <div class="nh">
                <span class="code">{{ it.c }}</span>
                <span class="ttl">{{ it.t }}@if (it.v) { <span class="var"> — {{ it.v }}</span> }</span>
                <span class="per">per <strong>{{ it.u || '?' }}</strong></span>
                <span class="pg">p. {{ it.p }}@if (it.r) { · SS {{ it.r }} }@if (!it.ok) { · <span class="warn">check</span> }</span>
              </div>
              <div class="grid3">
                <div><div class="gh">Labour</div>@for (r of it.l; track $index) { <div class="rr" [class.w]="r[3]"><span>{{ r[0] || '?' }}</span><span>{{ r[2] | number: '1.0-4' }} {{ r[1] }}</span></div> } @empty { <div class="muted">—</div> }</div>
                <div><div class="gh">Materials</div>@for (r of it.m; track $index) { <div class="rr" [class.w]="r[3]"><span>{{ r[0] || '?' }}</span><span>{{ r[2] | number: '1.0-4' }} {{ r[1] }}</span></div> } @empty { <div class="muted">—</div> }</div>
                <div><div class="gh">Machinery</div>@for (r of it.e; track $index) { <div class="rr" [class.w]="r[3]"><span>{{ r[0] || '?' }}</span><span>{{ r[2] | number: '1.0-4' }} {{ r[1] }}</span></div> } @empty { <div class="muted">—</div> }</div>
              </div>
              @if (it.x?.length) {
                <div class="gh" style="margin-top:6px">Works / components (rate from their own analysis)</div>
                @for (r of it.x; track $index) { <div class="rr" [class.w]="r[3]"><span>{{ r[0] || '?' }}</span><span>{{ r[2] | number: '1.0-4' }} {{ r[1] }}</span></div> }
              }
              @if (it.k) { <div class="help">Remarks: {{ it.k }}</div> }
            </div>
          }
          @if (filtered().length > limit()) { <button class="btn light" (click)="limit.set(limit() + 60)">Show more ({{ filtered().length - limit() }} left)</button> }
        } @else if (loading()) { <p class="help">Loading norms…</p> }
        @if (err()) { <div class="msg error">{{ err() }}</div> }
      }
    </div>
  `,
  styles: [`
    .filters { display: flex; gap: 8px; flex-wrap: wrap; margin: 8px 0; align-items: center; }
    .filters input { flex: 1; min-width: 240px; } .only { display: flex; gap: 4px; align-items: center; font-size: 13px; }
    .norm { border: 1px solid #e4e7ec; border-radius: 8px; padding: 10px 12px; margin: 8px 0; background: #fff; }
    .norm.chk { border-color: #f5c26b; background: #fffaf0; }
    .nh { display: flex; gap: 10px; flex-wrap: wrap; align-items: baseline; margin-bottom: 6px; }
    .code { font-weight: 700; color: #1d3557; min-width: 64px; } .ttl { flex: 1; min-width: 240px; } .var { color: #475467; }
    .per, .pg { font-size: 12px; color: #667085; } .warn { color: #b54708; font-weight: 600; }
    .grid3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
    @media (max-width: 800px) { .grid3 { grid-template-columns: 1fr; } }
    .gh { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #98a2b3; margin-bottom: 2px; }
    .rr { display: flex; justify-content: space-between; gap: 8px; font-size: 13px; border-bottom: 1px dotted #eaecf0; padding: 2px 0; }
    .rr.w span:last-child::after { content: ' ⚠'; color: #b54708; }
  `],
})
export class NormsLibrary {
  sources = input<NormSource[]>([]);
  srcId = signal(''); ds = signal<Dataset | null>(null); loading = signal(false); err = signal('');
  q = signal(''); sec = signal(''); onlyOk = signal(false); limit = signal(40);
  private cache = new Map<string, Dataset>();
  constructor() {
    effect(() => { const s = this.sources(); if (s.length && !this.srcId()) this.pick(s[0].id); });
  }
  sectionList = computed(() => Object.entries(this.ds()?.meta.sections ?? {}).length
    ? Object.entries(this.ds()!.meta.sections)
    : [...new Set((this.ds()?.items ?? []).map((i) => i.s))].sort((a, b) => +a - +b).map((s) => [s, 'Section ' + s] as [string, string]));
  filtered = computed(() => {
    const d = this.ds(); if (!d) return [];
    const words = this.q().toLowerCase().replace(/[:\-]/g, ' ').split(/\s+/).filter(Boolean).map((w) => w.replace(/^m(\d)/, 'm $1'));
    return d.items.filter((i) => (!this.sec() || i.s === this.sec()) && (!this.onlyOk() || i.ok) && (!words.length || (() => {
      const hay = `${i.c} ${i.t} ${i.v} ${i.k} ${[...i.l, ...i.m, ...i.e].map((r) => r[0]).join(' ')}`.toLowerCase().replace(/[:\-]/g, ' ').replace(/\bm(\d)/g, 'm $1');
      return words.every((w) => hay.includes(w));
    })()));
  });
  shown = computed(() => this.filtered().slice(0, this.limit()));
  async pick(id: string) {
    this.srcId.set(id); this.err.set('');
    const s = this.sources().find((x) => x.id === id); if (!s) return;
    if (this.cache.has(s.link)) { this.ds.set(this.cache.get(s.link)!); return; }
    this.loading.set(true); this.ds.set(null);
    try { const d = await (await fetch(s.link)).json(); this.cache.set(s.link, d); this.ds.set(d); }
    catch { this.err.set('Could not load this norms dataset.'); }
    this.loading.set(false);
  }
  async exportExcel() {
    const XLSX: any = await import('xlsx');
    const rows: any[] = [];
    for (const i of this.filtered()) {
      const n = Math.max(i.l.length, i.m.length, i.e.length, i.x?.length ?? 0, 1);
      for (let k = 0; k < n; k++) rows.push({
        Code: k ? '' : i.c, 'Work item': k ? '' : `${i.t}${i.v ? ' — ' + i.v : ''}`, 'Per unit': k ? '' : i.u,
        'Labour': i.l[k]?.[0] ?? '', 'Labour qty': i.l[k]?.[2] ?? '', 'Labour unit': i.l[k]?.[1] ?? '',
        'Material': i.m[k]?.[0] ?? '', 'Material qty': i.m[k]?.[2] ?? '', 'Material unit': i.m[k]?.[1] ?? '',
        'Machinery': i.e[k]?.[0] ?? '', 'Machinery qty': i.e[k]?.[2] ?? '', 'Machinery unit': i.e[k]?.[1] ?? '',
        'Work / component': i.x?.[k]?.[0] ?? '', 'Component qty': i.x?.[k]?.[2] ?? '', 'Component unit': i.x?.[k]?.[1] ?? '',
        'Page': k ? '' : i.p, 'Check': k ? '' : (i.ok ? '' : 'verify'),
      });
    }
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Norms');
    XLSX.writeFile(wb, `Norms_${this.srcId()}_${new Date().toISOString().slice(0, 10)}.xlsx`);
  }
}
