// Bid Document Reader — open any PDF (bidding document, BoQ, drawings) in the ProcureNepal viewer
// with dynamic text extraction, clause outline and search. Runs in the browser; nothing is
// uploaded. © Cuidado Technology Pvt. Ltd.
import { Component, signal } from '@angular/core';
import { UI_STYLES } from '../../core/ui-styles';
import { PdfViewer } from '../../shared/pdf-viewer';

@Component({
  selector: 'app-pdf-reader-page',
  standalone: true,
  imports: [PdfViewer],
  template: `
    <div class="bar">
      <div>
        <h1>Bid Document Reader</h1>
        <p class="sub">Open a bidding document to read it page by page, search it, and see its clauses and tables as text. The file stays on this computer.</p>
      </div>
      <label class="btn gold pick">
        {{ file() ? 'Open another PDF' : 'Open a PDF' }}
        <input type="file" accept="application/pdf,.pdf" (change)="onPick($event)" hidden />
      </label>
    </div>
    <div class="drop" [class.over]="over()" (dragover)="$event.preventDefault(); over.set(true)" (dragleave)="over.set(false)" (drop)="onDrop($event)">
      @if (!file()) { <p class="hint">Drop a PDF here, or use “Open a PDF”.</p> }
      @if (notPdf()) { <div class="msg error">That file is not a PDF.</div> }
      <app-pdf-viewer [file]="file()" height="calc(100vh - 190px)" />
    </div>
    <p class="help">Reading aid only. Extracted text, outline and tables are shown with their read confidence — the PDF itself is the source of truth for every requirement.</p>
  `,
  styles: [UI_STYLES, `
    .pick { position: relative; overflow: hidden; display: inline-block; }
    .drop { border-radius: 12px; }
    .drop.over { outline: 3px dashed #d4a017; outline-offset: 4px; }
    .hint { margin: 0 0 8px; color: #6b7280; font-size: 13px; }
  `],
})
export class PdfReaderPage {
  file = signal<File | null>(null);
  over = signal(false);
  notPdf = signal(false);

  onPick(ev: Event) {
    const input = ev.target as HTMLInputElement;
    this.take(input.files?.[0] ?? null);
    input.value = '';
  }

  onDrop(ev: DragEvent) {
    ev.preventDefault();
    this.over.set(false);
    this.take(ev.dataTransfer?.files?.[0] ?? null);
  }

  private take(f: File | null) {
    if (!f) return;
    const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
    this.notPdf.set(!isPdf);
    if (isPdf) this.file.set(f);
  }
}
