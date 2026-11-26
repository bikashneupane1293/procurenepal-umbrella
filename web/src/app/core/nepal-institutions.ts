// Nepal banks and financial institutions for bank-name suggestion lists (free text still allowed).
// Source: ShareSansar company list (https://www.sharesansar.com/company-list), read 2026-11-24.
// Insurers are in api/src/common/nepal-institutions.ts (sent to the page with the Insurance register).

export const NEPAL_COMMERCIAL_BANKS = [
  'Agricultural Development Bank Limited', 'Citizens Bank International Limited', 'Everest Bank Limited', 'Global IME Bank Limited',
  'Himalayan Bank Limited', 'Kumari Bank Limited', 'Laxmi Sunrise Bank Limited', 'Machhapuchchhre Bank Limited', 'Nabil Bank Limited',
  'Nepal Bank Limited', 'Nepal Investment Mega Bank Limited', 'Nepal SBI Bank Limited', 'NIC Asia Bank Limited', 'NMB Bank Limited',
  'Prabhu Bank Limited', 'Prime Commercial Bank Limited', 'Rastriya Banijya Bank Limited', 'Sanima Bank Limited', 'Siddhartha Bank Limited',
  'Standard Chartered Bank Nepal Limited',
];
export const NEPAL_DEVELOPMENT_BANKS = [
  'Corporate Development Bank Limited', 'Excel Development Bank Limited', 'Garima Bikas Bank Limited', 'Green Development Bank Limited',
  'Jyoti Bikash Bank Limited', 'Kamana Sewa Bikas Bank Limited', 'Karnali Development Bank Limited', 'Lumbini Bikas Bank Limited',
  'Mahalaxmi Bikas Bank Limited', 'Miteri Development Bank Limited', 'Muktinath Bikas Bank Limited', 'Narayani Development Bank Limited',
  'Salapa Bikas Bank Limited', 'Saptakoshi Development Bank Limited', 'Shangrila Development Bank Limited', 'Shine Resunga Development Bank Limited',
  'Sindhu Bikas Bank Limited',
];
export const NEPAL_FINANCE_COMPANIES = [
  'Best Finance Company Limited', 'Capital Merchant Banking & Finance Limited', 'Central Finance Limited', 'Goodwill Finance Company Limited',
  'Guheswori Merchant Banking & Finance Limited', 'Gurkhas Finance Limited', 'ICFC Finance Limited', 'Janaki Finance Company Limited',
  'Manjushree Finance Limited', 'Multipurpose Finance Company Limited', 'Nepal Finance Limited', 'Pokhara Finance Limited',
  'Progressive Finance Limited', 'Reliance Finance Limited', 'Shree Investment Finance Company Limited',
];
/** for a datalist: commercial banks first (they issue most guarantees) */
export const NEPAL_BANKS = [...NEPAL_COMMERCIAL_BANKS, ...NEPAL_DEVELOPMENT_BANKS, ...NEPAL_FINANCE_COMPANIES];
