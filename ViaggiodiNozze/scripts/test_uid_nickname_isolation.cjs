const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ts=require(process.cwd()+'/node_modules/typescript');
const storage=new Map([['hounigo_user_display_name','Synthetic A private nickname'],['hounigo_user_display_name_synthetic-A','Synthetic A private nickname']]);
const auth={currentUser:{uid:'synthetic-B',displayName:'Synthetic B',isAnonymous:false}}, writes=[];
const dependencies={
'firebase/firestore':{doc:(_db,...parts)=>parts.join('/'),setDoc:async(ref,data)=>writes.push({ref,data}),serverTimestamp:()=>123,arrayUnion:x=>x},
'firebase/auth':{updateProfile:async()=>{}},'../firebase':{auth,db:{}},'../utils/tripConfig':{addKnownTripId(){},getTripConfig:()=>null}
};
const exportsObject={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/services/userAccessService.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:exportsObject,require:moduleId=>dependencies[moduleId],localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},console});
(async()=>{
assert.equal(exportsObject.getCustomUserDisplayName('synthetic-A'),'Synthetic A private nickname');
assert.equal(exportsObject.getCustomUserDisplayName('synthetic-B'),null,'Do not inherit previous account nickname');
assert.equal(exportsObject.formatUserDisplayName(null,'copilota','synthetic-B'),'Copilota');
await exportsObject.recordUserAccess(auth.currentUser);
await exportsObject.recordUserActivity(auth.currentUser);
assert.equal(writes.length,2,'Access and activity must each write one profile');
assert.ok(writes.every(w=>w.ref==='users/synthetic-B'&&w.data.displayName==='Synthetic B'));
await exportsObject.saveCustomUserDisplayName('Synthetic B nickname');
assert.equal(exportsObject.getCustomUserDisplayName('synthetic-B'),'Synthetic B nickname');
assert.equal(exportsObject.getCustomUserDisplayName('synthetic-A'),'Synthetic A private nickname');
assert.equal(storage.get('hounigo_user_display_name'),'Synthetic A private nickname','Legacy unowned key preserved but not reused');
assert.equal(writes.at(-1).ref,'users/synthetic-B');
auth.currentUser=null;
assert.equal(exportsObject.getCustomUserDisplayName(),null,'Signed out device must not show legacy account nickname');
console.log('PASS account-scoped nicknames and profile writes');
})().catch(err=>{console.error(err);process.exitCode=1;});
