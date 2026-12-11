// PPMO Standard Bidding Documents (SBD) reference library — Super Admin only, embedded in the
// Admin Panel. Super Admin keeps this list current by hand whenever PPMO issues a new or revised
// SBD (there is no public feed that could do this automatically — see PROGRESS.md). Every
// signed-in user can read this list elsewhere (Qualification Check page) as a reference.
// © Cuidado Technology Pvt. Ltd.
import { Component, EventEmitter, Output, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DataService } from '../../core/data.service';

type SbdRow = { id: string; category: string; title: string; version: string; issuedDate: string; link: string; notes: string };

@Component({
  selector: 'app-sbd-admin',
  standalone: true,
  imports: [FormsModule, DatePipe],
  template: `
    <div class="panel">
      <h2>📄 PPMO Standard Bidding Documents (SBD)</h2>
      @if (!rows()) {
        <p class="help">Loading…</p>
      } @else {
        <p class="help">
          @if (updatedAt()) { Saved {{ updatedAt() | date: 'yyyy-MM-dd HH:mm' }}@if (updatedBy()) { by {{ updatedBy() }} }. }
          @else { Nothing saved yet — add the current PPMO SBDs below. }
          There is no PPMO feed that can check this automatically, so whenever PPMO issues a new or revised SBD (or a circular changes the qualification criteria), add or update a row here.
          This list is visible to every user on the Qualification Check page.
        </p>
        @for (r of rows(); track r.id; let i = $index) {
          <div class="row">
            <div class="grid">
              <div><label>Category</label><input [(ngModel)]="r.category" placeholder="e.g. Works — NCB" /></div>
              <div><label>Version / circular</label><input [(ngModel)]="r.version" placeholder="e.g. Revised July 2022" /></div>
              <div><label>Issued date</label><input type="date" [(ngModel)]="r.issuedDate" /></div>
            </div>
            <div><label>Title</label><input [(ngModel)]="r.title" placeholder="e.g. SBD for Procurement of Works (NCB), With Qualification Requirement" /></div>
            <div><label>Link (where you uploaded or linked the document)</label><input [(ngModel)]="r.link" placeholder="https://…" /></div>
            <div><label>Notes</label><input [(ngModel)]="r.notes" placeholder="What changed in this version, if anything" /></div>
            <button class="btn light small" (click)="remove(i)">Remove this document</button>
          </div>
        } @empty {
          <p class="help">No SBD documents saved yet.</p>
        }
        <button class="btn light small" (click)="addRow()">+ Add SBD document</button>
        @if (error()) { <div class="msg error" style="margin-top:10px">{{ error() }}</div> }
        @if (msg()) { <div class="msg info" style="margin-top:10px">{{ msg() }}</div> }
        <div style="margin-top:12px"><button class="btn gold" (click)="save()" [disabled]="saving()">{{ saving() ? 'Saving…' : 'Save SBD library' }}</button></div>
      }
    </div>
  `,
  styles: [`
    .panel { background: #fff; border: 1px solid #e1e3e6; border-radius: 12px; padding: 20px 22px; margin-bottom: 18px; }
    h2 { margin: 0 0 10px; font-size: 17px; }
    .help { color: #6b7280; font-size: 13px; margin: 0 0 14px; }
    .row { border: 1px solid #f0f1f3; border-radius: 10px; padding: 14px; margin-bottom: 12px; }
    .row label { display: block; font-size: 12px; color: #6b7280; margin-bottom: 3px; }
    .row input { width: 100%; padding: 8px 10px; border: 1px solid #d1d5db; border-radius: 6px; font-size: 13px; box-sizing: border-box; }
    .row > div { margin-bottom: 8px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr 160px; gap: 10px; }
    .btn { border: none; border-radius: 8px; padding: 10px 16px; font-weight: 600; cursor: pointer; }
    .btn.gold { background: #d4a017; color: #0a1f3d; }
    .btn.light { background: #f3f4f6; color: #0a1f3d; }
    .btn.small { padding: 6px 12px; font-size: 13px; }
    .msg { padding: 10px 14px; border-radius: 8px; font-size: 13px; }
    .msg.error { background: #fee2e2; color: #991b1b; }
    .msg.info { background: #dcfce7; color: #15803d; }
    @media (max-width: 640px) { .grid { grid-template-columns: 1fr; } }
  `],
})
export class SbdAdmin {
  private data = inject(DataService);
  @Output() saved = new EventEmitter<void>();

  rows = signal<SbdRow[] | null>(null);
  updatedAt = signal<string | null>(null);
  updatedBy = signal<string | null>(null);
  saving = signal(false);
  error = signal('');
  msg = signal('');

  constructor() { this.load(); }

  async load() {
    this.error.set(''); this.msg.set('');
    try {
      const t = await this.data.getSbdList();
      const rows: SbdRow[] = (t.items ?? []).map((it: any) => ({
        id: it.id, category: it.category ?? '', title: it.title ?? '', version: it.version ?? '',
        issuedDate: it.issuedDate ?? '', link: it.link ?? '', notes: it.notes ?? '',
      }));
      this.rows.set(rows);
      this.updatedAt.set(t.updatedAt ?? null);
      this.updatedBy.set(t.updatedBy ?? null);
    } catch (e: any) {
      this.error.set('Could not load the SBD library: ' + (e?.error?.message ?? e?.message ?? 'unknown error'));
    }
  }

  addRow() {
    this.rows.update((r) => [...(r ?? []), { id: '', category: '', title: '', version: '', issuedDate: '', link: '', notes: '' }]);
  }

  remove(i: number) {
    this.rows.update((r) => { const n = [...(r ?? [])]; n.splice(i, 1); return n; });
  }

  async save() {
    this.saving.set(true); this.error.set(''); this.msg.set('');
    try {
      const items = (this.rows() ?? []).filter((r) => r.category.trim() || r.title.trim());
      for (const r of items) {
        if (!r.category.trim() || !r.title.trim()) throw new Error('Every row needs at least a category and a title');
      }
      await this.data.adminSaveSbd(items);
      await this.load();
      this.msg.set('✅ SBD library saved.');
      this.saved.emit();
    } catch (e: any) {
      this.error.set('Not saved: ' + (e?.error?.message ?? e?.message ?? 'unknown error'));
    }
    this.saving.set(false);
  }
}
