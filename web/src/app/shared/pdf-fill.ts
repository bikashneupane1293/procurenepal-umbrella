import { Component, input, output, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import type { FoundActivity, Suggestions } from '../core/pdf-parse';
import { pdfReadNote } from '../core/pdf-requirements';
import { showBoth } from '../core/nepali-date';

const loadPdf = () => Promise.all([import('../core/pdf-reader'), import('../core/pdf-parse')]);
const loadOcr = () => import('../core/pdf-ocr'); // Task 39: OCR for scanned PDFs and photos

export interface PdfApply { fields: Record<string, any>; activities: FoundActivity[]; fileName: string; }

const LABELS: Record<string, string> = {
  ifbNumber: 'IFB / Bid No.', projectTitle: 'Project title', procuringEntity: 'Procuring entity', projectType: 'Project type',
  boqAmount: 'Cost estimate', contractPeriodMonths: 'Contract period (months)', deadlineDate: 'Bid deadline',
  publicationDate: 'Publication date', reqTurnover: 'Required turnover', reqBidCapacity: 'Required bid capacity',
  reqSimilarValue: 'Similar contract value', reqSimilarCount: 'Number of similar contracts',
  certificateId: 'Certificate / Contract No.', projectName: 'Project name', employerName: 'Employer',
  contractAmount: 'Contract amount', finalAmount: 'Final amount', priceAdjustment: 'Price adjustment',
  startDate: 'Start date', completionDate: 'Completion date', fiscalYear: 'Fiscal year', jvShare: 'JV share %',
  completionStatus: 'Completion status',
  bidSecurityAmount: 'Guarantee / bid security amount', bidValidityDays: 'Bid validity (days)',
  bidSecurityBank: 'Issuing bank', bidSecurityRef: 'Guarantee No.', bidSecurityIssueDate: 'Issue date',
  bidSecurityExpiry: 'Valid until (expiry)', guaranteeKind: 'Guarantee type',
};
const MONEY = new Set(['bidSecurityAmount', 'boqAmount', 'reqTurnover', 'reqBidCapacity', 'reqSimilarValue', 'contractAmount', 'finalAmount', 'priceAdjustment']);
const DATES = new Set(['deadlineDate', 'publicationDate', 'startDate', 'completionDate', 'bidSecurityIssueDate', 'bidSecurityExpiry']);

/**
 * "Read PDF" button + review panel. Reads a tender notice or certificate PDF in the browser,
 * shows what was found (with the line it came from), and fills the form with the ticked values.
 */
@Component({
  selector: 'app-pdf-fill',
  standalone: true,
  imports: [DecimalPipe],
  template: `
    <div class="pdf-bar">
      <button type="button" class="btn light" (click)="file.click()" [disabled]="busy()">{{ busy() ? (progress() || 'Reading PDF…') : '📄 Read from PDF / photo' }}</button>
      <span class="help">{{ kind() === 'tender' ? 'Choose the IFB or the full bidding document PDF' : kind() === 'guarantee' ? 'Choose the bank guarantee (bid / performance security) PDF' : 'Choose the experience / completion certificate PDF' }} — the form fills itself, you check and save. Scanned PDFs and photos (JPG/PNG) are read with OCR. The file stays on your computer.</span>
      <input #file type="file" accept="application/pdf,.pdf,image/*" hidden (change)="onFile($event)" />
    </div>
    @if (error()) { <div class="msg error">{{ error() }}</div> }
    @if (many(); as list) {
      <!-- Task 40: one file holding several certificates -->
      <div class="review">
        <strong>{{ list.length }} certificates found in {{ fileName() }}</strong> — add them all at once, or open one to check it in the form.
        @if (readNote()) { <div class="note">{{ readNote() }}</div> }
        <div class="table-wrap"><table>
          <thead><tr><th>#</th><th>Project / contract</th><th>Contract amount</th><th>Dates</th><th>Key activities</th><th></th></tr></thead>
          <tbody>
            @for (c of list; track $index; let i = $index) {
              <tr>
                <td>{{ i + 1 }}</td>
                <td><strong>{{ c.fields['projectName']?.value || '(name not read)' }}</strong><div class="src">{{ c.fields['certificateId']?.value || '' }} {{ c.fields['employerName']?.value ? '· ' + c.fields['employerName'].value : '' }}</div></td>
                <td>{{ c.fields['finalAmount']?.value || c.fields['contractAmount']?.value ? 'Rs ' + ((c.fields['finalAmount']?.value || c.fields['contractAmount']?.value) | number: '1.0-0') : '—' }}</td>
                <td class="src">{{ c.fields['startDate']?.value || '?' }} → {{ c.fields['completionDate']?.value || '?' }}</td>
                <td class="src">@for (a of c.activities; track $index) { <div>{{ a.name }} — {{ a.quantity | number: '1.0-2' }} {{ a.unit }}{{ a.fiscalYear ? ' (' + a.fiscalYear + ')' : '' }}</div> } @empty { — }</td>
                <td><button type="button" class="btn light" (click)="openOne(i)">Check in form</button></td>
              </tr>
            }
          </tbody>
        </table></div>
        <div class="actions">
          @if (kind() === 'certificate') { <button type="button" class="btn gold" (click)="addAll()">➕ Add all {{ list.length }} certificates</button> }
          <button type="button" class="btn light" (click)="many.set(null)">Cancel</button>
        </div>
        <div class="note">Each is saved "not document-checked"; amounts, dates and quantities read by OCR must be checked against the scan.</div>
      </div>
    }
    @if (found(); as f) {
      <div class="review">
        <strong>Found in {{ fileName() }}</strong> — tick what to use, then click <em>Fill the form</em>.
        @if (readNote()) { <div class="note">{{ readNote() }}</div> }
        <div class="table-wrap">
          <table>
            <thead><tr><th></th><th>Field</th><th>Value found</th><th>From this line in the PDF</th></tr></thead>
            <tbody>
              @for (k of keys(); track k) {
                <tr>
                  <td><input type="checkbox" [checked]="picked[k]" (change)="picked[k] = !picked[k]" /></td>
                  <td>{{ label(k) }}</td>
                  <td><strong>{{ show(k, f.fields[k].value) }}</strong></td>
                  <td class="src">{{ f.fields[k].line }}</td>
                </tr>
              }
              @for (a of f.activities; track $index; let i = $index) {
                <tr>
                  <td><input type="checkbox" [checked]="pickedAct[i]" (change)="pickedAct[i] = !pickedAct[i]" /></td>
                  <td>Key activity</td>
                  <td><strong>{{ a.name }} — {{ a.quantity | number: '1.0-2' }} {{ a.unit }}{{ a.fiscalYear ? ' (' + a.fiscalYear + ')' : '' }}</strong></td>
                  <td class="src">{{ a.line }}</td>
                </tr>
              }
              @if (!keys().length && !f.activities.length) {
                <tr><td colspan="4" class="empty">Nothing recognised. Type the values from the PDF.</td></tr>
              }
            </tbody>
          </table>
        </div>
        <div class="actions">
          <button type="button" class="btn gold" (click)="apply()">✔ Fill the form</button>
          <button type="button" class="btn light" (click)="found.set(null)">Cancel</button>
        </div>
      </div>
    }
  `,
  styles: [`
    :host { display: block; margin-bottom: 14px; }
    .pdf-bar { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    .btn { border: 0; padding: 9px 16px; border-radius: 8px; font-weight: 600; cursor: pointer; font-size: 14px; }
    .btn.light { background: #e8eef6; color: #0a1f3d; }
    .btn.gold { background: #d4a017; color: #0a1f3d; }
    .btn:disabled { opacity: .6; cursor: wait; }
    .help { font-size: 11px; color: #9ca3af; }
    .msg.error { background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; padding: 10px 12px; border-radius: 8px; margin-top: 10px; font-size: 13px; }
    .review { margin-top: 12px; border: 1px solid #f5d98a; background: #fffbeb; border-radius: 10px; padding: 12px 14px; font-size: 13px; }
    .table-wrap { overflow-x: auto; margin-top: 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; background: #fff; }
    th { text-align: left; padding: 6px 8px; background: #e8eef6; color: #0a1f3d; }
    td { padding: 6px 8px; border-bottom: 1px solid #eef0f2; vertical-align: top; }
    td.src { color: #6b7280; font-size: 12px; max-width: 420px; }
    .empty { text-align: center; color: #9ca3af; padding: 16px; }
    .actions { display: flex; gap: 8px; margin-top: 10px; }
    .note { margin-top: 6px; color: #92400e; font-size: 12px; }
  `],
})
export class PdfFill {
  kind = input<'tender' | 'certificate' | 'guarantee'>('tender');
  filled = output<PdfApply>();
  /** Task 40: several certificates in one file → "Add all" */
  filledMany = output<PdfApply[]>();
  many = signal<{ fields: Suggestions; activities: FoundActivity[] }[] | null>(null);

  busy = signal(false);
  progress = signal('');
  readNote = signal('');
  error = signal('');
  found = signal<{ fields: Suggestions; activities: FoundActivity[] } | null>(null);
  fileName = signal('');
  keys = signal<string[]>([]);
  picked: Record<string, boolean> = {};
  pickedAct: boolean[] = [];

  label(k: string) { return LABELS[k] ?? k; }
  show(k: string, v: any) {
    if (MONEY.has(k)) return 'Rs ' + Number(v).toLocaleString('en-IN');
    if (DATES.has(k)) return showBoth(v);
    return String(v);
  }

  async onFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.error.set('');
    this.found.set(null);
    this.many.set(null);
    if (file.size > 150 * 1024 * 1024) { this.error.set('This PDF is larger than 150 MB.'); return; }
    this.busy.set(true);
    try {
      const [{ readPdfText }, parse] = await loadPdf();
      const isImage = /^image\//.test(file.type) || /\.(jpe?g|png|webp|bmp|tiff?)$/i.test(file.name);
      let text = '';
      let scanned = false;
      let pageTexts: string[] = [];
      if (isImage) {
        this.progress.set('Reading the photo with OCR…');
        const o = await (await loadOcr()).ocrImage(file);
        text = o.text;
        this.readNote.set(`Read with OCR from a photo (recognition ${o.meanConfidence}%). OCR can misread digits — check every value.`);
        scanned = text.replace(/\s/g, '').length < 40;
      } else {
        // the whole document — Section III (EQC) and the SCC are often past page 80
        const pdf = await readPdfText(file, 600, (p, n) => { if (p % 10 === 0 || p === n) this.progress.set(`Reading page ${p} of ${n}…`); });
        this.readNote.set(pdfReadNote(pdf));
        text = pdf.text;
        // Task 39/40: scanned — or MOSTLY scanned (e.g. 12 of 14 pages are images) — → OCR in this browser (free)
        const mostlyScanned = pdf.scanned || pdf.emptyPages.length >= Math.max(1, Math.ceil(pdf.pagesRead * 0.3));
        if (mostlyScanned) {
          const cert = this.kind() !== 'tender';
          const maxPages = cert ? 30 : 80;
          const o = await (await loadOcr()).ocrPdf(file, maxPages, (p, n) => this.progress.set(`Scanned pages — OCR page ${p} of ${n}…`), undefined, cert ? { dpi: 300, psm: '4' } : {});
          text = o.text;
          pageTexts = o.pageTexts ?? [];
          this.readNote.set(`Scanned pages read with OCR: ${o.pagesRead} of ${o.pages} pages in ${o.seconds} s (recognition ${o.meanConfidence}%). OCR can misread digits — check every value.`);
          scanned = text.replace(/\s/g, '').length < 40;
        }
      }
      if (scanned) {
        this.error.set('Not enough text could be read from this file, even with OCR (very faint or handwritten?). Please type the values.');
      } else {
        const k = this.kind();
        this.fileName.set(file.name);
        // Task 40: several certificates in one scanned file
        if (k === 'certificate' && pageTexts.length > 1) {
          const blocks = parse.splitCertificatePages(pageTexts);
          if (blocks.length > 1) {
            this.many.set(blocks.map((b) => parse.parseCertificateText(b)));
            this.busy.set(false); this.progress.set('');
            return;
          }
        }
        const res = k === 'tender' ? parse.parseTenderText(text) : k === 'guarantee' ? parse.parseGuaranteeText(text) : parse.parseCertificateText(text);
        this.fileName.set(file.name);
        this.keys.set(Object.keys(res.fields));
        this.picked = Object.fromEntries(Object.keys(res.fields).map((k) => [k, true]));
        this.pickedAct = res.activities.map(() => true);
        this.found.set(res);
      }
    } catch (err: any) {
      this.error.set('Could not read this file' + (err?.name === 'PasswordException' ? ' — it is password protected.' : '. Is it a valid PDF or photo?'));
    }
    this.busy.set(false);
    this.progress.set('');
  }

  openOne(i: number) {
    const list = this.many(); if (!list) return;
    const res = list[i];
    this.keys.set(Object.keys(res.fields).filter((k) => LABELS[k]));
    this.picked = Object.fromEntries(this.keys().map((k) => [k, true]));
    this.pickedAct = res.activities.map(() => true);
    this.found.set(res);
    this.many.set(null);
  }

  addAll() {
    const list = this.many(); if (!list) return;
    this.filledMany.emit(list.map((r) => ({
      fields: Object.fromEntries(Object.entries(r.fields).filter(([k]) => LABELS[k]).map(([k, v]) => [k, v.value])),
      activities: r.activities, fileName: this.fileName(),
    })));
    this.many.set(null);
  }

  apply() {
    const f = this.found();
    if (!f) return;
    const fields: Record<string, any> = {};
    for (const k of this.keys()) if (this.picked[k]) fields[k] = f.fields[k].value;
    this.filled.emit({ fields, activities: f.activities.filter((_, i) => this.pickedAct[i]), fileName: this.fileName() });
    this.found.set(null);
  }
}
