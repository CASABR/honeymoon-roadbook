const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const cache = new Map();
const src=path.resolve(__dirname,'../src');
const stores=Object.fromEntries(['spese','attivita','alloggi','trasporti','ristoranti','shopping','settings','note'].map(s=>[s.toUpperCase(),s]));
const auth={currentUser:{uid:'fake-owner'}};
let local, writes, tombstone, trip='synthetic-trip', authorized=true;
const mocks={
  '../firebase': {auth},
  '../utils/useAuthIdentity': {assertCanMutate:()=>{if(!authorized) throw Error('Unauthorized');}},
  '../utils/tripDates': {normalizeTimestamp:n=>Number(n)||0},
  './indexedDB': {STORES:stores,getActiveTripId:()=>trip,
    idbPatchExisting:async(actualTrip,store,id,build,mayContinue)=>{
      assert.equal(actualTrip,trip);assert.ok(Object.values(stores).includes(store));
      if(!mayContinue() || !local || local.id!==id) throw Error('Session/card mismatch');
      const result=build(structuredClone(local));
      if(!mayContinue()) throw Error('Session changed');
      local=result;writes++;return result;
    }},
};
function load(file){
  if(cache.has(file))return cache.get(file).exports;
  const mod={exports:{}};cache.set(file,mod);
  const code=ts.transpileModule(fs.readFileSync(file,'utf8').replaceAll('import.meta.env','({})'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  new Function('require','exports','module',code)(id=>{
    if(mocks[id])return mocks[id];
    if(!id.startsWith('.'))return {};
    const target=path.resolve(path.dirname(file),id+'.ts');
    if(!['activityCancellation.ts','restaurantMoney.ts','currencyService.ts','priceHelper.ts'].some(x=>target.endsWith('/'+x))) return {};
    return load(target);
  },mod.exports,mod);
  return mod.exports;
}
const {storageService}=load(path.join(src,'storage/storageService.ts'));
const {samePriceSnapshot,cancellationPayment,priceEntityAsActivity}=load(path.join(src,'utils/activityCancellation.ts'));
storageService.isTombstoneActiveSync=()=>tombstone;
function seed(row){local=structuredClone(row);writes=0;tombstone=false;trip='synthetic-trip';authorized=true;}
const fixture={id:'synthetic-shopping',budget:'65 EUR',paymentStatus:'da_saldare',status:'da_saldare',createdAt:100,updatedAt:101,originalCurrency:'EUR',originalCost:65};
const cancellation={reason:'viaggiatore',refundStatus:'nessun_addebito'};
(async()=>{
  seed({...fixture,updatedAt:102,notes:'New note'});
  const settled=await storageService.togglePricePayment('shopping',fixture);
  assert.equal(writes,1);assert.equal(settled.budget,'65 EUR');assert.equal(settled.notes,'New note');assert.equal(settled.paymentStatus,'saldato');
  for(const changed of [{budget:'66 EUR'},{budget:'65 AUD'},{originalCurrency:'AUD'},{costEstimated:false},{paymentStatus:'saldato'},{amountPaid:30},{cancellation},{currencyUncertain:true},{createdAt:99}]){
    seed({...fixture,updatedAt:102,...changed});const before=structuredClone(local);
    await assert.rejects(storageService.togglePricePayment('shopping',fixture),/Prezzo non disponibile|già cambiato/);
    assert.deepEqual(local,before);assert.equal(writes,0,JSON.stringify(changed));
  }
  seed(fixture);tombstone=true;await assert.rejects(storageService.togglePricePayment('shopping',fixture));assert.equal(writes,0);
  seed(fixture);authorized=false;await assert.rejects(storageService.togglePricePayment('shopping',fixture));assert.equal(writes,0);
  assert.ok(samePriceSnapshot(fixture,{...fixture,updatedAt:999,notes:'text'}));
  for (const [category,money] of [['attivita',{cost:'65 EUR'}],['alloggi',{cost:'65 EUR'}],['trasporti',{cost:'65 EUR'}],['ristoranti',{budget:'65 EUR',costEstimated:false}],['shopping',{budget:'65 EUR'}],['spese',{amount:65}]]) {
    const row={...money,id:'synthetic-'+category,createdAt:100,updatedAt:101,paymentStatus:'da_saldare',status:'da_saldare',cancellation};
    seed({...row,updatedAt:102,notes:'Other newer field'});
    const restored=await storageService.setPriceCancellation(category,row,null,{restorePaid:true});
    assert.equal(writes,1,category);assert.equal(restored.cancellation,null);assert.equal(restored.notes,'Other newer field');
    assert.equal(category==='spese'?restored.status:restored.paymentStatus,'saldato');
    for(const [key,value] of Object.entries(money))assert.equal(restored[key],value);
    assert.ok(cancellationPayment(priceEntityAsActivity(category,restored)).isPaid);
  }
  for(const invalid of [{...fixture,cancellation:{reason:'organizzatore',refundStatus:'ricevuto',refundEurCents:1000,paidEurCents:3000},depositPaid:'30 EUR'},{...fixture,cancellation,depositPaid:'20 EUR'},{...fixture,cancellation:{...cancellation,paidEurCents:1}}]){
    seed(invalid);const before=structuredClone(local);
    await assert.rejects(storageService.setPriceCancellation('shopping',invalid,null,{restorePaid:true}));
    assert.equal(writes,0);assert.deepEqual(local,before);
  }
  console.log('PASS actual storage CAS, stale financial edits rejected, all-category atomic paid restore, refund/paid/role/tombstone guards.');
})().catch(err=>{console.error(err);process.exitCode=1;});
