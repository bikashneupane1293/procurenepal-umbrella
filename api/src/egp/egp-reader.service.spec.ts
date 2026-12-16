import { pickBiddingDoc } from './egp-reader.service';

// Task 35: which e-GP document the auto-reader downloads.
describe('pickBiddingDoc', () => {
  const doc = (kind: string, title: string) => ({ id: title, kind, egpKind: kind, title, sizeBytes: 1, sha256: null, url: 'https://x/' + title });
  it('prefers a real bid document over e-GP\'s generated merged one', () => {
    expect(pickBiddingDoc([doc('BIDDING_DOCUMENT', 'Merged Bidding Document'), doc('BIDDING_DOCUMENT', 'Bid Document'), doc('BOQ', 'BOQ')])!.title).toBe('Bid Document');
  });
  it('falls back to the merged document, then the notice', () => {
    expect(pickBiddingDoc([doc('BIDDING_DOCUMENT', 'Merged Bidding Document')])!.title).toBe('Merged Bidding Document');
    expect(pickBiddingDoc([doc('NOTICE', 'IFB notice'), doc('BOQ', 'BOQ')])!.title).toBe('IFB notice');
  });
  it('returns null when there is nothing to read', () => {
    expect(pickBiddingDoc([doc('BOQ', 'BOQ')])).toBeNull();
  });
});
