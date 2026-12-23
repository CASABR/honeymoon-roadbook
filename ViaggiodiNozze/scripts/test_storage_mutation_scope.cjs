const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
function fixture(){
 const stores=Object.fromEntries(['GIORNI','ATTIVITA','ALLOGGI','TRASPORTI','DOCUMENTI','ROUTES','TAPPE','RISTORANTI','SHOPPING','SPESE','NOTE','BAGAGLI','SETTINGS'].map(x=>[x,x.toLowerCase()]));
 let trip='A',uid='uid-A',allowed=true,delayReads=false,delayPuts=false;const values=new Map(),reads=[],writes=[],events=[],listeners=new Map();
 const auth={get currentUser(){return {uid,isAnonymous:false}}};
 const idb={STORES:stores,MASTER_TRIP_ID:'0000',getActiveTripId:()=>trip,
 idbGet: async(store,id,scope=trip)=>{const copy=store==='settings'?null:{id,createdAt:1,updatedAt:2,titolo:'Private '+scope,amount:55,data:'2027-01-01'};if(delayReads)return new Promise(r=>reads.push(()=>r(copy)));return copy;},
 idbPut: async(store,item,scope=trip,mayContinue)=>{const write=()=>{if(mayContinue&&!mayContinue())throw Error('Sessione cambiata');writes.push({store,item,scope});};if(delayPuts)return new Promise((resolve,reject)=>reads.push(()=>{try{write();resolve()}catch(e){reject(e)}}));write();},
 idbDelete: async(store,id,scope=trip,mayContinue)=>{if(mayContinue&&!mayContinue())throw Error('Sessione cambiata');writes.push({store,id,scope})}};
 idb.idbGetForTrip=(scope,store,id)=>idb.idbGet(store,id,scope);
 const window={addEventListener:(name,fn)=>listeners.set(name,fn),dispatchEvent:e=>events.push(e)};
 const context={exports:{},require:id=>id==='./indexedDB'?idb:id==='../firebase'?{auth}:id==='../utils/tripDates'?{normalizeTimestamp:v=>Number(v)||0}:id==='../utils/useAuthIdentity'?{assertCanMutate:()=>{if(!allowed)throw Error('Not authorized')}}:id==='../utils/activityCancellation'?{preserveCancelledPrice:(_,__,v)=>v}:{},
 window,CustomEvent:class C{constructor(type,options){this.type=type;this.detail=options.detail}},localStorage:{getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)},console:{warn(){},error(){},log(){}}};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(process.env.STORAGE_UNDER_TEST||'src/storage/storageService.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
 return {s:context.exports.storageService,reads,writes,events,change:(t,u=uid)=>{trip=t;uid=u;listeners.get('trip_config_changed')?.()},forbid:()=>allowed=false,delayReads:()=>delayReads=true,delayPuts:()=>delayPuts=true};
}
const tick=()=>new Promise(r=>setImmediate(r));
(async()=>{
 for(const method of ['updateTappa','updateRistorante','updateShopping','saveTripBudget','reorderNote']){
  const f=fixture();f.delayReads();
  const task=method==='saveTripBudget'?f.s[method](125):method==='reorderNote'?f.s[method](['same-id']):f.s[method]('same-id',{titolo:'A updated'});
  await tick();assert.equal(f.reads.length,1,method);f.change('B','uid-B');f.reads.shift()();await task.catch(()=>{});
  assert.equal(f.writes.length,0,method+' must not affect B');assert.equal(f.events.length,0,method+' must not publish A data as B');
 }
 for(const change of [f=>f.change('B','uid-B'),f=>f.change('A','uid-B'),f=>{f.change('B');f.change('A')},f=>f.forbid()]){
  const f=fixture();f.delayPuts();const p=f.s.saveSetting('private-example','A only');await tick();change(f);f.reads.shift()();await assert.rejects(p);assert.equal(f.writes.length,0);assert.equal(f.events.length,0);
 }
 const f=fixture();await f.s.updateTappa('same-id',{titolo:'A updated'});assert.equal(f.writes[0].scope,'A');assert.equal(f.writes[0].item.titolo,'A updated');assert(f.events.some(e=>e.type==='roadbook_data_mutated'));
 await f.s.saveTripBudget(125);assert.equal(f.writes[1].item.amount,125);assert.equal(f.writes[2].id,'trip_budget_goal');assert(f.writes.every(x=>x.scope==='A'));
 console.log('PASS actual mutation methods: trip/account/authorization switch and A→B→A, delayed commits, valid same-trip update and budget');
})().catch(err=>{console.error(err);process.exitCode=1;});
