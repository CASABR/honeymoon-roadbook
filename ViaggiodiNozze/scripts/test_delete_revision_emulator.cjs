// Actual Firebase SDK + unchanged repository rules against synthetic loopback only.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript'),sdk=require('firebase/firestore');
const {initializeApp,deleteApp}=require('firebase/app'),{spawn}=require('node:child_process');
const project='demo-hounigo-delete-revision',host='127.0.0.1',port=8314,jar=process.env.HOUNIGO_FIRESTORE_EMULATOR_JAR;
assert(jar&&fs.existsSync(jar),'Local emulator JAR required');
const emu=spawn('java',['-jar',jar,'--host',host,'--port',String(port),'--project_id',project,'--single_project_mode','true','--rules',path.resolve(__dirname,'../firestore.rules')],{stdio:['ignore','ignore','inherit']});
const instances=[],uid='fixture-owner',auth={currentUser:{uid,isAnonymous:false}},local=new Map(),storage=new Map(),conflicts=[];
const localStorage={getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
function connect(name,account=uid){const app=initializeApp({projectId:project,apiKey:'synthetic-fixture-key'},name);instances.push(app);const db=sdk.getFirestore(app);sdk.connectFirestoreEmulator(db,host,port,{mockUserToken:{sub:account,email:'fixture@example.test'}});return db;}
function load(file,deps){const output=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;const module={exports:{}};Function('require','exports','module','localStorage',output)(id=>deps[id]||{},module.exports,module,localStorage);return module.exports;}
(async()=>{
 try{
  let ready=false;for(let i=0;i<100;i++){if(emu.exitCode!==null)throw Error('Emulator exited');if(await fetch('http://'+host+':'+port,{signal:AbortSignal.timeout(600)}).then(()=>true,()=>false)){ready=true;break;}await new Promise(r=>setTimeout(r,200));}assert(ready);
  const db=connect('phone-A'),second=connect('phone-B');
  await sdk.setDoc(sdk.doc(db,'users',uid),{uid,isAnonymous:false,lastAccessAt:sdk.serverTimestamp(),lastSeenAt:sdk.serverTimestamp()});
  const create=load('src/services/tripCreationService.ts',{'firebase/firestore':sdk,'../firebase':{db,auth},'../utils/withTimeout':{rejectAfter:async p=>p}});
  const trip=(await create.createPrivateTrip(uid,{title:'Fixture delete trip',ownerName:'Fixture owner',startDate:'2027-01-01',endDate:'2027-01-02'})).id;
  const stores=Object.fromEntries(['GIORNI','ATTIVITA','ALLOGGI','TRASPORTI','DOCUMENTI','ROUTES','TAPPE','RISTORANTI','SHOPPING','SPESE','NOTE','BAGAGLI','SETTINGS'].map(x=>[x,x.toLowerCase()]));
  const idb={STORES:stores,idbGet:async(s,id)=>structuredClone(local.get(s+'/'+id)),idbCommitRemoteTombstone:async(_t,s,id,before,previous,next,remove,fence)=>{if(!fence()||JSON.stringify(local.get(s+'/'+id))!==JSON.stringify(before)||JSON.stringify(local.get('settings/'+next.id))!==JSON.stringify(previous))return false;if(remove)local.delete(s+'/'+id);local.set('settings/'+next.id,structuredClone(next));return true;}};
  const deps={'firebase/firestore':sdk,'../firebase':{db,auth},'./indexedDB':idb,'../utils/tripConfig':{getTripConfig:()=>({id:trip})},'../utils/useAuthIdentity':{isCloudAuthorized:()=>true,isTripAuthRevoked:()=>false,getAuthoritativeCloudRole:()=> 'owner'},'../utils/tripDates':{normalizeTimestamp:v=>Number(v)||0},'../utils/securityDataSplitter':{normalizeEntityType:x=>x,getVaultDocId:(t,id)=>t+'_'+id},'./localMutationQueue':{saveConflictBackup:async c=>{conflicts.push(c);return c.id;}}};
  const {SyncService}=load('src/storage/syncService.ts',deps),service=Object.create(SyncService.prototype);Object.assign(service,{tripId:trip,isDestroyed:false,canWriteToCloud:()=>true});
  const now=Date.now(),base=now-20000,cut=now-10000,newer=now-1000;
  const ref=(s,id,client=db)=>sdk.doc(client,'trips',trip,s,id),record=(id,updatedAt=base)=>({id,createdAt:base-1000,updatedAt,title:'Fixture',amount:42});
  const mark=(s,id)=>{const marker={id:'tombstone_'+s+'_'+id,value:{entityType:s,deletedId:id,deletedAt:cut,timestamp:cut,baseUpdatedAt:base,baseCreatedAt:base-1000,pending:true,explicitDeleteBy:uid}};local.set('settings/'+marker.id,marker);return marker;};
  await sdk.setDoc(ref('spese','edited'),record('edited'));mark('spese','edited');
  await sdk.updateDoc(ref('spese','edited',second),{updatedAt:newer,amount:73});
  await assert.rejects(service.commitExplicitDeletion('spese','edited',()=>true),/changed/);
  assert.equal((await sdk.getDocFromServer(ref('spese','edited'))).data().amount,73);
  assert.equal((await sdk.getDocFromServer(ref('settings','tombstone_spese_edited'))).exists(),false);
  assert.equal(conflicts.length,1);
  // Card + scoped vault delete together, legacy raw-ID vault belonging to another card stays.
  await sdk.setDoc(ref('attivita','same'),{id:'same',createdAt:base-1000,updatedAt:base,title:'Fixture',publicSchemaVersion:0});
  await sdk.setDoc(ref('private_credentials','attivita_same'),{id:'attivita_same',tripId:trip,entityId:'same',entityType:'attivita',updatedAt:base,bookingCode:'SYNTHETIC'});
  await sdk.setDoc(ref('private_credentials','same'),{id:'same',tripId:trip,entityId:'other',entityType:'alloggio',updatedAt:base});
  mark('attivita','same');assert.equal(await service.commitExplicitDeletion('attivita','same',()=>true),true);
  assert.equal((await sdk.getDocFromServer(ref('attivita','same',second))).exists(),false);
  assert.equal((await sdk.getDocFromServer(ref('private_credentials','attivita_same',second))).exists(),false);
  assert.equal((await sdk.getDocFromServer(ref('private_credentials','same',second))).exists(),true);
  assert.equal((await sdk.getDocFromServer(ref('settings','tombstone_attivita_same',second))).data().value.deletedAt,cut);
  assert.equal(await service.commitExplicitDeletion('attivita','same',()=>true),true);
  const outsider=connect('outsider','fixture-other');await assert.rejects(sdk.getDocFromServer(ref('settings','tombstone_attivita_same',outsider)));
  console.log('PASS real Firestore SDK/rules: newer second-device edit preserved, atomic explicit card+typed-vault deletion, unrelated vault retained, original timestamp, idempotent retry, outsider denied.');
 }finally{await Promise.all(instances.map(deleteApp));emu.kill();}
})().catch(err=>{console.error(err);process.exitCode=1;});
