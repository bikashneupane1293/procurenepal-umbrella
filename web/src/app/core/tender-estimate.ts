// Display helpers for the ESTIMATED / ASSUMED tender cost (Task 34). The estimate itself is now
// worked out on the API (api/src/tender/tender-estimate.ts) from every qualification amount the
// Reader saved — Bid Security, Bid Capacity, Similar contract and AACT — using the PPMO SBD
// guidance-note ratios, and arrives on each tender as `t.estimate`. This file only formats it.
// © Cuidado Technology Pvt. Ltd.

export type EstimateConfidence = 'high' | 'medium' | 'low';

export interface EstimateSignal {
  source: 'BID_SECURITY' | 'BID_CAPACITY' | 'SIMILAR_CONTRACT' | 'TURNOVER';
  label: string;
  statedNPR: number;
  impliedNPR: number;
  lowNPR: number;
  highNPR: number;
  rule: string;
  used: boolean;
}

export interface TenderEstimate {
  amountExclVatNPR: number;
  lowNPR: number;
  highNPR: number;
  confidence: EstimateConfidence;
  completionMonths: number | null;
  signals: EstimateSignal[];
  note: string;
}

export function confidenceLabel(c: EstimateConfidence | null | undefined): string {
  return c === 'high' ? 'High confidence' : c === 'medium' ? 'Medium confidence' : c === 'low' ? 'Low confidence' : '';
}

/** Nepali lakh grouping: 60,00,00,000 */
export function lakh(n: number | string | null | undefined): string {
  if (n == null || n === '') return '—';
  const v = Number(n);
  return Number.isFinite(v) ? Math.round(v).toLocaleString('en-IN') : '—';
}

/** "11 days" / "+ 20 h" style countdown to a deadline (real elapsed time, so time zones don't matter). */
export function countdown(iso: string | null | undefined, now = Date.now()): { main: string; sub: string; closed: boolean; urgent: boolean } {
  if (!iso) return { main: '—', sub: '', closed: false, urgent: false };
  const diff = new Date(iso).getTime() - now;
  if (!Number.isFinite(diff)) return { main: '—', sub: '', closed: false, urgent: false };
  if (diff <= 0) return { main: 'Closed', sub: '', closed: true, urgent: false };
  const days = Math.floor(diff / 86_400_000);
  const hours = Math.floor((diff % 86_400_000) / 3_600_000);
  if (days === 0) return { main: `${hours} h`, sub: 'closes today', closed: false, urgent: true };
  return { main: `${days} ${days === 1 ? 'day' : 'days'}`, sub: `+ ${hours} h`, closed: false, urgent: days < 3 };
}

/** Deadline time of day in Nepal Time (fixed UTC+05:45, no DST). */
export function nptTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(new Date(iso).getTime() + 345 * 60_000);
  if (isNaN(d.getTime())) return '';
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} NPT`;
}

export function completionText(months: number | null | undefined): string {
  const m = Number(months);
  if (!Number.isFinite(m) || m <= 0) return '';
  return `${Math.round(m)} month${Math.round(m) === 1 ? '' : 's'}`;
}
