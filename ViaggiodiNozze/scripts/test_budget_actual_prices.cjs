const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const modules = new Map();
function load(file) {
  if (modules.has(file)) return modules.get(file).exports;
  const mod = { exports: {} };
  modules.set(file, mod);
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  new Function('require', 'module', 'exports', code)(
    id => load(path.resolve(path.dirname(file), id + '.ts')), mod, mod.exports
  );
  return mod.exports;
}
const { budgetActualPrice } = load(path.join(root, 'src/utils/budgetActualPrice.ts'));
const { buildDailyPaidTimeline } = load(path.join(root, 'src/utils/dailyPaidTimeline.ts'));
const row = { id: 'test', title: 'Synthetic', cost: 50, paidAmount: 0, paid: false, rawItem: {} };
const explicit = { ...row, rawItem: { costEstimated: true } };
assert.equal(budgetActualPrice(explicit), undefined);
assert.equal(budgetActualPrice({ ...explicit, paid: true, paidAmount: 50 }), undefined);
assert.equal(budgetActualPrice(row), row);
const fx = { ...row, isEstimatedConversion: true, rawItem: { conversionType: 'stimata' } };
assert.equal(budgetActualPrice(fx), fx);
const oldRestaurant = { ...row, category: 'ristoranti', rawItem: { paymentStatus: 'da_saldare', timeStatus: 'confermato', conversionType: 'stimata' } };
assert.equal(budgetActualPrice(oldRestaurant), undefined);
const bookedRestaurant = { ...oldRestaurant, rawItem: { ...oldRestaurant.rawItem, bookingReference: 'test' } };
assert.equal(budgetActualPrice(bookedRestaurant), bookedRestaurant);
const confirmedRestaurant = { ...oldRestaurant, rawItem: { ...oldRestaurant.rawItem, costEstimated: false } };
assert.equal(budgetActualPrice(confirmedRestaurant), confirmedRestaurant);
const oldPaidRestaurant = { ...oldRestaurant, paidAmount: 10, rawItem: { ...oldRestaurant.rawItem, acconto: '10 EUR' } };
assert.equal(budgetActualPrice(oldPaidRestaurant), oldPaidRestaurant);
const standalone = { ...explicit, source: 'standalone', paid: true, paidAmount: 50 };
assert.equal(budgetActualPrice(standalone), standalone);
const cancelled = { ...explicit, cancellation: { refunded: true }, cost: 6, paidAmount: 6 };
assert.equal(budgetActualPrice(cancelled), cancelled);
const unverified = { ...explicit, isCurrencyUnresolved: true, cost: 0, paidAmount: 0 };
assert.equal(budgetActualPrice(unverified), unverified);
const raw = { costEstimated: true, depositPaid: '24 NZD', originalDepositPaid: 24 };
const partial = budgetActualPrice({ ...row, rawItem: raw, paidAmount: 12, currencyProjection: { ...raw, depositPaid: '12.00 EUR' } });
assert.equal(partial.cost, 12);
assert.equal(partial.paidAmount, 12);
assert.equal(partial.paid, true);
assert.equal(partial.rawItem.originalDepositPaid, 24);
assert.equal(raw.depositPaid, '24 NZD');

const included = [row, explicit, partial, cancelled].map(budgetActualPrice).filter(Boolean);
assert.equal(included.reduce((sum, item) => sum + item.cost, 0), 68);
const day = buildDailyPaidTimeline(included.map(item => ({ id: item.id, paidAmount: item.paidAmount, expenseDay: '2026-12-14' })));
assert.equal(day.groups[0].paidCents, 1800);
console.log('PASS Budget: only explicit estimates excluded; real deposits, confirmed unpaid, FX, standalone and refunds preserved.');

// Existing allowlists vault the new fields. No production rules change required.
const { splitEntitySecurityData, mergeEntitySecurityData } = load(path.join(root, 'src/utils/securityDataSplitter.ts'));
for (const [category, value] of [
  ['ristoranti', { id: 'restaurant', costEstimated: false }],
  ['attivita', { id: 'activity', cancellation: { reason: 'organizzatore', paidEurCents: 15000, refundEurCents: 10000, refundStatus: 'ricevuto' } }]
]) {
  const { publicDoc, privateCredentialsDoc } = splitEntitySecurityData(category, 'synthetic-private-trip', value);
  assert.equal(publicDoc.costEstimated, undefined);
  assert.equal(publicDoc.cancellation, undefined);
  const merged = mergeEntitySecurityData(publicDoc, privateCredentialsDoc);
  for (const [key, expected] of Object.entries(value)) assert.deepEqual(merged[key], expected);
}
console.log('PASS new financial metadata stays private and round-trips, including false.');

const { restaurantPriceConfirmationPatch } = load(path.join(root, 'src/utils/restaurantMoney.ts'));
const estimate = { budget: '33.36 EUR', costEstimated: true, paymentStatus: 'da_saldare', conversionType: 'stimata', originalCurrency: 'AUD', originalCost: 60 };
const actual = { ...estimate, ...restaurantPriceConfirmationPatch(estimate) };
assert.deepEqual(actual, { ...estimate, costEstimated: false });
assert.deepEqual({ ...actual, ...restaurantPriceConfirmationPatch(actual) }, estimate);
assert.throws(() => restaurantPriceConfirmationPatch({ ...estimate, depositPaid: '1 EUR' }));
assert.throws(() => restaurantPriceConfirmationPatch({ ...estimate, originalDepositPaid: 10 }));
assert.throws(() => restaurantPriceConfirmationPatch({ ...estimate, paymentStatus: 'saldato' }));
assert.throws(() => restaurantPriceConfirmationPatch({ ...estimate, budget: '50 AUD', currencyUncertain: true }));
assert.equal(budgetActualPrice({ ...oldRestaurant, rawItem: estimate }), undefined);
assert.equal(budgetActualPrice({ ...oldRestaurant, rawItem: actual }).paidAmount, 0);
console.log('PASS Restaurant front: reversible confirmed cost; currencies and actual payments untouched.');

for (const category of ['alloggi','trasporti','ristoranti','shopping']) {
  const value = { id: 'synthetic', cancellation: { reason: 'organizzatore', refundEurCents: 500, refundStatus: 'ricevuto' } };
  const { publicDoc, privateCredentialsDoc } = splitEntitySecurityData(category, 'synthetic-private-trip', value);
  assert.equal(publicDoc.cancellation, undefined);
  assert.deepEqual(mergeEntitySecurityData(publicDoc,privateCredentialsDoc).cancellation, value.cancellation);
}
assert.match(fs.readFileSync(path.join(root,'firestore.rules'),'utf8'), /match \/spese\/\{docId\} \{\s*allow read, write: if isTripPrivilegedMember\(tripId\)/);
