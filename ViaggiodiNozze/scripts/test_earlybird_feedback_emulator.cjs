// Exercise actual Firestore Lite service against an isolated synthetic emulator.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const sdk = require('firebase/firestore/lite');
const {initializeApp,deleteApp} = require('firebase/app');
const {spawn} = require('node:child_process');
const projectId='demo-hounigo-earlybird', host='127.0.0.1', port=8313;
const jar=process.env.HOUNIGO_FIRESTORE_EMULATOR_JAR;
assert.ok(jar&&fs.existsSync(jar),'Set HOUNIGO_FIRESTORE_EMULATOR_JAR to local emulator JAR');
const rules=path.resolve(__dirname,'../firestore.rules');
const emu=spawn('java',['-jar',jar,'--host',host,'--port',String(port),'--project_id',projectId,'--single_project_mode','true','--rules',rules],{stdio:['ignore','ignore','inherit']});
const source=fs.readFileSync(path.join(__dirname,'../src/services/earlyBirdFeedbackService.ts'),'utf8');
const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}});
const instances=[];
function connect(uid,provider='google.com',verified=true,claims={}){
 const app=initializeApp({projectId,apiKey:'synthetic-fixture-key'},uid);instances.push(app);
 const db=sdk.getFirestore(app);
 sdk.connectFirestoreEmulator(db,host,port,{mockUserToken:{sub:uid,email:'fixture@example.test',email_verified:verified,firebase:{sign_in_provider:provider},...claims}});
 const auth={app,currentUser:{uid,isAnonymous:provider==='anonymous',emailVerified:verified,providerData:[{providerId:provider}]}};
 const module={exports:{}};
 Function('require','exports','module',outputText)(id=>id==='firebase/firestore/lite'?sdk:id==='../firebase'?{auth}:require(id),module.exports,module);
 return {db,auth,api:module.exports};
}
const reportRef=(client,id)=>sdk.doc(client.db,'earlybird_feedback',id);
const limitRef=(client,uid)=>sdk.doc(client.db,'earlybird_feedback_limits',uid);
async function mintAdmin(uid,platform){
 const result=await fetch(`http://${host}:${port}/v1/projects/${projectId}/databases/(default)/documents/system_admins/${uid}`,{
  method:'PATCH',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify({fields:{role:{stringValue:'admin'},platformInsightsOwner:{booleanValue:platform}}})
 });
 assert.ok(result.ok,await result.text());
}
async function expectDenied(promise,label){
 await assert.rejects(promise,e=>String(e?.code).includes('permission-denied'),label);
}
function batch(client,id,{uid=client.auth.currentUser.uid, text='Fixture message', extra={}, time=sdk.serverTimestamp()}={}){
 const b=sdk.writeBatch(client.db);
 b.set(reportRef(client,id),{uid,message:text,version:'1.0',createdAt:time,...extra});
 b.set(limitRef(client,client.auth.currentUser.uid),{lastId:id,updatedAt:sdk.serverTimestamp()});
 return b.commit();
}
(async()=>{
 try{
  let ready=false;
  for(let i=0;i<100;i++){if(emu.exitCode!==null)throw Error('emulator exited');if(await fetch('http://'+host+':'+port,{signal:AbortSignal.timeout(500)}).then(()=>true,()=>false)){ready=true;break;}await new Promise(r=>setTimeout(r,200));}
  assert.ok(ready);
  const submitter=connect('fixture-author'), stranger=connect('fixture-stranger');
  const anonymous=connect('fixture-anon','anonymous',false), unverified=connect('fixture-unverified','google.com',false);
  const ordinaryAdmin=connect('fixture-admin','google.com',true,{admin:true}), owner=connect('fixture-owner');
  await mintAdmin('fixture-admin',false);await mintAdmin('fixture-owner',true);
  await submitter.api.submitEarlyBirdFeedback('fixture-author','report-1','Messaggio di prova','1.7.59');
  const saved=await sdk.getDoc(reportRef(submitter,'report-1'));
  assert.equal(saved.data().message,'Messaggio di prova');
  // Retrying a confirmed write exercises the same lost-ack path; no duplication.
  await submitter.api.submitEarlyBirdFeedback('fixture-author','report-1','Messaggio di prova','1.7.59');
  await assert.rejects(submitter.api.submitEarlyBirdFeedback('fixture-author','report-1','Messaggio differente','1.7.59'));
  await expectDenied(batch(submitter,'report-rapid'),'30s rate limit');
  await expectDenied(sdk.getDoc(reportRef(stranger,'report-1')),'other users cannot read');
  await expectDenied(sdk.getDoc(reportRef(ordinaryAdmin,'report-1')),'ordinary admin cannot read');
  await expectDenied(stranger.api.readEarlyBirdReports('fixture-stranger'),'other users cannot list');
  await expectDenied(submitter.api.readEarlyBirdReports('fixture-author'),'author cannot list collection');
  await expectDenied(ordinaryAdmin.api.readEarlyBirdReports('fixture-admin'),'ordinary admin cannot list');
  assert.equal((await owner.api.readEarlyBirdReports('fixture-owner')).length,1);
  assert.equal((await owner.api.readEarlyBirdReports('fixture-owner'))[0].message,'Messaggio di prova');
  await expectDenied(sdk.getDocs(sdk.query(sdk.collection(owner.db,'earlybird_feedback'),sdk.limit(31))),'bounded owner query');
  await expectDenied(sdk.setDoc(reportRef(stranger,'orphan'),{uid:'fixture-stranger',message:'Orphan report',version:'1.0',createdAt:sdk.serverTimestamp()}),'orphan report');
  await expectDenied(sdk.setDoc(limitRef(stranger,'fixture-stranger'),{lastId:'orphan',updatedAt:sdk.serverTimestamp()}),'orphan rate-limit');
  await expectDenied(batch(anonymous,'anon'),'anonymous write');
  await expectDenied(batch(unverified,'unverified'),'unverified write');
  await expectDenied(batch(stranger,'spoof',{uid:'fixture-author'}),'spoofing');
  await expectDenied(batch(stranger,'oversize',{text:'x'.repeat(1201)}),'oversize');
  await expectDenied(batch(stranger,'extra',{extra:{email:'fixture@example.test'}}),'extra fields');
  await expectDenied(batch(stranger,'forged-time',{time:sdk.Timestamp.fromMillis(100)}),'forged time');
  await expectDenied(sdk.updateDoc(reportRef(submitter,'report-1'),{message:'changed'}),'no direct editing');
  await expectDenied(sdk.deleteDoc(reportRef(owner,'report-1')),'no client deletion');
  await expectDenied(sdk.setDoc(sdk.doc(stranger.db,'system_admins','fixture-stranger'),{role:'admin',platformInsightsOwner:true}),'no client self-authorization');
  // The rejected batches must not consume the legitimate sender's cooldown.
  await stranger.api.submitEarlyBirdFeedback('fixture-stranger','report-2','Secondo messaggio valido','1.7.59');
  assert.equal((await owner.api.readEarlyBirdReports('fixture-owner')).length,2);
  console.log('PASS real Firestore Lite + rules: atomic private feedback, sender verification and cooldown, idempotent retry, owner-only bounded list, cross-account isolation, no self-authorization or orphan writes.');
 }finally{await Promise.all(instances.map(deleteApp));emu.kill();}
})().catch(err=>{console.error(err);process.exitCode=1;});
