// Import from e-GP (Task 18): paste an e-GP project link / IFB number, or browse the tenders
// currently published on bolpatra.gov.np, and add one to the workspace with its PDFs.
// Reads public information only — never signs in to e-GP. © Cuidado Technology Pvt. Ltd.
import { Component, inject, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DataService, errorText } from '../core/data.service';
import { daysLeftNpt } from '../core/egp-dates';

@Component({
  selector: 'app-egp-import',
  standalone: true,
  imports: [FormsModule, DatePipe],
  template: `
    <div class="panel">
      <div class="hdr">
        <h2>⬇ Import from e-GP</h2>
        <button class="btn light" (click)="closed.emit()">Close</button>
      </div>
      <p class="help top">Adds a tender from the government e-GP site (bolpatra.gov.np) with its bidding document, SBD and BOQ. If you already have a tender with the same IFB number, it is updated (e-GP link, deadline, documents) and nothing you typed is overwritten.</p>

      <div class="row">
        <input [(ngModel)]="paste" placeholder="Paste an e-GP project link, or the IFB number" (keydown.enter)="importOne(paste)" aria-label="e-GP link or IFB number" />
        <button class="btn gold" (click)="importOne(paste)" [disabled]="!!busy() || !paste.trim()">Import</button>
      </div>
      @if (msg()) { <div class="msg" [class.ok]="tone() === 'ok'" [class.error]="tone() === 'error'" [class.info]="tone() === 'info'">{{ msg() }}</div> }
      @if (busy()) { <div class="msg info">{{ busy() }}</div> }

      <h3>Open tenders on e-GP</h3>
      <div class="row">
        <input [(ngModel)]="q" placeholder="Search: road, Dang, NCB, office name, IFB…" (keydown.enter)="search(1)" aria-label="Search e-GP tenders" />
        <select [(ngModel)]="category" (change)="search(1)" aria-label="Category">
          <option value="">All categories</option>
          @for (c of categories(); track c) { <option [value]="c">{{ c }}</option> }
        </select>
        <button class="btn" (click)="search(1)" [disabled]="listBusy()">{{ listBusy() ? 'Loading…' : 'Search' }}</button>
      </div>
      @if (listError()) { <div class="msg error">{{ listError() }}</div> }
      @if (list(); as l) {
        <p class="muted">{{ l.matched }} open tender{{ l.matched === 1 ? '' : 's' }} match · {{ l.totalOnEgp }} published on e-GP · list as of {{ l.fetchedAt | date: 'HH:mm' }}</p>
        <div class="table-wrap"><table class="egp">
          <thead><tr><th>IFB / Title</th><th>Office · Location</th><th class="sortable" (click)="toggleEnvelopeSort()" title="Click to sort by envelope procedure">Envelope {{ envSortIcon() }}</th><th>Deadline</th><th></th></tr></thead>
          <tbody>
            @for (t of sortedResults(l.results); track t.id) {
              <tr>
                <td><div class="ref">{{ t.reference }}</div><strong>{{ t.title }}</strong><div class="muted">{{ t.category }} · {{ t.method }} · {{ t.contractType }}</div></td>
                <td>{{ t.office }}<div class="muted">{{ t.location }}</div></td>
                <td><span class="tag" [class.double]="isDouble(t.envelope)">{{ envelopeLabel(t.envelope) }}</span></td>
                <td class="nowrap">{{ t.deadline | date: 'yyyy-MM-dd' : '+0545' }}<div class="muted">{{ daysLeft(t.deadline) }}</div></td>
                <td class="acts">
                  <a class="btn light small" [href]="'https://bolpatra.gov.np/projects/' + t.id" target="_blank" rel="noopener">e-GP ↗</a>
                  <button class="btn gold small" (click)="importOne(t.id)" [disabled]="!!busy()">Import</button>
                </td>
              </tr>
            } @empty { <tr><td colspan="5" class="muted">Nothing matches.</td></tr> }
          </tbody>
        </table></div>
        @if (l.matched > l.pageSize) {
          <div class="pager">
            <span class="muted">({{ l.matched }} tender{{ l.matched === 1 ? '' : 's' }})</span>
            <div class="pagenums">
              <button class="btn light small" (click)="search(l.page - 1)" [disabled]="l.page <= 1 || listBusy()">Previous</button>
              @for (p of pageNumbers(l); track p) {
                @if (p === -1) { <span class="ellipsis">…</span> }
                @else { <button class="btn small" [class.light]="p !== l.page" (click)="search(p)" [disabled]="listBusy()">{{ p }}</button> }
              }
              <button class="btn light small" (click)="search(l.page + 1)" [disabled]="l.page >= pages(l) || listBusy()">Next</button>
            </div>
            <div class="goto">
              <span class="muted">Go to page</span>
              <span class="muted">Page {{ l.page }} of {{ pages(l) }}</span>
              <input type="number" min="1" [max]="pages(l)" [(ngModel)]="gotoPage" (keydown.enter)="jumpToPage(l)" style="width:70px" aria-label="Go to page number" />
              <button class="btn light small" (click)="jumpToPage(l)" [disabled]="listBusy()">Go</button>
            </div>
          </div>
        }
      } @else if (!listBusy() && !listError()) {
        <button class="btn light" (click)="search(1)">Show open e-GP tenders</button>
      }
    </div>
  `,
  styles: [`
    :host { display: block; }
    .panel { background: #fff; border: 1px solid #e1e3e6; border-radius: 12px; padding: 20px; margin-bottom: 20px; }
    .hdr { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
    h2 { margin: 0; font-size: 18px; color: #0a1f3d; }
    h3 { margin: 18px 0 10px; font-size: 15px; color: #0a1f3d; }
    .help.top { font-size: 12px; color: #6b7280; margin: 6px 0 14px; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
    .row input { flex: 1 1 280px; padding: 10px 12px; border: 1px solid #d1d5db; border-radius: 8px; font-size: 14px; }
    .row select { padding: 10px; border: 1px solid #d1d5db; border-radius: 8px; font-size: 14px; }
    .btn { background: #0a1f3d; color: #fff; border: 0; padding: 10px 16px; border-radius: 8px; font-weight: 600; cursor: pointer; font-size: 14px; text-decoration: none; display: inline-block; }
    .btn:disabled { opacity: .6; cursor: wait; }
    .btn.gold { background: #d4a017; color: #0a1f3d; }
    .btn.light { background: #e8eef6; color: #0a1f3d; }
    .btn.small { padding: 6px 10px; font-size: 12px; }
    .msg { padding: 10px 12px; border-radius: 8px; margin-bottom: 12px; font-size: 13px; }
    .msg.error { background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; }
    .msg.ok { background: #f0fdf4; color: #15803d; border: 1px solid #bbf7d0; }
    .msg.info { background: #fef5e0; color: #8a6508; border: 1px solid #f5d98a; }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th { text-align: left; padding: 9px 10px; background: #e8eef6; color: #0a1f3d; font-weight: 700; white-space: nowrap; }
    td { padding: 9px 10px; border-bottom: 1px solid #eef0f2; vertical-align: top; }
    .ref { font-family: ui-monospace, monospace; font-size: 12px; color: #1e3a5f; }
    th.sortable { cursor: pointer; user-select: none; }
    .tag { background: #f1f5f9; border: 1px solid #e2e8f0; border-radius: 6px; padding: 2px 7px; font-size: 12px; white-space: nowrap; }
    .tag.double { background: #fef5e0; border-color: #f5d98a; color: #8a6508; }
    .muted { color: #6b7280; font-size: 12px; }
    .nowrap { white-space: nowrap; }
    .acts { display: flex; gap: 6px; justify-content: flex-end; flex-wrap: wrap; }
    @media (max-width: 700px) {
      table.egp thead { display: none; }
      table.egp, table.egp tbody, table.egp tr, table.egp td { display: block; width: 100%; box-sizing: border-box; }
      table.egp tr { border: 1px solid #e5e7eb; border-radius: 10px; margin-bottom: 10px; padding: 6px 4px; }
      table.egp td { border: 0; padding: 4px 8px; }
      .acts { justify-content: flex-start; }
    }
    .pager { display: flex; flex-wrap: wrap; gap: 10px 20px; align-items: center; justify-content: center; margin-top: 10px; }
    .pagenums { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; justify-content: center; }
    .goto { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .goto input { padding: 6px 8px; border: 1px solid #d1d5db; border-radius: 8px; font-size: 13px; }
    .ellipsis { color: #9ca3af; padding: 0 2px; }
  `],
})
export class EgpImport {
  private data = inject(DataService);
  /** Emitted after a successful import, with the API result ({ tender, created, documents, … }). */
  imported = output<any>();
  closed = output<void>();

