import { describe, expect, it } from 'vitest';
import { completionText, confidenceLabel, countdown, lakh, nptTime } from './tender-estimate';

// Task 34: the estimate is computed on the API now (api/src/tender/tender-estimate.spec.ts covers
// the PPMO ratios). These are the web display helpers only.
describe('tender-estimate display helpers', () => {
  it('formats amounts with lakh grouping', () => {
    expect(lakh(600000000)).toBe('60,00,00,000');
    expect(lakh(null)).toBe('—');
  });

  it('labels confidence', () => {
    expect(confidenceLabel('high')).toBe('High confidence');
    expect(confidenceLabel('low')).toBe('Low confidence');
  });

  it('counts down to a deadline', () => {
    const now = Date.parse('2026-12-16T00:00:00Z');
    expect(countdown('2026-12-27T20:00:00Z', now)).toMatchObject({ main: '11 days', sub: '+ 20 h', closed: false });
    expect(countdown('2026-12-16T05:00:00Z', now)).toMatchObject({ main: '5 h', urgent: true });
    expect(countdown('2026-12-15T00:00:00Z', now).closed).toBe(true);
  });

  it('shows Nepal Time (UTC+05:45)', () => {
    expect(nptTime('2026-12-31T06:15:00Z')).toBe('12:00 NPT');
  });

  it('writes the completion period', () => {
    expect(completionText(30)).toBe('30 months');
    expect(completionText(null)).toBe('');
  });
});
