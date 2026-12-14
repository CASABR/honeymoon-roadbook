const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('../node_modules/typescript');
const code = fs.readFileSync(path.resolve(__dirname, '../src/utils/depositTracker.ts'), 'utf8');
const x = { exports: {} };
new Function('module', 'exports', ts.transpileModule(code, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText)(x, x.exports);
const { isZeroDeposit, validateDepositUpdate: validate, retainedDepositExpense: expense, depositId, isDepositRecord, sumOpenDepositsByCurrency } = x.exports;
assert.equal(isZeroDeposit('AUD 0 (equivalente € 0,00)'), true);
assert.equal(isZeroDeposit('0–1.000 NZD'), false);
assert.equal(isZeroDeposit('Da confermare: 0 o 100 AUD'), false);
const base = { state: 'bloccata', currency: 'NZD', amount: 100, retainedAmount: null, retainedEur: null, alreadyExpense: false, retainedDate: null };
assert.deepEqual(validate(base), base);
assert.equal(expense(base), null);
assert.throws(() => validate({ ...base, amount: null }), /importo/);
assert.throws(() => validate({ ...base, state: 'trattenuta', retainedAmount: 101 }), /superare/);
assert.equal(expense({ ...base, state: 'trattenuta', retainedAmount: 10 }), null);
assert.deepEqual(expense({ ...base, state: 'trattenuta', retainedAmount: 10, retainedEur: 5.3, retainedDate: '2026-12-15' }), { eur: 5.3, date: '2026-12-15' });
assert.equal(expense({ ...base, state: 'trattenuta', retainedAmount: 10, retainedEur: 5.3, alreadyExpense: true }), null);
assert.equal(validate({ ...base, state: 'trattenuta', currency: 'EUR', retainedAmount: 12 }).retainedEur, 12);
assert.throws(() => validate({ ...base, state: 'trattenuta', retainedAmount: 10, retainedDate: '2026-02-31' }), /non valida/);
const record = { ...base, id: depositId('alloggi', 'x-y'), category: 'alloggi', bookingId: 'x-y', title: 'Hotel QA', rawText: 'AUD 100', recordKind: 'deposit_tracker', updatedAt: 1 };
assert.equal(isDepositRecord(record), true);
assert.equal(isDepositRecord({ ...record, amount: '100' }), false);
assert.equal(isDepositRecord({ ...record, amount: Number.NaN }), false);
assert.deepEqual(sumOpenDepositsByCurrency([
  record,
  { ...record, bookingId: 'again', id: depositId('alloggi', 'again'), amount: .21, state: 'versata' },
  { ...record, bookingId: 'different', id: depositId('alloggi', 'different'), currency: 'AUD', amount: 12.31 },
  { ...record, bookingId: 'closed', id: depositId('alloggi', 'closed'), currency: 'EUR', state: 'restituita', amount: 32 },
]), [{ currency: 'AUD', total: 12.31 }, { currency: 'NZD', total: 100.21 }]);
assert.equal(isDepositRecord({ ...record, id: depositId('attivita', 'x-y') }), false);
assert.notEqual(depositId('alloggi','x'), depositId('trasporti','x'));
console.log('PASS deposit legacy zero, explicit states, retained amount, duplicate suppression and original currency');
