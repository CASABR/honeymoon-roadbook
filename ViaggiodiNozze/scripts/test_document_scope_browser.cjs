const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {chromium,webkit,devices}=require('playwright');
const {jsPDF}=require('jspdf');
const root=path.resolve(__dirname,'..');
(async()=>{
 const {createServer}=await import('vite');
 const fixture=await fs.mkdtemp(path.join(root,'qa-document-scope-'));
 let server,browser;
 try{
 await fs.writeFile(path.join(fixture,'index.html'),'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="entry.tsx"></script>');
 await fs.writeFile(path.join(fixture,'entry.tsx'),`
import React,{useState,useEffect} from 'react';import {createRoot} from 'react-dom/client';
import DocumentiView from '../src/views/altro/DocumentiView';import AssicurazioneView from '../src/views/altro/AssicurazioneView';
import {storageService} from '../src/storage/storageService';import {idbPut,idbGetForTrip,idbGetAll} from '../src/storage/indexedDB';import {saveTripConfig} from '../src/utils/tripConfig';import {auth} from '../src/firebase';
import '../src/index.css';
const A={id:'doc-fixture-a',title:'A',startDate:'2027-01-01',endDate:'2027-01-02'},B={...A,id:'doc-fixture-b',title:'B'};
const doc={id:'shared-policy',category:'assicurazione',title:'Private A policy',policyNumber:'A secret fixture',status:'Valido',attachments:[],createdAt:1700000000000,updatedAt:1700000000000};
window.allowWrites=true;
const nativeRead=FileReader.prototype.readAsDataURL;FileReader.prototype.readAsDataURL=function(blob){if(window.holdFile){window.releaseFile=()=>nativeRead.call(this,blob);return;}nativeRead.call(this,blob)};
const events=[];window.addEventListener('roadbook_data_mutated',e=>events.push(e.detail));
function App(){const [,setTick]=useState(0);useEffect(()=>{const update=()=>setTick(n=>n+1);window.addEventListener('trip_config_changed',update);window.addEventListener('houni_cloud_role_changed',update);return()=>{window.removeEventListener('trip_config_changed',update);window.removeEventListener('houni_cloud_role_changed',update)}},[]);return new URLSearchParams(location.search).has('insurance')?<AssicurazioneView onBack={()=>{}}/>:<DocumentiView onBack={()=>{}}/>}
(async()=>{saveTripConfig(A);await idbPut('documenti',doc,A.id);await idbPut('documenti',{...doc,title:'Public B policy',policyNumber:'B fixture'},B.id);window.fixture={A,B,doc,events,auth,storageService,idbPut,idbGetForTrip,idbGetAll,saveTripConfig};createRoot(document.getElementById('root')).render(<App/>);})();
`);
 server=await createServer({root,server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{name:'document-fixture-only',enforce:'pre',resolveId(id){if(id.endsWith('/firebase'))return '\0doc-auth';if(id.endsWith('/useAuthIdentity'))return '\0doc-identity';if(id.endsWith('/useDeviceRole'))return '\0doc-role';},load(id){
 if(id==='\0doc-auth')return 'export const auth={currentUser:{uid:"owner-fixture",isAnonymous:false}};export const db={};export const storage={};';
 if(id==='\0doc-identity')return 'export const canMutateLocally=()=>window.allowWrites;export const assertCanMutate=()=>{if(!window.allowWrites)throw Error("Not authorized");};export const getAuthorizedLocalEditorRole=()=>window.allowWrites?"owner":null;export const useAuthIdentity=()=>({currentUid:"owner-fixture",cloudRole:window.allowWrites?"owner":"viewer",tripId:JSON.parse(localStorage.getItem("roadbook_trip_config")||"{}").id});';
 if(id==='\0doc-role')return 'export const useDeviceRole=()=>({canEdit:window.allowWrites,canSeePrivateInfo:window.allowWrites});';
 }}]});await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
 browser=process.env.HOUNIGO_TEST_WEBKIT_PATH?await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH}):await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
 const ctx=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
 const p=await ctx.newPage();p.on('response',r=>{if(r.status()>=400)console.log('HTTP',r.status(),r.url())});p.on('pageerror',e=>console.log('PAGE',e.message));p.on('console',m=>{if(m.type()==='error')console.log('BROWSER',m.text())});p.setDefaultTimeout(10000);await p.goto(origin+'/'+path.basename(fixture)+'/');
 await p.getByText('Private A policy',{exact:true}).click();await p.getByRole('dialog',{name:'Validità & Scadenza Documento'}).waitFor();
 await p.getByLabel('Titolo documento').fill('A edited fixture');
 await p.evaluate(()=>window.dispatchEvent(new Event('houni_cloud_role_changed')));assert.equal(await p.getByLabel('Titolo documento').inputValue(),'A edited fixture','Unchanged authority must preserve draft');
 await p.evaluate(()=>window.fixture.saveTripConfig(window.fixture.B));
 await p.getByText('Public B policy',{exact:true}).waitFor();
 assert.equal(await p.getByRole('dialog',{name:'Validità & Scadenza Documento'}).count(),0,'Private document form must close at trip change');
 const pdf=new jsPDF();pdf.text('Synthetic private document',20,20);const bytes=Buffer.from(pdf.output('arraybuffer'));
 const select=async(name)=>{await p.evaluate(()=>{window.holdFile=true;window.releaseFile=null});await p.locator('input[type=file]').first().setInputFiles({name,mimeType:'application/pdf',buffer:bytes});await p.waitForFunction(()=>typeof window.releaseFile==='function')};
 const release=()=>p.evaluate(()=>{window.holdFile=false;window.releaseFile()});
 await p.evaluate(()=>window.fixture.saveTripConfig(window.fixture.A));await p.getByText('Private A policy',{exact:true}).waitFor();
 await select('private-a.pdf');await p.evaluate(()=>{window.fixture.saveTripConfig(window.fixture.B);window.fixture.saveTripConfig(window.fixture.A)});await release();
 await p.waitForTimeout(500);
 const counts=()=>p.evaluate(async()=>{const f=window.fixture;return {a:(await f.idbGetAll('documenti',f.A.id)).length,b:(await f.idbGetAll('documenti',f.B.id)).length,events:f.events.length}});
 assert.deepEqual(await counts(),{a:1,b:1,events:0},'Round-trip must not import stale file');
 await select('valid.pdf');await release();await p.getByRole('heading',{name:'valid.pdf',exact:true}).waitFor();assert.deepEqual(await counts(),{a:2,b:1,events:1});
 // Same-trip edit must respect a second device's newer document/scan.
 await p.getByText('Private A policy',{exact:true}).click();
 await p.getByLabel('Titolo documento').fill('Conflicting title');
 await p.evaluate(async()=>{const f=window.fixture;const latest=await f.idbGetForTrip(f.A.id,'documenti',f.doc.id);await f.idbPut('documenti',{...latest,policyNumber:'Updated elsewhere',updatedAt:latest.updatedAt+1},f.A.id)});
 await p.getByRole('button',{name:'Salva Validità'}).click();await p.getByRole('alert').filter({hasText:'Salvataggio non confermato'}).waitFor();
 const afterConflict=await p.evaluate(async()=>{const f=window.fixture;return f.idbGetForTrip(f.A.id,'documenti',f.doc.id)});
 assert.equal(afterConflict.title,'Private A policy');assert.equal(afterConflict.policyNumber,'Updated elsewhere');
 await p.getByRole('button',{name:'Annulla',exact:true}).click();
 await p.getByText('Private A policy',{exact:true}).click();await p.getByLabel('Titolo documento').fill('Valid current title');
 await p.getByRole('button',{name:'Salva Validità'}).click();await p.getByRole('heading',{name:'Valid current title'}).waitFor();
 const saved=await p.evaluate(async()=>{const f=window.fixture;return f.idbGetForTrip(f.A.id,'documenti',f.doc.id)});assert.equal(saved.policyNumber,'Updated elsewhere');
 await p.evaluate(async ({original,updated})=>{await window.fixture.storageService.updateDocumentFromDraft(original,updated)}, {original:afterConflict,updated:saved});
 assert.deepEqual(await counts(),{a:2,b:1,events:2},'A retry of a confirmed draft is idempotent');
 await p.getByText('Valid current title',{exact:true}).click();
 await p.evaluate(()=>{window.allowWrites=false;window.dispatchEvent(new Event('houni_cloud_role_changed'))});await p.getByRole('dialog').waitFor({state:'hidden'});
 assert.equal(await p.getByText('Valid current title',{exact:true}).count(),0);
 await p.evaluate(()=>{window.allowWrites=true;window.dispatchEvent(new Event('houni_cloud_role_changed'))});
 await p.getByRole('heading',{name:'Valid current title'}).waitFor();
 await select('revoked.pdf');await p.evaluate(()=>{window.allowWrites=false;window.dispatchEvent(new Event('houni_cloud_role_changed'))});await release();
 await p.waitForTimeout(300);assert.deepEqual(await counts(),{a:2,b:1,events:2});
 // The actual SOS/insurance entry point is also isolated.
 await p.goto(origin+'/'+path.basename(fixture)+'/?insurance=1');await p.getByText('Private A policy',{exact:true}).waitFor();
 await p.getByRole('button',{name:'Modifica',exact:true}).click();await p.getByRole('dialog').waitFor();
 await p.evaluate(()=>window.fixture.saveTripConfig(window.fixture.B));
 await p.getByText('Public B policy',{exact:true}).waitFor();assert.equal(await p.getByRole('dialog').count(),0);
 assert.equal(await p.getByText('Private A policy',{exact:true}).count(),0);
 console.log('PASS document editor closes across trips, delayed import A→B→A and revocation rejected, concurrent edit blocked, normal PDF and document save once');
 }finally{if(browser)await browser.close();if(server)await server.close();await fs.rm(fixture,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1});
