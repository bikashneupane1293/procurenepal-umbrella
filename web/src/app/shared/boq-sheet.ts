import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { firstValueFrom } from 'rxjs';
import { DataService, errorText } from '../core/data.service';
import { adToBs } from '../core/nepali-date';
import type { BillItem } from '../core/running-bill-excel';

const loadExcel = () => import('../core/running-bill-excel');
type Item = BillItem & { section: string; isProvisionalSum: boolean; prevAmount: number | null };
type Entry = { qty: number | null; remarks: string; voNo: string; voApprovedQty: number | null };
export interface SheetInfo { nextIpcNo: string; project: any }
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The whole BOQ of a project as a running bill (IPC). Rates come from the BOQ and are never typed;
 * the person enters "this bill" (or the up-to-date quantity from the MB) and remarks.
 * Writes the entered rows into the parent's `lines` array as { boqItem, qty, remarks }.
 * Usage: <app-boq-sheet [projectId]="form.project" [recordId]="cur()?.id" [lines]="lines" />
 */
@Component({
  selector: 'app-boq-sheet',
  standalone: true,
  imports: [DecimalPipe],
  template: `
    @if (!projectId()) { <p class="help">Choose the project first — its whole BOQ loads here as a running bill.</p> }
    @else if (loading()) { <p class="help">Loading the BOQ…</p> }
    @else if (err()) { <div class="msg error">{{ err() }}</div> }
    @else if (!work().length) { <div class="msg info">This project has no BOQ yet. Upload it in <strong>BOQ Management — Excel Upload</strong> first.</div> }
    @else {
      <div class="bar">
        <div class="seg" role="tablist">
          <button type="button" [class.on]="mode() === 'full'" (click)="mode.set('full')">📋 Full BOQ ({{ work().length }} items)</button>
          <button type="button" [class.on]="mode() === 'line'" (click)="mode.set('line')">➕ Line by line ({{ entered().length }})</button>
        </div>
        <label class="tick"><input type="checkbox" [checked]="byUtd()" (change)="byUtd.set($any($event.target).checked)" /> Type up-to-date qty (from MB) instead of this-bill qty</label>
        @if (mode() === 'full') { <input class="search" placeholder="Search item no. or description" [value]="q()" (input)="q.set($any($event.target).value)" /> }
        <span class="grow"></span>
        <button type="button" class="btn light small" (click)="download()">⬇ Running bill (Excel)</button>
        <button type="button" class="btn light small" (click)="file.click()">⬆ Fill from Excel</button>
        <input #file type="file" accept=".xlsx,.xls" hidden (change)="upload($event)" />
      </div>
      @if (note()) { <div class="msg" [class.ok]="!noteBad()" [class.error]="noteBad()">{{ note() }}</div> }
      @if (mode() === 'line') {
        <div class="bar">
          <select [value]="pick()" (change)="pick.set($any($event.target).value)">
            <option value="">— Choose a BOQ item to add —</option>
            @for (it of notPicked(); track it.id) { <option [value]="it.id">{{ it.itemNo }} {{ short(it.description) }}</option> }
          </select>
          <button type="button" class="btn light small" [disabled]="!pick()" (click)="addPick()">+ Add item</button>
        </div>
      }
      <div class="sheet-wrap"><table class="sheet">
        <thead>
          <tr><th>Item</th><th class="desc">Description</th><th>Unit</th><th class="num">BOQ qty</th>
            @if (money()) { <th class="num">Rate (BOQ)</th> }
            <th class="num">Previous qty / amount</th><th class="num in">This bill qty / amount</th><th class="num in">Up-to-date qty / amount</th>
            @if (money()) { <th class="num">This bill amount</th><th class="num">Up-to-date amount</th> }
            <th class="num">Balance qty</th><th class="in">VO no.</th><th class="num in">VO approved qty</th><th class="in">Remarks</th>@if (mode() === 'line') { <th></th> }</tr>
        </thead>
        <tbody>
          @for (it of shown(); track it.id) {
            @if (it.isHeading) {
              <tr class="head"><td>{{ it.itemNo }}</td><td [attr.colspan]="money() ? 13 : 10">{{ it.description }}</td></tr>
            } @else {
              <tr [class]="tone(it)" [class.ps]="it.isProvisionalSum">
                <td>{{ it.itemNo }}</td>
                <td class="desc" [title]="it.description">{{ short(it.description) }}{{ it.isProvisionalSum ? ' (PS)' : '' }}</td>
                <td>{{ it.unit }}</td>
                <td class="num">{{ it.isProvisionalSum ? 'PS' : (it.quantity | number: '1.0-3') }}</td>
                @if (money()) { <td class="num ro" title="BOQ rate — cannot be changed here">{{ it.isProvisionalSum ? 'actual cost' : (it.rate | number: '1.2-2') }}</td> }
                @if (it.isProvisionalSum) {
                  <td class="num">{{ it.prevAmount ?? 0 | number: '1.2-2' }}</td>
                  <td class="num in"><input type="number" step="any" class="q" [value]="e(it).qty ?? ''" (input)="setQty(it, $any($event.target).value)" [attr.aria-label]="'This bill amount ' + it.itemNo" /></td>
                  <td class="num in">{{ (it.prevAmount ?? 0) + (e(it).qty ?? 0) | number: '1.2-2' }}</td>
                  @if (money()) {
                    <td class="num">{{ e(it).qty ?? 0 | number: '1.2-2' }}</td>
                    <td class="num">{{ (it.prevAmount ?? 0) + (e(it).qty ?? 0) | number: '1.2-2' }}</td>
                  }
                  <td class="num">—</td>
                  <td class="in"><input class="rem" [value]="e(it).voNo" (input)="setVoNo(it, $any($event.target).value)" [attr.aria-label]="'Variation order no. ' + it.itemNo" /></td>
                  <td class="num in"><input type="number" step="any" class="q" [value]="e(it).voApprovedQty ?? ''" (input)="setVoQty(it, $any($event.target).value)" [attr.aria-label]="'VO approved quantity ' + it.itemNo" /></td>
                } @else {
                  <td class="num">{{ it.prevQty | number: '1.0-3' }}</td>
                  <td class="num in">
                    @if (byUtd()) { {{ e(it).qty ?? 0 | number: '1.0-3' }} }
                    @else { <input type="number" step="any" class="q" [value]="e(it).qty ?? ''" (input)="setQty(it, $any($event.target).value)" [attr.aria-label]="'This bill quantity ' + it.itemNo" /> }
                  </td>
                  <td class="num in">
                    @if (byUtd()) { <input type="number" step="any" class="q" [value]="utdText(it)" (input)="setUtd(it, $any($event.target).value)" [attr.aria-label]="'Up-to-date quantity ' + it.itemNo" /> }
                    @else { {{ utd(it) | number: '1.0-3' }} }
                  </td>
                  @if (money()) {
                    <td class="num">{{ (e(it).qty ?? 0) * (it.rate ?? 0) | number: '1.2-2' }}</td>
                    <td class="num">{{ utd(it) * (it.rate ?? 0) | number: '1.2-2' }}</td>
                  }
                  <td class="num">{{ (it.quantity ?? 0) + (e(it).voApprovedQty ?? 0) - utd(it) | number: '1.0-3' }}</td>
                  <td class="in"><input class="rem" [value]="e(it).voNo" (input)="setVoNo(it, $any($event.target).value)" [attr.aria-label]="'Variation order no. ' + it.itemNo" /></td>
                  <td class="num in"><input type="number" step="any" class="q" [value]="e(it).voApprovedQty ?? ''" (input)="setVoQty(it, $any($event.target).value)" [attr.aria-label]="'VO approved quantity ' + it.itemNo" /></td>
                }
                <td class="in"><input class="rem" [value]="e(it).remarks" (input)="setRem(it, $any($event.target).value)" [attr.aria-label]="'Remarks ' + it.itemNo" /></td>
                @if (mode() === 'line') { <td><button type="button" class="btn danger small" (click)="drop(it)" title="Remove from this bill">🗑️</button></td> }
              </tr>
            }
          } @empty { <tr><td colspan="14" class="help">{{ mode() === 'line' ? 'Nothing entered yet — choose an item above, or switch to Full BOQ.' : 'No BOQ item matches the search.' }}</td></tr> }
        </tbody>
      </table></div>
      <div class="sum">
        @if (money()) {
          <div><span>BOQ total</span><strong>Rs {{ tot().boq | number: '1.2-2' }}</strong></div>
          <div><span>Previous bills</span><strong>Rs {{ tot().prev | number: '1.2-2' }}</strong></div>
          <div class="hi"><span>This bill (excl. VAT)</span><strong>Rs {{ tot().now | number: '1.2-2' }}</strong></div>
          <div><span>VAT 13%</span><strong>Rs {{ tot().now * 0.13 | number: '1.2-2' }}</strong></div>
          <div class="hi"><span>This bill incl. VAT</span><strong>Rs {{ tot().now * 1.13 | number: '1.2-2' }}</strong></div>
          <div><span>Up-to-date (excl. VAT)</span><strong>Rs {{ tot().utd | number: '1.2-2' }}</strong></div>
          <div><span>Physical progress</span><strong>{{ tot().boq ? (100 * tot().utd / tot().boq | number: '1.0-2') + '%' : '—' }}</strong></div>
        }
        <div><span>Items in this bill</span><strong>{{ entered().length }}</strong></div>
      </div>
      @if (money() && (priceAdjustmentPct() || advancePct() || retentionPct() || taxPct())) {
        <div class="bill-summary">
          <h3>Bill Summary (employer's payment certificate)</h3>
          <div class="sum">
            <div><span>This bill (excl. VAT)</span><strong>Rs {{ tot().now | number: '1.2-2' }}</strong></div>
            @if (priceAdjustmentPct()) {
              <div><span>Price adjustment ({{ priceAdjustmentPct() }}%)</span><strong>Rs {{ billSummary().priceAdj | number: '1.2-2' }}</strong></div>
              <div><span>Bill after price adjustment</span><strong>Rs {{ billSummary().afterAdj | number: '1.2-2' }}</strong></div>
            }
            <div><span>VAT 13%</span><strong>Rs {{ billSummary().vat | number: '1.2-2' }}</strong></div>
            <div class="hi"><span>Gross bill incl. VAT</span><strong>Rs {{ billSummary().grossIncl | number: '1.2-2' }}</strong></div>
            @if (advancePct()) { <div><span>Less: advance recovery ({{ advancePct() }}%)</span><strong>— Rs {{ billSummary().advanceDeduction | number: '1.2-2' }}</strong></div> }
            @if (retentionPct()) { <div><span>Less: retention ({{ retentionPct() }}%)</span><strong>— Rs {{ billSummary().retentionDeduction | number: '1.2-2' }}</strong></div> }
            @if (taxPct()) { <div><span>Less: tax / TDS ({{ taxPct() }}%)</span><strong>— Rs {{ billSummary().taxDeduction | number: '1.2-2' }}</strong></div> }
            <div class="hi"><span>Net payable this bill</span><strong>Rs {{ billSummary().net | number: '1.2-2' }}</strong></div>
          </div>
          <p class="help">Price adjustment, advance recovery, retention and tax % are entered above this sheet (per the contract's own clauses) and are shown here as commonly applied — on the gross bill value excl. VAT. Confirm the deduction basis against your own contract's GCC clauses before certifying.</p>
        </div>
      }
      <p class="help">
        Previous = SUBMITTED / APPROVED bills before this one{{ prevBills() ? ': ' + prevBills() : ' (none yet)' }}.
        @if (drafts()) { {{ drafts() }} draft bill(s) are not counted until submitted. }
        A minus quantity corrects an earlier bill. Rows shaded amber go over the BOQ quantity and have no (or insufficient) approved VO quantity; once a Variation Order no. and its approved extra quantity are entered, the balance and shading account for it. Red = up-to-date below zero.
        Price adjustment, provisional sums and deductions (advance, retention, tax) are on the employer's bill summary.
      </p>
    }
  `,
  styles: [`
    :host { display: block; }
    .bar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin: 6px 0 10px; }
    .grow { flex: 1; }
    .seg { display: inline-flex; border: 1px solid #d1d5db; border-radius: 8px; overflow: hidden; }
    .seg button { background: #fff; border: 0; padding: 8px 14px; font-size: 13px; font-weight: 600; color: #1e3a5f; cursor: pointer; }
    .seg button.on { background: #0a1f3d; color: #fff; }
    .tick { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: #1e3a5f; margin: 0; }
    .tick input { width: auto; }
    .search, .bar select { padding: 8px 10px; border: 1px solid #d1d5db; border-radius: 8px; font-size: 13px; min-width: 240px; max-width: 520px; }
    .btn { border: 0; border-radius: 8px; font-weight: 600; cursor: pointer; }
    .btn.small { padding: 7px 12px; font-size: 13px; }
    .btn.light { background: #e8eef6; color: #0a1f3d; }
    .btn.danger { background: #fff; color: #dc2626; border: 1px solid #fecaca; }
    .btn:disabled { opacity: .5; cursor: default; }
    .sheet-wrap { overflow: auto; max-height: 70vh; border: 1px solid #e1e3e6; border-radius: 10px; }
    table.sheet { border-collapse: collapse; width: 100%; font-size: 12.5px; }
    .sheet th { position: sticky; top: 0; z-index: 1; background: #e8eef6; color: #0a1f3d; padding: 8px; text-align: left; white-space: nowrap; font-weight: 700; }
    .sheet th.in { background: #fdf3d4; }
    .sheet td { padding: 4px 8px; border-bottom: 1px solid #eef0f2; vertical-align: middle; }
    .sheet td.in { background: #fffbeb; }
    .sheet .num { text-align: right; white-space: nowrap; }
    .sheet td.desc { max-width: 380px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .sheet td.ro { color: #4b5563; }
    .sheet tr.head td { background: #f3f4f6; font-weight: 700; color: #0a1f3d; }
    .sheet tr.done td:not(.in) { background: #f0fdf4; }
    .sheet tr.over td:not(.in) { background: #fef3c7; }
    .sheet tr.bad td:not(.in) { background: #fee2e2; }
    .sheet tr.ps td:not(.in) { background: #f3f0ff; }
    .sheet input.q { width: 100px; text-align: right; padding: 5px 6px; border: 1px solid #d1d5db; border-radius: 6px; font-size: 13px; }
    .sheet input.rem { width: 160px; padding: 5px 6px; border: 1px solid #d1d5db; border-radius: 6px; font-size: 13px; }
    .sheet input:focus { outline: 2px solid #d4a017; border-color: #d4a017; }
    .sum { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 8px; margin-top: 12px; }
    .sum div { background: #f8fafc; border: 1px solid #e1e3e6; border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; }
    .sum div.hi { background: #fef5e0; border-color: #f5d98a; }
    .sum span { font-size: 11px; color: #6b7280; }
    .sum strong { font-size: 15px; color: #0a1f3d; }
    .bill-summary { margin-top: 14px; border-top: 2px solid #e1e3e6; padding-top: 10px; }
    .bill-summary h3 { margin: 0 0 6px; font-size: 14px; color: #0a1f3d; }
    .help { font-size: 12px; color: #6b7280; margin-top: 8px; }
    .msg { padding: 10px 12px; border-radius: 8px; margin: 6px 0; font-size: 13px; }
    .msg.error { background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; }
    .msg.ok { background: #f0fdf4; color: #15803d; border: 1px solid #bbf7d0; }
    .msg.info { background: #fef5e0; color: #8a6508; border: 1px solid #f5d98a; }
    @media (max-width: 768px) { .search, .bar select { min-width: 0; width: 100%; } .sheet td.desc { max-width: 180px; } }
  `],
})
export class BoqSheet {
  private data = inject(DataService);
  projectId = input<string>('');
  recordId = input<string | null | undefined>(null);
  /** the parent form's lines array — kept in step with what is entered here */
  lines = input<any[]>([]);
  /** for the Excel heading */
  ipcNo = input<string>('');
  date = input<string>('');
  mbNo = input<string>('');
  // Task 28 follow-up — the employer's bill summary (price adjustment, advance/retention/tax
  // deductions). Entered as plain % fields on the progress-report form above this sheet; purely
  // additive display here — none of the existing BOQ/money totals above are changed by these.
  priceAdjustmentPct = input<number | string>(0);
  advancePct = input<number | string>(0);
  retentionPct = input<number | string>(0);
  taxPct = input<number | string>(0);
  info = output<SheetInfo>();