  paste = '';
  q = '';
  category = '';
  busy = signal('');
  msg = signal('');
  tone = signal<'ok' | 'error' | 'info'>('info');
  list = signal<any>(null);
  listBusy = signal(false);
  listError = signal('');
  categories = signal<string[]>([]);

  daysLeft = daysLeftNpt;
  pages(l: any) { return Math.max(1, Math.ceil(l.matched / l.pageSize)); }
  gotoPage: number | null = null;

  jumpToPage(l: any) {
    const n = Math.round(Number(this.gotoPage));
    if (!n || n < 1) return;
    this.search(Math.min(Math.max(1, n), this.pages(l)));
    this.gotoPage = null;
  }

  /** Page numbers to show around the current page, e.g. 1 … 4 5 [6] 7 8 … 104 — -1 marks an ellipsis gap. */
  pageNumbers(l: any): number[] {
    const total = this.pages(l), cur = l.page, span = 2;
    const out: number[] = [1];
    let last = 1;
    for (let p = Math.max(2, cur - span); p <= Math.min(total - 1, cur + span); p++) {
      if (p - last > 1) out.push(-1);
      out.push(p);
      last = p;
    }
    if (total > 1) {
      if (total - last > 1) out.push(-1);
      out.push(total);
    }
    return out;
  }

