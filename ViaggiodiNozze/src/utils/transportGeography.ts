import type { Trasporto } from '../types';

const detectLegacyCountry = (t: Trasporto): string => {
  const text = `${t.departureLocation || ''} ${t.arrivalLocation || ''} ${t.layover?.airport || ''} ${t.carrier || ''} ${t.noteCopilota || ''}`.toLowerCase();
  if (/(syd|mel|adl|adelaide|kangaroo island|sydney|melbourne|virgin australia|jetstar|australia|\bau\b)/.test(text)) return '🇦🇺 Australia';
  if (/(auckland|akl|chc|wellington|christchurch|picton|queenstown|rotorua|snap rentals|cook strait|sealink|nuova zelanda|\bnz\b)/.test(text)) return '🇳🇿 Nuova Zelanda';
  if (/(mnl|mph|eni|usu|ceb|manila|boracay|el nido|tao coron|cebu|filippine|airswift|asia|\bph\b)/.test(text)) return '🇵🇭 Filippine';
  if (/(pek|pvg|roma|fco|mxp|malpensa|air china|china airlines|doha)/.test(text) || (t.type === 'volo' && (text.includes('milano') || text.includes('roma') || text.includes('intercontinentale')))) return '✈️ Intercontinentali';
  return '🌍 Altro';
};

const LEGACY_GROUPS = [
  { id: '✈️ Intercontinentali', label: '✈️ Intercont.' },
  { id: '🇳🇿 Nuova Zelanda', label: '🇳🇿 NZ' },
  { id: '🇦🇺 Australia', label: '🇦🇺 AU' },
  { id: '🇵🇭 Filippine', label: '🇵🇭 PH' },
  { id: '🌍 Altro', label: '🌍 Altro' },
];
const ALL = { id: 'tutti', label: 'Tutti i Paesi' };
const UNKNOWN = 'unknown';
const INTERNATIONAL = 'international';
const labels = new Intl.DisplayNames(['it'], { type: 'region', fallback: 'none' });
const labelFor = (id: string) => id === UNKNOWN ? 'Paese da verificare'
  : id === INTERNATIONAL ? 'Tratte internazionali' : labels.of(id) ?? id;

// Exact curated names only. Do not infer a country from a carrier, notes, a
// trip date, the device timezone, or a substring resembling an airport code.
const PLACE_NAMES: Record<string, string> = {
  roma: 'IT', milano: 'IT', venezia: 'IT', napoli: 'IT', firenze: 'IT',
  parigi: 'FR', paris: 'FR', lione: 'FR', lyon: 'FR', marsiglia: 'FR', marseille: 'FR',
  madrid: 'ES', barcellona: 'ES', barcelona: 'ES', siviglia: 'ES', sevilla: 'ES',
  lisboa: 'PT', lisbona: 'PT', berlin: 'DE', berlino: 'DE', munich: 'DE',
  amsterdam: 'NL', bruxelles: 'BE', brussels: 'BE', londra: 'GB', london: 'GB',
  zurich: 'CH', zurigo: 'CH', geneva: 'CH', ginevra: 'CH',
  tokyo: 'JP', osaka: 'JP', kyoto: 'JP', seoul: 'KR', bangkok: 'TH',
  auckland: 'NZ', wellington: 'NZ', christchurch: 'NZ', queenstown: 'NZ',
  adelaide: 'AU', melbourne: 'AU', sydney: 'AU', manila: 'PH', cebu: 'PH',
};
const AIRPORTS_BY_COUNTRY: Record<string, string> = {
  IT: 'FCO CIA MXP LIN BGY VCE NAP BLQ FLR PSA TRN', FR: 'CDG ORY LYS MRS NCE BOD TLS',
  ES: 'MAD BCN AGP SVQ VLC PMI BIO', PT: 'LIS OPO FAO', DE: 'BER FRA MUC HAM DUS',
  GB: 'LHR LGW STN LTN LCY MAN EDI', NL: 'AMS EIN', BE: 'BRU CRL', CH: 'ZRH GVA',
  AT: 'VIE', GR: 'ATH', IE: 'DUB', DK: 'CPH', NO: 'OSL', FI: 'HEL', SE: 'ARN',
  CZ: 'PRG', HU: 'BUD', PL: 'WAW KRK', TR: 'IST SAW', JP: 'NRT HND KIX ITM',
  KR: 'ICN GMP', US: 'JFK LGA EWR LAX SFO BOS MIA ORD ATL SEA IAD DCA', CA: 'YYZ YUL YVR',
  CN: 'PEK PKX PVG SHA', TW: 'TPE TSA', HK: 'HKG', SG: 'SIN', TH: 'BKK DMK HKT',
  AE: 'DXB AUH', QA: 'DOH', NZ: 'AKL WLG CHC ZQN ROT', AU: 'ADL MEL AVV SYD BNE CNS PER',
  PH: 'MNL MPH ENI USU CEB TAG IAO', CK: 'RAR',
};
const AIRPORTS = new Map(Object.entries(AIRPORTS_BY_COUNTRY).flatMap(([country, codes]) => codes.split(' ').map(code => [code, country] as const)));
const normalize = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();
// ISO 3166-1 alpha-2 prevents Intl aliases and aggregate regions from becoming countries.
const ISO_COUNTRIES = new Set((
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ '
  + 'BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM '
  + 'DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS '
  + 'GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN '
  + 'KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ '
  + 'MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM '
  + 'PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV '
  + 'SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI '
  + 'VN VU WF WS YE YT ZA ZM ZW ').trim().split(' '));
