const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const js = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/utils/transportGeography.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const compiled = { exports: {} };
new Function('exports', js)(compiled.exports);
const { getTransportGeography } = compiled.exports;
const item = (type, departureLocation, arrivalLocation, fields = {}) => Object.freeze({
  type, departureLocation, arrivalLocation, date: '2026-12-16', departureTimeZone: 'Pacific/Auckland',
  carrier: 'Legacy Jetstar Australia', noteCopilota: 'Old reference to Manila', ...fields,
});
const france = item('treno', 'Paris', 'Lyon', { cost: '37,50 EUR' });
const spain = item('treno', 'Barcellona', 'Madrid');
const international = item('treno', 'Paris', 'Barcellona');
const airports = item('volo', 'Paris (CDG)', 'Madrid', { arrivalIata: 'MAD' });
const airportLayover = item('volo', 'MXP', 'FCO', { layover: Object.freeze({ iata: 'CDG', airport: 'Parigi' }) });
const unverified = item('transfer', 'Stazione', 'Albergo');
const unknownEnd = item('volo', 'LHR', 'XYZ');
const unknownStop = item('volo', 'LHR', 'LGW', { layover: Object.freeze({ airport: 'Da verificare' }) });
const contradiction = item('volo', 'Aeroporto, Francia', 'LHR', { departureIata: 'MAD' });
const explicit = item('taxi', 'London, Canada', 'Punto di arrivo, CA');
const rental = item('auto', 'Lisbona', 'Lisbona', { dropoffLocation: 'Sevilla' });
const fixtures = Object.freeze([france, spain, international, airports, airportLayover, unverified, unknownEnd, unknownStop, contradiction, explicit, rental]);
const { countryChips, groupsByTransport } = getTransportGeography(fixtures, 'synthetic-europe');
assert.deepEqual(countryChips.map(x => x.label), ['Tutti i Paesi', 'Tratte internazionali', 'Canada', 'Francia', 'Spagna', 'Paese da verificare']);
assert.deepEqual([...groupsByTransport.values()], ['FR', 'ES', 'international', 'international', 'international', 'unknown', 'unknown', 'unknown', 'unknown', 'CA', 'international']);
assert.equal([...getTransportGeography([item('volo', 'Londra', 'Londra')], 'synthetic-europe').groupsByTransport.values()][0], 'unknown');
assert.equal(france.cost, '37,50 EUR');
assert.equal(getTransportGeography([france], 'synthetic-europe').countryChips.length, 0, 'No redundant filter with one group');
assert.equal(getTransportGeography([], 'synthetic-europe').countryChips.length, 0, 'No empty filters or sample defaults');
const legacy = getTransportGeography([item('volo', 'CHC', 'ADL')], '0000');
assert.deepEqual(legacy.countryChips.map(x => x.label), ['Tutti i Paesi', '✈️ Intercont.', '🇳🇿 NZ', '🇦🇺 AU', '🇵🇭 PH', '🌍 Altro']);
assert.equal([...legacy.groupsByTransport.values()][0], '🇦🇺 Australia');
console.log('PASS dedicated transport geography: synthetic Europe, international legs and layovers, conservative unknown bucket, legacy groups unchanged');
