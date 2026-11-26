// Tender documents panel (Task 18): the PDFs kept with a tender — upload, list, open in the
// viewer, send to the Bid Document Reader, download, refresh from e-GP. Files live in private
// storage; "Remove" only hides a document (Owners/Directors can bring it back).
// © Cuidado Technology Pvt. Ltd.
import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DataService, errorText } from '../core/data.service';
import { DOC_KIND_LABEL, fetchAsFile, fileSize, guessKind, putSigned, sha256Hex } from '../core/tender-files';

export interface OpenedDocument { file: File; doc: any; action: 'view' | 'read'; }

@Component({
  selector: 'app-tender-documents',
  standalone: true,
  imports: [FormsModule, DatePipe],
  template: `
    <div class="panel no-print">
      <div class="hdr">
        <h2>📁 Tender documents @if (docs().length) { <span class="count">{{ docs().length }}</span> }</h2>
        <div class="tools">
          @if (egpId()) {
            <button class="btn light" (click)="refreshEgp()" [disabled]="!!busy()">🔄 Refresh from e-GP</button>
            <a class="btn light" [href]="egpUrl()" target="_blank" rel="noopener">Open on e-GP ↗</a>
          }
        </div>
      </div>
      <p class="help top">Bidding documents, BOQ and addenda kept with this tender. Open one in the viewer, read its requirements with the Bid Document Reader, or download the original. Files are private to your workspace.</p>

      @if (status() && !status()!.storage) {
        <div class="msg info">File storage is not switched on yet, so uploading is off for now. Tenders imported from e-GP keep links to the official files in the meantime, and their PDFs are saved here automatically once storage is on (use “Refresh from e-GP”).</div>
      }
      @if (msg()) { <div class="msg" [class.ok]="msgTone() === 'ok'" [class.error]="msgTone() === 'error'" [class.info]="msgTone() === 'info'">{{ msg() }}</div> }
      @if (busy()) { <div class="msg info">{{ busy() }}</div> }

      @if (loaded() && !docs().length) {
        <p class="empty">No documents yet.@if (status()?.storage) { Upload the bidding document below@if (egpId()) {, or use “Refresh from e-GP”}. }</p>
      }
      @if (docs().length) {
        <div class="table-wrap"><table class="docs">
          <thead><tr><th>Type</th><th>Document</th><th>Added</th><th></th></tr></thead>
          <tbody>
            @for (d of docs(); track d.id) {
              <tr [class.gone]="d.deletedAt">
                <td><span class="tag">{{ kindLabel(d.kind) }}</span></td>
                <td>
                  <strong>{{ d.title }}</strong>
                  <div class="muted">{{ d.fileName }}@if (d.sizeBytes) { · {{ size(d.sizeBytes) }} }@if (d.pageCount) { · {{ d.pageCount }} pages }</div>
                  @if (d.status === 'LINK') { <div class="muted">🔗 Link to the official e-GP file (not stored yet)</div> }
                  @if (d.status === 'PENDING') { <div class="warn">Upload not finished — upload the file again.</div> }
                  @if (d.deletedAt) { <div class="warn">Removed {{ d.deletedAt | date: 'yyyy-MM-dd' }}</div> }
                </td>
                <td class="muted nowrap">{{ d.createdAt | date: 'yyyy-MM-dd' }}<br />{{ d.source === 'EGP' ? 'from e-GP' : 'uploaded' }}</td>
                <td><div class="acts">
                  @if (d.deletedAt) {
                    <button class="btn light small" (click)="restore(d)" [disabled]="!!busy()">Bring back</button>
                  } @else if (d.status === 'READY') {
                    <button class="btn small" (click)="openDoc(d, 'view')" [disabled]="!!busy()" title="Open in the document viewer">👁 View</button>
                    <button class="btn gold small" (click)="openDoc(d, 'read')" [disabled]="!!busy()" title="Read requirements and checklist with the Bid Document Reader">📋 Read</button>
                    <button class="btn light small" (click)="download(d)" [disabled]="!!busy()" title="Download the original PDF">⬇</button>
                    <button class="btn danger small" (click)="remove(d)" [disabled]="!!busy()" title="Hide from this list (the file is kept)">Remove</button>
                  } @else if (d.status === 'LINK') {
                    <a class="btn light small" [href]="d.sourceUrl" target="_blank" rel="noopener">Open on e-GP ↗</a>
                    <button class="btn danger small" (click)="remove(d)" [disabled]="!!busy()">Remove</button>
                  } @else {
                    <button class="btn danger small" (click)="remove(d)" [disabled]="!!busy()">Remove</button>
                  }
                </div></td>
              </tr>
            }
          </tbody>
        </table></div>
      }

      @if (status()?.storage) {
        <div class="upload">
          <select [(ngModel)]="uploadKind" aria-label="Document type">
            @for (k of kinds; track k) { <option [value]="k">{{ kindLabel(k) }}</option> }
          </select>
          <label class="btn light pick">⬆ Upload a PDF
            <input type="file" accept="application/pdf,.pdf" hidden (change)="onPick($event)" [disabled]="!!busy()" />
          </label>
          @if (currentFile() && !currentSaved()) {
            <button class="btn light" (click)="saveCurrent()" [disabled]="!!busy()">💾 Save “{{ currentFile()!.name }}” (open in the Reader) here</button>
          }
          <span class="muted">PDF, up to {{ maxMb() }} MB.</span>
        </div>
      }
      @if (loaded()) {
        <button class="linkish" (click)="toggleRemoved()">{{ showRemoved() ? 'Hide removed documents' : 'Show removed documents' }}</button>
      }
    </div>
  `,
  styles: [`
    :host { display: block; }
    .panel { background: #fff; border: 1px solid #e1e3e6; border-radius: 12px; padding: 20px; margin-bottom: 20px; }
    .hdr { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
    h2 { margin: 0; font-size: 18px; color: #0a1f3d; }
    .count { background: #e8eef6; color: #0a1f3d; border-radius: 10px; padding: 1px 8px; font-size: 13px; margin-left: 4px; }
    .tools { display: flex; gap: 8px; flex-wrap: wrap; }
    .help.top { font-size: 12px; color: #6b7280; margin: 6px 0 14px; }
    .btn { background: #0a1f3d; color: #fff; border: 0; padding: 9px 14px; border-radius: 8px; font-weight: 600; cursor: pointer; font-size: 13px; text-decoration: none; display: inline-block; }
    .btn:disabled { opacity: .6; cursor: wait; }
    .btn.gold { background: #d4a017; color: #0a1f3d; }
    .btn.light { background: #e8eef6; color: #0a1f3d; }
    .btn.danger { background: #fff; color: #dc2626; border: 1px solid #fecaca; }
    .btn.small { padding: 6px 10px; font-size: 12px; }
    .msg { padding: 10px 12px; border-radius: 8px; margin-bottom: 12px; font-size: 13px; }
    .msg.error { background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; }
    .msg.ok { background: #f0fdf4; color: #15803d; border: 1px solid #bbf7d0; }
    .msg.info { background: #fef5e0; color: #8a6508; border: 1px solid #f5d98a; }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th { text-align: left; padding: 9px 10px; background: #e8eef6; color: #0a1f3d; font-weight: 700; white-space: nowrap; }
    td { padding: 9px 10px; border-bottom: 1px solid #eef0f2; vertical-align: top; }
    tr.gone td { opacity: .6; }
    .tag { background: #f1f5f9; border: 1px solid #e2e8f0; border-radius: 6px; padding: 2px 7px; font-size: 12px; white-space: nowrap; }
    .muted { color: #6b7280; font-size: 12px; }
    .warn { color: #b45309; font-size: 12px; }
    .nowrap { white-space: nowrap; }
    .acts { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
    .upload { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 14px; }
    .upload select { width: auto; padding: 8px 10px; border: 1px solid #d1d5db; border-radius: 8px; font-size: 13px; }
    .pick { position: relative; overflow: hidden; }
    .empty { color: #6b7280; font-size: 14px; margin: 4px 0 8px; }
    .linkish { background: none; border: 0; color: #1e3a5f; text-decoration: underline; cursor: pointer; font-size: 12px; padding: 0; margin-top: 12px; }
    @media (max-width: 700px) {
      table.docs thead { display: none; }
      table.docs, table.docs tbody, table.docs tr, table.docs td { display: block; width: 100%; box-sizing: border-box; }
      table.docs tr { border: 1px solid #e5e7eb; border-radius: 10px; margin-bottom: 10px; padding: 6px 4px; }
      table.docs td { border: 0; padding: 4px 8px; }
      table.docs strong { word-break: break-word; }
      .muted { word-break: break-all; }
      .acts { justify-content: flex-start; }
      .nowrap { white-space: normal; }
    }
  `],
})
export class TenderDocuments {
  private data = inject(DataService);