let countryNames: Map<string, string> | undefined;
function getCountryNames() {
  if (countryNames) return countryNames;
  countryNames = new Map([['uk', 'GB'], ['regno unito', 'GB'], ['united kingdom', 'GB'], ['usa', 'US']]);
  const english = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  for (const code of ISO_COUNTRIES) {
    for (const name of [english.of(code), labels.of(code)]) {
      if (name && name !== code) countryNames.set(normalize(name), code);
    }
  }
  return countryNames;
}

function fromPlace(location: string | undefined, iata?: string, flight = false): string | undefined {
  const clean = typeof location === 'string' ? location.trim() : '';
  const isFlightLocation = flight || !!iata;
  const countryForAirport = isFlightLocation ? AIRPORTS.get(typeof iata === 'string' ? iata.trim().toUpperCase() : '') : undefined;
  const embeddedAirport = isFlightLocation
    ? AIRPORTS.get(((/^([A-Za-z]{3})$/.exec(clean) ?? /\(([A-Za-z]{3})\)$/.exec(clean))?.[1] ?? '').toUpperCase())
    : undefined;
  const place = isFlightLocation ? clean.replace(/\s*\([A-Za-z]{3}\)$/, '') : clean;
  const placeParts = place.split(/[,·]/).map(part => part.trim());
  const candidate = normalize(placeParts[0] ?? '');
  const suffix = placeParts[placeParts.length - 1] ?? '';
  const countryName = placeParts.length > 1 && ISO_COUNTRIES.has(suffix) ? suffix : getCountryNames().get(normalize(suffix));
  const exactCity = Object.hasOwn(PLACE_NAMES, candidate) ? PLACE_NAMES[candidate] : undefined;
  // A country suffix is more specific than an ambiguous city name ("London, Canada").
  const guesses = [...new Set([countryForAirport, embeddedAirport, countryName ?? exactCity].filter(Boolean))];
  return guesses.length === 1 ? guesses[0] : undefined;
}

// Generic itinerary records have location/address but no verified country field.
// Reuse the conservative place resolver: never infer a destination from titles,
// category notes, providers, or the honeymoon itinerary. Conflicting evidence
// remains unknown rather than silently grouping the card into the wrong country.
export const UNKNOWN_RECORDED_COUNTRY = 'Paese da verificare';
export function countryForRecordedLocation(...locations: Array<string | undefined>): string {
  const valid = [...new Set(locations.map(location => fromPlace(location)).filter((code): code is string => !!code))];
  if (valid.length !== 1) return UNKNOWN_RECORDED_COUNTRY;
  const code = valid[0];
  const flag = String.fromCodePoint(...[...code].map(letter => 0x1f1e6 + letter.charCodeAt(0) - 65));
  return flag + ' ' + labelFor(code);
}

export function compareRecordedCountries(a: string, b: string): number {
  if (a === b) return 0;
  if (a === UNKNOWN_RECORDED_COUNTRY) return 1;
  if (b === UNKNOWN_RECORDED_COUNTRY) return -1;
  return a.slice(5).localeCompare(b.slice(5), 'it');
}

function genericGroup(transport: Trasporto): string {
  const flight = transport.type === 'volo';
  const rental = transport.type === 'auto' || transport.type === 'camper';
  const start = fromPlace(transport.departureLocation, flight ? transport.departureIata : undefined, flight);
  const endLocation = (rental ? transport.dropoffLocation?.trim() : undefined) || transport.arrivalLocation;
  const end = fromPlace(endLocation, flight ? transport.arrivalIata : undefined, flight);
  const stop = flight && transport.layover ? fromPlace(transport.layover.airport, transport.layover.iata, true) : undefined;
  if (new Set([start, end, stop].filter(Boolean)).size > 1) return INTERNATIONAL;
  // The form may copy the departure text when no destination has been entered.
  if (flight && !transport.arrivalIata && transport.departureLocation === endLocation) return UNKNOWN;
  if (start && end && (!transport.layover || !flight || stop)) return start;
  if (rental && !endLocation?.trim() && start) return start;
  return UNKNOWN;
}

export function getTransportGeography(transports: readonly Trasporto[], tripId: string | null | undefined) {
  const legacy = tripId === '0000';
  const groupsByTransport = new Map(transports.map(transport => [transport, legacy ? detectLegacyCountry(transport) : genericGroup(transport)]));
  const present = [...new Set(groupsByTransport.values())];
  const rank = (id: string) => id === INTERNATIONAL ? 0 : id === UNKNOWN ? 2 : 1;
  const groups = (legacy ? [] : present).map(id => ({ id, label: labelFor(id) }))
    .sort((a, b) => rank(a.id) - rank(b.id) || a.label.localeCompare(b.label, 'it'));
  return {
    groupsByTransport,
    countryChips: legacy ? [ALL, ...LEGACY_GROUPS] : groups.length > 1 ? [ALL, ...groups] : [],
    orderedGroups: legacy ? LEGACY_GROUPS.map(({ id }) => ({ id, label: id })) : groups,
  };
}