  loading = signal(false);
  err = signal('');
  note = signal('');
  noteBad = signal(false);
  items = signal<Item[]>([]);
  meta = signal<any>(null);
  mode = signal<'full' | 'line'>('full');
  byUtd = signal(false);
  q = signal('');
  pick = signal('');
  private picked = signal<Set<string>>(new Set());
  private entries = signal<Map<string, Entry>>(new Map());

  work = computed(() => this.items().filter((i) => !i.isHeading));
  money = computed(() => !this.meta()?.limitedView);
  entered = computed(() => this.work().filter((i) => { const e = this.entries().get(i.id); return !!e && ((e.qty ?? 0) !== 0 || !!e.remarks || !!e.voNo?.trim() || e.voApprovedQty != null); }));
  notPicked = computed(() => { const p = this.picked(); return this.work().filter((i) => !p.has(i.id)); });
  shown = computed(() => {
    if (this.mode() === 'line') { const p = this.picked(); return this.work().filter((i) => p.has(i.id)); }
    const q = this.q().trim().toLowerCase();
    if (!q) return this.items();
    return this.work().filter((i) => `${i.itemNo} ${i.description}`.toLowerCase().includes(q));
  });
  tot = computed(() => {
    let boq = 0, prev = 0, now = 0;
    for (const i of this.work()) {
      const amt = this.entries().get(i.id)?.qty ?? 0;
      if (i.isProvisionalSum) { boq += (i.quantity ?? 0) * (i.rate ?? 0); prev += i.prevAmount ?? 0; now += amt; continue; }
      const rate = i.rate ?? 0;
      boq += (i.quantity ?? 0) * rate; prev += (i.prevQty ?? 0) * rate; now += amt * rate;
    }
    return { boq: r2(boq), prev: r2(prev), now: r2(now), utd: r2(prev + now) };
  });
  prevBills = computed(() => (this.meta()?.previousBills ?? []).map((b: any) => b.ipcNo || b.number).join(', '));
  drafts = computed(() => this.meta()?.draftsNotCounted ?? 0);
  billSummary = computed(() => {
    const t = this.tot();
    const pa = Number(this.priceAdjustmentPct()) || 0;
    const adv = Number(this.advancePct()) || 0;
    const ret = Number(this.retentionPct()) || 0;
    const tax = Number(this.taxPct()) || 0;
    const priceAdj = r2(t.now * pa / 100);
    const afterAdj = r2(t.now + priceAdj);
    const vat = r2(afterAdj * 0.13);
    const grossIncl = r2(afterAdj + vat);
    const advanceDeduction = r2(t.now * adv / 100);
    const retentionDeduction = r2(t.now * ret / 100);
    const taxDeduction = r2(t.now * tax / 100);
    const net = r2(grossIncl - advanceDeduction - retentionDeduction - taxDeduction);
    return { priceAdj, afterAdj, vat, grossIncl, advanceDeduction, retentionDeduction, taxDeduction, net };
  });

