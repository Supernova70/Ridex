/** Locale data comes from Intl/CLDR; one grammar, no translated regex sets. */
import { DISTANCE_UNITS } from './distance-units.ts';
import { CLOCK_PERIODS } from './clock-periods.ts';
const DIGIT_ZEROS = [48, 1632, 1776, 1984, 2406, 2534, 2662, 2790, 2918, 3046, 3174, 3302, 3430, 3558, 3664, 3792, 3872, 4160, 4240, 6112, 6160, 6470, 6608, 6784, 6800, 6992, 7088, 7232, 7248, 42528, 43216, 43264, 43472, 43504, 43600, 44016, 65296, 66720, 68912, 69734, 69872, 69942, 70096, 70384, 70736, 70864, 71248, 71360, 71472, 71904, 72016, 72784, 73040, 73120, 73552, 92768, 92864, 93008, 120782, 120792, 120802, 120812, 120822, 123200, 123632, 124144, 125264, 130032] as const;
export function normalizeDigits(text: string): string {
  // Latin-1 includes the field separator (·) but no decimal digits beyond 0–9.
  if (!/[\u0100-\uffff]/.test(text)) return text;
  return text.replace(/\p{Decimal_Number}/gu, digit => {
    const code = digit.codePointAt(0)!;
    const zero = DIGIT_ZEROS.find(base => code >= base && code <= base + 9);
    return zero === undefined ? digit : String(code - zero);
  });
}
function normalizedUnit(unit: string): string {
  return unit.normalize('NFKC').toLowerCase().replace(/[.\s\u200e\u200f\u061c]/g, '');
}
const DISTANCE_FACTORS = new Map<string, number>([
  ...DISTANCE_UNITS,
  ['m',1],['km',1000],['mi',1609.344],['ft',0.3048],
  ['किमी',1000],['કિમી',1000],['मीटर',1],['મીટર',1],
]);
/** null means missing/invalid, distinct from a real zero metres. */
export function readDistanceM(text: string, _locale?: string): number | null {
  const units = DISTANCE_FACTORS;
  const clean = normalizeDigits(text).normalize('NFKC').replace(/[\u200e\u200f\u061c]/g,'');
  const grammar = /(?<![\p{L}\p{N}.,+\-])([0-9]+(?:[.,\u066b\u066c'’ ]+[0-9]+)*)\s*([\p{L}\p{M}.]+)/gu;
  for (const match of clean.matchAll(grammar)) {
    const factor = units.get(normalizedUnit(match[2]));
    if (factor === undefined) continue;
    let number = match[1].replace(/\u066b/g,'.').replace(/\u066c/g,',');
    if (/[ '’]/.test(number)) {
      if (!/^\d{1,3}(?:[ '’]\d{3})+(?:[.,]\d{1,2})?$/.test(number)) return null;
      number = number.replace(/[ '’]/g,'');
    }
    // Grouping needs exactly three digits; decimal separators need one/two.
    if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(number)) number = number.replace(/,/g,'');
    else if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(number)) number = number.replace(/\./g,'').replace(',','.');
    else if (/^\d+(?:[.,]\d{1,2})?$/.test(number)) number = number.replace(',','.');
    else return null;
    const value = Number(number) * factor;
    if (!Number.isFinite(value) || value < 0 || value > 99999) return null;
    return Math.round(value);
  }
  return null;
}

const PERIODS = new Map(CLOCK_PERIODS);
export function readClockEta(text: string, nowMs: number, _locale?: string): number | undefined {
  const clean = normalizeDigits(text).normalize('NFKC').toLowerCase();
  const match = clean.match(/(?<![\d:])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])/u);
  if (!match) return undefined;
  let hour = Number(match[1]);
  const words = clean.match(/[\p{L}\p{M}.]+/gu) ?? [];
  const found = new Set<'am'|'pm'>();
  for (let i=0; i<words.length; i++) {
    for (let count=1;count<=3 && i+count<=words.length;count++) {
      const marker=words.slice(i,i+count).join('').replace(/\./g,'');
      const period=PERIODS.get(marker);
      if(period) found.add(period);
    }
  }
  if (found.size > 1 || (found.size && (hour<1 || hour>12))) return undefined;
  if (found.size) hour = hour % 12 + (found.has('pm') ? 12 : 0);
  const result = new Date(nowMs);
  result.setHours(hour,Number(match[2]),0,0);
  if (result.getTime() < nowMs - 60_000) result.setDate(result.getDate()+1);
  return result.getTime();
}