  tenderId = input.required<string>();
  egpId = input<string | null>(null);
  /** The PDF currently open in the Bid Document Reader, offered for saving if it isn't stored yet. */
  currentFile = input<File | null>(null);
  opened = output<OpenedDocument>();
  /** e-GP refresh changed the tender (deadline, notes…) */
  tenderChanged = output<any>();

  kinds = ['BIDDING_DOCUMENT', 'BOQ', 'ADDENDUM', 'NOTICE', 'RESULT', 'OTHER'];
  status = signal<{ storage: boolean; maxBytes: number } | null>(null);
  all = signal<any[]>([]);
  loaded = signal(false);
  showRemoved = signal(false);
  busy = signal('');
  msg = signal('');
  msgTone = signal<'ok' | 'error' | 'info'>('info');
  uploadKind = 'BIDDING_DOCUMENT';
  private savedNames = signal<Set<string>>(new Set());
  private cache = new Map<string, File>();

  docs = computed(() => this.all());
  maxMb = computed(() => Math.round((this.status()?.maxBytes ?? 104857600) / 1024 / 1024));
  currentSaved = computed(() => {
    const f = this.currentFile();
    return !!f && (this.savedNames().has(`${f.name}|${f.size}`) || this.all().some((d) => !d.deletedAt && d.sizeBytes === f.size && d.status === 'READY'));
  });
  egpUrl = computed(() => `https://bolpatra.gov.np/projects/${this.egpId()}`);
  kindLabel(k: string) { return DOC_KIND_LABEL[k] ?? k; }
  size(b: number) { return fileSize(b); }