  private loadedKey = '';
  private arr: any[] | null = null;
  constructor() {
    effect(() => {
      const p = this.projectId(), id = this.recordId() ?? '', arr = this.lines();
      // a new lines array from the parent (a bill opened or re-read after Save) = read it again
      if (arr !== this.arr) { this.arr = arr; this.loadedKey = ''; }
      untracked(() => this.load(p, id));
    });
  }

  short(s: string) { return s.length > 110 ? s.slice(0, 107) + '…' : s; }
  e(it: Item): Entry { return this.entries().get(it.id) ?? { qty: null, remarks: '', voNo: '', voApprovedQty: null }; }
  utd(it: Item) { return r3((it.prevQty ?? 0) + (this.e(it).qty ?? 0)); }
  utdText(it: Item) { const e = this.e(it); return e.qty === null && !(it.prevQty ?? 0) ? '' : this.utd(it); }
  tone(it: Item) {
    if (it.isProvisionalSum) return '';
    const u = this.utd(it), q = (it.quantity ?? 0) + (this.e(it).voApprovedQty ?? 0);
    return u < -1e-9 ? 'bad' : q && u > q + 1e-9 ? 'over' : q && u >= q - 1e-9 ? 'done' : '';
  }

  private async load(projectId: string, recordId: string) {
    const key = `${projectId}|${recordId}`;
    if (key === this.loadedKey) return;
    this.loadedKey = key;
    this.note.set('');
    this.items.set([]);
    this.meta.set(null);
    if (!projectId) { this.entries.set(new Map()); this.sync(); return; }
    this.loading.set(true);
    this.err.set('');
    try {
      const r: any = await firstValueFrom(this.data.erpBoqSheet(projectId, recordId));
      if (this.loadedKey !== key) return;
      this.items.set(r.items);
      this.meta.set(r);
      // seed from the saved lines of this bill (only items of this project's BOQ)
      const ids = new Set((r.items as Item[]).filter((i) => !i.isHeading).map((i) => i.id));
      const m = new Map<string, Entry>();
      for (const l of this.lines()) if (ids.has(l.boqItem)) {
        const old = m.get(l.boqItem);
        m.set(l.boqItem, {
          qty: r3((old?.qty ?? 0) + Number(l.qty ?? 0)),
          remarks: [old?.remarks, l.remarks].filter(Boolean).join('; '),
          voNo: l.voNo ?? old?.voNo ?? '',
          voApprovedQty: l.voApprovedQty != null ? Number(l.voApprovedQty) : (old?.voApprovedQty ?? null),
        });
      }
      this.entries.set(m);
      this.picked.set(new Set(m.keys()));
      this.mode.set(recordId && m.size && m.size < 15 ? 'line' : 'full'); // a short saved bill opens as its own lines
      this.sync();
      this.info.emit({ nextIpcNo: r.nextIpcNo, project: r.project });
    } catch (e) {
      this.err.set(errorText(e));
    }
    this.loading.set(false);
  }

