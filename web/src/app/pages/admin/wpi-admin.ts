// Wholesale Price Index (WPI) table editor — Super Admin only, embedded in the Admin Panel.
// The engine uses this table to inflation-adjust historical contract values (turnover / bid
// capacity checks) to current prices. One fiscal-year → index-value row per year.
// © Cuidado Technology Pvt. Ltd.
import { Component, EventEmitter, Output, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DataService } from '../../core/data.service';

const FY_RE = /^\d{4}\/\d{2}$/;

@Component({
  selector: 'app-wpi-admin',
  standalone: true,
  imports: [FormsModule, DatePipe],
  template: `
    <div class="panel">
      <h2>📈 Wholesale Price Index (WPI)</h2>
      @if (!rows()) {
        <p class="help">Loading…</p>
      } @else {
        <p class="help">
          @if (stored()) { Saved {{ updatedAt() | date: 'yyyy-MM-dd HH:mm' }}@if (updatedBy()) { by {{ updatedBy() }} }. }
          @else { <strong>Not saved yet</strong> — showing the built-in table. Add this year's figure and press Save. }
          Used to adjust a company's past contract values to today's prices for turnover and bid-capacity checks — every qualification check across every workspace reads this same table.
          The newest fiscal year here is treated as "today's prices".
        </p>
        <div class="table-wrap"><table>
          <thead><tr><th>Fiscal year</th><th class="num">WPI value</th><th></th></tr></thead>
          <tbody>
            @for (r of rows(); track r.fy; let i = $index) {
              <tr [class.current]="i === 0">
                <td><input [(ngModel)]="r.fy" placeholder="2082/83" class="w-fy" /></td>
                <td><input type="number" step="0.01" [(ngModel)]="r.value" class="w-v" /></td>
                <td><button class="btn light small" (click)="remove(i)">Remove</button></td>
              </tr>
            }
          </tbody>
        </table></div>
        <button class="btn light small" (click)="addRow()">+ Add fiscal year</button>
        @if (error()) { <div class="msg error" style="margin-top:10px">{{ error() }}</div> }
        @if (msg()) { <div class="msg info" style="margin-top:10px">{{ msg() }}</div> }
        <div style="margin-top:12px"><button class="btn gold" (click)="save()" [disabled]="saving()">{{ saving() ? 'Saving…' : 'Save WPI table' }}</button></div>
      }
    </div>
  `,
  styles: [`
    .panel { background: #fff; border: 1px solid #e1e3e6; border-radius: 12px; padding: 20px 22px; margin-bottom: 18px; }
    h2 { margin: 0 0 10px; font-size: 17px; }
    .help { color: #6b7280; font-size: 13px; margin: 0 0 14px; }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; }
    th, td { padding: 8px 10px; border-bottom: 1px solid #f0f1f3; text-align: left; font-size: 13px; }
    .num { text-align: right; }
    tr.current td:first-child { font-weight: 700; }
    .w-fy { width: 100px; } .w-v { width: 100px; text-align: right; }
    .btn { border: none; border-radius: 8px; padding: 10px 16px; font-weight: 600; cursor: pointer; }
    .btn.gold { background: #d4a017; color: #0a1f3d; }
    .btn.light { background: #f3f4f6; color: #0a1f3d; }
    .btn.small { padding: 6px 12px; font-size: 13px; }
    .msg { padding: 10px 14px; border-radius: 8px; font-size: 13px; }
    .msg.error { background: #fee2e2; color: #991b1b; }
    .msg.info { background: #dcfce7; color: #15803d; }
  `],
})
export class WpiAdmin {
  private data = inject(DataService);
  @Output() saved = new EventEmitter<void>();

  rows = signal<{ fy: string; value: number }[] | null>(null);
  stored = signal(false);
  updatedAt = signal<string | null>(null);
  updatedBy = signal<string | null>(null);
  saving = signal(false);
  error = signal('');
  msg = signal('');

  constructor() { this.load(); }

  async load() {
    this.error.set(''); this.msg.set('');
    try {
      const t = await this.data.adminWpi();
      const rows = Object.entries(t.values ?? {}).map(([fy, value]) => ({ fy, value: Number(value) })).sort((a, b) => b.fy.localeCompare(a.fy));
      this.rows.set(rows);
      this.stored.set(!!t.stored);
      this.updatedAt.set(t.updatedAt ?? null);
      this.updatedBy.set(t.updatedBy ?? null);
    } catch (e: any) {
      this.error.set('Could not load the WPI table: ' + (e?.error?.message ?? e?.message ?? 'unknown error'));
    }
  }

  addRow() {
    this.rows.update((r) => [{ fy: '', value: 0 }, ...(r ?? [])]);
  }

  remove(i: number) {
    this.rows.update((r) => { const n = [...(r ?? [])]; n.splice(i, 1); return n; });
  }

  async save() {
    this.saving.set(true); this.error.set(''); this.msg.set('');
    try {
      const values: Record<string, number> = {};
      for (const r of this.rows() ?? []) {
        const fy = r.fy.trim();
        if (!fy) continue;
        if (!FY_RE.test(fy)) throw new Error(`"${fy}" is not a valid fiscal year (expected e.g. 2081/82)`);
        values[fy] = Number(r.value);
      }
      if (!Object.keys(values).length) throw new Error('Add at least one fiscal year');
      await this.data.adminSaveWpi(values);
      await this.load();
      this.msg.set('✅ WPI table saved.');
      this.saved.emit();
    } catch (e: any) {
      this.error.set('Not saved: ' + (e?.error?.message ?? e?.message ?? 'unknown error'));
    }
    this.saving.set(false);
  }
}
