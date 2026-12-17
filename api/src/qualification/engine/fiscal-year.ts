// =====================================================================
// Nepali fiscal year helpers (FY starts on Shrawan 1 ≈ 16/17 July AD)
// © Cuidado Technology Pvt. Ltd.
// =====================================================================

/** "2081/82" → 2081. Returns null for anything that is not a fiscal year. */
export function fyStart(fy: string | null | undefined): number | null {
  if (!fy) return null;
  const m = String(fy).trim().match(/^(\d{4})\s*[/-]\s*(\d{2,4})$/);
  if (!m) return null;
  const start = Number(m[1]);
  return start >= 2000 && start <= 2200 ? start : null;
}

/** 2081 → "2081/82" */
export function fyLabel(start: number): string {
  return `${start}/${String((start + 1) % 100).padStart(2, '0')}`;
}

/**
 * Fiscal year (BS start year) that contains an AD date.
 * Approximation: the FY changes on 16 July AD (Shrawan 1 is 16 or 17 July).
 */
export function fyStartForDate(d: Date): number {
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const afterShrawan = m > 7 || (m === 7 && day >= 16);
  return afterShrawan ? y + 57 : y + 56;
}

/** Whole months between two dates (b − a), never negative. */
export function monthsBetween(a: Date, b: Date): number {
  const months =
    (b.getUTCFullYear() - a.getUTCFullYear()) * 12 +
    (b.getUTCMonth() - a.getUTCMonth()) +
    (b.getUTCDate() - a.getUTCDate()) / 30;
  return Math.max(0, months);
}