  constructor() {
    effect(() => {
      const id = this.tenderId();
      if (id) untracked(() => this.load());
    });
  }

  private say(text: string, tone: 'ok' | 'error' | 'info' = 'info') { this.msg.set(text); this.msgTone.set(tone); }

  async load() {
    try {
      if (!this.status()) this.status.set(await this.data.documentStatus());
      this.all.set(await this.data.tenderDocuments(this.tenderId(), this.showRemoved()));
    } catch (e) {
      this.say('Could not load the documents: ' + errorText(e), 'error');
    } finally { this.loaded.set(true); }
  }

  toggleRemoved() { this.showRemoved.set(!this.showRemoved()); this.load(); }

  onPick(ev: Event) {
    const input = ev.target as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    if (f) this.upload(f, this.uploadKind);
  }

  saveCurrent() {
    const f = this.currentFile();
    if (f) this.upload(f, guessKind(f.name));
  }

  async upload(file: File, kind: string) {
    if (!(file.type === 'application/pdf' || /\.pdf$/i.test(file.name))) return this.say('That file is not a PDF.', 'error');
    const max = this.status()?.maxBytes ?? 104857600;
    if (file.size > max) return this.say(`That file is larger than ${this.maxMb()} MB.`, 'error');
    this.msg.set('');
    try {
      this.busy.set('Checking the file…');
      const sha256 = await sha256Hex(file);
      const start = await this.data.startDocumentUpload(this.tenderId(), { fileName: file.name, sizeBytes: file.size, kind, ...(sha256 ? { sha256 } : {}) });
      await putSigned(start.uploadUrl, file, (p) => this.busy.set(`Uploading ${file.name} — ${Math.round(p * 100)}%`));
      this.busy.set('Saving…');
      const doc = await this.data.completeDocument(this.tenderId(), start.document.id, sha256 ? { sha256 } : {});
      this.cache.set(doc.id, file);
      this.savedNames.update((s) => new Set(s).add(`${file.name}|${file.size}`));
      this.say(`✅ Saved “${doc.title}” to this tender.`, 'ok');
      await this.load();
    } catch (e: any) {
      this.say('Could not upload: ' + (e?.error ? errorText(e) : e?.message ?? 'unknown error'), 'error');
    } finally { this.busy.set(''); }
  }

