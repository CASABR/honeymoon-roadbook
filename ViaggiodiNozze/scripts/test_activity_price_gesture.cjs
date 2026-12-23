const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const modules = new Map();
function load(file) {
  if (modules.has(file)) return modules.get(file).exports;
  const mod = { exports: {} };
  modules.set(file, mod);
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  new Function('require','exports','module',code)(id=>load(path.resolve(path.dirname(file),id+'.ts')), mod.exports,mod);
  return mod.exports;
}
const {samePriceSnapshot,canQuickCancelActivity, cancellationPayment, cancelledActivityNet, activityPaymentTogglePatch, validateCancellation} = load(path.resolve(__dirname,'../src/utils/activityCancellation.ts'));
const row={cost:'120 EUR',acconto:'',paymentStatus:'da_saldare',status:'non_bloccato'};
const toggle=a=>({...a,...activityPaymentTogglePatch(a)});
assert.equal(cancellationPayment(toggle(row)).paidNum,120);
assert.equal(cancellationPayment(toggle(toggle(row))).paidNum,0);
assert.equal(toggle(row).status,row.status);
const partial={...row,depositPaid:'40 EUR'};
const settled=toggle(partial);
assert.equal(cancellationPayment(settled).paidNum,120);
assert.equal(cancellationPayment(toggle(settled)).paidNum,40);
assert.equal(cancellationPayment(toggle(toggle({...partial,acconto:'20 EUR'}))).paidNum,40,'Reversal preserves the actual recorded partial deposit, not a stale acconto');
assert.equal(cancellationPayment(toggle({...row,acconto:'120 EUR',depositPaid:'120 EUR',paymentStatus:'saldato'})).isPaid,false);
assert.equal(canQuickCancelActivity(row),true);
assert.equal(canQuickCancelActivity(partial),false);
assert.equal(canQuickCancelActivity(settled),false);
assert.equal(canQuickCancelActivity({...row,originalDepositPaid:40}),false);
assert.equal(canQuickCancelActivity({...row,cost:'120 AUD'}),false);
assert.equal(canQuickCancelActivity({...row,depositPaid:'da verificare'}),false);
const cancellation={reason:'viaggiatore',refundStatus:'nessun_addebito'};
validateCancellation(row,cancellation);
assert.deepEqual(cancelledActivityNet(cancellationPayment(row),cancellation),{net:0,refund:0});
assert.throws(()=>activityPaymentTogglePatch({...row,cancellation}));
console.log('PASS price toggles, partial payments, preserved booking, cancellation guard and net zero');

const shopping={id:'synthetic-shopping',budget:'65 EUR',paymentStatus:'da_saldare',createdAt:100,updatedAt:101};
assert.ok(samePriceSnapshot(shopping,{...shopping,updatedAt:102,notes:'New note'}),'Revision-only unrelated edit must not block tap');
for(const changes of [{budget:'66 EUR'},{budget:'65 AUD'},{originalCurrency:'AUD'},{costEstimated:false},{paymentStatus:'saldato'},{amountPaid:30},{cancellation:{reason:'viaggiatore',refundStatus:'nessun_addebito'}},{currencyUncertain:true}]) assert.equal(samePriceSnapshot(shopping,{...shopping,...changes}),false,JSON.stringify(changes));
assert.equal(samePriceSnapshot(shopping,{...shopping,id:'different'}),false);
console.log('PASS financial compare-and-swap distinguishes currency, estimated status, actual payments and cancellations.');
