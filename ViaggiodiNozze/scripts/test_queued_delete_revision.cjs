const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const now=Date.now(),base=now-20000,cut=now-10000,newer=now-1000,trip='fixture-trip',uid='fixture-owner';
const stores=Object.fromEntries(['GIORNI','ATTIVITA','ALLOGGI','TRASPORTI','DOCUMENTI','ROUTES','TAPPE','RISTORANTI','SHOPPING','SPESE','NOTE','BAGAGLI','SETTINGS'].map(x=>[x,x.toLowerCase()]));
function fixture(){
 const remote=new Map(),local=new Map(),queue=new Map(),conflicts=[],writes=[],deletes=[];
 let allowed=true,afterRead=null,failCommit=false;
 const ref=(store,id)=>'trips/'+trip+'/'+store+'/'+id;
 const record=(id,updatedAt=base)=>({id,createdAt:base-1000,updatedAt,amount:42});
 const marker=(store,id,extra={})=>({id:'tombstone_'+store+'_'+id,value:{entityType:store,deletedId:id,deletedAt:cut,timestamp:cut,baseUpdatedAt:base,baseCreatedAt:base-1000,pending:true,explicitDeleteBy:uid,...extra}});
 const snap=path=>({id:path.split('/').pop(),exists:()=>remote.has(path),data:()=>structuredClone(remote.get(path)),metadata:{fromCache:false,hasPendingWrites:false}});
 const idb={STORES:stores,idbGet:async(s,id)=>structuredClone(local.get(s+'/'+id)),idbPut:async(s,r)=>local.set(s+'/'+r.id,structuredClone(r)),idbGetAll:async s=>[...local].filter(([k])=>k.startsWith(s+'/')).map(([,v])=>structuredClone(v)),
 idbRestoreAfterDeleteConflict:async(_t,s,id,marker,restored,fence)=>{if(!fence()||local.has(s+'/'+id)||JSON.stringify(local.get('settings/'+marker.id))!==JSON.stringify(marker))return false;if(restored)local.set(s+'/'+id,restored);local.delete('settings/'+marker.id);return true;},
 idbCommitRemoteTombstone:async(_t,s,id,before,previous,next,remove,fence)=>{if(!fence()||JSON.stringify(local.get(s+'/'+id))!==JSON.stringify(before)||JSON.stringify(local.get('settings/'+next.id))!==JSON.stringify(previous))return false;if(remove)local.delete(s+'/'+id);local.set('settings/'+next.id,structuredClone(next));return true;}};
 const sdk={doc:(_db,...parts)=>parts.join('/'),collection:(_db,...parts)=>parts.join('/'),getDoc:async p=>snap(p),getDocFromServer:async p=>snap(p),
 getDocs:async()=>({docs:[],metadata:{fromCache:false}}),setDoc:async(p,v)=>{writes.push([p,v]);remote.set(p,v)},deleteDoc:async p=>{deletes.push(p);remote.delete(p)},
 runTransaction:async(_db,f)=>{const ops=[];const tx={get:async p=>{const s=snap(p);if(afterRead){const hook=afterRead;afterRead=null;hook();}return s;},set:(p,v)=>ops.push(['set',p,v]),delete:p=>ops.push(['delete',p])};const answer=await f(tx);if(failCommit)throw Error('transaction rejected');for(const [action,p,v] of ops){if(action==='set'){writes.push([p,v]);remote.set(p,v);}else{deletes.push(p);remote.delete(p);}}return answer;}};
 const deps={'firebase/firestore':sdk,'./indexedDB':idb,'../firebase':{auth:{currentUser:{uid,isAnonymous:false}},db:{}},'../utils/tripConfig':{getTripConfig:()=>({id:trip})},'../utils/useAuthIdentity':{isTripAuthRevoked:()=>false,isCloudAuthorized:()=>allowed,getAuthoritativeCloudRole:()=> 'owner'},
 '../utils/securityDataSplitter':{normalizeEntityType:x=>({attivita:'attivita',tappe:'tappa'}[x]||x),getVaultDocId:(t,id)=>t+'_'+id,mergeEntitySecurityData:(pub,priv)=>({...pub,...priv}),stampPublicDocument:(_t,x)=>x},
 '../utils/tripDates':{normalizeTimestamp:v=>Number(v)||0},'./storageService':{notifyDataChanged(){}},
 '../services/pushNotificationService':{recordPushSyncDiagnostic(){},recordPushMutation:async()=>{},syncPushRemindersFromStorage:async()=>{}},
 './localMutationQueue':{normalizeQueueEntityType:x=>x,getPendingMutations:async()=>[...queue.values()],savePendingMutation:async r=>queue.set(r.entityType+'/'+r.data.id,structuredClone(r)),removePendingMutation:async(_t,s,id)=>queue.delete(s+'/'+id),hasPendingMutation:async()=>false,saveConflictBackup:async c=>{conflicts.push(c);return c.id;},getConflictBackupById:async id=>conflicts.find(c=>c.id===id),updateConflictStatus:async(id,status)=>{conflicts.find(c=>c.id===id).status=status;},getConflictBackups:async()=>conflicts}};
 const out={};vm.runInNewContext(ts.transpileModule(fs.readFileSync(process.env.SYNC_UNDER_TEST||'src/storage/syncService.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:out,require:id=>deps[id]||{},console:{log(){},warn(){},error(){}},setTimeout,clearTimeout,structuredClone,Date,window:{dispatchEvent(){}},Event:class{},CustomEvent:class{}});
 const service=Object.create(out.SyncService.prototype);Object.assign(service,{tripId:trip,isDestroyed:false,canWriteToCloud:()=>allowed,emitSyncStatus(){}});
 return {service,resolve:out.resolveControlledConflict,remote,local,queue,conflicts,writes,deletes,ref,record,marker,mark:(s,id,extra)=>{const m=marker(s,id,extra);local.set('settings/'+m.id,m);return m;},afterRead:f=>afterRead=f,deny:()=>allowed=false,fail:()=>failCommit=true};
}
(async()=>{
 let f=fixture();f.mark('spese','newer');f.remote.set(f.ref('spese','newer'),f.record('newer',newer));
 await f.service.pushToCloud('spese','delete',{id:'newer'}).catch(()=>{});
 assert.equal(f.remote.get(f.ref('spese','newer'))?.updatedAt,newer,'remote edit newer than deleted revision must survive');
 assert.equal(f.deletes.length,0);assert.equal(f.writes.length,0);
 assert.equal(f.conflicts[0].conflictType,'local_delete_vs_remote_edit');
 assert.equal(f.local.get('settings/tombstone_spese_newer').value.pendingReview,true);
 assert.equal(f.queue.size,1);
 await assert.rejects(f.resolve(trip,f.conflicts[0].id,'keep_local'),/Recupera/);
 await f.resolve(trip,f.conflicts[0].id,'keep_remote');
 assert.equal(f.local.get('spese/newer').updatedAt,newer);assert.equal(f.local.has('settings/tombstone_spese_newer'),false);
 assert.equal(f.queue.size,0);assert.equal(f.conflicts[0].status,'resolved_keep_remote');assert.equal(f.writes.length,0);
 f=fixture();f.mark('spese','ok');f.remote.set(f.ref('spese','ok'),f.record('ok'));
 await f.service.pushToCloud('spese','delete',{id:'ok'});
 assert.equal(f.remote.has(f.ref('spese','ok')),false);assert.equal(f.writes[0][1].value.deletedAt,cut,'retry must preserve original deletion time');
 assert.deepEqual(f.deletes,[f.ref('spese','ok')]);assert.equal(f.queue.size,0);
 assert.equal(f.local.get('settings/tombstone_spese_ok').value.pending,false);
 await f.service.pushToCloud('spese','delete',{id:'ok'});assert.equal(f.writes.length,1);assert.equal(f.deletes.length,1);
 for(const [name,extra] of [['unknown',{baseUpdatedAt:0}],['wrong-actor',{explicitDeleteBy:'different'}],['equal-time',{deletedAt:base}]]){
   f=fixture();f.mark('spese',name,extra);f.remote.set(f.ref('spese',name),f.record(name));await assert.rejects(f.service.pushToCloud('spese','delete',{id:name}));assert.equal(f.deletes.length,0);assert.equal(f.writes.length,0);
 }
 f=fixture();const m=f.mark('spese','marker-only');f.remote.set(f.ref('spese','marker-only'),f.record('marker-only',newer));
 await assert.rejects(f.service.pushToCloud('settings','save',m));assert.equal(f.writes.length,0,'standalone settings marker cannot bypass revision check');
 f=fixture();f.mark('spese','phase1');f.remote.set(f.ref('spese','phase1'),f.record('phase1',newer));
 await assert.rejects(f.service.syncSettingsAndTombstones());assert.equal(f.writes.length,0,'phase 1 cannot bypass revision check');
 f=fixture();f.mark('attivita','same');f.remote.set(f.ref('attivita','same'),f.record('same'));f.remote.set(f.ref('private_credentials','attivita_same'),{tripId:trip,entityId:'same',entityType:'attivita',updatedAt:base});f.remote.set(f.ref('private_credentials','same'),{tripId:trip,entityId:'different',entityType:'alloggio',updatedAt:base});
 await f.service.pushToCloud('attivita','delete',{id:'same'});assert.deepEqual(f.deletes,[f.ref('attivita','same'),f.ref('private_credentials','attivita_same')]);assert.equal(f.remote.has(f.ref('private_credentials','same')),true);
 f=fixture();f.mark('attivita','private-newer');f.remote.set(f.ref('attivita','private-newer'),f.record('private-newer'));f.remote.set(f.ref('private_credentials','attivita_private-newer'),{tripId:trip,entityId:'private-newer',entityType:'attivita',updatedAt:newer});
 await assert.rejects(f.service.pushToCloud('attivita','delete',{id:'private-newer'}));assert.equal(f.deletes.length,0);assert.equal(f.writes.length,0);
 f=fixture();f.mark('spese','revoked');f.remote.set(f.ref('spese','revoked'),f.record('revoked'));f.afterRead(()=>f.deny());await assert.rejects(f.service.pushToCloud('spese','delete',{id:'revoked'}));assert.equal(f.writes.length,0);assert.equal(f.deletes.length,0);
 f=fixture();f.mark('spese','network-error');f.remote.set(f.ref('spese','network-error'),f.record('network-error'));f.fail();await assert.rejects(f.service.pushToCloud('spese','delete',{id:'network-error'}));assert.equal(f.writes.length,0);assert.equal(f.deletes.length,0);assert.equal(f.queue.size,1);
 f=fixture();f.remote.set(f.ref('settings','same'),{id:'same',value:'old'});f.remote.set(f.ref('private_credentials','same'),{id:'same'});await f.service.pushToCloud('settings','delete',{id:'same',previousValue:'old'});assert.deepEqual(f.deletes,[f.ref('settings','same')]);assert.equal(f.remote.has(f.ref('private_credentials','same')),true);
 f=fixture();f.remote.set(f.ref('settings','same'),{id:'same',value:'new'});await assert.rejects(f.service.pushToCloud('settings','delete',{id:'same',previousValue:'old'}));assert.equal(f.deletes.length,0);
 console.log('PASS queued deletion exact revision, original timestamp, idempotent retry, no standalone marker, phase1, isolated typed vault, authorization, failed transaction, settings CAS');
})().catch(err=>{console.error(err);process.exitCode=1;});
