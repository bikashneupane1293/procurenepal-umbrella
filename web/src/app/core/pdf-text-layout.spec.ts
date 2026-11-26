import { layoutPage, markRunningHeadersFooters, buildOutline, searchLayouts, exportText, RawTextItem, PageLayout } from './pdf-text-layout';
import { ITB21_PAGE20_FIXTURE } from './itb21-page20.fixture';

// Synthetic pdf.js-shaped item: upright text at (x, baseline y), Helvetica-ish width estimate.
const t = (str: string, x: number, y: number, fs = 10): RawTextItem => ({ str, transform: [fs, 0, 0, fs, x, y], width: str.length * fs * 0.5 });
const A4: [number, number, number, number] = [0, 0, 595.28, 841.89];

describe('pdf-text-layout (Phase 2 dynamic text extractor)', () => {
  describe('real ITB 21 page 20 fixture', () => {
    const page = layoutPage(ITB21_PAGE20_FIXTURE, [0, 0, 595.32, 841.92], 20);

    it('reconstructs the technical-bid checklist as one table block with correct word order', () => {
      const tables = page.blocks.filter((b) => b.kind === 'table');
      expect(tables.length).toBe(1);
      expect(tables[0].text).toContain('Bid Security / Bank Guarantee | Mandatory | PDF');
      expect(tables[0].text).not.toContain('Bid Guarantee Security');
      expect(tables[0].table?.rows.length).toBe(10);
    });

    it('keeps the sentence above the table as its own paragraph, before the table', () => {
      const i = page.blocks.findIndex((b) => b.text === 'The required forms and documents shall be part of technical bids.');
      const ti = page.blocks.findIndex((b) => b.kind === 'table');
      expect(i).toBeGreaterThanOrEqual(0);
      expect(i).toBeLessThan(ti);
    });

    it('does not force a grid on the price-bid table whose header does not split cleanly; its text stays readable', () => {
      expect(page.blocks.filter((b) => b.kind === 'table').some((b) => b.text.includes('Letter of Price Bid'))).toBe(false);
      expect(page.text).toContain('Letter of Price Bid');
      expect(page.text).toContain('Completed Bill of Quantities (BoQ)');
    });

    it('recognises roman-numeral list items and the page number', () => {
      expect(page.blocks.filter((b) => b.kind === 'list-item').map((b) => b.text.split(' ')[0])).toEqual(['iv.', 'v.', 'vi.']);
      expect(page.blocks.find((b) => b.kind === 'page-number')?.text).toBe('Page | 20');
    });

    it('search returns one rectangle per line for a match that wraps', () => {
      const hits = searchLayouts([page], 'single   ENTITY');
      expect(hits.length).toBe(1);
      expect(hits[0].rects.length).toBe(2);
      expect(hits[0].page).toBe(20);
    });

    it('search finds text inside reconstructed table cells with an exact cell rectangle', () => {
      const hits = searchLayouts([page], 'Bid Security / Bank Guarantee');
      expect(hits.length).toBe(1);
      expect(hits[0].approximate).toBe(false);
      expect(hits[0].rects[0][0]).toBeCloseTo(210.29, 1);
    });
  });

  describe('synthetic layouts', () => {
    it('reads a narrow clause-label column beside its paragraph (labels not on paragraph baselines)', () => {
      const items = [
        t('21. Sealing and', 60, 696), t('Marking of Bids', 60, 681),
        t('21.1 Unless otherwise specified the bidder shall submit the bid', 190, 700),
        t('electronically through the e-GP system and no hard copy is', 190, 687.5),
        t('required for the bid security.', 190, 675),
        t('22. Deadline for', 60, 621), t('Submission of Bids', 60, 606),
        t('22.1 Bids must be received by the Employer at the address and', 190, 625),
        t('no later than the date and time specified in the BDS.', 190, 612.5),
      ];
      const p = layoutPage(items, A4, 2);
      expect(p.blocks.map((b) => [b.kind, b.clauseRef])).toEqual([['clause', '21'], ['clause', '21.1'], ['clause', '22'], ['clause', '22.1']]);
      expect(p.blocks[0].text).toBe('21. Sealing and\nMarking of Bids');
    });

    it('reads two prose columns left column first', () => {
      const items: RawTextItem[] = [t('BID DATA SHEET', 60, 760, 16)];
      for (let i = 0; i < 8; i++) {
        items.push(t(`left column line ${i} with words to fill it`, 60, 720 - i * 13));
        items.push(t(`right column line ${i} with words to fill it`, 315, 720 - i * 13));
      }
      const p = layoutPage(items, A4, 1);
      expect(p.columns).toBe(2);
      expect(p.blocks[0].kind).toBe('heading');
      expect(p.text.indexOf('left column line 7')).toBeLessThan(p.text.indexOf('right column line 0'));
    });

    it('reads a grid row by row, cells separated by tabs', () => {
      const cols = [60, 220, 340, 450];
      const rows = [['Activity', 'Unit', 'Quantity', 'Remarks'], ['Excavation in soil', 'cum', '1,250', 'Manual'], ['PCC M15', 'cum', '95', '-']];
      const items = rows.flatMap((r, ri) => r.map((c, ci) => t(c, cols[ci], 740 - ri * 20)));
      const p = layoutPage(items, A4, 3);
      expect(p.text).toContain('Excavation in soil\tcum\t1,250\tManual');
      expect(p.text).toContain('PCC M15\tcum\t95\t-');
      expect(p.blocks.some((b) => b.kind === 'heading')).toBe(false);
    });

    it('flags rotated text, textless pages and undecodable glyphs instead of hiding them', () => {
      const rotated = layoutPage([t('Body text here.', 60, 700), { str: 'DRAFT COPY', transform: [28, 28, -28, 28, 300, 400], width: 200 }], A4);
      const rb = rotated.blocks.find((b) => b.kind === 'rotated');
      expect(rb?.text).toBe('DRAFT COPY');
      expect(rb!.confidence).toBeLessThan(1);

      const empty = layoutPage([], A4, 5);
      expect(empty.textless).toBe(true);
      expect(empty.warnings.join(' ')).toMatch(/No selectable text/);

      const garbled = layoutPage([t(' ', 60, 700)], A4);
      expect(garbled.blocks[0].confidence).toBeLessThan(0.5);
      expect(garbled.blocks[0].warnings.length).toBeGreaterThan(0);
    });

    it('ignores text runs painted twice (fake bold)', () => {
      const p = layoutPage([t('Bid Security', 60, 700), t('Bid Security', 60.2, 700.1), t('Bid Security', 60.3, 699.9)], A4);
      expect(p.text).toBe('Bid Security');
    });

    it('marks running headers/footers across pages and leaves them out of the text export', () => {
      const pages: PageLayout[] = [1, 2, 3, 4].map((n) =>
        layoutPage([t('Section I - Instructions to Bidders', 60, 812, 8), t(`Clause text on page ${n}.`, 60, 700), t('Standard Bidding Document', 60, 30, 8), t(`Page | ${n}`, 480, 30, 8)], A4, n),
      );
      markRunningHeadersFooters(pages);
      expect(pages[2].blocks.map((b) => b.kind)).toEqual(['header', 'paragraph', 'footer', 'page-number']);
      const txt = exportText(pages);
      expect(txt).toContain('Clause text on page 3.');
      expect(txt).not.toContain('Standard Bidding Document');
      expect(exportText(pages, { includeFurniture: true })).toContain('Standard Bidding Document');
    });

    it('builds an outline of headings, clauses (≤ level 2) and tables', () => {
      const p = layoutPage([
        t('SECTION II - BID DATA SHEET', 60, 780, 14),
        t('21. Sealing and Marking of Bids', 60, 740),
        t('21.1 The bidder shall submit the bid electronically.', 60, 720),
        t('21.1.1 Deeper sub clause text.', 60, 700),
      ], A4, 7);
      const o = buildOutline([p]);
      expect(o.map((e) => e.ref ?? e.kind)).toEqual(['heading', '21', '21.1']);
      expect(o[1].page).toBe(7);
    });

    it('does not mistake durations for clause numbers', () => {
      const p = layoutPage([t('30 days from the bid submission deadline.', 60, 700)], A4);
      expect(p.blocks[0].kind).toBe('paragraph');
    });
  });
});
