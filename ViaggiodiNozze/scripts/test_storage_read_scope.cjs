// Exercise actual StorageService methods with synthetic delayed IndexedDB reads, no network/real data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const STORES = Object.fromEntries(['GIORNI','ATTIVITA','ALLOGGI','TRASPORTI','DOCUMENTI','ROUTES','TAPPE','RISTORANTI','SHOPPING','SPESE','NOTE','BAGAGLI','SETTINGS'].map(x=>[x,x.toLowerCase()]));
function fixture() {
  let trip = 'fixture-a'; const auth = {currentUser:{uid:'owner-a'}};
  const listeners = new Map(), pending = [], writes = [], values = new Map();
  const read = (store, scope = trip) => new Promise((resolve,reject)=>pending.push({store,scope,resolve,reject}));
  const idb = {STORES,MASTER_TRIP_ID:'0000',getActiveTripId:()=>trip,idbGetAll:read,idbGetForTrip:(scope,store,id)=>read(store,scope).then(rows=>rows.find(r=>r.id===id)),idbGet:(store,id,scope)=>read(store,scope).then(rows=>rows.find(r=>r.id===id)),idbReadCollectionsForTrip:(scope,stores)=>Promise.all(stores.map(store=>read(store,scope))),idbDelete:async (...args)=>writes.push(args)};
  const window = {addEventListener:(name,fn)=>listeners.set(name,fn)};
  const storage = {getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
  const context = {exports:{},require:id=>id==='./indexedDB'?idb:id==='../firebase'?{auth}:id==='../utils/tripDates'?{normalizeTimestamp:v=>Number(v)||0}:id==='../utils/deadlines'?{sortDeadlines:v=>v}:{},window,localStorage:storage,console};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/storage/storageService.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
  return {api:context.exports.storageService,auth, pending,writes,values, change:(next,uid=auth.currentUser?.uid)=>{trip=next;auth.currentUser=uid?{uid}:null; listeners.get('trip_config_changed')?.();}, mutate:(entityType)=>listeners.get('roadbook_data_mutated')?.({detail:{entityType}})};
}
const row = id=>({id,title:id,titolo:id,nome:id,date:'2027-01-01',data:'2027-01-01',checkIn:'2027-01-01',time:'01:00'});
const ids = result=>Array.from(result,r=>r.id);
const tick=()=>new Promise(r=>setImmediate(r));
(async()=>{
  const methods=['getDays','getActivities','getAccommodations','getTransports','getTappe','getRistoranti','getShopping'];
  for(const name of methods){
    const f=fixture();
    const a=f.api[name]();assert.equal(f.pending.length,1);
    f.change('fixture-b','owner-b');
    const b=f.api[name]();assert.equal(f.pending.length,2);
    assert.equal(f.pending[0].scope,'fixture-a');assert.equal(f.pending[1].scope,'fixture-b');
    f.pending[1].resolve([row('b')]);assert.deepEqual(ids(await b),['b']);
    f.pending[0].resolve([row('a-private')]);assert.deepEqual(ids(await a),[],name+' must discard the previous trip');
    assert.deepEqual(ids(await f.api[name]()),['b'],name+' must not poison B cache');
    // Account change with no trip-config event: cache must still be invalidated.
    f.auth.currentUser={uid:'owner-c'};const c=f.api[name]();await tick();assert.equal(f.pending.length,3,name+' must not reuse previous UID cache');
    f.pending[2].resolve([row('c')]);assert.deepEqual(ids(await c),['c']);
  }
  const f=fixture(), old=f.api.getDays();f.mutate('giorni');f.pending[0].resolve([row('stale')]);await tick();
  assert.equal(f.pending.length,2,'a newer mutation requires a fresh read');f.pending[1].resolve([row('fresh')]);assert.deepEqual(ids(await old),['fresh']);
  assert.deepEqual(ids(await f.api.getDays()),['fresh']);
  const bounce=fixture(); const before=bounce.api.getDays();bounce.change('fixture-b','owner-b');bounce.change('fixture-a','owner-a');bounce.pending[0].resolve([row('cached-before-switch')]);assert.deepEqual(ids(await before),[],'A→B→A still invalidates old reads');
  const d=fixture();const docs=d.api.getDocuments();d.change('fixture-b','owner-b');d.pending[0].resolve([row('a-private'),row('att_chunk_fixture')]);assert.deepEqual(ids(await docs),[]);assert.equal(d.writes.length,0,'reading documents must never delete from a different trip');
  const strict=fixture();const strictDocs=strict.api.getDocuments({strict:true});strict.change('fixture-b','owner-b');strict.pending[0].resolve([row('a-private')]);await assert.rejects(strictDocs,/Sessione cambiata/);
  const now=d.api.getDocuments();d.pending[1].resolve([row('b-doc'),row('att_chunk_fixture')]);assert.deepEqual(ids(await now),['b-doc']);assert.equal(d.writes.length,0,'legacy chunks should be hidden, never silently deleted');
  const single=d.api.getDocumentById('b-doc');d.change('fixture-c','owner-c');d.pending[2].resolve([row('b-doc')]);assert.equal(await single,undefined);
  const budget=fixture();const total=budget.api.getBudgetCollections('fixture-a');budget.auth.currentUser={uid:'owner-b'};
  for(const p of budget.pending)p.resolve([row('private-price')]);await assert.rejects(total,/Sessione cambiata/);
  const goal=fixture();const goalPromise=goal.api.getTripBudget();goal.change('fixture-b','owner-b');goal.pending[0].resolve([{id:'__hounigo_trip_budget_goal_v1',recordKind:'budget_goal',amount:12345}]);assert.equal(await goalPromise,null);assert.equal(goal.pending.length,1);
  const timeline=fixture();const schedule=timeline.api.readTripScheduleSource();timeline.change('fixture-b','owner-b');for(const p of timeline.pending)p.resolve([row('private-itinerary')]);await assert.rejects(schedule,/Sessione cambiata/);
  const incomplete=fixture();const incompleteRead=incomplete.api.readTripScheduleSource();
  incomplete.pending[0].reject(new Error('IndexedDB temporarily unavailable'));
  for(const p of incomplete.pending.slice(1))p.resolve([row('known-card')]);
  await assert.rejects(incompleteRead,/temporarily unavailable/,'a partial itinerary must not become an empty program');
  const complete=fixture();const completeRead=complete.api.readTripScheduleSource();
  complete.mutate('settings');complete.mutate('attivita');
  for(const p of complete.pending)p.resolve([row(p.store)]);
  const verified=await completeRead;assert.equal(verified.activities.length,1);assert.equal(verified.tappe.length,1);
  assert.equal(complete.pending.length,7,'one local snapshot survives unrelated invalidations');
  const settings=fixture();const title=settings.api.getSetting('hero_custom_title');settings.change('fixture-b','owner-b');settings.pending[0].resolve([{id:'hero_custom_title',value:'private title'}]);assert.equal(await title,null);
  const route=fixture(), routePromise=route.api.getDayMapsRoutes('2027-01-01');route.change('fixture-b','owner-b');route.pending[0].resolve([]);assert.equal(Object.keys(await routePromise).length,0);assert.equal(route.pending.length,1,'legacy route fallback must not read another trip');
  const unrelated=fixture();const fresh=unrelated.api.getDays();unrelated.mutate('shopping');unrelated.pending[0].resolve([row('day')]);assert.deepEqual(ids(await fresh),['day']);assert.equal(unrelated.pending.length,1);
  console.log('PASS 7 collection caches, account switch, rapid trip switch, mutation invalidation, read-only documents, strict budget and schedule isolation');
})().catch(err=>{console.error(err);process.exitCode=1;});
