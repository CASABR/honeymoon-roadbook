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

const { canHideFreePhotoSpot } = load(path.join(root, 'src/utils/budgetPhotoSpot.ts'));
const spot = { sottocategoria: 'Spot fotografico', status: 'libero', cost: 'Gratuito' };
for (const cost of ['Gratuito', 'gratis', 'Free', '0', '0,00 €', 'EUR 0.00', '€0', '0 NZD', 'AUD 0.00', 'A$0', 0]) {
  assert.equal(canHideFreePhotoSpot({ ...spot, cost }), true, String(cost));
}
assert.equal(canHideFreePhotoSpot({ ...spot, sottocategoria: 'Sosta fotografica' }), true);
assert.equal(canHideFreePhotoSpot({ ...spot, attachments: [{ type: 'image', purpose: 'photo' }] }), true);

for (const cost of ['', '  ', 'da definire', null, undefined, 'incluso', 'incluso nel pacchetto',
  '-1 EUR', '-0 EUR', '0 QQQ', '$0', 'EUR 0.00 EUR', '10 EUR', 5, NaN, Infinity]) {
  assert.equal(canHideFreePhotoSpot({ ...spot, cost }), false, String(cost));
}
for (const patch of [
  { sottocategoria: 'Trekking', title: 'Spot fotografico – percorso' }, { sottocategoria: undefined },
  { packageIncluded: true }, { status: 'prenotato' }, { bookingCode: 'TEST' },
  { paymentStatus: 'saldato' }, { paid: true }, { depositPaid: '10 EUR' }, { acconto: '10 EUR' },
  { amountPaid: '10 EUR' }, { originalDepositPaid: 10 }, { originalCost: 25 },
  { cauzione: '€50' }, { originalCauzione: 50 }, { currencyUncertain: true },
  { __budgetCurrencyIssue: 'Valuta non verificata' }, { budget: '10 EUR' }, { originalCost: 'n/d' }
]) {
  assert.equal(canHideFreePhotoSpot({ ...spot, ...patch }), false, JSON.stringify(patch));
}
assert.equal(canHideFreePhotoSpot({ ...spot, currencyUncertain: true }, spot), false);
assert.equal(canHideFreePhotoSpot(spot, { ...spot, __budgetCurrencyIssue: 'Valuta non verificata' }), false);
assert.equal(canHideFreePhotoSpot(spot, { ...spot, cost: '15 EUR' }), false);
console.log('PASS budget: esclude solo gli spot esplicitamente gratuiti e mantiene costi, pagamenti, cauzioni, prenotazioni e valuta da verificare');
