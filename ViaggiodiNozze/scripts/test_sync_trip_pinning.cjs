const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const file='src/storage/syncService.ts';const src=fs.readFileSync(file,'utf8');
const stores=Object.fromEntries(['GIORNI','ATTIVITA','ALLOGGI','TRASPORTI','DOCUMENTI','ROUTES','TAPPE','RISTORANTI','SHOPPING','SPESE','NOTE','BAGAGLI','SETTINGS'].map(x=>[x,x.toLowerCase()]));
let active='A'; const data=new Map([['A',new Map([['spese',[{id:'same',amount:55}]]])],['B',new Map([['spese',[{id:'same',amount:99}]]])]]);
const writes=[];let delay;const reads=[];
const idb={STORES:stores,idbGetAll:async(store,trip=active)=>{reads.push([trip,store]);if(store==='alloggi'&&!delay)await new Promise(r=>delay=r);return structuredClone(data.get(trip)?.get(store)||[]);},
 idbDelete:async(store,id,trip=active)=>{writes.push([trip,store,id]);data.get(trip)?.set(store,(data.get(trip)?.get(store)||[]).filter(r=>r.id!==id));},
 idbPut:async(store,row,trip=active)=>writes.push([trip,store,row.id])};
const deps={'./indexedDB':idb,'../firebase':{auth:{currentUser:{uid:'owner-fixture',isAnonymous:false}},db:{}},'../utils/tripConfig':{getTripConfig:()=>({id:active})},
'../utils/useAuthIdentity':{isTripAuthRevoked:()=>true,isCloudAuthorized:()=>true,getAuthoritativeCloudRole:()=> 'owner'},
'../utils/securityDataSplitter':{sanitizePublicDocument:r=>r},'./storageService':{notifyDataChanged(){}},'../utils/tripDates':{normalizeTimestamp:v=>Number(v)||0}};
const ctx={exports:{},require:id=>deps[id]||{},console:{log(){},warn(){},error(){}},setTimeout,clearTimeout,structuredClone};
vm.runInNewContext(ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,ctx);
(async()=>{
 const service=Object.create(ctx.exports.SyncService.prototype);service.tripId='A';service.isDestroyed=false;
 const purge=service.purgeSensitiveLocalCache();await new Promise(r=>setImmediate(r));assert.equal(typeof delay,'function');active='B';delay();await purge;
 assert.deepEqual(data.get('B').get('spese'),[{id:'same',amount:99}],'late purge must not erase active trip B');
 assert.deepEqual(data.get('A').get('spese'),[]);assert(reads.every(r=>r[0]==='A'));assert(writes.every(r=>r[0]==='A'));
 assert.equal(service.canWriteToCloud(),false,'old service may not write as current active workspace');
 // Static guard for every underlying storage call in the real service.
 const root=ts.createSourceFile(file,src,ts.ScriptTarget.Latest,true),arity={idbGetAll:1,idbGet:2,idbPut:2,idbDelete:2};let count=0,atomic=0;
 function visit(n,scope){if(ts.isClassDeclaration(n)&&n.name?.text==='SyncService')scope='this.tripId';if(ts.isFunctionDeclaration(n)&&n.parameters.some(p=>p.name.getText(root)==='tripId'))scope='tripId';
 if(scope&&ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&arity[n.expression.text]){assert.equal(n.arguments.length,arity[n.expression.text]+1,n.getText(root));assert.equal(n.arguments[n.arguments.length-1].getText(root),scope,n.getText(root));count++;}
 if(scope&&ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&['idbCommitRemoteTombstone','idbClearTombstoneAtRevision','idbRestoreAfterDeleteConflict'].includes(n.expression.text)){assert.equal(n.arguments[0].getText(root),scope,n.getText(root));atomic++;}
 ts.forEachChild(n,c=>visit(c,scope));}
 visit(root);assert(count>30 && atomic>=4);console.log('PASS delayed real SyncService purge isolated to A, old writer blocked, '+count+' explicit IDB trip arguments');
})().catch(err=>{console.error(err);process.exitCode=1;});