  private put(it: Item, patch: Partial<Entry>) {
    const m = new Map(this.entries());
    m.set(it.id, { ...this.e(it), ...patch });
    this.entries.set(m);
    this.sync();
  }
  setQty(it: Item, v: string) { this.put(it, { qty: v === '' ? null : r3(Number(v)) }); }
  setUtd(it: Item, v: string) { this.put(it, { qty: v === '' ? null : r3(Number(v) - (it.prevQty ?? 0)) }); }
  setRem(it: Item, v: string) { this.put(it, { remarks: v }); }
  setVoNo(it: Item, v: string) { this.put(it, { voNo: v }); }
  setVoQty(it: Item, v: string) { this.put(it, { voApprovedQty: v === '' ? null : r3(Number(v)) }); }
  addPick() {
    const id = this.pick();
    if (!id) return;
    this.picked.set(new Set([...this.picked(), id]));
    this.pick.set('');
  }
  drop(it: Item) {
    const p = new Set(this.picked()); p.delete(it.id); this.picked.set(p);
    const m = new Map(this.entries()); m.delete(it.id); this.entries.set(m);
    this.sync();
  }

  /** rewrite the parent's lines in place: one line per BOQ item with a quantity or a remark */
  private sync() {
    const out = this.work().map((i) => ({ i, e: this.entries().get(i.id) }))
      .filter(({ e }) => !!e && ((e.qty ?? 0) !== 0 || !!e.remarks?.trim() || !!e.voNo?.trim() || e.voApprovedQty != null))
      .map(({ i, e }) => ({
        boqItem: i.id, qty: e!.qty ?? 0,
        ...(e!.remarks?.trim() ? { remarks: e!.remarks.trim() } : {}),
        ...(e!.voNo?.trim() ? { voNo: e!.voNo.trim() } : {}),
        ...(e!.voApprovedQty != null ? { voApprovedQty: e!.voApprovedQty } : {}),
      }));
    const arr = this.lines();
    arr.splice(0, arr.length, ...out);
  }

