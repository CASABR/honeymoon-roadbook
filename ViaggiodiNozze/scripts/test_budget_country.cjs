const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('../node_modules/typescript');
const modules = new Map();
function load(file) {
  if (modules.has(file)) return modules.get(file).exports;
  const mod = { exports: {} }; modules.set(file, mod);
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function('require', 'module', 'exports', js)(id => load(path.resolve(path.dirname(file), id + '.ts')), mod, mod.exports);
  return mod.exports;
}
const { countryForExpense, groupCountryExpenses } = load(path.resolve(__dirname, '../src/utils/budgetCountry.ts'));
const { buildDisplayLedger } = load(path.resolve(__dirname, '../src/utils/budgetDisplay.ts'));
const charge = (x = {}) => ({ category: 'altro', source: 'standalone', date: '2026-12-14', cost: 25.95, paid: true, paidAmount: 25.95, ...x });
const transport = (departureIata, arrivalIata, date, other = {}) => charge({ category: 'trasporti', source: undefined, date, rawItem: { type: 'volo', departureIata, arrivalIata, ...other } });
assert.equal(countryForExpense(charge(), '0000'), 'NZ');
assert.equal(countryForExpense(charge({ date: '14/12/2026' }), '0000'), 'NZ');
assert.equal(countryForExpense(charge({ date: '2026-12-16' }), '0000'), 'AU');
assert.equal(countryForExpense(charge({ date: '2026-12-29' }), '0000'), 'PH');
assert.equal(countryForExpense(charge({ date: '2026-12-15' }), '0000'), 'unknown');
assert.equal(countryForExpense(charge(), 'any-other-trip'), 'unknown');
assert.equal(countryForExpense(charge({ rawItem: { countryCode: 'fr' } }), 'any-other-trip'), 'FR');
assert.equal(countryForExpense(charge({ date: '2026-12-15', rawItem: { location: 'Christchurch' } }), '0000'), 'NZ');
assert.equal(countryForExpense(charge({ date: '2026-12-15', rawItem: { location: 'Adelaide' } }), '0000'), 'AU');
assert.equal(countryForExpense(transport('CHC', 'ADL', '2026-12-15'), '0000'), 'international');
assert.equal(countryForExpense(transport('ADL', 'MEL', '2026-12-17'), '0000'), 'AU');
assert.equal(countryForExpense(transport('CHC', '', '2026-12-15'), '0000'), 'unknown');
assert.equal(countryForExpense(transport('FCO', 'MXP', '2026-11-29', { layover: { iata: 'PEK' } }), '0000'), 'international');
assert.equal(countryForExpense(transport('', '', '2026-12-16', { type: 'traghetto', departureLocation: 'Cape Jervis', arrivalLocation: 'Penneshaw' }), '0000'), 'AU');
const items = [
  charge(),
  charge({ category: 'attivita', cost: 14.86, paidAmount: 14.86 }), // net partial refund already projected upstream
  charge({ category: 'alloggi', cost: 140.01, paidAmount: 22.20, paid: false, rawItem: { location: 'Adelaide' } }),
  charge({ date: '2026-12-15', cost: 10, paidAmount: 0, paid: false }),
  transport('CHC', 'ADL', '2026-12-15'),
  charge({ cost: 0, paidAmount: 0, date: '2026-11-28' }),
];
items.forEach(Object.freeze);
const groups = groupCountryExpenses(Object.freeze(items), '0000', 'EUR', 1);
const overall = buildDisplayLedger(items, 'EUR', 1);
for (const key of ['totSaldato', 'totDaSaldare', 'totGenerale']) {
  assert.equal(Math.round(groups.reduce((sum, group) => sum + group[key], 0) * 100), Math.round(overall[key] * 100));
}
assert.deepEqual(groups.map(g => g.id), ['NZ', 'AU', 'international', 'unknown']);
assert.equal(groups[0].totSaldato, 40.81);
assert.equal(groups[1].totDaSaldare, 117.81);
console.log('PASS local and international journeys, changeover days, count parity, net payments and no input mutations');

const advance=charge({source:undefined,category:'alloggi',rawItem:{countryCode:'IT'},cost:45,paidAmount:45,paid:false,isTotalUnknown:true});
const groupAdvance=groupCountryExpenses([advance],'test','EUR',1)[0];
assert.equal(groupAdvance.totSaldato,45);
assert.equal(groupAdvance.totDaSaldare,0);
assert.deepEqual(groupAdvance.unknownTotals,[advance]);
assert.equal(groupAdvance.outstanding.length,0);
console.log('PASS country groups keep advance with unknown total separate from quantified balance');
