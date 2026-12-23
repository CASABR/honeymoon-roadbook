const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const app=fs.readFileSync(path.resolve(__dirname,'../src/App.tsx'),'utf8');
const onboarding=fs.readFileSync(path.resolve(__dirname,'../src/views/OnboardingView.tsx'),'utf8');
const start=app.slice(app.indexOf('const verifyGenericTrip = async'),app.indexOf('// Quando il cloud porta nuovi dati'));
assert.ok(start.length>0);
assert.doesNotMatch(start,/\b(?:writeBatch|setDoc|addDoc)\s*\(/,'Cached startup must never recreate a missing trip or member');
assert.match(start,/await verifyInviteMembership\(tripConfig.id, authUser\)/);
assert.match(start,/if \(!verified \|\| !isMounted \|\| auth.currentUser\?\.uid !== authUser.uid\) return;/);
assert.match(start,/verified.role === 'owner' \? 'guida' : 'copilota'/);
assert.match(start,/window.addEventListener\('online', retryWhenOnline\)/);
assert.match(start,/if \(tripConfig.id === '0000'\)/,'Preserve legacy startup branch');
assert.match(onboarding,/if \(joinCode === '0000' && \(roleParam === 'copilota'/);
console.log('PASS generic cached startup has no root/member recreation, verified-role heartbeat, retry online, and legacy 0000 guard');

const ts=require('typescript');
const parsed=ts.createSourceFile('App.tsx',app,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function findNode(predicate, root=parsed){
  if(predicate(root)) return root;
  let found;
  ts.forEachChild(root, child=>{ if(!found) found=findNode(predicate,child); });
  return found;
}
function evaluateExpression(node, context){
  assert.ok(node,'Expected exact App expression');
  const js=ts.transpileModule('const fixtureValue = '+node.getText(parsed)+';', {compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020
  }}).outputText;
  return new Function(...Object.keys(context),js+'\nreturn fixtureValue;')(...Object.values(context));
}
const allow=findNode(n=>ts.isVariableDeclaration(n)&&n.name.getText(parsed)==='genericStartupAllowed');
const canInitialize=(tripId,authenticated,external,admin,workspaceAllowed=true)=>evaluateExpression(allow.initializer,{
  tripConfig:{id:tripId},isAuthenticated:authenticated,isExternalLive:external,isAdminRoute:admin,workspaceAllowed
});
assert.equal(canInitialize('fixture',true,true,false),false,'Public guest route must not initialize a private generic trip');
assert.equal(canInitialize('fixture',true,false,true),false,'Admin route must not initialize a private generic trip');
assert.equal(canInitialize('fixture',false,false,false),false,'Recovery/onboarding must not initialize a stale generic trip');
assert.equal(canInitialize('fixture',true,false,false),true);
assert.equal(canInitialize('fixture',true,false,false,false),false,'Cached navigation state must not start sync before private workspace authorization');
assert.equal(canInitialize('0000',true,true,false),true,'Do not change legacy master startup condition');

const completion=findNode(n=>ts.isJsxAttribute(n)&&n.name.getText(parsed)==='onComplete');
function complete(newCfg,createdTrip,session){
  const state={};
  const cb=evaluateExpression(completion.initializer.expression,{
    getPersistedSession:()=>session,
    setOpenAccountRecovery:value=>{state.recover=value},setIsAuthenticated:value=>{state.auth=value},
    setTripConfig:value=>{state.config=value},setIsWalkthroughOpen:value=>{state.guide=value},
    auth:{currentUser:{uid:'fixture-user'}},localStorage:{getItem:()=>null}
  });
  cb(newCfg,createdTrip);
  return state;
}
assert.deepEqual(complete(undefined,true,{isAuthenticated:true,tripId:'0000'}),{auth:false,config:null,recover:true});
assert.deepEqual(complete({id:'0000'},true,{isAuthenticated:true,tripId:'0000'}),{auth:false,config:null,recover:true});
assert.deepEqual(complete({id:'trip_a'},false,{isAuthenticated:true,tripId:'trip_b'}),{auth:false,config:null,recover:true});
assert.deepEqual(complete({id:'trip_a'},false,{isAuthenticated:false,tripId:'trip_a'}),{auth:false,config:null,recover:true});
assert.deepEqual(complete({id:'trip_a'},true,{isAuthenticated:true,tripId:'trip_a'}),{recover:false,auth:true,config:{id:'trip_a'},guide:true});
assert.deepEqual(complete({id:'0000'},false,{isAuthenticated:true,tripId:'0000'}),{recover:false,auth:true,config:{id:'0000'}});

const effect=findNode(n=>ts.isCallExpression(n)&&n.expression.getText(parsed)==='useEffect'
  && n.arguments[0]?.getText(parsed).includes('const verifyGenericTrip'));
function startFixture({tripId='trip_a',allowed=true,uid='fixture-user',sessionTrip=tripId}={}){
  const calls=[],session={isAuthenticated:true,tripId:sessionTrip};
  let settle;
  const verification=new Promise(resolve=>{settle=resolve});
  const context={
    tripConfig:{id:tripId},authUser:{uid:'fixture-user'},auth:{currentUser:{uid}},
    genericStartupAllowed:allowed,navigator:{onLine:true},getPersistedSession:()=>session,
    SyncService:class{constructor(id){calls.push('sync:'+id)} destroy(){calls.push('destroy')}},
    require:path=>{assert.equal(path,'./services/tripInviteService');return {verifyInviteMembership:()=>verification}},
    recordUserAccess:(_,id)=>calls.push('access:'+id),
    registerDeviceOnFirestore:async(id,role,expectedUid)=>calls.push('heartbeat:'+id+':'+role+':'+(expectedUid||'')),
    saveTripConfig:config=>calls.push('config:'+config.id),
    storageService:{getDeviceRole:()=> 'guida',ensureRefuels:async()=>calls.push('refuels')},
    window:{addEventListener:()=>{},removeEventListener:()=>{}},
    console:{warn:()=>{},error:()=>{}}
  };
  const dispose=evaluateExpression(effect.arguments[0],context)();
  return {calls,session,dispose,settle};
}
(async()=>{
  assert.deepEqual(startFixture({allowed:false}).calls,[]);
  assert.deepEqual(startFixture({uid:'foreign'}).calls,[]);
  const stale=startFixture();
  assert.deepEqual(stale.calls,['sync:trip_a']);
  stale.session.tripId='trip_b'; // local switch before React has cleaned up the old effect
  stale.settle({role:'owner',tripData:{ownerName:'Synthetic fixture'}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(stale.calls,['sync:trip_a'],'Stale async membership must not update profile, device or another trip');
  stale.dispose();
  const valid=startFixture();
  valid.settle({role:'copilota',tripData:{}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(valid.calls,['sync:trip_a','access:trip_a','heartbeat:trip_a:copilota:fixture-user','refuels']);
  valid.dispose();
  const legacy=startFixture({tripId:'0000'});
  assert.deepEqual(legacy.calls,['sync:0000','access:0000','heartbeat:0000:guida:','refuels']);
  legacy.dispose();
  console.log('PASS App completion requires explicit matching trip, no generic private startup in guest/admin/recovery, no stale async writes, legacy 0000 start intact');
})().catch(err=>{console.error(err);process.exitCode=1;});