  /** provisional-sum items are entered by amount directly in this sheet — the Excel round-trip is quantity-based, so PS rows are left out of it */
  private excelItems() { return this.work().filter((i) => !i.isProvisionalSum); }
  async download() {
    const x = await loadExcel();
    const p = this.meta()?.project ?? {};
    const entry = new Map([...this.entries()].map(([k, v]) => [k, { qty: v.qty ?? 0, remarks: v.remarks }]));
    x.runningBillExcel({ project: p.name ?? '', location: p.location, client: p.client, contractor: p.contractor, contractNo: p.contractNo,
      ipcNo: this.ipcNo(), date: this.date(), dateBs: this.date() ? adToBs(this.date()) : '', mbNo: this.mbNo() }, this.excelItems(), entry, this.money());
    if (this.work().some((i) => i.isProvisionalSum)) this.note.set('Provisional-sum items (paid by amount, not quantity) are not in this Excel file — enter them directly in this screen.');
  }
  async upload(ev: Event) {
    const inp = ev.target as HTMLInputElement;
    const f = inp.files?.[0];
    inp.value = '';
    if (!f) return;
    this.note.set('');
    try {
      const x = await loadExcel();
      const r = await x.readRunningBill(f, this.excelItems());
      const m = new Map<string, Entry>();
      for (const [k, v] of r.entry) {
        const old = this.entries().get(k);
        m.set(k, { qty: v.qty, remarks: v.remarks, voNo: old?.voNo ?? '', voApprovedQty: old?.voApprovedQty ?? null });
      }
      // keep whatever was already typed for provisional-sum items — the Excel file never carries them
      for (const i of this.work()) if (i.isProvisionalSum) { const e = this.entries().get(i.id); if (e) m.set(i.id, e); }
      this.entries.set(m);
      this.picked.set(new Set(m.keys()));
      this.sync();
      this.noteBad.set(false);
      this.note.set(`✅ Filled ${m.size} item(s) from ${f.name} (${r.matched} BOQ rows read${r.unknown ? `, ${r.unknown} row(s) not in this project's BOQ were skipped` : ''}). Check, then Save.`);
    } catch (e: any) {
      this.noteBad.set(true);
      this.note.set(e?.message ?? 'Could not read that file.');
    }
  }
}
