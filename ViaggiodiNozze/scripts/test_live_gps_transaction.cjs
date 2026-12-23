const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const source = fs.readFileSync(path.join(__dirname, '../src/services/liveGpsService.ts'), 'utf8');
const compiled = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
class Timestamp { constructor(ms){this.ms=ms;} toDate(){return new Date(this.ms);} static fromMillis(ms){return new Timestamp(ms);} }
class FakeDate extends Date { static now(){return now;} }
const begin = Date.now();
let now = begin, online = true, delayRead = 0, transactionCount=0, failCleanup=false;
const docs = new Map(), writes=[];
const auth = { currentUser: {uid:'gps-coordinator'} };
const device = 'synthetic-phone-a-123';
const leasePath = 'live_feeds/synthetic-test/gps_control/current';
const locPath = 'live_feeds/synthetic-test/locations/current';
const sdk = {
  Timestamp, doc: (_db,...parts)=>parts.join('/'),
  serverTimestamp: ()=>Timestamp.fromMillis(now),
  runTransaction: async (_db, body) => {
    transactionCount++;
    if (!online) throw Object.assign(new Error('offline'),{code:'unavailable'});
    const pending = [];
    const result = await body({
      get: async p => { if (p===leasePath) now+=delayRead;return {data:()=>docs.get(p)}; },
      set: (p,d)=>pending.push({p,d}),
      update: (p,d)=>pending.push({p,d:{...docs.get(p),...d}}),
    });
    for(const entry of pending){
      if(failCleanup&&entry.p===locPath&&entry.d.status!=='active') throw new Error('test failure in location cleanup');
      docs.set(entry.p,entry.d);writes.push(entry);
    }
    return result;
  },
};
const exports_ = {};
vm.runInNewContext(compiled,{
  exports:exports_,Date:FakeDate,console,
  require: (id)=>id==='firebase/firestore'?sdk:id==='../firebase'?{db:{},auth}:{getOrCreateDeviceId:()=>device},
});
const service=exports_.liveGpsService;
const assign=(generation=now)=>docs.set(leasePath,{holderUid:'gps-coordinator',holderDeviceId:device,expiresAt:Timestamp.fromMillis(begin+3_600_000),updatedAt:Timestamp.fromMillis(generation),status:'active'});
const identity=(generation=begin)=>({holderUid:'gps-coordinator',holderDeviceId:device,expiresAt:new Date(begin+3_600_000),updatedAt:new Date(generation)});
const fix=(capturedAt=now)=>({lat:41,lng:12,accuracy:500,capturedAt});
(async()=>{
  assign();
  await assert.rejects(service.publishLocation('synthetic-test',fix(begin-61_000),{force:true}),/posizione recente/);
  assert.equal(transactionCount,0,'stale fix not written');
  delayRead=10_000;
  await assert.rejects(service.publishLocation('synthetic-test',fix(begin-55_000),{force:true}),/posizione recente/);
  assert.equal(writes.length,0,'age checked again after waiting for server');
  delayRead=0;
  let stillCurrent=true;
  const before=transactionCount;
  assert.equal(await service.publishLocation('synthetic-test',fix(),{force:true,mayPublish:()=>false}),false);
  assert.equal(transactionCount,before,'cancelled scope never opens transaction');
  const cancelDuringRead=service.publishLocation('synthetic-test',fix(),{force:true,mayPublish:()=>stillCurrent});
  stillCurrent=false;
  await assert.rejects(cancelDuringRead,/non è più attiva/);
  assert.equal(writes.length,0,'switching scope during lease read prevents transaction write');
  stillCurrent=true;
  const cancelGuide=service.assignGuide('synthetic-test','gps-coordinator',device,()=>stillCurrent);
  stillCurrent=false;
  await assert.rejects(cancelGuide,/Sessione GPS cambiata/);
  assert.equal(writes.length,0,'trip switch blocks stale assignment after lease read');
  online=false;
  await assert.rejects(service.publishLocation('synthetic-test',fix(),{force:true}),/Connessione/);
  assert.equal(writes.length,0,'offline does not buffer a public fix');
  online=true;
  assert.equal(await service.publishLocation('synthetic-test',fix(),{force:true}),true);
  assert.equal(docs.get(locPath).accuracy,500);
  assert.ok(!Object.hasOwn(docs.get(locPath),'capturedAt'),'rules-compatible payload');
  assign(begin+500); // Same device, different generation; a delayed stop must never stop it.
  assert.equal(await service.pauseOrStop('synthetic-test','stopped',identity(begin)),'superseded');
  assert.equal(docs.get(leasePath).status,'active');
  failCleanup=true;
  assert.equal(await service.pauseOrStop('synthetic-test','stopped',identity(begin+500)),'confirmed');
  assert.equal(docs.get(leasePath).status,'stopped','lease revokes public access independently of secondary point write');
  await assert.rejects(service.publishLocation('synthetic-test',fix(),{force:true}),/non è più attiva/);
  assert.equal(await service.pauseOrStop('synthetic-test','stopped',identity(begin+500)),'confirmed','retry is idempotent after lost ack');
  console.log('PASS GPS: stale at entry and commit, offline no write, rules-compatible fresh fix, generation-safe authoritative Stop, idempotent retry');
})().catch(err=>{console.error(err);process.exitCode=1;});
