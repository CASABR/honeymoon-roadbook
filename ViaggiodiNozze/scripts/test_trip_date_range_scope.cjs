const fs=require('node:fs');const ts=require('typescript');const vm=require('node:vm');const assert=require('node:assert/strict');
const configA={id:'fixture-a',startDate:'2027-01-01',endDate:'2027-01-03'};
const configB={id:'fixture-b',startDate:'2027-02-01',endDate:'2027-02-03'};
let config=configA;const events=new Map(),reads=[];
const source=(days=[])=>({days,activities:[],transports:[],tappe:[],ristoranti:[],shopping:[],accommodations:[]});
const env={exports:{},require:id=>id==='./tripConfig'?{getTripConfig:()=>config}:id==='../storage/storageService'?{storageService:{readTripScheduleSource:()=>new Promise((resolve,reject)=>reads.push({resolve,reject}))}}:{},window:{addEventListener:(name,fn)=>events.set(name,fn)},localStorage:{getItem:k=>k==='houni_trip_id'?config?.id||null:null},console};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/utils/tripDates.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,env);
const api=env.exports,tick=()=>new Promise(r=>setImmediate(r));
(async()=>{
 const a=api.getTripDateRange();await tick();config=configB;events.get('trip_config_changed')?.();
 const b=api.getTripDateRange();await tick();reads[1].resolve(source([{date:'2027-02-04'}]));assert.equal((await b).maxTripDate,'2027-02-04');
 reads[0].resolve(source([{date:'2026-01-01'}]));const obsolete=await a;assert.equal(obsolete.minTripDate,'2027-02-01','stale A may not mix its dates with B');
 assert.equal((await api.getTripDateRange()).maxTripDate,'2027-02-04','late response must not overwrite B cache');
 // A failed read should show only the active trip range, never the honeymoon dates.
 events.get('roadbook_data_mutated')?.();const failure=api.getTripDateRange();await tick();reads[2].reject(Error('synthetic unavailable'));const result=await failure;assert.equal(result.minTripDate,'2027-02-01');assert.equal(result.maxTripDate,'2027-02-03');
 const retry=api.getTripDateRange();await tick();assert.equal(reads.length,4,'failed read should not cache fallback');reads[3].resolve(source([{date:'2027-02-06'}]));assert.equal((await retry).maxTripDate,'2027-02-06');
 console.log('PASS date-range stale load, trip separation and non-honeymoon failure fallback');
})().catch(err=>{console.error(err);process.exitCode=1;});
