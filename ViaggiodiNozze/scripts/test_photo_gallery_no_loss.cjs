const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ts=require('typescript');
const auth={currentUser:{uid:'owner-fixture'}};
const store=new Map(),archive=new Map();
let quota=false;
const localStorage={getItem:k=>store.get(k)||null,setItem:(k,v)=>{if(quota&&k==='hounigo_live_gallery')throw Error('Synthetic quota');store.set(k,v)},removeItem:k=>store.delete(k)};
const key=(t,u)=>JSON.stringify([t,u]);
const dependencies={
  '../firebase':{auth},'../utils/deviceSession':{getOrCreateDeviceId:()=> 'synthetic'},
  '../storage/storageService':{storageService:{}},
  './predeparturePhotoArchive':{readArchivedPredeparturePhoto:async(t,u)=>archive.get(key(t,u))||null,
    writeArchivedPredeparturePhoto:async photo=>{archive.set(key(photo.tripId,photo.userId),{...photo});}}
};
const exportsObject={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/services/photoJournalService.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
  exports:exportsObject,require:moduleId=>dependencies[moduleId],localStorage,console
});
(async()=>{
  const existing=Array.from({length:35},(_,i)=>({id:'private-'+i,tripId:i%2?'trip-a':'trip-b',userId:i%2?'owner-fixture':'copilot-fixture',isCustom:true,
    pendingSync:false,url:'data:image/jpeg;base64,private-synthetic-'+i,timestamp:i,kind:'journal'}));
  store.set('hounigo_live_gallery',JSON.stringify(existing));
  const saved=await exportsObject.savePredeparturePhotoDurably('trip-a','data:image/jpeg;base64,new-synthetic','owner-fixture');
  const current=JSON.parse(store.get('hounigo_live_gallery'));
  assert.equal(current.length,existing.length+1,'Adding one predeparture photo cannot evict older private gallery photos');
  assert.ok(existing.every(old=>current.some(row=>row.id===old.id&&row.url===old.url)));
  assert.equal((await exportsObject.loadPredeparturePhoto('trip-a','owner-fixture')).id,saved.id);

  store.set('hounigo_live_gallery','{broken-synthetic-gallery');
  const preserved=await exportsObject.savePredeparturePhotoDurably('trip-c','data:image/jpeg;base64,archive-only','owner-fixture');
  assert.equal(store.get('hounigo_live_gallery'),'{broken-synthetic-gallery','Malformed gallery must not be overwritten by an empty array');
  assert.equal((await exportsObject.loadPredeparturePhoto('trip-c','owner-fixture')).id,preserved.id,'Private independent archive still works');
  assert.throws(()=>exportsObject.savePredeparturePhoto('trip-d','data:image/jpeg;base64,legacy','owner-fixture'));
  assert.equal(store.get('hounigo_live_gallery'),'{broken-synthetic-gallery');

  const intact=JSON.stringify(existing);store.set('hounigo_live_gallery',intact);quota=true;
  const quotaSaved=await exportsObject.savePredeparturePhotoDurably('trip-d','data:image/jpeg;base64,quota-new','owner-fixture');
  assert.equal(store.get('hounigo_live_gallery'),intact,'Quota does not evict gallery photos');
  assert.equal((await exportsObject.loadPredeparturePhoto('trip-d','owner-fixture')).id,quotaSaved.id);
  console.log('PASS private photo gallery preserves older records and corrupt/over-quota copies; independent private archive recovers new photo');
})().catch(err=>{console.error(err);process.exitCode=1;});
