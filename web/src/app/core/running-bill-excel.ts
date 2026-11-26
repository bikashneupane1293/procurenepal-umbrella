// Running bill / IPC in Excel — the Nepal government "ठेक्का सम्बन्धी बिल" layout (BOQ → up-to-date →
// previous bill → this bill → balance). Live formulas: type the up-to-date quantity (from the
// measurement book) and Excel works out this bill. The same file can be uploaded back.
// Loaded only when a button is clicked. © Cuidado Technology Pvt. Ltd.
import * as XLSX from 'xlsx';
import { nptToday } from './nepal-time';

export interface BillItem {
  id: string; itemNo: string; description: string; unit: string; isHeading: boolean;
  quantity: number | null; rate: number | null; prevQty: number | null;
}
export interface BillMeta {
  project: string; location?: string; client?: string; contractor?: string; contractNo?: string;
  ipcNo?: string; date?: string; dateBs?: string; mbNo?: string;
}
/** this-bill quantity and remarks per BOQ item id */
export type BillEntry = Map<string, { qty: number; remarks: string }>;

const HEAD = [
  ['S.N.', 'Description of work', 'Unit', 'BOQ qty', 'Rate (NPR)', 'BOQ amount', 'Up-to-date qty', 'Up-to-date amount',
    'Previous bill qty', 'Previous bill amount', 'This bill qty', 'This bill amount', 'Balance qty', 'Remarks', 'ID (do not change)'],
  ['क्र.सं.', 'कामको विवरण', 'एकाइ', 'परिमाण', 'स्वीकृत दर', 'जम्मा रकम', 'हालसम्मको परिमाण', 'हालसम्मको रकम',
    'अघिल्लो बिलको परिमाण', 'अघिल्लो बिलको रकम', 'हाल भएको परिमाण', 'हाल भएको रकम', 'बाँकी परिमाण', 'कैफियत', ''],
];
const ID_COL = 14; // column O
const UTD_COL = 6; // column G — the one people type
const REM_COL = 13; // column N
const safe = (s: string) => s.replace(/[^\w.-]+/g, '_').slice(0, 40);

export function runningBillExcel(meta: BillMeta, items: BillItem[], entry: BillEntry, money = true) {
  XLSX.writeFile(runningBillBook(meta, items, entry, money), `Running_Bill_${safe(meta.ipcNo || 'IPC')}_${safe(meta.project)}_${nptToday()}.xlsx`);
}

