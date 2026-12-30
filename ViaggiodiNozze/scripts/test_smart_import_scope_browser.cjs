const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {chromium,webkit,devices}=require('playwright');
const root=path.resolve(__dirname,'..');
(async()=>{
 const {createServer}=await import('vite');
 const fixture=await fs.mkdtemp(path.join(root,'qa-smart-import-'));
 let server,browser;
 try {
 await fs.writeFile(path.join(fixture,'index.html'),'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="entry.tsx"></script>');
 await fs.writeFile(path.join(fixture,'entry.tsx'),`
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import SmartInsertModal from '../src/components/modals/SmartInsertModal';import {storageService} from '../src/storage/storageService';import {idbPut,idbGetAll} from '../src/storage/indexedDB';import {saveTripConfig} from '../src/utils/tripConfig';import {auth} from '../src/firebase';import '../src/index.css';
const A={id:'smart-a',title:'Private A',startDate:'2027-01-01',endDate:'2027-01-02'},B={...A,id:'smart-b',title:'Public B'};
const flight={id:'existing-flight',type:'volo',date:'2027-01-01',departureLocation:'Alpha',arrivalLocation:'Beta',departureTime:'08:00',carrier:'Fixture air',bookingCode:'SHAREDPNR',cost:'100 EUR',status:'prenotato',createdAt:1700000000000,updatedAt:1700000000000};
const events=[];window.addEventListener('roadbook_data_mutated',e=>events.push(e.detail));window.allowWrites=true;
const base={type:'trasporto',tipoTrasporto:'volo',date:'2027-01-01',carrier:'Fixture air',bookingCode:'SHAREDPNR',cost:'100 EUR',departureLocation:'Alpha',arrivalLocation:'Beta',departureTime:'08:00'};
window.result={success:true,entityType:'trasporto',data:{...base,carrier:'Private A result',bookingCode:'OTHERPNR',departureLocation:'Private Alpha',arrivalLocation:'Private Beta'}};
window.batch={success:true,entityType:'trasporto',multipleItems:[base,{...base,departureLocation:'Beta',arrivalLocation:'Gamma',departureTime:'12:00',cost:'80 EUR',layover:{airport:'Fixture connection',arrivalTime:'13:00',departureTime:'14:00'}},{...base,departureLocation:'Gamma',arrivalLocation:'Delta',departureTime:'17:00',cost:'70 EUR'}]};
function App(){const [opened,setOpened]=useState(true);window.reopen=()=>setOpened(true);return <><button onClick={()=>setOpened(true)}>Apri inserimento prova</button><SmartInsertModal isOpen={opened} onClose={()=>setOpened(false)}/></>}
(async()=>{saveTripConfig(A);await idbPut('trasporti',flight,A.id);await idbPut('trasporti',{...flight,carrier:'B original'},B.id);window.fixture={A,B,flight,events,auth,storageService,idbPut,idbGetAll,saveTripConfig};createRoot(document.getElementById('root')).render(<App/>);})();
`);
 server=await createServer({root,server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{name:'smart-import-fixture',enforce:'pre',resolveId(id,from){
   if(id.endsWith('/firebase'))return '\0smart-auth';if(id.endsWith('/useAuthIdentity'))return '\0smart-identity';if(id.endsWith('/aiExtractor'))return '\0smart-extractor';
   if(from?.endsWith('/SmartInsertModal.tsx')&&id.endsWith('/freeArchitecture'))return '\0smart-config';
   if(id.endsWith('/tappaVerificationService'))return '\0smart-tappe';
 },load(id){
   if(id==='\0smart-auth')return 'export const auth={currentUser:{uid:"fixture-owner",isAnonymous:false}};export const db={};export const storage={};';
   if(id==='\0smart-identity')return 'export const assertCanMutate=()=>{if(!window.allowWrites)throw Error("Not authorized")};export const getAuthorizedLocalEditorRole=()=>window.allowWrites?"owner":null;export const canMutateLocally=()=>window.allowWrites;';
   if(id==='\0smart-extractor')return 'export const extractFromText=async()=>{window.extractCalls=(window.extractCalls||0)+1;const result=window.result;if(window.holdExtraction)await new Promise(r=>window.releaseExtraction=r);return result};export const extractFromAttachment=extractFromText;';
   if(id==='\0smart-config')return 'export const EXTERNAL_AI_ENABLED=true;export const PRIVATE_AI_DISABLED_MESSAGE="fixture";export const grantCloudflareAiConsent=()=>{};export const hasCloudflareAiConsent=()=>true;';
   if(id==='\0smart-tappe')return 'export const verifySingleTappa=async()=>({titolo:"test"});export const parseTappaSequence=()=>null;export const parseRawMultiLineTappe=()=>null;export const parseMixedTappaAndActivity=()=>null;';
 }}]});
 await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
 browser=process.env.HOUNIGO_TEST_WEBKIT_PATH?await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH}):await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
 const ctx=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});const external=[];await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():(external.push(r.request().url()),r.abort()));
 const p=await ctx.newPage();p.on('pageerror',e=>console.log('PAGE',e.message));p.setDefaultTimeout(10000);await p.goto(origin+'/'+path.basename(fixture)+'/');
 const extract=async(text='Booking fixture')=>{await p.locator('textarea').first().fill(text);await p.getByRole('button',{name:'Estrai Dati con AI'}).click()};
 const rows=()=>p.evaluate(async()=>{const f=window.fixture;return {a:await f.idbGetAll('trasporti',f.A.id),b:await f.idbGetAll('trasporti',f.B.id),events:f.events}});
 await p.evaluate(()=>{window.holdExtraction=true;window.releaseExtraction=null});await extract();await p.waitForFunction(()=>typeof window.releaseExtraction==='function');
 await p.evaluate(()=>{window.fixture.saveTripConfig(window.fixture.B);window.holdExtraction=false;window.releaseExtraction()});await p.waitForTimeout(300);
 assert.equal(await p.getByText('HouniAI',{exact:true}).count(),0,'A private extraction must not appear in B');
 assert.equal((await rows()).b.length,1);
 await p.evaluate(()=>{window.fixture.saveTripConfig(window.fixture.A);window.result=window.batch;window.reopen()});
 await extract('Booking of several flights');
 await p.getByText('Trovate 3 voci distinte',{exact:true}).waitFor();
 const row=text=>p.getByText(text,{exact:true}).locator('xpath=../../..');
 await row('Gamma -> Delta').getByRole('button',{name:'Salta',exact:true}).click();
 await p.getByRole('button',{name:/Salva nuove/}).click();
 await p.getByText(/1 voce salvata. 1 da verificare/).waitFor();
 assert.equal(await row('Gamma -> Delta').getByText('Saltata',{exact:true}).isVisible(),true);
 assert.equal(await row('Alpha -> Beta').getByText('Da verificare',{exact:true}).isVisible(),true);
 let db=await rows();assert.equal(db.a.length,2);assert.equal(db.b.length,1);assert.equal(db.events.length,1,'One storage write is one sync event');
 let newer=db.a.find(a=>a.arrivalLocation==='Gamma');assert.equal(newer.layover.airport,'Fixture connection');assert.equal(newer.cost,'80 EUR');assert.equal(db.a.find(a=>a.id==='existing-flight').cost,'100 EUR');
 await row('Alpha -> Beta').getByRole('button',{name:/Approva/}).click();await p.getByText('Prenotazione già presente!',{exact:true}).waitFor();
 assert.equal(await p.getByRole('button',{name:/Approva aggiornamento/}).isDisabled(),true);
 assert.equal((await rows()).events.length,1);
 await p.evaluate(()=>{const f=window.fixture;const original=f.storageService.saveTransport.bind(f.storageService);f.storageService.saveTransport=async (...args)=>{f.storageService.saveTransport=original;const latest=(await f.idbGetAll('trasporti',f.A.id)).find(a=>a.id==='existing-flight');await f.idbPut('trasporti',{...latest,cost:'155 EUR',notes:'New note from copilota',updatedAt:latest.updatedAt+1},f.A.id);return original(...args)}});
 await p.getByLabel(/Confermo di aggiornare/).check();await p.getByRole('button',{name:/Approva aggiornamento/}).click();
 await p.getByRole('alert').filter({hasText:'modificata o rimossa'}).waitFor();db=await rows();assert.equal(db.a.find(a=>a.id==='existing-flight').cost,'155 EUR');assert.equal(db.events.length,1);
 await p.getByRole('button',{name:/Torna alla lista/}).click();await row('Alpha -> Beta').getByRole('button',{name:/Approva/}).click();await p.getByText('Prenotazione già presente!',{exact:true}).waitFor();
 assert.equal(await p.locator('input[value="155 EUR"]').count(),1,'Paid/current price is the default in duplicate review');
 await p.getByLabel(/Confermo di aggiornare/).check();await p.getByRole('button',{name:/Approva aggiornamento/}).click();
 await p.getByText('Trovate 3 voci distinte',{exact:true}).waitFor();db=await rows();assert.equal(db.a.length,2);assert.equal(db.events.length,2);assert.equal(db.a.find(a=>a.id==='existing-flight').cost,'155 EUR');assert.equal(db.a.find(a=>a.id==='existing-flight').notes,'New note from copilota');
 await row('Gamma -> Delta').getByRole('button',{name:'Ripristina',exact:true}).click();
 // Delayed matching during batch is invalidated on a round-trip scope switch.
 await p.evaluate(()=>{const f=window.fixture;const real=f.storageService.getSmartImportCandidates.bind(f.storageService); f.storageService.getSmartImportCandidates=async(...args)=>{await new Promise(r=>window.releaseLookup=r);f.storageService.getSmartImportCandidates=real;return real(...args)}});
 await p.getByRole('button',{name:/Salva nuove/}).click();await p.waitForFunction(()=>typeof window.releaseLookup==='function');
 await p.evaluate(()=>{const f=window.fixture;f.saveTripConfig(f.B);f.saveTripConfig(f.A);window.releaseLookup()});await p.waitForTimeout(300);
 assert.equal(await p.getByText('HouniAI',{exact:true}).count(),0);db=await rows();assert.equal(db.a.length,2);assert.equal(db.b.length,1);assert.equal(db.events.length,2);
 // New visit is legitimate, but a permission revocation aborts delayed extraction before anything appears.
 await p.evaluate(()=>{window.reopen();window.holdExtraction=true;window.releaseExtraction=null});
 await extract();await p.waitForFunction(()=>typeof window.releaseExtraction==='function');
 await p.evaluate(()=>{window.allowWrites=false;window.dispatchEvent(new Event('houni_cloud_role_changed'));window.holdExtraction=false;window.releaseExtraction()});
 await p.waitForTimeout(200);assert.equal(await p.getByText('HouniAI',{exact:true}).count(),0);assert.equal((await rows()).events.length,2);
 // Partial batch failure must preserve already committed progress and retry just the remainder.
 await p.evaluate(()=>{window.allowWrites=true;window.dispatchEvent(new Event('houni_cloud_role_changed'));window.reopen();const b=window.batch.multipleItems[1];window.result={success:true,entityType:'trasporto',multipleItems:[{...b,departureLocation:'Delta',arrivalLocation:'Epsilon',departureTime:'18:00'},{...b,departureLocation:'Epsilon',arrivalLocation:'Zeta',departureTime:'19:00'}]};const f=window.fixture,real=f.storageService.saveTransport.bind(f.storageService);f.storageService.saveTransport=async (...args)=>{if(args[0].arrivalLocation==='Zeta'){f.storageService.saveTransport=real;throw Error('Fixture temporary local failure')}return real(...args)}});
 await extract();await p.getByText('Trovate 2 voci distinte',{exact:true}).waitFor();await p.getByRole('button',{name:/Salva nuove/}).click();await p.getByRole('alert').filter({hasText:'Fixture temporary local failure'}).waitFor();
 assert.equal(await row('Delta -> Epsilon').getByText('Salvata',{exact:true}).count(),1);assert.equal(await row('Epsilon -> Zeta').getByText('Da verificare',{exact:true}).count(),1);
 assert.equal((await rows()).a.length,3);assert.equal((await rows()).events.length,3);
 await p.getByRole('button',{name:/Salva nuove/}).click();await p.getByText(/1 voce salvata/).waitFor();assert.equal((await rows()).a.length,4);assert.equal((await rows()).events.length,4);
 // Every category's explicit review revision is guarded in the real storage layer.
 const revisionChecks=await p.evaluate(async()=>{const f=window.fixture,now=1700000000000;
   const rows=[['attivita',{id:'review-activity',title:'Fixture',date:'2027-01-01',dayId:'day_2027-01-01',createdAt:now,updatedAt:now},(r,e)=>f.storageService.saveActivity(r,true,e)],
    ['alloggi',{id:'review-hotel',name:'Fixture',checkIn:'2027-01-01',createdAt:now,updatedAt:now},(r,e)=>f.storageService.saveAccommodation(r,true,e)],
    ['shopping',{id:'review-shopping',nome:'Fixture',data:'2027-01-01',createdAt:now,updatedAt:now},(r,e)=>f.storageService.saveShopping(r,true,e)],
    ['tappe',{id:'review-stop',titolo:'Fixture',data:'2027-01-01',createdAt:now,updatedAt:now},(r,e)=>f.storageService.updateTappa(r.id,r,e)],
    ['ristoranti',{id:'review-food',nome:'Fixture',data:'2027-01-01',createdAt:now,updatedAt:now},(r,e)=>f.storageService.updateRistorante(r.id,r,e)]];
   const result=[];for(const [store,original,save] of rows){const current={...original,updatedAt:now+1};await f.idbPut(store,current,f.A.id);let rejected=false;try{await save({...original,notes:'stale'},original)}catch{rejected=true};const after=(await f.idbGetAll(store,f.A.id)).find(r=>r.id===original.id);result.push([store,rejected,after.updatedAt,after.notes||null]);}
   return result;
 });
 assert.deepEqual(revisionChecks,['attivita','alloggi','shopping','tappe','ristoranti'].map(store=>[store,true,1700000000001,null]));
 // Delayed clipboard response from trip A must never populate a freshly opened trip B.
 await p.evaluate(()=>{const f=window.fixture;f.saveTripConfig(f.B);Object.defineProperty(navigator,'clipboard',{configurable:true,value:{readText:()=>new Promise(r=>window.releaseClipboard=r)}})});
 await p.getByText('HouniAI',{exact:true}).waitFor({state:'hidden'});await p.evaluate(()=>window.fixture.saveTripConfig(window.fixture.A));await p.evaluate(()=>window.reopen());
 await p.getByRole('button',{name:'Incolla e anteprima'}).click();await p.waitForFunction(()=>typeof window.releaseClipboard==='function');
 await p.evaluate(()=>window.fixture.saveTripConfig(window.fixture.B));await p.waitForTimeout(100);
 await p.evaluate(()=>window.reopen());await p.locator('textarea').first().fill('B private draft');
 await p.evaluate(()=>window.releaseClipboard('HOUNIGO-DAY/2 2027-01-01\n09:00 | tappa | Private A stop'));await p.waitForTimeout(300);
 assert.equal(await p.locator('textarea').first().inputValue(),'B private draft','Delayed clipboard must not copy A proposal into B');
 // Clipboard never clobbers an edit made while the permission/read was pending.
 await p.evaluate(()=>{window.releaseClipboard=null});await p.getByRole('button',{name:'Incolla e anteprima'}).click();await p.waitForFunction(()=>typeof window.releaseClipboard==='function');
 assert.equal(await p.getByRole('button',{name:'Incolla e anteprima'}).isDisabled(),true);
 await p.locator('textarea').first().fill('New B draft');
 await p.evaluate(()=>window.releaseClipboard('HOUNIGO-DAY/2 2027-01-01\n09:00 | tappa | Stale clipboard stop'));
 await p.getByText('Il testo è cambiato: gli appunti non lo hanno sostituito.').waitFor();
 assert.equal(await p.locator('textarea').first().inputValue(),'New B draft');
 // A delayed clipboard result must also disappear when switching to chat in the same trip.
 await p.evaluate(()=>{window.releaseClipboard=null});await p.getByRole('button',{name:'Incolla e anteprima'}).click();await p.waitForFunction(()=>typeof window.releaseClipboard==='function');
 await p.getByRole('button',{name:'Chiedi al Concierge'}).click();await p.evaluate(()=>window.releaseClipboard('Old clipboard'));
 await p.waitForTimeout(150);assert.equal(await p.locator('textarea').first().inputValue(),'New B draft');
 await p.getByRole('button',{name:'Importa Prenotazioni'}).click();
 // A scoped typed review may save a valid local plan once.
 const plan='HOUNIGO-DAY/2 2027-01-01\n09:00 | tappa | New B stop';
 await p.evaluate(()=>{window.releaseClipboard=null});await p.getByRole('button',{name:'Incolla e anteprima'}).click();await p.waitForFunction(()=>typeof window.releaseClipboard==='function');await p.evaluate(s=>window.releaseClipboard(s),plan);
 await p.getByText('09:00 · New B stop',{exact:true}).waitFor();
 const countBefore=(await rows()).events.length;
 await p.getByRole('button',{name:'Applica modifiche'}).click();await p.getByText(/1 voci salvate sul dispositivo/).waitFor();
 let stops=await p.evaluate(async()=>{let f=window.fixture;return {a:await f.idbGetAll('tappe',f.A.id),b:await f.idbGetAll('tappe',f.B.id)}});
 assert.deepEqual(stops.a.map(x=>x.id),['review-stop']);assert.deepEqual(stops.b.map(x=>x.titolo),['New B stop']);
 assert.equal((await rows()).events.length,countBefore+1);
 // The backend guard blocks a delayed application even if A→B→A restores the same UID and trip.
 await p.locator('textarea').first().fill('HOUNIGO-DAY/2 2027-01-01\n10:00 | tappa | Stale B stop');await p.getByRole('button',{name:'Anteprima',exact:true}).click();
 await p.getByText('10:00 · Stale B stop',{exact:true}).waitFor();
 await p.evaluate(()=>{let f=window.fixture;const real=f.storageService.applyTypedDayPlan.bind(f.storageService);f.storageService.applyTypedDayPlan=async(...args)=>{await new Promise(r=>window.releaseApply=r);f.storageService.applyTypedDayPlan=real;return real(...args)}});
 await p.getByRole('button',{name:'Applica modifiche'}).click();await p.waitForFunction(()=>typeof window.releaseApply==='function');
 await p.evaluate(()=>{let f=window.fixture;f.saveTripConfig(f.A);f.saveTripConfig(f.B);window.releaseApply()});await p.waitForTimeout(250);
 stops=await p.evaluate(async()=>{let f=window.fixture;return {a:await f.idbGetAll('tappe',f.A.id),b:await f.idbGetAll('tappe',f.B.id)}});
 assert.deepEqual(stops.b.map(x=>x.titolo),['New B stop']);assert.deepEqual(stops.a.map(x=>x.id),['review-stop']);assert.equal((await rows()).events.length,countBefore+1);
 // Delayed preview after a role revocation must never appear on reopening.
 await p.evaluate(()=>window.reopen());
 await p.locator('textarea').first().fill('HOUNIGO-DAY/2 2027-01-01\n11:00 | tappa | Pending preview');
 await p.evaluate(()=>{let f=window.fixture;const real=f.storageService.previewTypedDayPlan.bind(f.storageService);f.storageService.previewTypedDayPlan=async(...args)=>{await new Promise(r=>window.releasePreview=r);f.storageService.previewTypedDayPlan=real;return real(...args)}});
 await p.getByRole('button',{name:'Anteprima',exact:true}).click();await p.waitForFunction(()=>typeof window.releasePreview==='function');
 await p.evaluate(()=>{window.allowWrites=false;window.dispatchEvent(new Event('houni_cloud_role_changed'));window.releasePreview()});
 await p.getByText('HouniAI',{exact:true}).waitFor({state:'hidden'});
 await p.evaluate(()=>{window.allowWrites=true;window.dispatchEvent(new Event('houni_cloud_role_changed'));window.reopen()});
 await p.locator('textarea').first().waitFor();assert.equal(await p.getByText('11:00 · Pending preview',{exact:true}).count(),0);
 assert.equal((await rows()).events.length,countBefore+1);
 assert.deepEqual(external,[]);
 console.log('PASS stale extraction, typed clipboard and draft isolation, guarded plan apply, distinct segments, explicit review and exactly-once sync');
 }finally{if(browser)await browser.close();if(server)await server.close();await fs.rm(fixture,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1});
