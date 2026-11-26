// Nepal banks and insurers for suggestion lists (free text still allowed).
// Source: ShareSansar company list (https://www.sharesansar.com/company-list), read 2026-11-24.
// Keep in step with web/src/app/core/nepal-institutions.ts.

export const NEPAL_LIFE_INSURERS = [
  'Rastriya Jeewan Beema Company Limited', 'National Life Insurance Company Limited', 'Nepal Life Insurance Company Limited',
  'Life Insurance Corporation Nepal Limited', 'Asian Life Insurance Company Limited', 'IME Life Insurance Company Limited',
  'Reliable Nepal Life Insurance Limited', 'Sun Nepal Life Insurance Company Limited', 'Citizen Life Insurance Company Limited',
  'SuryaJyoti Life Insurance Company Limited', 'Himalayan Life Insurance Limited', 'Sanima Reliance Life Insurance Limited',
  'Prabhu Mahalaxmi Life Insurance Company Limited', 'Crest Micro Life Insurance Limited', 'Guardian Micro Life Insurance Limited',
];

/** non-life (general) insurers — these write contractor's all risk, third party and workmen's compensation cover */
export const NEPAL_NONLIFE_INSURERS = [
  'Nepal Insurance Company Limited', 'Neco Insurance Limited', 'Shikhar Insurance Company Limited', 'NLG Insurance Company Limited',
  'Rastriya Beema Company Limited', 'Prabhu Insurance Company Limited', 'Himalayan Everest Insurance Limited', 'Sanima GIC Insurance Limited',
  'Siddhartha Premier Insurance Limited', 'Sagarmatha Lumbini Insurance Company Limited', 'IGI Prudential Insurance Limited',
  'United Ajod Insurance Limited', 'Nepal Micro Insurance Company Limited',
];

/** non-life first: a project's policies are almost always general insurance */
export const NEPAL_INSURERS = [...NEPAL_NONLIFE_INSURERS, ...NEPAL_LIFE_INSURERS];
