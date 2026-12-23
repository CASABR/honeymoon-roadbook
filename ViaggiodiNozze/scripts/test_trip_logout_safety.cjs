const assert=require('node:assert/strict');
const fs=require('node:fs');const vm=require('node:vm');const ts=require('typescript');
const identity={tripId:'fixture-a',uid:'fixture-user',online:true,authorized:true};
let counts={pending:0,conflicts:0,drafts:0,photos:0};let syncUncertain=false;
const fakeDeps={identity:()=>({...identity}),pending:async()=>counts.pending,conflicts:async()=>counts.conflicts,
  liveDrafts:()=>counts.drafts,livePhotos:()=>counts.photos,syncUncertain:()=>syncUncertain};
const dependencies={
  '../firebase':{auth:{currentUser:{uid:'fixture-user'}}},
  '../storage/indexedDB':{getActiveTripId:()=>identity.tripId},
  '../storage/localMutationQueue':{getPendingMutations:async()=>[],getPendingConflictBackups:async()=>[]},
  '../storage/syncService':{},
  './useAuthIdentity':{isCloudAuthorized:()=>true},
  './liveOfflineQueue':{loadLiveOfflineQueue:()=>[]},
  './livePhotoGallery':{readLivePhotoGallery:()=>[]},
};
const exportsObject={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/utils/tripLogoutSafety.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
  exports:exportsObject,require:moduleId=>dependencies[moduleId],console,navigator:{onLine:true}
});
(async()=>{
  const check=(scope,overrides={})=>exportsObject.checkTripLogoutSafety(scope,{...fakeDeps,...overrides});
  const first=await check();assert.equal(first.ok,true);assert.equal(first.scope.tripId,'fixture-a');assert.equal(first.scope.uid,'fixture-user');
  for(const field of Object.keys(counts)){
    counts[field]=1;const result=await check();assert.equal(result.ok,false,field+' pending must block logout');counts[field]=0;
  }
  identity.online=false;assert.equal((await check()).ok,false,'Offline cannot prove sync');identity.online=true;
  identity.authorized=false;assert.equal((await check()).ok,false,'Unverified owner cannot discard private cache');identity.authorized=true;
  syncUncertain=true;assert.equal((await check()).ok,false,'In-flight/error sync is not empty queue');syncUncertain=false;
  assert.equal((await check(undefined,{pending:async()=>{throw Error('storage error')}})).ok,false);
  assert.equal((await check(undefined,{liveDrafts:()=>{throw Error('broken drafts')}})).ok,false);
  const old=first.scope;
  assert.equal((await check(old,{pending:async()=>{identity.tripId='fixture-b';return 0}})).ok,false,'switch during preflight blocks destructive action');
  assert.equal((await check(old)).ok,false,'switch between confirmation and recheck blocks destructive action');
  identity.tripId='fixture-a';
  assert.equal((await check(old)).ok,true);
  // Check real SettingsMenu exit action calls both guards before signOut and
  // pins destructive operations; no UI route retains the previous unguarded behavior.
  const source=fs.readFileSync('src/components/common/SettingsMenu.tsx','utf8');
  const start=source.indexOf('const first = await checkTripLogoutSafety()');
  const second=source.indexOf('const second = await checkTripLogoutSafety(first.scope)',start);
  const signout=source.indexOf('await signOut(auth)',second);
  const clear=source.indexOf('await idbClearAll(second.scope.tripId,',signout);
  assert.ok(start>=0&&second>start&&signout>second&&clear>signout);
  assert.match(source.slice(signout,clear),/await clearDeviceSession\(second.scope.tripId\)/);
  assert.doesNotMatch(source,/await idbClearAll\(\)/);
  console.log('PASS logout guard blocks offline/queued/malformed/concurrent operations and only clears a checked trip after successful sign-out');
  // Exercise the real async React click handler, not a rewritten simulation.
  const sourceFile=ts.createSourceFile('SettingsMenu.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  function find(node) {
    if(ts.isJsxAttribute(node)&&node.name.getText(sourceFile)==='onClick'&&node.initializer?.expression?.getText(sourceFile).includes('const first = await checkTripLogoutSafety()'))return node.initializer.expression;
    let found;ts.forEachChild(node,child=>{if(!found)found=find(child)});return found;
  }
  const action=find(sourceFile);assert.ok(action);
  const compiled=ts.transpileModule('const handler = '+action.getText(sourceFile)+';',{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
  }).outputText;
  async function runAction(mode) {
    const calls=[];let trip='fixture-a',checks=0,explicitLogout=false;
    const mockAuth={currentUser:{uid:'fixture-user'}};
    const scope={tripId:trip,uid:'fixture-user'};
    const environment={
      logoutBusy:{current:false},setLoggingOut:()=>{},
      checkTripLogoutSafety:async()=>{checks++;calls.push('check'+checks);return (mode==='pending'&&checks===1)||(mode==='late-pending'&&checks===2)?{ok:false,message:'Pending'}:{ok:true,scope};},
      showToast:(_type,msg)=>calls.push('blocked:'+msg),confirm:()=>mode!=='cancel',
      require:id=>id==='../../firebase'?{auth:mockAuth}:id==='firebase/auth'?{signOut:async()=>{
        calls.push('signOut');if(mode==='signout-failure')throw Error('offline');mockAuth.currentUser=null;if(mode==='switch-after-signout')trip='fixture-b';
      }}:(()=>{throw Error('Unexpected '+id)})(),
      getActiveTripId:()=>trip,clearDeviceSession:async(id)=>{assert.equal(id,scope.tripId);calls.push('clearSession');explicitLogout=true;if(mode==='switch-during-clear')trip='fixture-b';},
      localStorage:{getItem:k=>k==='houni_explicit_logout'&&explicitLogout?'true':null},
      idbClearAll:async(id,guard)=>{assert.equal(id,scope.tripId);assert.equal(guard(),true);calls.push('clearData');},
      clearTripConfig:()=>calls.push('clearConfig'),setOpen:()=>{},window:{location:{reload:()=>calls.push('reload')}}
    };
    const handler=new Function(...Object.keys(environment),compiled+'; return handler;')(...Object.values(environment));
    await handler();return calls;
  }
  for(const mode of ['pending','cancel','late-pending','signout-failure','switch-after-signout','switch-during-clear']){
    const calls=await runAction(mode);assert.ok(!calls.includes('clearData'),mode+' must not delete data');
    assert.ok(!calls.includes('clearConfig'),mode+' must not delete a different configuration');
  }
  assert.deepEqual(await runAction('ok'),['check1','check2','signOut','clearSession','clearData','clearConfig','reload']);
  console.log('PASS actual SettingsMenu click handler: no deletion on blocked/cancelled/failed/changed scope; successful confirmed logout remains functional');

})().catch(err=>{console.error(err);process.exitCode=1;});
