import { estimateFromAmounts, estimateForTender } from './tender-estimate';

// Amounts below are from two real, published PPMO-SBD bidding documents (Dec 2026 research):
// Sunkoshi river training (bid security 12,32,000; bid capacity 41M; similar 18.31M; AACT 68.66M)
// and Pathari WSP (bid security 62,60,000; similar 15,01,70,000). Each signal should land close to
// the same Engineer's estimate if the PPMO guidance-note ratios are applied correctly.
describe('estimateFromAmounts (PPMO SBD ratios)', () => {
  it('returns null when no amount is known', () => {
    expect(estimateFromAmounts({})).toBeNull();
  });

  it('averages Bid Security, Bid Capacity and Similar contract — Sunkoshi document', () => {
    const e = estimateFromAmounts({ bidSecurityNPR: 1_232_000, bidCapacityNPR: 41_000_000, similarNPR: 18_310_000, turnoverNPR: 68_660_000 })!;
    expect(e.signals.map((s) => s.source)).toEqual(['BID_SECURITY', 'BID_CAPACITY', 'SIMILAR_CONTRACT']); // no completion period → no AACT signal
    expect(e.amountExclVatNPR).toBeGreaterThan(45_000_000);
    expect(e.amountExclVatNPR).toBeLessThan(49_000_000);
    expect(e.confidence).toBe('high');
  });

  it('adds the AACT signal once the completion period is known', () => {
    const e = estimateFromAmounts({ bidSecurityNPR: 1_232_000, bidCapacityNPR: 41_000_000, similarNPR: 18_310_000, turnoverNPR: 68_660_000, completionMonths: 12 })!;
    const aact = e.signals.find((s) => s.source === 'TURNOVER')!;
    expect(Math.round(aact.impliedNPR)).toBe(45_773_333); // 68.66M × 1 yr ÷ 1.5
    expect(e.signals.every((s) => s.used)).toBe(true);
  });

  it('uses the 60 % band for similar contracts above NRs 10 crore — Pathari document', () => {
    const e = estimateFromAmounts({ bidSecurityNPR: 6_260_000, similarNPR: 150_170_000 })!;
    const sim = e.signals.find((s) => s.source === 'SIMILAR_CONTRACT')!;
    expect(Math.round(sim.impliedNPR)).toBe(250_283_333);
    expect(e.confidence).toBe('high'); // two independent signals agree within 1 %
  });

  it('sets aside a clearly out-of-line amount', () => {
    const e = estimateFromAmounts({ bidSecurityNPR: 1_232_000, bidCapacityNPR: 41_000_000, similarNPR: 18_310_000, turnoverNPR: 500_000_000, completionMonths: 12 })!;
    expect(e.signals.find((s) => s.source === 'TURNOVER')!.used).toBe(false);
    expect(e.note).toContain('set aside');
  });

  it('is low confidence with a single amount', () => {
    expect(estimateFromAmounts({ bidSecurityNPR: 50_000 })!.confidence).toBe('low');
  });
});

describe('estimateForTender', () => {
  it('prefers the Reader rows over the tender fields', () => {
    const e = estimateForTender(
      { bidSecurityAmount: '999', contractPeriodMonths: null },
      [{ kind: 'BID_SECURITY', data: { amountNPR: 1_232_000 } }, { kind: 'COMPLETION_PERIOD', data: { value: 1, unit: 'year', months: 12 } }],
    )!;
    expect(e.signals[0].statedNPR).toBe(1_232_000);
    expect(e.completionMonths).toBe(12);
  });

  it('falls back to the tender fields when no rows were saved', () => {
    expect(estimateForTender({ reqBidCapacity: '41000000' }, [])!.signals[0].source).toBe('BID_CAPACITY');
  });
});

// Task 43: the amount the IFB states wins; single-envelope works never show more than NRs 2 crore
describe('stated estimate and single-envelope limit (Task 43)', () => {
  it('uses the estimated amount stated in the notice as it is', () => {
    const e = estimateFromAmounts({ statedNPR: 4_567_890, bidSecurityNPR: 140_000 })!;
    expect(e.amountExclVatNPR).toBe(4_567_890);
    expect(e.confidence).toBe('high');
    expect(e.signals[0].source).toBe('STATED');
  });

  it('reads the stated amount from a COST_ESTIMATE row first', () => {
    const e = estimateForTender({ bidSecurityAmount: 140000, envelopeProcedure: 'SINGLE', procurementCategory: 'Works' },
      [{ kind: 'COST_ESTIMATE', data: { amountNPR: 5_000_000 } }])!;
    expect(e.amountExclVatNPR).toBe(5_000_000);
  });

  it('sets aside a bid security implying more than NRs 2 crore on a single-envelope works tender', () => {
    expect(estimateFromAmounts({ bidSecurityNPR: 2_700_000, envelope: 'SINGLE', category: 'Works' })).toBeNull();
    const e = estimateFromAmounts({ bidSecurityNPR: 2_700_000, similarNPR: 4_000_000, envelope: 'SINGLE', category: 'Works' })!;
    expect(e.amountExclVatNPR).toBe(10_000_000);
    expect(e.note).toMatch(/2 crore/);
  });

  it('keeps large amounts for two-envelope tenders, and caps single-envelope goods too (Task 43b)', () => {
    expect(estimateFromAmounts({ bidSecurityNPR: 2_700_000, envelope: 'TWO_ENVELOPE', category: 'Works' })!.amountExclVatNPR).toBe(108_000_000);
    expect(estimateFromAmounts({ bidSecurityNPR: 1_700_000, envelope: 'SINGLE', category: 'Goods' })).toBeNull();
    expect(estimateFromAmounts({ bidSecurityNPR: 300_000, envelope: 'SINGLE', category: 'Goods' })!.amountExclVatNPR).toBe(12_000_000);
  });
});
