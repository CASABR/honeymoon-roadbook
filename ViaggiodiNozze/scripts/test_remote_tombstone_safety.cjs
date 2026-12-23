const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const file='src/storage/syncService.ts';const src=fs.readFileSync(file,'utf8');
const stores=Object.fromEntries(['GIORNI','ATTIVITA','ALLOGGI','TRASPORTI','DOCUMENTI','ROUTES','TAPPE','RISTORANTI','SHOPPING','SPESE','NOTE','BAGAGLI','SETTINGS'].map(x=>[x,x.toLowerCase()]));
const trip='synthetic-a', now=Date.now(), old=now-20_000, cut=now-10_000, newer=now-1_000;
const records=new Map(), listeners=new Map(), conflicts=[], deleted=[], remoteDeletes=[], remoteWrites=[], republished=[];
let docs=[], pending=new Set(), scope=true, fromCache=false, remoteMarkers=new Map(), beforeCommit=null;
const key=(store,id)=>store+'/'+id;
const put=(store,row)=>records.set(key(store,row.id),structuredClone(row));
const fixture=(id,createdAt=old,updatedAt=old)=>({id,createdAt,updatedAt,amount:99});
const snapshot=(id,data)=>({id,data:()=>data,metadata:{hasPendingWrites:false,fromCache:false},exists:()=>true});
const tsId=id=>'tombstone_spese_'+id;
const oldTombstone=(id,extra={})=>({id:tsId(id),value:{deletedAt:cut,timestamp:cut,explicitDeleteBy:'owner-fixture',...extra}});
const idb={STORES:stores,idbGetAll:async store=>[...records].filter(([k])=>k.startsWith(store+'/')).map(([,v])=>structuredClone(v)),
 idbGet:async(store,id)=>structuredClone(records.get(key(store,id))),idbPut:async(store,row)=>put(store,row),
 idbDelete:async(store,id)=>{deleted.push([store,id]);records.delete(key(store,id));},
 idbCommitRemoteTombstone:async(_trip,store,id,before,prior,marker,remove,mayContinue)=>{if(beforeCommit){const hook=beforeCommit;beforeCommit=null;hook();}if(!mayContinue()||JSON.stringify(records.get(key(store,id)))!==JSON.stringify(before)||JSON.stringify(records.get(key('settings',marker.id)))!==JSON.stringify(prior))return false;if(remove){deleted.push([store,id]);records.delete(key(store,id));}put('settings',marker);return true;}};
const sdk={collection:(_db,...parts)=>parts.join('/'),doc:(_db,...parts)=>parts.join('/'),
 getDocs:async()=>({docs,metadata:{fromCache}}),getDocsFromServer:async()=>({docs,metadata:{fromCache:false}}),
 getDoc:async()=>({exists:()=>false}),getDocFromServer:async ref=>remoteMarkers.get(ref.split('/').pop())||({exists:()=>false}),
 runTransaction:async(_db,body)=>body({get:async ref=>remoteMarkers.get(ref.split('/').pop())||({exists:()=>false}),set:(...a)=>remoteWrites.push(a)}),setDoc:async(...a)=>remoteWrites.push(a), deleteDoc:async(...a)=>remoteDeletes.push(a),
 onSnapshot:(ref,next)=>{listeners.set(ref,next);return ()=>{};}};
const deps={'firebase/firestore':sdk,'./indexedDB':idb,'../firebase':{auth:{currentUser:{uid:'owner-fixture',isAnonymous:false}},db:{}},
 '../utils/tripConfig':{getTripConfig:()=>({id:scope?trip:'B'})},
 '../utils/useAuthIdentity':{isTripAuthRevoked:()=>false,isCloudAuthorized:()=>true,getAuthoritativeCloudRole:()=> 'owner'},
 '../utils/securityDataSplitter':{normalizeEntityType:x=>x,sanitizePublicDocument:x=>x,splitEntitySecurityData:(_t,x)=>({publicData:x,privateData:{}})},
 './storageService':{notifyDataChanged(){}},'../utils/tripDates':{normalizeTimestamp:v=>Number(v)||0},
 './localMutationQueue':{hasPendingMutation:async(_trip,_entity,id)=>pending.has(id),saveConflictBackup:async c=>{conflicts.push(c);return 'backup';}}};
