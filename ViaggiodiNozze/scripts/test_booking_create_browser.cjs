const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {chromium,webkit}=require('playwright');
const {jsPDF}=require('jspdf');
const root=path.resolve(__dirname,'..');
(async()=>{
 const {createServer}=await import('vite');
 const fixture=await fs.mkdtemp(path.join(root,'qa-booking-create-'));
 let server,browser;
 try{
 await fs.writeFile(path.join(fixture,'index.html'),'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="entry.tsx"></script>');
 await fs.writeFile(path.join(fixture,'entry.tsx'),`
import React,{useState,useEffect} from 'react';import {createRoot} from 'react-dom/client';
import BookingModal from '../src/components/modals/UnifiedBookingModal';
import {storageService} from '../src/storage/storageService';import {getAllUnifiedBookings} from '../src/services/unifiedBookingService';
import {idbPut,idbGetForTrip,idbGetAll} from '../src/storage/indexedDB';
import {saveTripConfig} from '../src/utils/tripConfig';import {auth} from '../src/firebase';import '../src/index.css';
const A={id:'booking-a',title:'Private A',startDate:'2027-01-01',endDate:'2027-01-02'},B={...A,id:'booking-b',title:'B'};
const hotel={id:'shared-hotel',name:'Private A hotel',checkIn:'2027-01-01',checkOut:'2027-01-02',cost:'70 EUR',bookingCode:'PRIVATE A CODE',createdAt:1700000000000,updatedAt:1700000000000};
window.allowWrites=true;window.allowPrivate=true;
const events=[];window.addEventListener('roadbook_data_mutated',e=>events.push(e.detail));
function App(){const [open,setOpen]=useState(true);const [category,setCategory]=useState('shopping');window.openBooking=cat=>{setCategory(cat);setOpen(true)};window.closeBooking=()=>setOpen(false);return open?<BookingModal key={category} isOpen={true} initialCategory={category} onClose={()=>setOpen(false)} onSaved={()=>{window.savedCount=(window.savedCount||0)+1}}/>:null}
(async()=>{saveTripConfig(A);await idbPut('alloggi',hotel,A.id);await idbPut('alloggi',{...hotel,name:'Public B hotel',bookingCode:'B CODE',cost:'120 EUR'},B.id);window.fixture={A,B,hotel,events,auth,storageService,idbPut,idbGetForTrip,idbGetAll,saveTripConfig,getAllUnifiedBookings};createRoot(document.getElementById('root')).render(<App/>);})();
`);
 server=await createServer({root,server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{name:'booking-fixture',enforce:'pre',resolveId(id){if(id.endsWith('/firebase'))return '\0booking-auth';if(id.endsWith('/useAuthIdentity'))return '\0booking-identity';if(id.endsWith('/useDeviceRole'))return '\0booking-role';if(id.endsWith('/usePresence'))return '\0booking-presence';},load(id){
 if(id==='\0booking-auth')return 'export const auth={currentUser:{uid:"owner-fixture",isAnonymous:false}};export const db={};export const storage={};';
 if(id==='\0booking-identity')return 'export const canMutateLocally=()=>window.allowWrites;export const isCloudAuthorized=()=>window.allowPrivate;export const getSimulatedRole=()=>null;export const isTripAuthRevoked=()=>!window.allowPrivate;export const getAuthoritativeCloudRole=()=>window.allowWrites?"owner":"viewer";export const getVerifiedTripAuth=()=>null;export const assertCanMutate=()=>{if(!window.allowWrites)throw Error("Not authorized");};export const getAuthorizedLocalEditorRole=()=>window.allowWrites?"owner":null;export const useAuthIdentity=()=>({currentUid:"owner-fixture",cloudRole:window.allowWrites?"owner":"viewer",tripId:JSON.parse(localStorage.getItem("roadbook_trip_config")||"{}").id});';
 if(id==='\0booking-presence')return 'export const usePresence=()=>({isLockedByOther:false});';
 if(id==='\0booking-role')return 'export const useDeviceRole=()=>({canEdit:window.allowWrites,canSeePrivateInfo:window.allowPrivate});';
 }}]});await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
 browser=process.env.HOUNIGO_TEST_WEBKIT_PATH?await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH}):await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
 const ctx=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
 const p=await ctx.newPage();p.on('pageerror',e=>console.log('PAGE',e.message));p.on('console',m=>{if(m.type()==='error')console.log('BROWSER',m.text())});p.setDefaultTimeout(8000);
 await p.goto(origin+'/'+path.basename(fixture)+'/');
 const form=p.locator('form');
 const open=async cat=>{await p.evaluate(cat=>window.openBooking(cat),cat);await form.waitFor();};
 const fill=async(title,cost)=>{await form.locator('input[type=text]').first().fill(title);await form.locator('input[type=date]').first().fill('2027-01-01');if(cost!==undefined)await p.getByPlaceholder('Es. 150.00').fill(cost);};
 const submit=async()=>{await p.getByRole('button',{name:'Salva Prenotazione'}).click();await form.waitFor({state:'hidden'});};
 const get=store=>p.evaluate(async store=>{const f=window.fixture;return f.idbGetAll(store,f.A.id)},store);
 await fill('Fixture shop','120 PHP');
 await p.getByLabel('Tipologia acquisto').selectOption('Souvenir');
 await p.getByPlaceholder('Istruzioni check-in, cancellazione, franchigia noleggio...').fill('Regular shop note');
 await p.getByPlaceholder('Sorprese, suggerimenti segreti o dettagli per il partner...').fill('Private shop note');
 await p.getByPlaceholder('Es. W8QZ7Y, BK-904812').fill('SHOP-FIXTURE');
 await submit();
 let shopping=await get('shopping');
 assert.equal(shopping.length,1,'Shopping save must actually create a card');
 assert.equal(shopping[0].budget,'120 PHP');assert.equal(shopping[0].currencyUncertain,true);
 assert.equal(shopping[0].notes,'Regular shop note');assert.ok(shopping[0].noteCopilota.includes('Private shop note'));assert.ok(shopping[0].noteCopilota.includes('SHOP-FIXTURE'));
 // A real CHF/AUD quote is simulated locally; no personal data or external call.
 await ctx.route(/frankfurter.*to=AUD/,r=>r.fulfill({json:{date:'2027-01-01',rates:{AUD:2}}}));
 for(const kind of ['volo','treno','metro','traghetto','taxi','auto_camper']){
   await open(kind);await fill('Fixture '+kind,kind==='auto_camper'?'100 AUD':'12.50 EUR');
   await p.getByPlaceholder('Es. Aeroporto, stazione o città').fill('Start');
   await p.getByPlaceholder('Es. Aeroporto, città o destinazione').fill('End');
   if(kind==='auto_camper'){await p.getByLabel('Tipo di veicolo').selectOption('camper');await form.locator('input[type=date]').nth(1).fill('2027-01-02');}
   await p.getByPlaceholder('Istruzioni check-in, cancellazione, franchigia noleggio...').fill('Regular '+kind+' note');
   await submit();
 }
 const transport=await get('trasporti');
 assert.deepEqual(transport.map(r=>r.type).sort(),['volo','treno','metro','traghetto','taxi','camper'].sort());
 const van=transport.find(r=>r.type==='camper');
 assert.equal(van.cost,'50.00');assert.equal(van.originalCost,100);assert.equal(van.originalCurrency,'AUD');assert.equal(van.dropoffDate,'2027-01-02');assert.equal(van.dropoffLocation,'End');assert.equal(van.notes,'Regular auto_camper note');
 assert.equal(transport.find(r=>r.type==='metro').cost,'12.50');
 for(const kind of ['alloggio','attivita','ristorante']){await open(kind);await fill('Fixture '+kind,kind==='ristorante'?'25,50 EUR':undefined);await p.getByPlaceholder('Istruzioni check-in, cancellazione, franchigia noleggio...').fill('Regular '+kind+' note');await submit();}
 assert.equal((await get('alloggi')).find(x=>x.name==='Fixture alloggio').notes,'Regular alloggio note');
 assert.equal((await get('attivita')).find(x=>x.title==='Fixture attivita').notes,'Regular attivita note');
 assert.equal((await get('ristoranti')).find(x=>x.nome==='Fixture ristorante').budget,'25.50');
 assert.equal(await p.evaluate(()=>window.savedCount),10);
 // Same canonical budget semantics on desktop: unresolved, unknown, estimate, and actual.
 await p.evaluate(async()=>{const f=window.fixture;await f.storageService.saveRistorante({id:'estimated',nome:'Estimated restaurant fixture',data:'2027-01-01',budget:'80 EUR',status:'da_saldare',costEstimated:true,createdAt:1,updatedAt:1});await f.storageService.saveAccommodation({id:'uncertain',name:'Uncertain hotel fixture',location:'Fixture',checkIn:'2027-01-01',checkOut:'2027-01-02',cost:'999',currencyUncertain:true,createdAt:1,updatedAt:1})});
 const projected=await p.evaluate(()=>window.fixture.getAllUnifiedBookings());
 const find=name=>projected.find(x=>x.title===name);
 assert.equal(find('Fixture shop').paymentState,'unresolved');assert.equal(find('Fixture shop').cost,0);assert.match(find('Fixture shop').costFormatted,/PHP/);
 assert.equal(find('Fixture attivita').paymentState,'unknown');
 assert.equal(find('Estimated restaurant fixture').paymentState,'estimate');assert.equal(find('Estimated restaurant fixture').cost,0);
 assert.equal(find('Uncertain hotel fixture').paymentState,'unresolved');assert.equal(find('Uncertain hotel fixture').cost,0);
 assert.equal(find('Fixture ristorante').cost,25.5);
 // A pending file never permits an early save without its voucher.
 await open('shopping');await fill('Fixture shop with voucher','8 EUR');
 const pdf=new jsPDF();pdf.text('Synthetic voucher',20,20);const bytes=Buffer.from(pdf.output('arraybuffer'));
 await p.evaluate(()=>{const real=FileReader.prototype.readAsDataURL;FileReader.prototype.readAsDataURL=function(blob){window.releaseVoucher=()=>{FileReader.prototype.readAsDataURL=real;real.call(this,blob)}}});
 await form.locator('input[type=file]').setInputFiles({name:'voucher.pdf',mimeType:'application/pdf',buffer:bytes});await p.waitForFunction(()=>typeof window.releaseVoucher==='function');
 assert.equal(await p.getByRole('button',{name:'Salva Prenotazione'}).isDisabled(),true);
 await p.evaluate(()=>window.releaseVoucher());await p.getByText('voucher.pdf',{exact:true}).waitFor();await submit();
 assert.equal((await get('shopping')).find(x=>x.nome==='Fixture shop with voucher').attachments.length,1);
 assert.equal(await p.evaluate(()=>window.savedCount),11);
 // Delayed conversion is pinned to the trip and modal opening.
 let release;await ctx.route(/frankfurter.*to=NZD/,r=>new Promise(resolve=>{release=async()=>{await r.fulfill({json:{date:'2027-01-01',rates:{NZD:2}}});resolve()};}));
 await open('shopping');await fill('Delayed A shop','20 NZD');await p.getByRole('button',{name:'Salva Prenotazione'}).click();
 for(let i=0;i<100&&!release;i++)await p.waitForTimeout(30);assert.ok(release);
 await p.evaluate(()=>{const f=window.fixture;f.saveTripConfig(f.B);window.closeBooking()});await form.waitFor({state:'hidden'});await open('shopping');await fill('B draft','15 EUR');await release();await p.waitForTimeout(250);
 assert.equal((await get('shopping')).length,2);assert.equal(await p.evaluate(async()=>{const f=window.fixture;return(await f.idbGetAll('shopping',f.B.id)).length}),0);
 assert.equal(await form.locator('input[type=text]').first().inputValue(),'B draft');
 assert.equal(await p.evaluate(()=>window.savedCount),11);
 console.log('PASS desktop manual creation across all categories, currency integrity, private/regular notes, rental return, estimated/unresolved budget projection and delayed conversion isolation');
 }finally{if(browser)await browser.close();if(server)await server.close();await fs.rm(fixture,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1});