  // Envelope procedure (Single/Double) — a quick, in-page sort on the current page of results.
  // e-GP's own raw codes are SINGLE / TWO_ENVELOPE (confirmed live Nov 27, not "single"/"double"
  // text) — match on "two" as well as "double" so TWO_ENVELOPE is never misread as Single.
  envSortDir = signal<'' | 'asc' | 'desc'>('');
  envelopeLabel(e: string) { return this.isDouble(e) ? 'Double envelope' : /single/i.test(e ?? '') ? 'Single envelope' : e ? e : '—'; }
  isDouble(e: string) { return /double|two/i.test(e ?? ''); }
  envSortIcon() { return this.envSortDir() === 'asc' ? '▲' : this.envSortDir() === 'desc' ? '▼' : '↕'; }
  toggleEnvelopeSort() { this.envSortDir.set(this.envSortDir() === 'asc' ? 'desc' : this.envSortDir() === 'desc' ? '' : 'asc'); }
  sortedResults(rows: any[]) {
    const dir = this.envSortDir();
    if (!dir || !rows) return rows;
    const rank = (e: string) => (this.isDouble(e) ? 1 : 0);
    const sorted = [...rows].sort((a, b) => rank(a.envelope) - rank(b.envelope));
    return dir === 'desc' ? sorted.reverse() : sorted;
  }

  async search(page: number) {
    this.listBusy.set(true); this.listError.set('');
    try {
      const l = await this.data.egpTenders({ q: this.q.trim(), page, category: this.category });
      this.list.set(l);
      if (l.categories?.length) this.categories.set(l.categories);
    } catch (e) {
      this.listError.set(errorText(e));
    } finally { this.listBusy.set(false); }
  }

  async importOne(egp: string) {
    if (!egp?.trim()) return;
    this.msg.set(''); this.busy.set('Importing from e-GP — downloading the documents can take up to a minute…');
    try {
      const r = await this.data.egpImport(egp.trim());
      const n = r.documents?.length ?? 0;
      const what = r.created ? 'Added' : 'Updated';
      const docs = n ? `${n} document${n > 1 ? 's' : ''} ${r.storage ? 'saved' : 'linked (file storage not switched on yet)'}` : (r.alreadySaved?.length ? 'documents already saved' : 'no documents on e-GP');
      const bad = r.errors?.length ? ` · Not saved: ${r.errors.join('; ')}` : '';
      this.msg.set(`${r.errors?.length ? '⚠️' : '✅'} ${what} ${r.tender.ifbNumber} — ${docs}${bad}`);
      this.tone.set(r.errors?.length ? 'error' : 'ok');
      this.paste = '';
      this.imported.emit(r);
    } catch (e) {
      this.msg.set(errorText(e)); this.tone.set('error');
    } finally { this.busy.set(''); }
  }
}
