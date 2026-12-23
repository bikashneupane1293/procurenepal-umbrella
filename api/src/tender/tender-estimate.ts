// ESTIMATED / ASSUMED cost of a tender, worked back from the qualification amounts its own
// bidding document states (Task 34, replaces Task 33's Bid-Security-only web formula).
//
// Every PPMO Standard Bidding Document for Works sets these amounts FROM the Engineer's estimate
// (V, without VAT and contingencies but including provisional sums), using the guidance notes
// printed in the SBD itself (Section III, Evaluation and Qualification Criteria). Each stated
// amount can therefore be turned back into an estimate of V. We do that for every amount the
// Reader found, drop any that clearly disagrees with the others, and average the rest.
//
//   Bid Security (ITB 19, PPR 2064)        2–3 % of the estimated amount          V ≈ BS ÷ 2.5 %
//   Bid Capacity (EQC 2.3.4, note 9)       80–100 % of the Engineer's estimate    V ≈ BC ÷ 90 %
//   Similar contract (EQC 2.4.2(a),        40 % of estimated value up to NRs 100M V ≈ S ÷ 40 %
//     notes 13 and 14)                     60 % above NRs 100M                    V ≈ S ÷ 60 %
//   AACT (EQC 2.3.2, note 3)               normally ≥ 1.5 × V/T (T = years, ≥ 1;  V ≈ AACT × T ÷ 1.5
//                                          the 1.5 may be reduced to 1)
//
// Source: ppmo.gov.np SBD "Procurement of Works, NCB, Single-Stage Two-Envelope" (and the same
// notes in real published SBDs on bolpatra.gov.np). It is an approximation for triage, never the
// procuring entity's actual estimate — the UI always labels it ESTIMATED / ASSUMED.
// © Cuidado Technology Pvt. Ltd.

export type EstimateSource = 'STATED' | 'BID_SECURITY' | 'BID_CAPACITY' | 'SIMILAR_CONTRACT' | 'TURNOVER';
export type EstimateConfidence = 'high' | 'medium' | 'low';