/** Normalise an activity name for matching: lower-case, letters/digits only. */
export function normName(s: string | null | undefined): string {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const UNIT_ALIASES: Record<string, string> = {
  m3: 'm3', cum: 'm3', cumt: 'm3', cubicmeter: 'm3', cubicmetre: 'm3', cu: 'm3',
  m2: 'm2', sqm: 'm2', sqmt: 'm2', squaremeter: 'm2', squaremetre: 'm2',
  cuft: 'cuft', cft: 'cuft', cuft3: 'cuft', sqft: 'sqft', sft: 'sqft',
  m: 'm', rm: 'm', rmt: 'm', mtr: 'm', meter: 'm', metre: 'm', lm: 'm',
  km: 'km', kilometer: 'km', kilometre: 'km',
  mt: 't', t: 't', ton: 't', tons: 't', tonne: 't', tonnes: 't', mton: 't',
  kg: 'kg', kgs: 'kg', kilogram: 'kg',
  no: 'nos', nos: 'nos', number: 'nos', numbers: 'nos', pcs: 'nos', each: 'nos', ea: 'nos',
  l: 'l', ltr: 'l', litre: 'l', liter: 'l',
};

/** Normalise a unit: "Cu.m", "cum", "m³" → "m3"; "MT", "ton" → "t". */
export function normUnit(u: string | null | undefined): string {
  const raw = String(u ?? '')
    .toLowerCase()
    .replace(/³/g, '3')
    .replace(/²/g, '2')
    .replace(/[^a-z0-9]/g, '');
  return UNIT_ALIASES[raw] ?? raw;
}

// ---------------------------------------------------------------- Task 39: key-activity names
// Bidding documents and certificates name the same work differently. Cement concrete is matched by
// GRADE: "M20", "M-20 concrete", "RCC M20", "RCC 1:1.5:3", "1:1.5:3 concrete" are all M20, and a
// requirement of M20 is met by M20 or any HIGHER grade (M25, M30, M35 …) — never a lower one.
// Nominal mixes → grade (IS 456 / Nepal norms practice): 1:1:2 ≈ M25, 1:1.5:3 ≈ M20, 1:2:4 ≈ M15,
// 1:3:6 ≈ M10, 1:4:8 ≈ M7.5. Asphalt/bituminous "concrete" and plum concrete are separate works.
const NOMINAL_MIX: Record<string, number> = { '1:1:2': 25, '1:1.5:3': 20, '1:2:4': 15, '1:3:6': 10, '1:4:8': 7.5 };

/** Grade of cement concrete named in an activity, e.g. "RCC M-25" → 25, "PCC 1:2:4" → 15; null if none. */
export function concreteGrade(name: string | null | undefined): number | null {
  const t = String(name ?? '').toLowerCase();
  const m = t.match(/(?:^|[^a-z0-9])m\s*-?\s*(\d{1,2}(?:\.\d)?)(?![\d.]*\s*(?:mm|m\b|cm|km|meter|metre))/);
  if (m) { const g = Number(m[1]); if (g >= 5 && g <= 80) return g; }
  const r = t.replace(/\s+/g, '').match(/(?:^|[^\d.])1:(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)(?![\d.:])/);
  if (r) { const g = NOMINAL_MIX[`1:${Number(r[1])}:${Number(r[2])}`]; if (g) return g; }
  return null;
}

const ASPHALT = /asphalt|bitumin|\bac\b|\bdbm\b|\bbc\b|premix|black ?top|\bsdbc\b/;
const PLUM = /\bplum\b|\bplumb\b|boulder concrete/;
/** Cement concrete (not asphalt, not plum)? */
function isCementConcrete(n: string, grade: number | null) {
  if (ASPHALT.test(n) || PLUM.test(n)) return false;
  return grade !== null || /\bconcrete\b|\brcc\b|\bpcc\b|\br c c\b|\bp c c\b|\bcement concrete\b/.test(n);
}

/** Groups of names that mean the same work (checked after the concrete rule). */
const SAME_WORK: RegExp[] = [
  /reinforc(?!ed (?:cement )?concrete)|\brebar|\btmt\b|\bhysd\b|steel bars?|bar bending|reinforced steel|\bsteel works?\b|\bm\.?s\.? bars?/,
  ASPHALT,
  PLUM,
  /stone masonry|\brrm\b|random rubble/,
  /brick (?:masonry|work)|\bbrickwork/,
  /gabion/,
  /formwork|shuttering/,
  /excavation|earth ?work|cutting/,
  /sub-?base|\bgsb\b|granular sub/,
  /\bbase course|\bwbm\b|wet mix|\bwmm\b|crusher run/,
  /hdpe pipe|hdp pipe/,
  /\bgi pipe|galvani[sz]ed (?:iron )?pipe/,
  /\bdi pipe|ductile iron/,
];

/** Do two activity names mean the same work? Concrete: by grade (candidate ≥ required). Others:
 *  same synonym group, or one name contains the other (as before). */
export function activityMatches(required: string, candidate: string): boolean {
  const a = normName(required);
  const b = normName(candidate);
  if (!a || !b) return false;
  const ra = String(required).toLowerCase(), cb = String(candidate).toLowerCase();
  const ga = concreteGrade(ra), gb = concreteGrade(cb);
  const ca = isCementConcrete(ra, ga), cc = isCementConcrete(cb, gb);
  if (ca || cc) {
    if (!(ca && cc)) return false;                 // concrete vs something else
    if (ga === null) return true;                  // "Concrete works" (no grade) — any cement concrete
    return gb !== null && gb >= ga;                // M20 needed → M20, M25, M30 … done; never lower or unknown
  }
  for (const g of SAME_WORK) if (g.test(a) && g.test(b)) return true;
  return a === b || b.includes(a) || a.includes(b);
}

/** Task 40: multiply a quantity in `from` by this to get `to` (null = not convertible). */
export function unitFactor(from: string | null | undefined, to: string | null | undefined): number | null {
  const a = normUnit(from), b = normUnit(to);
  if (a === b) return 1;
  const F: Record<string, number> = { 'kg>t': 0.001, 't>kg': 1000, 'cuft>m3': 0.0283168, 'm3>cuft': 35.3147, 'sqft>m2': 0.092903, 'm2>sqft': 10.7639, 'km>m': 1000, 'm>km': 0.001 };
  return F[`${a}>${b}`] ?? null;
}
