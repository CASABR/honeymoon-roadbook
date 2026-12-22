const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const js = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/utils/transportGeography.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const compiled = { exports: {} };
new Function('exports', js)(compiled.exports);
const { getTransportGeography, countryForRecordedLocation, compareRecordedCountries, UNKNOWN_RECORDED_COUNTRY } = compiled.exports;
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

// Generic categories recognize real country names and explicit location/address;
// no unrelated title, note, provider, or legacy default can imply a country.
assert.equal(countryForRecordedLocation('Parigi', 'Rue de Rivoli, France'), '🇫🇷 Francia');
assert.equal(countryForRecordedLocation('Tokyo, Giappone'), '🇯🇵 Giappone');
assert.equal(countryForRecordedLocation('Lisbon, PT'), '🇵🇹 Portogallo');
assert.equal(countryForRecordedLocation('London, Canada'), '🇨🇦 Canada');
assert.equal(countryForRecordedLocation('Point de vue'), UNKNOWN_RECORDED_COUNTRY);
assert.equal(countryForRecordedLocation(), UNKNOWN_RECORDED_COUNTRY);
assert.equal(countryForRecordedLocation('Paris','Madrid'), UNKNOWN_RECORDED_COUNTRY);
assert.deepEqual(['🇯🇵 Giappone',UNKNOWN_RECORDED_COUNTRY,'🇫🇷 Francia'].sort(compareRecordedCountries),['🇫🇷 Francia','🇯🇵 Giappone',UNKNOWN_RECORDED_COUNTRY]);
for (const filename of ['views/AlloggiView.tsx','views/AttivitaView.tsx','views/altro/TappeView.tsx','views/altro/RistorantiView.tsx','views/altro/ShoppingView.tsx']) {
  const view = fs.readFileSync(path.join(__dirname,'../src',filename),'utf8');
  assert.match(view,/getTripConfig\(\)\?\.id === '0000'/);
  assert.match(view,/if \(!legacyCountryGrouping\) return countryForRecordedLocation\([^;]+\)/);
  assert.match(view,/if \(!legacyCountryGrouping\) return compareRecordedCountries\(a, b\)/);
}
console.log('PASS generic location groups, unknown/conflicting evidence, neutral country grouping in five category views');
const mapsJS=ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/utils/mapsHelper.ts'),'utf8'), {
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText;
const maps={exports:{}};
let currentTrip='synthetic';
let queried=[];
new Function('exports','require',mapsJS)(maps.exports,name=>{
  if(name==='./tripConfig') return {getTripConfig:()=>({id:currentTrip})};
  if(name==='./geoCoordinatesHelper') return {lookupKnownCoordinate:()=>({lat:-41,lng:174})};
  throw new Error('Unexpected module '+name);
});
const mapRental=item('auto','Orchard Road, Singapore','Banksmeadow');
const genericRental=maps.exports.getTransportMapTargets(mapRental);
assert.equal(new URL(genericRental.pickupUrl).searchParams.get('query'),'Orchard Road, Singapore');
assert.equal(new URL(genericRental.dropoffUrl).searchParams.get('query'),'Banksmeadow');
assert.notEqual(maps.exports.getTransportMapTargets(mapRental,'0000').dropoffUrl,genericRental.dropoffUrl);
const genericFlight=maps.exports.getTransportMapTargets(item('volo','Rome','Sydney Terminal 2'));
assert.equal(new URL(genericFlight.arrivalUrl).searchParams.get('query'),'Sydney Terminal 2');
assert.equal(maps.exports.getTransportMapTargets(item('volo','Rome','Sydney Terminal 2',{dropoffCoordinate:{lat:-33,lng:151}})).arrivalUrl.includes('-33,151'),true);
const genericFerry=maps.exports.getTransportMapTargets(item('traghetto','Wellington, Ontario','Picton, Ontario'));
assert.equal(new URL(genericFerry.departureUrl).searchParams.get('query'),'Wellington, Ontario');
const originalFetch=global.fetch;
global.fetch=async url=>{queried.push(url);return {ok:true,json:async()=>[{lat:1.23,lon:103.45,display_name:'Singapore'}]}};
(async()=>{
  assert.deepEqual(await maps.exports.getCoordinatesFromAddress('Orchard Road, Singapore'),{lat:1.23,lng:103.45});
  assert.equal(queried.length,1);
  currentTrip='0000';
  assert.deepEqual(await maps.exports.getCoordinatesFromAddress('Orchard Road'),{lat:-41,lng:174});
  assert.equal(queried.length,1);
  console.log('PASS generic map preserves exact entered addresses, terminal selection, coordinates and bypasses legacy geocoding; legacy mapping remains available.');
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(()=>{global.fetch=originalFetch});

const liveView=fs.readFileSync(path.join(__dirname,'../src/views/altro/LiveView.tsx'),'utf8');
assert.doesNotMatch(liveView,/SPOSI_PIN|SPOSI_ADMIN_KEY|showPinModal|handleVerifyPin/);
assert.match(liveView,/\(cloudRole === 'owner' \|\| cloudRole === 'copilota'\) &&\s*\(deviceRole === 'guida' \|\| deviceRole === 'copilota'\)/);
