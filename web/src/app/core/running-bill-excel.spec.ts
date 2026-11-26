import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { BillItem, readRunningBill, runningBillBook } from './running-bill-excel';

const items: BillItem[] = [
  { id: 'h1', itemNo: '2.1', description: 'CIVIL WORKS', unit: '', isHeading: true, quantity: null, rate: null, prevQty: null },
  { id: 'a', itemNo: '1', description: 'Brick masonry 1:4', unit: 'cum', isHeading: false, quantity: 349.18, rate: 12000, prevQty: 349.18 },
  { id: 'b', itemNo: '2', description: 'Aluminium door', unit: 'Sqm', isHeading: false, quantity: 229.73, rate: 7000, prevQty: 0 },
  { id: 'c', itemNo: '3', description: 'Vinyl flooring', unit: 'Sqm', isHeading: false, quantity: 866.9, rate: 3500, prevQty: 0 },
];

describe('running bill Excel', () => {
  it('writes the Nepal running-bill layout with live formulas and reads the up-to-date quantities back', async () => {
    const wb = runningBillBook({ project: 'Bakulahar MCH', ipcNo: 'IPC-09' }, items, new Map([['b', { qty: 193.191, remarks: 'ground floor' }]]));
    const ws = wb.Sheets['Running bill'];
    const rows: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null });
    const a = rows.findIndex((r) => r[14] === 'a') + 1; // 1-based row of item 1
    expect(ws['G' + a].v).toBe(349.18); // up-to-date = previous + this bill
    expect(ws['K' + a].f).toBe(`G${a}-I${a}`); // this bill worked out in Excel
    expect(ws['F' + a].f).toBe(`D${a}*E${a}`);
    expect(rows.find((r) => r[14] === 'b')![6]).toBe(193.191);
    expect(rows.some((r) => r[1] === 'CIVIL WORKS')).toBe(true);
    // the person corrects item 1 down (MB says 305.113) and enters item 3 from the measurement book
    ws['G' + a] = { t: 'n', v: 305.113 };
    const c = rows.findIndex((r) => r[14] === 'c') + 1;
    ws['G' + c] = { t: 'n', v: 100 };
    ws['N' + c] = { t: 's', v: 'first floor' };
    const blob = new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })]);
    const r = await readRunningBill(blob, items);
    expect(r.matched).toBe(3);
    expect(Object.fromEntries(r.entry)).toEqual({
      a: { qty: -44.067, remarks: '' }, // a correction, as in the real IPC-09
      b: { qty: 193.191, remarks: 'ground floor' },
      c: { qty: 100, remarks: 'first floor' },
    });
  });

  it('refuses a file that is not a ProcureNepal running bill', async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['S.N.', 'Description'], [1, 'x']]), 'S');
    await expect(readRunningBill(new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })]), items)).rejects.toThrow(/not a ProcureNepal running bill/);
  });
});
