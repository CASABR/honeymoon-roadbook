// Run only against the loopback Firestore emulator, no real records/credentials.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {initializeApp,deleteApp} = require('firebase/app');
const sdk = require('firebase/firestore');
const host = '127.0.0.1';
const port = Number(process.env.HOUNIGO_TEST_EMULATOR_PORT || 8311);
const projectId = 'demo-hounigo-invite-boundary';
const rules = process.env.HOUNIGO_TEST_RULES || path.resolve(__dirname,'../firestore.rules');
const jar = process.env.HOUNIGO_FIRESTORE_EMULATOR_JAR;
assert.ok(jar && fs.existsSync(jar),'Set HOUNIGO_FIRESTORE_EMULATOR_JAR');
const emu = spawn('java',['-jar',jar,'--host',host,'--port',String(port),'--project_id',projectId,'--single_project_mode','true','--rules',rules],{stdio:['ignore','ignore','inherit']});
const apps = [];
function db(uid, suffix='') {
 const app = initializeApp({projectId,apiKey:'fake-fixture-only'},uid+suffix);apps.push(app);
 const firestore=sdk.getFirestore(app);
 sdk.connectFirestoreEmulator(firestore,host,port,{mockUserToken:{sub:uid,email:'fixture@example.test'}});
 return firestore;
}
const trip = (d,id) => sdk.doc(d,'trips',id);
const member = (d,id,uid) => sdk.doc(d,'trips',id,'members',uid);
const invite = (d,id,token) => sdk.doc(d,'trips',id,'invites',token);
const ownerUID='fixture-owner', copilotUID='fixture-copilot', viewerUID='fixture-viewer', attackerUID='fixture-invite-abuser';
async function create(d,id,uid=ownerUID) {
 const batch=sdk.writeBatch(d);
 batch.set(trip(d,id),{title:'Synthetic only',ownerUid:uid,members:[uid]});
 batch.set(member(d,id,uid),{uid,role:'owner'});
 await batch.commit();
}
async function issue(d,id,token) {
 await sdk.setDoc(invite(d,id,token),{inviteToken:token,tripId:id,role:'copilota',createdBy:ownerUID,status:'active',expiresAt:sdk.Timestamp.fromMillis(Date.now()+3600e3)});
}
function redeem(d,id,token,uid,rootMembers) {
 const batch=sdk.writeBatch(d);
 batch.set(member(d,id,uid),{role:'copilota',uid,inviteToken:token});
 batch.update(invite(d,id,token),{status:'used',usedBy:uid,usedAt:sdk.serverTimestamp()});
 batch.update(trip(d,id),{members:rootMembers||sdk.arrayUnion(uid),updatedAt:sdk.serverTimestamp()});
 return batch.commit();
}
async function setupLegacy(d) {
 // Seed synthetic legacy master (no ownerId, copilota doc not in members) via emulator admin bypass.
 const base=`http://${host}:${port}/v1/projects/${projectId}/databases/(default)/documents`;
 const write=async(p,fields)=>{
  const res=await fetch(`${base}/${p}`,{method:'PATCH',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify({fields})});
  assert.ok(res.ok,await res.text());
 };
 await write('trips/0000',{title:{stringValue:'Synthetic master'},ownerUid:{stringValue:ownerUID},members:{arrayValue:{values:[{stringValue:ownerUID}]}}});
 await write(`trips/0000/members/${copilotUID}`,{uid:{stringValue:copilotUID},role:{stringValue:'copilota'}});
 await write('invites/fixture-legacy-token',{tripId:{stringValue:'legacy-fixture'}});
}
function loadInviteService(d, user, loseAck=false, overrides={}) {
 const ts=require('typescript');
 const source=fs.readFileSync(path.resolve(__dirname,'../src/services/tripInviteService.ts'),'utf8');
 const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}});
 const auth=overrides.auth||{currentUser:user}, storage=new Map(), localStorage={getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)};
 let commits=0;
 const deps={
  'firebase/firestore':{...sdk,...overrides.firestore,writeBatch:d=>{
   const batch=sdk.writeBatch(d);const commit=batch.commit.bind(batch);
   batch.commit=async()=>{commits++;await commit();if(loseAck){loseAck=false;throw Error('Synthetic lost acknowledgement');}};
   return batch;
  }},
  'firebase/auth':{},
  '../firebase':{db:d,auth},
  '../utils/copilotAccount':{hasRecoverableCopilotAccount:u=>Boolean(u?.uid&&!u.isAnonymous)},
  '../utils/withTimeout':{rejectAfter:p=>p},
 };
 const module={exports:{}};
 Function('require','exports','module','localStorage',outputText)(id=>{if(!(id in deps))throw Error('Unexpected '+id);return deps[id]},module.exports,module,localStorage);
 return {service:module.exports,auth,commits:()=>commits};
}
function loadRecoveryService(d,user,unavailablePath='') {
 const ts=require('typescript');
 const auth={currentUser:user}, writes=[];
 const firestore={...sdk,getDocFromServer:ref=>{
   if(ref.path===unavailablePath) throw Object.assign(Error('Synthetic unavailable'),{code:'unavailable'});
   return sdk.getDocFromServer(ref);
 }};
 const invite=loadInviteService(d,user,false,{auth,firestore}).service;
 function load(file, deps) {
   const source=fs.readFileSync(path.resolve(__dirname,file),'utf8').replace(/import\.meta\.env/g,'({DEV:false})');
   const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}});
   const module={exports:{}};
   Function('require','exports','module','localStorage','sessionStorage',outputText)(id=>{if(!(id in deps))throw Error('Unexpected '+id);return deps[id]},module.exports,module,{getItem:()=>null},undefined);
   return module.exports;
 }
 const discovery=load('../src/utils/tripDiscovery.ts',{});
 const socialEntry=load('../src/utils/socialEntry.ts',{});
 const deps={
   'firebase/auth':{}, 'firebase/firestore':firestore, '../firebase':{db:d,auth},
   '../config/freeArchitecture':{}, '../utils/tripDiscovery':discovery, '../utils/socialEntry':socialEntry, './tripInviteService':invite,
   './userAccessService':{getCustomUserDisplayName:()=>null,recordUserAccess:async()=>{}},
   '../utils/tripConfig':{getKnownTripIds:()=>['not-this-account'],saveTripConfig:cfg=>writes.push(['config',cfg.id]),normalizeTripConfig:cfg=>cfg,addKnownTripId:()=>{}},
   '../storage/storageService':{storageService:{setDeviceRole:role=>writes.push(['role',role])}},
   '../utils/deviceSession':{persistDeviceSession:(id,role)=>writes.push(['session',id,role])},
 };
 return {api:load('../src/services/accountService.ts',deps),auth,writes};
}
(async()=>{
 try {
  let ready=false;
  for(let i=0;i<100;i++){if(emu.exitCode!==null)throw Error('Emulator exited');if(await fetch(`http://${host}:${port}`,{signal:AbortSignal.timeout(500)}).then(()=>true,()=>false)){ready=true;break;}await new Promise(r=>setTimeout(r,200));}
  assert.ok(ready);
  const owner=db(ownerUID), copilot=db(copilotUID), viewer=db(viewerUID), attacker=db(attackerUID);
  const baseline=process.env.HOUNIGO_EXPECT_BASELINE==='1';
  const denied=async action=>baseline ? await action() : await assert.rejects(action(),err=>err.code==='permission-denied');
  // Before the candidate: inconsistent owners become immutable, and a user can make a reserved master trip.
  await denied(()=>sdk.setDoc(trip(attacker,'dual-owners'),{ownerUid:attackerUID,ownerId:ownerUID,members:[attackerUID]}));
  await denied(()=>sdk.setDoc(trip(attacker,'0000'),{ownerUid:attackerUID,members:[attackerUID]}));
  await setupLegacy(owner);
  assert.ok((await sdk.getDocFromServer(sdk.doc(attacker,'invites','fixture-legacy-token'))).exists());
  await denied(()=>sdk.getDocsFromServer(sdk.collection(attacker,'invites')));
  assert.equal((await sdk.getDocFromServer(trip(copilot,'0000'))).data().title,'Synthetic master');
  await sdk.setDoc(sdk.doc(copilot,'trips','0000','documenti','fixture'),{title:'Synthetic only'});
  await sdk.updateDoc(trip(copilot,'0000'),{title:'Legacy copilota still editing'});
  assert.equal((await sdk.getDocFromServer(trip(owner,'0000'))).data().title,'Legacy copilota still editing');
  // Every valid app invite writes root + member + invite together.
  await create(owner,'test-trip');
  await issue(owner,'test-trip','valid-token');
  await redeem(copilot,'test-trip','valid-token',copilotUID);
  assert.equal((await sdk.getDocFromServer(member(owner,'test-trip',copilotUID))).data().role,'copilota');
  assert.deepEqual((await sdk.getDocFromServer(trip(owner,'test-trip'))).data().members,[ownerUID,copilotUID]);
  await sdk.updateDoc(trip(copilot,'test-trip'),{title:'Copilota edit works'});
  // User with the token alone can currently burn an unused invite without joining.
  await issue(owner,'test-trip','burn-token');
  await denied(()=>sdk.updateDoc(invite(attacker,'test-trip','burn-token'),{status:'used',usedBy:attackerUID,usedAt:sdk.serverTimestamp()}));
  if(!baseline){assert.equal((await sdk.getDocFromServer(invite(owner,'test-trip','burn-token'))).data().status,'active');}
  // Same valid invite but with an attacker-selected replacement array, not an arrayUnion.
  await issue(owner,'test-trip','replacement-token');
  await denied(()=>redeem(attacker,'test-trip','replacement-token',attackerUID,[ownerUID,attackerUID,viewerUID]));
  if(!baseline){assert.deepEqual((await sdk.getDocFromServer(trip(owner,'test-trip'))).data().members,[ownerUID,copilotUID]);}
  // Legacy viewers in non-master trips can read a sanitized root but may not edit it.
  await sdk.updateDoc(trip(owner,'test-trip'),{members:sdk.arrayUnion(viewerUID)});
  assert.ok((await sdk.getDocFromServer(trip(viewer,'test-trip'))).exists());
  await denied(()=>sdk.updateDoc(trip(viewer,'test-trip'),{title:'Viewer tamper'}));
  if(!baseline){
   // Test the real automatic award path in the isolated emulator, with
   // two privileged devices, and prove that viewers cannot read/write its records.
   const loadMissionService=(d,uid,role)=>{
    const ts=require('typescript'),cache=new Map(),eventWindow=new EventTarget();
    const auth={currentUser:{uid,isAnonymous:false},onAuthStateChanged:()=>()=>{}};
    const load=file=>{
     if(cache.has(file))return cache.get(file).exports;
     const mod={exports:{}};cache.set(file,mod);
     const source=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
     new Function('require','exports','window',source)(id=>{
      if(id==='firebase/firestore')return sdk;
      if(id==='../firebase')return {db:d,auth};
      if(id==='../utils/tripConfig')return {getTripConfig:()=>({id:'test-trip'})};
      if(id==='../utils/useAuthIdentity')return {getAuthoritativeCloudRole:()=>role,isTripAuthRevoked:()=>false};
      if(id==='../utils/reliableTimeZone')return {getLocalIsoDate:()=> '2026-12-20'};
      return load(path.resolve(path.dirname(file),id+'.ts'));
     },mod.exports,eventWindow);
     return mod.exports;
    };
    return load(path.resolve(__dirname,'../src/services/tripMissionStore.ts')).sharedTripMissions;
   };
   await sdk.setDoc(sdk.doc(owner,'trips','test-trip','note','award-fixture'),{id:'award-fixture',recordKind:'nota',content:'Synthetic memory',createdAt:Date.parse('2026-12-20T12:00Z')});
   const a=loadMissionService(owner,ownerUID,'owner'),b=loadMissionService(copilot,copilotUID,'copilota');
   const award=service=>service.loadAutomatic('test-trip',service===a?ownerUID:copilotUID,'2026-12-19','2026-12-22',undefined,{award:true});
   const [ownerProgress,copilotProgress]=await Promise.all([award(a),award(b)]);
   assert.equal(ownerProgress.note,1);assert.equal(copilotProgress.note,1);
   const awards=await sdk.getDocsFromServer(sdk.collection(owner,'trips','test-trip','settings'));
   const stampIds=awards.docs.map(doc=>doc.id).filter(id=>id.startsWith('trip_mission_v1_auto_award_')).sort();
   assert.deepEqual(stampIds,['trip_mission_v1_auto_award_copilot','trip_mission_v1_auto_award_note']);
   const noteAward=d=>sdk.doc(d,'trips','test-trip','settings','trip_mission_v1_auto_award_note');
   const original=(await sdk.getDocFromServer(noteAward(owner))).data();
   assert.deepEqual(original.value,{status:'done',version:1});
   assert.deepEqual((await sdk.getDocFromServer(noteAward(copilot))).data(),original);
   await award(b);assert.deepEqual((await sdk.getDocFromServer(noteAward(owner))).data(),original);
   await sdk.deleteDoc(sdk.doc(owner,'trips','test-trip','note','award-fixture'));
   await award(a);assert.deepEqual((await sdk.getDocFromServer(noteAward(owner))).data(),original);
   await denied(()=>sdk.getDocFromServer(noteAward(viewer)));
   await denied(()=>sdk.setDoc(noteAward(viewer),{id:'trip_mission_v1_auto_award_note',value:{status:'done',version:1},updatedAt:Date.now()}));
   await denied(()=>sdk.getDocFromServer(noteAward(attacker)));
   const viewerService=loadMissionService(viewer,viewerUID,'viewer');
   await assert.rejects(viewerService.loadAutomatic('test-trip',viewerUID,'2026-12-19','2026-12-22',undefined,{award:true}),/Sessione non disponibile/);
   console.log('PASS real automatic award transactions: owner+copilot, stable receipt, private viewer boundary');
  }

  // The actual owner can continue creating/revoking invites and changing trip metadata.
  await sdk.updateDoc(invite(owner,'test-trip','burn-token'),{status:'revoked'});
  await sdk.updateDoc(trip(owner,'test-trip'),{title:'Owner edit works'});
  if(!baseline){
   // Real service, real emulator-backed SDK. A simulated response loss occurs only AFTER the commit.
   const secondUID='fixture-second-phone-user', second=db(secondUID), sameAccount=db(secondUID,'-phoneB');
   const session={uid:secondUID,isAnonymous:false,displayName:'Synthetic camper'};
   await create(owner,'service-trip');
   await issue(owner,'service-trip','one-time-fixture-token');
   await sdk.setDoc(sdk.doc(second,'users',secondUID),{uid:secondUID,isAnonymous:false,lastAccessAt:sdk.serverTimestamp(),lastSeenAt:sdk.serverTimestamp()});
   const fixture=loadInviteService(second,session,true);
   assert.equal((await fixture.service.validateTripInvite('service-trip','one-time-fixture-token')).valid,true);
   const uncertain=await fixture.service.redeemTripInvite('service-trip','one-time-fixture-token',session);
   assert.equal(uncertain.success,false);
   const profile=await sdk.getDocFromServer(sdk.doc(sameAccount,'users',secondUID));
   assert.deepEqual(profile.data().associatedTripIds,['service-trip']);
   assert.equal((await sdk.getDocFromServer(trip(sameAccount,'service-trip'))).data().title,'Synthetic only');
   assert.equal((await fixture.service.redeemTripInvite('service-trip','one-time-fixture-token',session)).success,true);
   assert.equal(fixture.commits(),1,'Retry must not consume the invite or overwrite membership again');
   await sdk.updateDoc(member(owner,'service-trip',secondUID),{name:'Owner edited name'});
   assert.equal((await fixture.service.redeemTripInvite('service-trip','one-time-fixture-token',session)).success,true);
   assert.equal((await sdk.getDocFromServer(member(owner,'service-trip',secondUID))).data().name,'Owner edited name');
   const revoke=sdk.writeBatch(owner);
   revoke.delete(member(owner,'service-trip',secondUID));revoke.update(trip(owner,'service-trip'),{members:sdk.arrayRemove(secondUID)});await revoke.commit();
   assert.equal((await fixture.service.validateTripInvite('service-trip','one-time-fixture-token')).valid,false,'Used invite does not restore revoked membership');
   assert.equal((await fixture.service.redeemTripInvite('service-trip','one-time-fixture-token',session)).success,false);
   fixture.auth.currentUser={uid:'another-session',isAnonymous:false};
   assert.equal((await fixture.service.redeemTripInvite('service-trip','one-time-fixture-token',session)).success,false);
   console.log('PASS real invite service: atomic membership + trip + invite + user index; same account second phone; lost acknowledgment retry does not duplicate or overwrite; revoked membership and changed account rejected.');
   // Explicit account recovery must use server-confirmed role, not the legacy members[] alone.
   await create(second,'own-recovery-trip',secondUID);
   await create(owner,'shared-recovery-trip');
   await issue(owner,'shared-recovery-trip','recovery-fixture-token');
   assert.equal((await loadInviteService(second,session).service.redeemTripInvite('shared-recovery-trip','recovery-fixture-token',session)).success,true);
   await create(owner,'viewer-array-only');
   await sdk.updateDoc(trip(owner,'viewer-array-only'),{members:sdk.arrayUnion(secondUID)});
   await create(owner,'viewer-role');
   await sdk.updateDoc(trip(owner,'viewer-role'),{members:sdk.arrayUnion(secondUID)});
   const viewerSeed=await fetch(`http://${host}:${port}/v1/projects/${projectId}/databases/(default)/documents/trips/viewer-role/members/${secondUID}`,{
     method:'PATCH',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},
     body:JSON.stringify({fields:{uid:{stringValue:secondUID},role:{stringValue:'viewer'}}})
   });
   assert.ok(viewerSeed.ok,await viewerSeed.text());
   await sdk.updateDoc(sdk.doc(second,'users',secondUID),{associatedTripIds:sdk.arrayUnion('own-recovery-trip','viewer-array-only','viewer-role')});
   const recovery=loadRecoveryService(sameAccount,session);
   const report=await recovery.api.fetchUserTripsReport(secondUID);
   assert.deepEqual(report.trips.map(t=>[t.id,t.role]).sort(),[['own-recovery-trip','owner'],['shared-recovery-trip','copilota']]);
   assert.ok(report.unverifiedLocalTripIds.includes('not-this-account'));
   const outage=loadRecoveryService(sameAccount,session,`trips/shared-recovery-trip/members/${secondUID}`);
   const partial=await outage.api.fetchUserTripsReport(secondUID);
   assert.deepEqual(partial.trips.map(t=>t.id),['own-recovery-trip']);
   assert.ok(partial.failedIndexedTripIds.includes('shared-recovery-trip'));
   await assert.rejects(recovery.api.switchActiveTrip({id:'viewer-role',title:'Forged old viewer',role:'copilota',isOwner:false}),/non confermato/);
   await assert.rejects(recovery.api.switchActiveTrip({id:'viewer-array-only',title:'Stale array member',role:'copilota',isOwner:false}),/non confermato/);
   assert.equal(recovery.writes.length,0,'Unauthorized summaries must not alter local session');
   await recovery.api.switchActiveTrip(report.trips.find(t=>t.id==='shared-recovery-trip'));
   assert.deepEqual(recovery.writes[0],['session','shared-recovery-trip','copilota']);
   const revokeShared=sdk.writeBatch(owner);
   revokeShared.delete(member(owner,'shared-recovery-trip',secondUID));
   revokeShared.update(trip(owner,'shared-recovery-trip'),{members:sdk.arrayRemove(secondUID)});await revokeShared.commit();
   const before=recovery.writes.length;
   await assert.rejects(recovery.api.switchActiveTrip(report.trips.find(t=>t.id==='shared-recovery-trip')),/non confermato/);
   assert.equal(recovery.writes.length,before,'Revocation after list fetch must not alter current session');
   recovery.auth.currentUser={uid:'another-session'};
   await assert.rejects(recovery.api.fetchUserTripsReport(secondUID),/Account cambiato/);
   const legacy=loadRecoveryService(copilot,{uid:copilotUID,isAnonymous:false});
   const legacyReport=await legacy.api.fetchUserTripsReport(copilotUID);
   assert.equal(legacyReport.trips.find(t=>t.id==='0000')?.role,'copilota');
   console.log('PASS real account recovery: same-account second phone sees verified owner/copilota only; viewers, array-only members and revoked trip excluded; partial outage retained; switch revalidates; legacy 0000 preserved.');

  }
  console.log(baseline?'BASELINE: reproduced dual ownership, reserved trip claim, token burn, member replacement, viewer root tamper, legacy invite enumeration.':'PASS: deny inconsistent owners and reserved claim; preserve old master/coplilot operations; allow atomic invite acceptance; reject token burn/replacement/viewer tamper and legacy invite enumeration; owner and copilota edits intact.');
 } finally { await Promise.all(apps.map(deleteApp)); emu.kill(); }
})().catch(err=>{console.error(err);process.exitCode=1;});
