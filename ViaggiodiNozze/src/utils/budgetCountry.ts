import { buildDisplayLedger, displayPayment, type DisplayExpense } from './budgetDisplay';
import { resolveReliableIataTimeZone, resolveUnambiguousPlaceTimeZone } from './reliableTimeZone';

export interface CountryExpense extends DisplayExpense {
  date?: string;
  countryReferenceDate?: string | null;
  source?: 'standalone' | 'shopping';
  rawItem?: {
    countryCode?: string; location?: string; address?: string; luogo?: string;
    timeZone?: string; type?: string;
    departureIata?: string; departureLocation?: string; departureTimeZone?: string;
    arrivalIata?: string; arrivalLocation?: string; arrivalTimeZone?: string;
    dropoffLocation?: string; dropoffTimeZone?: string;
    layover?: { iata?: string; airport?: string };
  };
}

const NAMES = new Intl.DisplayNames(['it'], { type: 'region', fallback: 'none' });
const ZONES: Record<string, string> = {
  'Europe/Rome': 'IT', 'Europe/Paris': 'FR', 'Europe/London': 'GB', 'Europe/Amsterdam': 'NL',
  'Europe/Madrid': 'ES', 'Europe/Berlin': 'DE', 'Europe/Lisbon': 'PT',
  'Pacific/Auckland': 'NZ', 'Pacific/Chatham': 'NZ', 'Pacific/Rarotonga': 'CK',
  'Asia/Shanghai': 'CN', 'Asia/Manila': 'PH', 'Asia/Taipei': 'TW', 'Asia/Singapore': 'SG',
  'Asia/Tokyo': 'JP', 'Asia/Bangkok': 'TH', 'Asia/Hong_Kong': 'HK', 'Asia/Dubai': 'AE', 'Asia/Qatar': 'QA',
};
const HISTORY: [string, string, string][] = [
  ['2026-11-28', '2026-11-28', 'IT'],
  ['2026-11-30', '2026-11-30', 'CN'],
  ['2026-12-02', '2026-12-14', 'NZ'],
  ['2026-12-16', '2026-12-27', 'AU'],
  ['2026-12-29', '2027-01-08', 'PH'],
];
// These days have legs in more than one country. Never infer a country from the date alone.
const BORDER_DAYS = new Set(['2026-11-29', '2026-12-01', '2026-12-15', '2026-12-28', '2027-01-09', '2027-01-10']);
const COUNTRY_NAMES: [RegExp, string][] = [
  [/\b(?:new zealand|nuova zelanda)\b/, 'NZ'], [/\baustralia\b/, 'AU'],
  [/\b(?:filippine|philippines)\b/, 'PH'], [/\b(?:italia|italy)\b/, 'IT'],
  [/\b(?:cina|china)\b/, 'CN'], [/\btaiwan\b/, 'TW'],
  [/\b(?:francia|france)\b/, 'FR'], [/\b(?:spagna|spain)\b/, 'ES'],
  [/\b(?:portogallo|portugal)\b/, 'PT'], [/\b(?:germania|germany)\b/, 'DE'],
];
const code = (v?: string) => {
  const clean = typeof v === 'string' ? v.trim().toUpperCase() : '';
  return /^[A-Z]{2}$/.test(clean) && clean !== 'ZZ' && NAMES.of(clean) ? clean : undefined;
};
const fromZone = (tz?: string | null) => tz && (tz.startsWith('Australia/') ? 'AU' : ZONES[tz]) || undefined;
function fromPlace(place?: string) {
  if (typeof place !== 'string') return undefined;
  const normalized = place.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  const matches = COUNTRY_NAMES.filter(([pattern]) => pattern.test(normalized));
  if (matches.length > 1) return undefined;
  return matches[0]?.[1] ?? fromZone(resolveUnambiguousPlaceTimeZone(place.normalize('NFD').replace(/\p{Diacritic}/gu, '')));
}
function fromDate(date?: string) {
  if (typeof date !== 'string') return '';
  const trimmed = date.trim();
  if (/^\d{2}[-/]\d{2}[-/]\d{4}$/.test(trimmed)) return trimmed.split(/[-/]/).reverse().join('-');
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : '';
}

export function countryForExpense(expense: CountryExpense, tripId: string): string {
  const raw = expense.rawItem ?? {};
  const date = fromDate(expense.countryReferenceDate === undefined ? expense.date : expense.countryReferenceDate ?? undefined);
  const historic = tripId === '0000';
  if (!expense.source && expense.category === 'trasporti') {
    const start = fromZone(resolveReliableIataTimeZone(raw.departureIata)) ?? fromPlace(raw.departureLocation) ?? fromZone(raw.departureTimeZone);
    const end = fromZone(resolveReliableIataTimeZone(raw.arrivalIata)) ?? fromPlace(raw.dropoffLocation ?? raw.arrivalLocation) ?? fromZone(raw.dropoffTimeZone ?? raw.arrivalTimeZone);
    const stop = fromZone(resolveReliableIataTimeZone(raw.layover?.iata)) ?? fromPlace(raw.layover?.airport);
    const countries = new Set([start, end, stop].filter(Boolean));
    if (countries.size > 1) return 'international';
    if (raw.type === 'volo' && (!start || !end) && (historic ? BORDER_DAYS.has(date) : true)) return 'unknown';
    const local = start ?? end ?? stop ?? code(raw.countryCode);
    if (local) return local;
  }
  return code(raw.countryCode)
    ?? fromPlace(raw.location) ?? fromPlace(raw.luogo) ?? fromPlace(raw.address) ?? fromZone(raw.timeZone)
    ?? (historic ? HISTORY.find(([start, end]) => date >= start && date <= end)?.[2] : undefined)
    ?? 'unknown';
}

export function groupCountryExpenses<T extends CountryExpense>(items: readonly T[], tripId: string, currency: string, rate: number) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    if (!item.cost && !item.paidAmount) continue;
    const key = countryForExpense(item, tripId);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }
  return Array.from(groups, ([id, expenses]) => ({
    id,
    label: id === 'international' ? 'Trasporti internazionali' : id === 'unknown' ? 'Paese da verificare' : NAMES.of(id) ?? id,
    ...buildDisplayLedger(expenses, currency, rate),
    unknownTotals: expenses.filter(item => item.isTotalUnknown),
    outstanding: expenses
      .map(item => ({ item, remaining: displayPayment(item, currency, rate).remaining }))
      .filter(({ remaining }) => remaining > 0),
  })).sort((a, b) => {
    const rank = (id: string) => id === 'unknown' ? 2 : id === 'international' ? 1 : 0;
    return rank(a.id) - rank(b.id) || b.totSaldato - a.totSaldato || a.label.localeCompare(b.label, 'it');
  });
}