const out={};vm.runInNewContext(ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:out,require:id=>deps[id]||{},console:{log(){},warn(){},error(){}},setTimeout,clearTimeout,structuredClone,Date,window:{dispatchEvent(){}},Event:class{},CustomEvent:class{}});
const service=Object.create(out.SyncService.prototype);Object.assign(service,{tripId:trip,isDestroyed:false,listenerRevision:0,unsubscribes:[],canWriteToCloud:()=>true,emitSyncStatus(){},getCollectionsToSync:()=>[{fb:'settings',store:'settings'},{fb:'spese',store:'spese'}]});
(async()=>{
 put('spese',fixture('newer',old,newer));put('spese',fixture('old'));put('spese',fixture('victim'));put('spese',fixture('unknown',undefined,undefined));put('spese',{id:'unknown',amount:20});put('spese',{id:'unknown-update',createdAt:old,amount:20});
 docs=[snapshot(tsId('newer'),oldTombstone('newer')),snapshot(tsId('old'),oldTombstone('old')),
 snapshot(tsId('forged'),oldTombstone('forged',{deletedId:'victim'})),snapshot(tsId('unknown'),oldTombstone('unknown')),snapshot(tsId('unknown-update'),oldTombstone('unknown-update'))];
 await service.syncSettingsAndTombstones();
 assert.ok(records.has(key('spese','newer')),'nested tombstone is older than edited card; preserve it');
 assert.ok(!records.has(key('spese','old')),'confirmed older card can be removed');
 assert.ok(records.has(key('spese','victim')),'payload must not redirect deletion');
 assert.ok(records.has(key('spese','unknown')),'missing version cannot authorize automatic delete');
 assert.ok(records.has(key('spese','unknown-update')),'creation alone is not proof of the most recent revision');
 assert.equal(records.get(key('settings',tsId('old'))).value.deletedAt,cut,'canonical shape is flat inside settings value');
 assert.equal(records.get(key('settings',tsId('newer'))).value.pendingReview,true);
 assert.equal(records.get(key('settings',tsId('unknown'))).value.pendingReview,true);
 put('spese',fixture('flat'));put('spese',fixture('twice'));put('spese',fixture('unattributed'));put('spese',fixture('equal',old,cut));put('spese',fixture('pending'));put('spese',fixture('race'));
 pending.add('pending');
 const marker=oldTombstone('twice');
 docs=[snapshot(tsId('flat'),{deletedAt:cut,explicitDeleteBy:'owner-fixture'}),snapshot(tsId('unattributed'),{deletedAt:cut}),snapshot(tsId('twice'),{id:tsId('twice'),value:marker}),snapshot(tsId('equal'),oldTombstone('equal')),snapshot(tsId('pending'),oldTombstone('pending'))];
 await service.syncSettingsAndTombstones();
 assert.ok(!records.has(key('spese','flat')));assert.ok(!records.has(key('spese','twice')));assert.ok(records.has(key('spese','unattributed')));
 assert.ok(records.has(key('spese','equal')));assert.ok(records.has(key('spese','pending')));
 beforeCommit=()=>put('spese',fixture('race',old,newer));
 docs=[snapshot(tsId('race'),oldTombstone('race'))];await service.syncSettingsAndTombstones();
 assert.equal(records.get(key('spese','race')).updatedAt,newer,'new edit during archival must survive');
 assert.equal(records.get(key('settings',tsId('race'))).value.pendingReview,true);
 put('spese',fixture('cached-scan'));docs=[snapshot(tsId('cached-scan'),oldTombstone('cached-scan'))];fromCache=true;
 await assert.rejects(service.syncSettingsAndTombstones(),/not confirmed/);fromCache=false;
 assert.ok(records.has(key('spese','cached-scan')));
 service.setupCloudListeners();
 put('spese',fixture('listener-new',old,newer));put('spese',fixture('listener-old'));put('spese',fixture('listener-cache'));
 const pendingKey=tsId('pending-marker');
 put('settings',{id:pendingKey,value:{deletedAt:old,explicitDeleteBy:'owner-fixture',pending:true}});
 remoteMarkers.set(pendingKey,snapshot(pendingKey,oldTombstone('pending-marker')));
 docs=[snapshot(pendingKey,oldTombstone('pending-marker'))];
 await service.syncSettingsAndTombstones();
 assert.equal(records.get(key('settings',pendingKey)).value.deletedAt,cut,'newer remote marker must win');
 assert.equal(records.get(key('settings',pendingKey)).value.pending,false);
 assert.equal(remoteWrites.length,0,'older pending marker must not overwrite remote');
 const callback=listeners.get('trips/'+trip+'/settings');
 const listenerDoc=(id)=>({type:'added',doc:snapshot(tsId(id),oldTombstone(id))});
 await callback({metadata:{fromCache:false},docChanges:()=>[listenerDoc('listener-new'),listenerDoc('listener-old')]});
 assert.ok(records.has(key('spese','listener-new')),'listener preserves a newer local edit');
 assert.ok(!records.has(key('spese','listener-old')),'listener can apply dated authoritative deletion');
 await callback({metadata:{fromCache:true},docChanges:()=>[listenerDoc('listener-cache')]});
 assert.ok(records.has(key('spese','listener-cache')),'cache snapshot cannot erase local data');
 put('spese',fixture('removed-new',old,newer));put('spese',fixture('removed-old'));put('spese',fixture('removed-unknown'));
 const opCallback=listeners.get('trips/'+trip+'/spese');
 remoteMarkers.set(tsId('removed-new'),snapshot(tsId('removed-new'),oldTombstone('removed-new')));
 remoteMarkers.set(tsId('removed-old'),snapshot(tsId('removed-old'),oldTombstone('removed-old')));
 await opCallback({metadata:{fromCache:false},docChanges:()=>['removed-new','removed-old','removed-unknown'].map(id=>({type:'removed',doc:snapshot(id,fixture(id))}))});
 assert.ok(records.has(key('spese','removed-new')));assert.ok(!records.has(key('spese','removed-old')));assert.ok(records.has(key('spese','removed-unknown')));
 assert.equal(remoteDeletes.length,0);
 // A pull alone may never erase or re-publish stale financial data.
 records.clear();
 put('spese',fixture('stale-server'));put('spese',fixture('absent-server',old,newer));
 put('settings',{id:tsId('stale-server'),value:{deletedAt:cut,explicitDeleteBy:'owner-fixture'}});
 put('settings',{id:tsId('absent-server'),value:{deletedAt:cut,explicitDeleteBy:'owner-fixture',pendingReview:true}});
 docs=[snapshot('stale-server',fixture('stale-server'))];
 service.getOperationalCollections=()=>[{fb:'spese',store:'spese'}];
 service.pushToCloud=async(...args)=>republished.push(args);
 const result=await service.syncOperationalEntities();
 assert.equal(result.failedCount,0);
 assert.ok(records.has(key('spese','stale-server')));assert.ok(records.has(key('spese','absent-server')));
 assert.equal(remoteDeletes.length,0);assert.equal(republished.length,0);
 console.log('PASS actual phase-one and realtime listener: canonical nested tombstones, older/newer/unknown revisions, cache and target mismatch');
})().catch(err=>{console.error(err);process.exitCode=1;});
