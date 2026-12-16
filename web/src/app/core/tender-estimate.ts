// Task 33: approximates a tender's estimated contract value (excluding VAT) from fields the
// Bid Document Reader has already confirmed on the Tender row — Bid Security amount and the Bid
// Validity period. Never invents a number: returns null unless a real, grounded signal exists.
// Every result is labelled "ESTIMATED / ASSUMED" in the UI and must never be treated as the
// real engineer's estimate — it's a same-order-of-magnitude approximation for triage only.
//
// Source for the ratio (verified against real public Standard Bidding Documents and PPMO's own
// template text, Dec 2026 — see claude/PROGRESS.md Task 33 for the citations):
//   - Every NCB "Procurement of Works" SBD's Instructions to Bidders (ITB 19) sets the Bid
//     Security at "2 to 3% of estimated amount" — a Public Procurement Regulation, 2064
//     requirement, not a discretionary SBD choice. We use the midpoint, 2.5%, since the IFB
//     notice itself rarely states the exact percentage the procuring entity actually used.
//   - The estimated amount an IFB states is conventionally VAT-inclusive (every real IFB sample
//     checked states "the estimated amount ... including VAT"), so the Bid-Security-derived
//     figure is first treated as VAT-inclusive, then divided by 1.13 (13% VAT) to show the
//     excluding-VAT figure, matching how procuring entities themselves present it.
//   - Nepal's standard bid-validity rule ties directly to the same 100-million threshold:
//     90 days for an estimated cost up to NRs 100 million, 120 days beyond it. Bid Validity is
//     used only as a cross-check to raise or lower confidence, never as its own value source.
const BID_SECURITY_PCT = 0.025; // midpoint of the SBD's "2 to 3% of estimated amount" clause
const VAT_RATE = 0.13;
const VALIDITY_THRESHOLD_NPR = 100_000_000; // NRs 100 million — the 90-day / 120-day boundary

export type EstimateConfidence = 'high' | 'medium';

export interface TenderEstimate {
  amountExclVatNPR: number;
  confidence: EstimateConfidence;
  note: string;
}

/** `t` is a Tender row (or any object carrying these two fields) as returned by GET /tenders. */
export function estimateTenderCost(t: { bidSecurityAmount?: number | string | null; bidValidityDays?: number | null }): TenderEstimate | null {
  const bidSecurity = t.bidSecurityAmount != null ? Number(t.bidSecurityAmount) : null;
  if (bidSecurity == null || !isFinite(bidSecurity) || bidSecurity <= 0) return null;

  const inclVat = bidSecurity / BID_SECURITY_PCT;
  const amountExclVatNPR = Math.round(inclVat / (1 + VAT_RATE));

  const validity = t.bidValidityDays ?? null;
  let confidence: EstimateConfidence = 'medium';
  let note = `From Bid Security (${BID_SECURITY_PCT * 100}% of estimated amount, SBD ITB 19) ÷ VAT.`;
  if (validity === 90 || validity === 120) {
    const impliedOver100M = inclVat > VALIDITY_THRESHOLD_NPR;
    const consistent = (validity === 120) === impliedOver100M;
    if (consistent) {
      confidence = 'high';
      note += ` Confirmed by the ${validity}-day bid validity (90 d ↔ ≤ NRs 10 crore, 120 d ↔ above).`;
    } else {
      note += ` Note: the ${validity}-day bid validity suggests the opposite side of the NRs 10 crore threshold — treat this figure cautiously.`;
    }
  }
  return { amountExclVatNPR, confidence, note };
}
