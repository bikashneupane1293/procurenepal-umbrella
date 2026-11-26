import { fileSize, guessKind } from './tender-files';
import { daysLeftNpt } from './egp-dates';

describe('tender files (Task 18)', () => {
  it('guesses the document type from the file name', () => {
    expect(guessKind('3500056025_NCB - Merged Bidding Document.pdf')).toBe('BIDDING_DOCUMENT');
    expect(guessKind('BOQ-017caa96-r1.pdf')).toBe('BOQ');
    expect(guessKind('Addendum No 2.pdf')).toBe('ADDENDUM');
    expect(guessKind('IFB notice gorkhapatra.pdf')).toBe('NOTICE');
    expect(guessKind('Letter of Intent.pdf')).toBe('RESULT');
    expect(guessKind('scan001.pdf')).toBe('BIDDING_DOCUMENT');
  });

  it('formats sizes', () => {
    expect(fileSize(37584)).toBe('37 KB');
    expect(fileSize(1269842)).toBe('1.2 MB');
    expect(fileSize(null)).toBe('');
  });

  it('counts e-GP deadlines in Nepal calendar days', () => {
    const deadline = '2026-12-12T06:15:00+00:00'; // 12:00 NPT, 12 Dec
    expect(daysLeftNpt(deadline, new Date('2026-11-21T17:00:00Z'))).toBe('21 days left'); // 22:45 NPT, 21 Nov
    expect(daysLeftNpt(deadline, new Date('2026-12-11T18:30:00Z'))).toBe('closes today'); // 00:15 NPT, 12 Dec
    expect(daysLeftNpt(deadline, new Date('2026-12-11T10:00:00Z'))).toBe('1 day left');
    expect(daysLeftNpt(deadline, new Date('2026-12-12T07:00:00Z'))).toBe('closed');
    expect(daysLeftNpt(null)).toBe('');
  });
});
