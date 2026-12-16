import { describe, it, expect } from 'vitest';
import { estimateTenderCost } from './tender-estimate';

// Task 33 (Dec 16): verifies the Bid-Security-derived estimate and its bid-validity confidence
// cross-check. NOTE: as with pdf-requirements.spec.ts this round, `npx vitest run` itself fails on
// this device from the pre-existing "Cannot find native binding ... @rolldown/binding-wasm32-wasi"
// npm optional-dependency bug (unrelated to this code) — verified instead via a one-off `npx tsx`
// smoke script against these exact cases, all five of which produced the expected output. See
// claude/PROGRESS.md Task 33 for the smoke-test output and the formula's sourcing.
describe('estimateTenderCost', () => {
  it('returns null with no Bid Security on record', () => {
    expect(estimateTenderCost({ bidSecurityAmount: null, bidValidityDays: 90 })).toBeNull();
  });

  it('computes a medium-confidence estimate from Bid Security alone', () => {
    const est = estimateTenderCost({ bidSecurityAmount: 50000, bidValidityDays: null });
    expect(est?.amountExclVatNPR).toBe(1769912);
    expect(est?.confidence).toBe('medium');
  });

  it('raises confidence to high when the 90/120-day bid validity agrees with the threshold', () => {
    const under = estimateTenderCost({ bidSecurityAmount: 50000, bidValidityDays: 90 }); // ≤ 10 crore
    expect(under?.confidence).toBe('high');
    const over = estimateTenderCost({ bidSecurityAmount: 5000000, bidValidityDays: 120 }); // > 10 crore
    expect(over?.confidence).toBe('high');
  });

  it('keeps medium confidence and flags a note when bid validity disagrees with the threshold', () => {
    const est = estimateTenderCost({ bidSecurityAmount: 50000, bidValidityDays: 120 });
    expect(est?.confidence).toBe('medium');
    expect(est?.note).toContain('opposite side');
  });
});