export interface EstimateSignal {
  source: EstimateSource;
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

export interface EstimateInput {
  /** Task 43: the amount the IFB itself states ("The estimated amount for the works is NRs …") */
  statedNPR?: number | null;
  /** Task 43: 'SINGLE' → the estimate can't be above SINGLE_ENVELOPE_MAX_NPR (any category) */
  envelope?: string | null;
  category?: string | null;
  bidSecurityNPR?: number | null;
  bidCapacityNPR?: number | null;
  similarNPR?: number | null;
  turnoverNPR?: number | null;
  completionMonths?: number | null;
}

const M100 = 100_000_000;
/** Task 43: single-stage single-envelope tenders (all categories, Task 43b) are used for estimates up to NRs 2 crore (Bikash, Dec 23:
 *  "Single Envelope Tenders estimated cost above NRs 2 crore … is error"). A worked-back amount above
 *  this for such a tender means an amount was mis-read (usually the bid security ×10), so it is set aside. */
export const SINGLE_ENVELOPE_MAX_NPR = 20_000_000;
const OUTLIER_RATIO = 1.6; // a signal more than 60 % away from the median is set aside

const pos = (v: unknown): number | null => {
  const n = v == null || v === '' ? NaN : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

export function estimateFromAmounts(input: EstimateInput): TenderEstimate | null {
  // Task 43b: every single-envelope tender (works, goods, services) is estimated at NRs 2 crore or less
  const singleWorks = /single/i.test(input.envelope ?? '');
  const stated = pos(input.statedNPR);
  if (stated && !(singleWorks && stated > SINGLE_ENVELOPE_MAX_NPR * 1.05)) {
    return {
      amountExclVatNPR: Math.round(stated), lowNPR: Math.round(stated), highNPR: Math.round(stated), confidence: 'high',
      completionMonths: pos(input.completionMonths),
      signals: [{ source: 'STATED', label: 'Stated in the notice', statedNPR: stated, impliedNPR: stated, lowNPR: stated, highNPR: stated,
        rule: 'The IFB states the estimated amount (without VAT and contingency, including PS) — taken as it is', used: true }],
      note: 'Estimated amount as stated in the invitation for bids (without VAT and contingency).',
    };
  }
  const signals: EstimateSignal[] = [];
  const bs = pos(input.bidSecurityNPR);
  if (bs) signals.push({
    source: 'BID_SECURITY', label: 'Bid Security', statedNPR: bs, impliedNPR: bs / 0.025, lowNPR: bs / 0.03, highNPR: bs / 0.02,
    rule: 'Bid security is 2–3 % of the estimated amount (PPR 2064, SBD ITB 19) → ÷ 2.5 %', used: true,
  });
  const bc = pos(input.bidCapacityNPR);
  if (bc) signals.push({
    source: 'BID_CAPACITY', label: 'Bid Capacity', statedNPR: bc, impliedNPR: bc / 0.9, lowNPR: bc, highNPR: bc / 0.8,
    rule: 'Required bid capacity is 80–100 % of the Engineer\'s estimate (SBD EQC 2.3.4, note 9) → ÷ 90 %', used: true,
  });
  const sim = pos(input.similarNPR);
  if (sim) {
    const v40 = sim / 0.4, v60 = sim / 0.6;
    const implied = v40 <= M100 ? v40 : v60 > M100 ? v60 : M100;
    const rule = v40 <= M100
      ? 'Similar contract is 40 % of the estimated value for works up to NRs 10 crore (SBD EQC 2.4.2(a), note 13) → ÷ 40 %'
      : v60 > M100
        ? 'Similar contract is 60 % of the estimated value for works above NRs 10 crore (SBD EQC 2.4.2(a), note 14) → ÷ 60 %'
        : 'Similar contract falls between the 40 % and 60 % bands (SBD EQC 2.4.2(a)) → about NRs 10 crore';
    signals.push({ source: 'SIMILAR_CONTRACT', label: 'Similar contract', statedNPR: sim, impliedNPR: implied, lowNPR: implied, highNPR: implied, rule, used: true });
  }
  const aact = pos(input.turnoverNPR);
  const months = pos(input.completionMonths);
  if (aact && months) {
    const T = Math.max(1, months / 12);
    signals.push({
      source: 'TURNOVER', label: 'Average annual construction turnover', statedNPR: aact, impliedNPR: (aact * T) / 1.5, lowNPR: (aact * T) / 1.5, highNPR: aact * T,
      rule: `AACT is normally ≥ 1.5 × V/T (SBD EQC 2.3.2, note 3), T = ${T.toFixed(2).replace(/\.?0+$/, '')} yr → AACT × T ÷ 1.5`, used: true,
    });
  }
  if (!signals.length) return null;

  // Task 43: single-envelope works — anything implying more than NRs 2 crore is a mis-read amount
  let capped: string[] = [];
  if (singleWorks) {
    capped = signals.filter((s) => s.impliedNPR > SINGLE_ENVELOPE_MAX_NPR * 1.05).map((s) => s.label);
    signals.splice(0, signals.length, ...signals.filter((s) => s.impliedNPR <= SINGLE_ENVELOPE_MAX_NPR * 1.05));
    for (const s of signals) s.highNPR = Math.min(s.highNPR, SINGLE_ENVELOPE_MAX_NPR);
    if (!signals.length) return null;
  }

  // Set aside a clear outlier (a mis-read amount, a non-standard multiplier) when 3+ signals exist.
  if (signals.length >= 3) {
    const sorted = signals.map((s) => s.impliedNPR).sort((a, b) => a - b);
    const mid = sorted.length / 2;
    const median = sorted.length % 2 ? sorted[Math.floor(mid)] : (sorted[mid - 1] + sorted[mid]) / 2;
    for (const s of signals) {
      const r = s.impliedNPR / median;
      if (r > OUTLIER_RATIO || r < 1 / OUTLIER_RATIO) s.used = false;
    }
    if (!signals.some((s) => s.used)) for (const s of signals) s.used = true;
  }
  const used = signals.filter((s) => s.used);
  const avg = used.reduce((a, s) => a + s.impliedNPR, 0) / used.length;
  const spread = Math.max(...used.map((s) => s.impliedNPR)) / Math.min(...used.map((s) => s.impliedNPR));
  const confidence: EstimateConfidence =
    (used.length >= 3 && spread <= 1.35) || (used.length === 2 && spread <= 1.15) ? 'high'
      : used.length >= 2 && spread <= 1.6 ? 'medium' : 'low';

  const setAside = signals.filter((s) => !s.used).map((s) => s.label);
  const note = `Average of ${used.length} PPMO-rule estimate${used.length === 1 ? '' : 's'} (${used.map((s) => s.label).join(', ')})` +
    (setAside.length ? `; set aside as out of line: ${setAside.join(', ')}` : '') +
    (capped.length ? `; set aside ${capped.join(', ')} — it implies more than NRs 2 crore, the single-envelope limit` : '') +
    (used.length === 1 ? '. Only one amount was found, so treat this as a rough guide.' : '.');
  return {
    amountExclVatNPR: Math.round(avg),
    lowNPR: Math.round(Math.min(...used.map((s) => s.lowNPR))),
    highNPR: Math.round(Math.max(...used.map((s) => s.highNPR))),
    confidence,
    completionMonths: months,
    signals,
    note,
  };
}

/** Pick the amounts for one tender: the Reader's saved requirement rows first, then the tender's own fields. */
export function estimateForTender(
  t: { bidSecurityAmount?: any; reqBidCapacity?: any; reqSimilarValue?: any; reqTurnover?: any; contractPeriodMonths?: any; boqAmount?: any;
    envelopeProcedure?: string | null; procurementCategory?: string | null },
  rows: { kind: string; data: any }[] = [],
): TenderEstimate | null {
  const fromRow = (kind: string, key = 'amountNPR') => {
    for (const r of rows) if (r.kind === kind && r.data && typeof r.data === 'object' && pos((r.data as any)[key])) return pos((r.data as any)[key]);
    return null;
  };
  return estimateFromAmounts({
    statedNPR: fromRow('COST_ESTIMATE') ?? pos(t.boqAmount),
    envelope: t.envelopeProcedure ?? null,
    category: t.procurementCategory ?? null,
    bidSecurityNPR: fromRow('BID_SECURITY') ?? pos(t.bidSecurityAmount),
    bidCapacityNPR: fromRow('BID_CAPACITY') ?? pos(t.reqBidCapacity),
    similarNPR: fromRow('SIMILAR_CONTRACT') ?? pos(t.reqSimilarValue),
    turnoverNPR: fromRow('TURNOVER') ?? pos(t.reqTurnover),
    completionMonths: fromRow('COMPLETION_PERIOD', 'months') ?? pos(t.contractPeriodMonths),
  });
}

export const ESTIMATE_KINDS = ['COST_ESTIMATE', 'BID_SECURITY', 'BID_CAPACITY', 'SIMILAR_CONTRACT', 'TURNOVER', 'COMPLETION_PERIOD'];