/** the workbook itself (separate so it can be tested without a download) */
export function runningBillBook(meta: BillMeta, items: BillItem[], entry: BillEntry, money = true): XLSX.WorkBook {
  const top: any[][] = [
    ['RUNNING BILL / INTERIM PAYMENT CERTIFICATE (ठेक्का सम्बन्धी बिल)'],
    [`Name of work: ${meta.project}`, '', '', '', '', '', '', '', '', '', `IPC: ${meta.ipcNo ?? ''}`],
    [`Location: ${meta.location ?? ''}`, '', '', '', '', '', '', '', '', '', `Bill date: ${meta.dateBs ? meta.dateBs + ' BS' : ''}${meta.date ? ' (' + meta.date + ' AD)' : ''}`],
    [`Employer: ${meta.client ?? ''}`, '', '', '', '', '', '', '', '', '', `Measurement book no.: ${meta.mbNo ?? ''}`],
    [`Contractor: ${meta.contractor ?? ''}`, '', '', '', '', '', '', '', '', '', `Contract no.: ${meta.contractNo ?? ''}`],
    ['Type the UP-TO-DATE quantity (column G) from the measurement book — "This bill" is worked out. Upload this file back on the progress report page.'],
    ...HEAD,
  ];
  const first = top.length + 1; // first data row (1-based)
  const aoa: any[][] = [...top];
  const work: number[] = [];
  for (const it of items) {
    const r = aoa.length + 1;
    if (it.isHeading) { aoa.push([it.itemNo, it.description]); continue; }
    work.push(r);
    const e = entry.get(it.id);
    const prev = it.prevQty ?? 0;
    aoa.push([
      it.itemNo, it.description, it.unit, it.quantity ?? 0, money ? it.rate ?? 0 : null, money ? { f: `D${r}*E${r}` } : null,
      +(prev + (e?.qty ?? 0)).toFixed(3), money ? { f: `G${r}*E${r}` } : null,
      prev, money ? { f: `I${r}*E${r}` } : null,
      { f: `G${r}-I${r}` }, money ? { f: `K${r}*E${r}` } : null,
      { f: `D${r}-G${r}` }, e?.remarks ?? '', it.id,
    ]);
  }
  const last = aoa.length;
  if (money && work.length) {
    const sum = (c: string) => ({ f: `SUM(${c}${first}:${c}${last})` });
    const t = aoa.length + 1;
    aoa.push([]);
    aoa.push(['', 'Total (excluding VAT)', '', '', '', sum('F'), '', sum('H'), '', sum('J'), '', sum('L')]);
    aoa.push(['', 'VAT @ 13%', '', '', '', { f: `F${t + 1}*0.13` }, '', { f: `H${t + 1}*0.13` }, '', { f: `J${t + 1}*0.13` }, '', { f: `L${t + 1}*0.13` }]);
    aoa.push(['', 'Total including VAT', '', '', '', { f: `F${t + 1}+F${t + 2}` }, '', { f: `H${t + 1}+H${t + 2}` }, '', { f: `J${t + 1}+J${t + 2}` }, '', { f: `L${t + 1}+L${t + 2}` }]);
    aoa.push([]);
    aoa.push(['', 'Price adjustment, provisional sums, advance recovery, retention, income tax and other deductions are worked out by the employer on the bill summary.']);
    aoa.push([]);
    aoa.push(['', 'Contractor', '', '', 'Prepared by', '', '', 'Checked by', '', '', 'Approved by']);
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [8, 60, 8, 12, 12, 15, 13, 15, 13, 15, 13, 15, 12, 24, 38].map((w) => ({ wch: w }));
  ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 13 } }, { s: { r: 5, c: 0 }, e: { r: 5, c: 13 } }];
  // number formats
  const rng = XLSX.utils.decode_range(ws['!ref']!);
  for (let R = first - 1; R <= rng.e.r; R++) for (let C = 3; C <= 12; C++) {
    const cell = ws[XLSX.utils.encode_cell({ r: R, c: C })];
    if (cell && (cell.t === 'n' || cell.f)) { cell.t = 'n'; cell.z = [4, 5, 7, 9, 11].includes(C) ? '#,##0.00' : '#,##0.000'; }
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Running bill');
  return wb;
}

/** reads a running bill file back: up-to-date quantity (column G) and remarks, matched by the ID column */
export async function readRunningBill(file: Blob, items: BillItem[]): Promise<{ entry: BillEntry; matched: number; unknown: number }> {
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null });
  const byId = new Map(items.filter((i) => !i.isHeading).map((i) => [i.id, i]));
  const entry: BillEntry = new Map();
  let matched = 0, unknown = 0;
  const hasId = rows.some((r) => String(r?.[ID_COL] ?? '').startsWith('ID'));
  if (!hasId) throw new Error('This is not a ProcureNepal running bill file (the "ID (do not change)" column is missing). Download the running bill first, fill column G, then upload it.');
  for (const r of rows) {
    const id = String(r?.[ID_COL] ?? '').trim();
    if (!id || id.startsWith('ID')) continue;
    const it = byId.get(id);
    if (!it) { unknown++; continue; }
    matched++;
    const utd = r[UTD_COL] === null || r[UTD_COL] === '' ? null : Number(r[UTD_COL]);
    if (utd !== null && !isFinite(utd)) throw new Error(`Item ${it.itemNo}: up-to-date quantity "${r[UTD_COL]}" is not a number`);
    const qty = utd === null ? 0 : +(utd - (it.prevQty ?? 0)).toFixed(3);
    const remarks = String(r[REM_COL] ?? '').trim();
    if (qty !== 0 || remarks) entry.set(id, { qty, remarks });
  }
  return { entry, matched, unknown };
}
