// Real SDK and rules, synthetic project and loopback emulator ONLY.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const sdk=require('firebase/firestore');
const {initializeApp,deleteApp}=require('firebase/app');
const {spawn}=require('node:child_process');
const project='demo-hounigo-atomic-trip', host='127.0.0.1', port=8307;
const jar=process.env.HOUNIGO_FIRESTORE_EMULATOR_JAR;
assert.ok(jar&&fs.existsSync(jar),'Set HOUNIGO_FIRESTORE_EMULATOR_JAR to local emulator JAR');
const rules=path.resolve(__dirname,'../firestore.rules');
const emu=spawn('java',['-jar',jar,'--host',host,'--port',String(port),'--project_id',project,'--single_project_mode','true','--rules',rules],{stdio:['ignore','ignore','inherit']});
const source=fs.readFileSync(path.join(__dirname,'../src/services/tripCreationService.ts'),'utf8');
const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}});
const storage=new Map(), localStorage={getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
function load(db,auth){
 const deps={'firebase/firestore':sdk,'../firebase':{auth,db},'../utils/withTimeout':{rejectAfter:async promise=>promise}};
 const module={exports:{}};
 Function('require','exports','module','localStorage',outputText)(id=>{if(!(id in deps))throw Error('Unexpected '+id);return deps[id]},module.exports,module,localStorage);
 return module.exports;
}
const instances=[];
function connect(name,uid){
 const app=initializeApp({projectId:project,apiKey:'synthetic-fixture-key'},name);instances.push(app);
 const db=sdk.getFirestore(app);
 sdk.connectFirestoreEmulator(db,host,port,{mockUserToken:{sub:uid,email:'fixture@example.test'}});
 return db;
}
(async()=>{
 try{
  let ready=false;
  for(let i=0;i<100;i++){if(emu.exitCode!==null)throw Error('Emulator exited');if(await fetch('http://'+host+':'+port,{signal:AbortSignal.timeout(500)}).then(()=>true,()=>false)){ready=true;break;}await new Promise(r=>setTimeout(r,200));}
  assert.ok(ready);
  const uid='fixture-owner', db=connect('phone-A',uid), auth={currentUser:{uid,isAnonymous:false}}, api=load(db,auth);
  const fields={title:'Fixture holiday',ownerName:'Fixture owner',startDate:'2027-02-18',endDate:'2027-02-19'};
  // Preexisting real profile with both timestamps is the historically failing case.
  await sdk.setDoc(sdk.doc(db,'users',uid),{uid,isAnonymous:false,lastAccessAt:sdk.serverTimestamp(),lastSeenAt:sdk.serverTimestamp()});
  // Ordinary access/activity updates may change one server timestamp without
  // requiring the other timestamp to be rewritten. Prevent fabricated dates.
  const userRef=sdk.doc(db,'users',uid);
  await sdk.updateDoc(userRef,{lastSeenAt:sdk.serverTimestamp()});
  await sdk.updateDoc(userRef,{lastAccessAt:sdk.serverTimestamp()});
  await assert.rejects(sdk.updateDoc(userRef,{lastSeenAt:sdk.Timestamp.fromMillis(100)}));
  await assert.rejects(sdk.updateDoc(userRef,{lastAccessAt:sdk.deleteField()}));
  const first=await api.createPrivateTrip(uid,fields);
  const phoneB=connect('phone-B',uid);
  const profile=await sdk.getDocFromServer(sdk.doc(phoneB,'users',uid));
  assert.deepEqual(profile.data().associatedTripIds,[first.id]);
  assert.equal((await sdk.getDocFromServer(sdk.doc(phoneB,'trips',first.id))).data().title,fields.title);
  assert.equal((await sdk.getDocFromServer(sdk.doc(phoneB,'trips',first.id,'members',uid))).data().role,'owner');
  await sdk.updateDoc(sdk.doc(phoneB,'trips',first.id),{title:'Edited on second phone'});
  const recovered=await api.createPrivateTrip(uid,fields);
  assert.equal(recovered.id,first.id);assert.equal(recovered.title,'Edited on second phone');
  api.clearPendingTripCreation(uid,first.id);
  const second=await api.createPrivateTrip(uid,{...fields,title:'Second trip'});
  assert.notEqual(first.id,second.id);
  assert.deepEqual((await sdk.getDocFromServer(sdk.doc(phoneB,'users',uid))).data().associatedTripIds,[first.id,second.id]);
  const stranger=connect('stranger','fixture-other');
  await assert.rejects(sdk.getDocFromServer(sdk.doc(stranger,'trips',first.id)));
  auth.currentUser={uid:'fixture-other',isAnonymous:false};
  await assert.rejects(api.createPrivateTrip(uid,fields),/Accedi/);
  console.log('PASS real Firestore SDK/rules: existing profile with both timestamps, atomic trip/member/index, fresh same-account phone, retry preserves edits, intentional second trip, cross-account denial.');
 }finally{await Promise.all(instances.map(deleteApp));emu.kill();}
})().catch(err=>{console.error(err);process.exitCode=1;});