  private async fileFor(d: any): Promise<File> {
    const hit = this.cache.get(d.id);
    if (hit) return hit;
    this.busy.set(`Opening ${d.title}…`);
    const link = await this.data.openDocument(this.tenderId(), d.id);
    const f = await fetchAsFile(link.url, d.fileName, (p) => this.busy.set(`Opening ${d.title} — ${Math.round(p * 100)}%`));
    this.cache.set(d.id, f);
    return f;
  }

  async openDoc(d: any, action: 'view' | 'read') {
    this.msg.set('');
    try {
      const file = await this.fileFor(d);
      this.opened.emit({ file, doc: d, action });
    } catch (e: any) {
      this.say('Could not open the document: ' + (e?.error ? errorText(e) : e?.message ?? 'unknown error'), 'error');
    } finally { this.busy.set(''); }
  }

  /** Called by the page once the Reader/viewer knows the page count. */
  async notePages(docId: string, pages: number) {
    const d = this.all().find((x) => x.id === docId);
    if (!d || d.pageCount || !pages) return;
    try {
      const u = await this.data.updateDocument(this.tenderId(), docId, { pageCount: pages });
      this.all.update((l) => l.map((x) => (x.id === docId ? u : x)));
    } catch { /* page count is a nicety */ }
  }

  async download(d: any) {
    this.msg.set('');
    try {
      const link = await this.data.openDocument(this.tenderId(), d.id, true);
      const a = document.createElement('a');
      a.href = link.url; a.rel = 'noopener';
      document.body.appendChild(a); a.click(); a.remove();
    } catch (e) { this.say('Could not download: ' + errorText(e), 'error'); }
  }

  async remove(d: any) {
    if (!confirm(`Remove “${d.title}” from this tender? The file is kept, and an Owner or Director can bring it back.`)) return;
    try {
      await this.data.removeDocument(this.tenderId(), d.id);
      this.say(`Removed “${d.title}”. The file is kept.`, 'info');
      await this.load();
    } catch (e) { this.say('Could not remove: ' + errorText(e), 'error'); }
  }

  async restore(d: any) {
    try {
      await this.data.restoreDocument(this.tenderId(), d.id);
      this.say(`Brought back “${d.title}”.`, 'ok');
      await this.load();
    } catch (e) { this.say(errorText(e), 'error'); }
  }

  async refreshEgp() {
    const id = this.egpId();
    if (!id) return;
    this.msg.set(''); this.busy.set('Checking e-GP for this tender’s documents… (large files can take a minute)');
    try {
      const r = await this.data.egpImport(id);
      const n = r.documents?.length ?? 0;
      const parts = [n ? `${n} document${n > 1 ? 's' : ''} ${r.storage ? 'saved' : 'linked'}` : 'No new documents', r.alreadySaved?.length ? `${r.alreadySaved.length} already here` : ''];
      this.say((r.errors?.length ? '⚠️ ' : '✅ ') + parts.filter(Boolean).join(' · ') + (r.errors?.length ? ` · Not saved: ${r.errors.join('; ')}` : ''), r.errors?.length ? 'error' : 'ok');
      this.tenderChanged.emit(r.tender);
      await this.load();
    } catch (e) { this.say(errorText(e), 'error'); } finally { this.busy.set(''); }
  }
}
