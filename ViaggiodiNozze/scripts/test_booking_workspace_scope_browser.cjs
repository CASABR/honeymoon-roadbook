const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {chromium,webkit}=require('playwright');
const root=path.resolve(__dirname,'..');
(async()=>{
 const {createServer}=await import('vite');
 const fixture=await fs.mkdtemp(path.join(root,'qa-booking-scope-'));
 let server,browser;
 try{
 await fs.writeFile(path.join(fixture,'index.html'),'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="entry.tsx"></script>');
 await fs.writeFile(path.join(fixture,'entry.tsx'),`
import React,{useState,useEffect} from 'react';import {createRoot} from 'react-dom/client';
import Workspace from '../src/views/desktop/PrenotazioniWorkspaceView';
import {storageService} from '../src/storage/storageService';
import {idbPut,idbGetForTrip,idbGetAll} from '../src/storage/indexedDB';
import {saveTripConfig} from '../src/utils/tripConfig';import {auth} from '../src/firebase';import '../src/index.css';
const A={id:'booking-a',title:'Private A',startDate:'2027-01-01',endDate:'2027-01-02'},B={...A,id:'booking-b',title:'B'};
const hotel={id:'shared-hotel',name:'Private A hotel',checkIn:'2027-01-01',checkOut:'2027-01-02',cost:'70 EUR',bookingCode:'PRIVATE A CODE',createdAt:1700000000000,updatedAt:1700000000000};
window.allowWrites=true;window.allowPrivate=true;
const events=[];window.addEventListener('roadbook_data_mutated',e=>events.push(e.detail));
function App(){const [,setTick]=useState(0);useEffect(()=>{const update=()=>setTick(n=>n+1);for(const event of ['trip_config_changed','houni_cloud_role_changed'])window.addEventListener(event,update);return()=>{for(const event of ['trip_config_changed','houni_cloud_role_changed'])window.removeEventListener(event,update)}},[]);return <Workspace/>}
(async()=>{saveTripConfig(A);await idbPut('alloggi',hotel,A.id);await idbPut('alloggi',{...hotel,name:'Public B hotel',bookingCode:'B CODE',cost:'120 EUR'},B.id);window.fixture={A,B,hotel,events,auth,storageService,idbPut,idbGetForTrip,idbGetAll,saveTripConfig};createRoot(document.getElementById('root')).render(<App/>);})();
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
 await p.goto(origin+'/'+path.basename(fixture)+'/');await p.getByText('Private A hotel',{exact:true}).click();
 await p.getByRole('dialog',{name:'Modifica Alloggio'}).waitFor();
 await p.getByPlaceholder('es. Grand Hotel, Hilton, Airbnb...').fill('A edited fixture');
 await p.evaluate(()=>window.fixture.saveTripConfig(window.fixture.B));
 await p.waitForTimeout(350);
 assert.equal(await p.getByRole('dialog',{name:'Modifica Alloggio'}).count(),0,'The old booking editor must close after switching trip');
 await p.getByText('Public B hotel',{exact:true}).waitFor();assert.equal(await p.getByText('Private A hotel',{exact:true}).count(),0);
 const rows=()=>p.evaluate(async()=>{const f=window.fixture;return {a:await f.idbGetForTrip(f.A.id,'alloggi',f.hotel.id),b:await f.idbGetForTrip(f.B.id,'alloggi',f.hotel.id),events:f.events}});
 assert.equal((await rows()).b.name,'Public B hotel');assert.equal((await rows()).events.length,0);
 // A real save begun before a trip switch waits for the geocoder. Release it
 // after B is visible: old closure must not touch either trip.
 await p.evaluate(()=>window.fixture.saveTripConfig(window.fixture.A));
 await p.getByText('Private A hotel',{exact:true}).click();
 await p.getByPlaceholder('es. Grand Hotel, Hilton, Airbnb...').fill('Delayed A hotel');
 let release;await ctx.route(/nominatim.*search/,r=>new Promise(resolve=>{release=async()=>{await r.fulfill({json:[]});resolve()}}));
 await p.getByRole('button',{name:'Salva modifiche',exact:true}).click();
 for(let i=0;i<100&&!release;i++)await p.waitForTimeout(30);assert.ok(release,'Save should be waiting for synthetic geocoder');
 await p.evaluate(()=>window.fixture.saveTripConfig(window.fixture.B));await p.getByText('Public B hotel',{exact:true}).waitFor();
 await release();await p.waitForTimeout(250);
 assert.equal((await rows()).a.name,'Private A hotel');assert.equal((await rows()).b.name,'Public B hotel');assert.equal((await rows()).events.length,0);
 await ctx.unroute(/nominatim.*search/);
 // Closing a form without changing trip invalidates a delayed save too.
 await p.getByText('Public B hotel',{exact:true}).click();
 await p.getByPlaceholder('es. Grand Hotel, Hilton, Airbnb...').fill('Closed B draft');
 release=null;await ctx.route(/nominatim.*search/,r=>new Promise(resolve=>{release=async()=>{await r.fulfill({json:[]});resolve()}}));
 await p.getByRole('button',{name:'Salva modifiche',exact:true}).click();
 for(let i=0;i<100&&!release;i++)await p.waitForTimeout(30);assert.ok(release);
 await p.keyboard.press('Escape');await p.getByRole('dialog').waitFor({state:'hidden'});
 await p.getByText('Public B hotel',{exact:true}).click();await release();await p.waitForTimeout(250);
 assert.equal((await rows()).b.name,'Public B hotel');assert.equal((await rows()).events.length,0);
 await p.getByRole('button',{name:'Annulla',exact:true}).click();await ctx.unroute(/nominatim.*search/);
 // Reopen B: newer data arriving during editing must not be overwritten.
 await p.getByText('Public B hotel',{exact:true}).click();await p.getByPlaceholder('es. Grand Hotel, Hilton, Airbnb...').fill('Conflicting B hotel');
 await p.evaluate(async()=>{const f=window.fixture;const current=await f.idbGetForTrip(f.B.id,'alloggi',f.hotel.id);await f.idbPut('alloggi',{...current,cost:'155 EUR',updatedAt:current.updatedAt+1},f.B.id)});
 await p.getByRole('button',{name:'Salva modifiche',exact:true}).click();
 await p.getByText(/modificata o rimossa/).waitFor();
 assert.equal((await rows()).b.cost,'155 EUR');assert.equal((await rows()).b.name,'Public B hotel');assert.equal((await rows()).events.length,0);
 // Same-trip refresh/reopen updates only from the current record.
 await p.getByRole('button',{name:'Annulla',exact:true}).click();
 await p.evaluate(()=>window.dispatchEvent(new Event('roadbook_cloud_synced')));await p.waitForTimeout(400);
 await p.getByText('Public B hotel',{exact:true}).click();await p.getByPlaceholder('es. Grand Hotel, Hilton, Airbnb...').fill('Valid B hotel');
 await p.getByRole('button',{name:'Salva modifiche',exact:true}).click();await p.getByRole('heading',{name:'Valid B hotel',exact:true}).waitFor();
 assert.equal((await rows()).b.name,'Valid B hotel');assert.equal((await rows()).events.length,1);
 await p.getByRole('heading',{name:'Valid B hotel',exact:true}).click();
 await p.evaluate(()=>{const f=window.fixture;f.saveTripConfig(f.A);f.saveTripConfig(f.B)});
 await p.getByRole('dialog').waitFor({state:'hidden'});
 await p.getByRole('heading',{name:'Valid B hotel',exact:true}).waitFor();
 await p.getByRole('heading',{name:'Valid B hotel',exact:true}).click();
 await p.evaluate(()=>{window.allowWrites=false;window.allowPrivate=false;window.dispatchEvent(new Event('houni_cloud_role_changed'))});
 await p.getByText('Prenotazioni disponibili agli utenti autorizzati del viaggio.').waitFor();assert.equal(await p.getByRole('dialog').count(),0);assert.equal(await p.getByRole('heading',{name:'Valid B hotel',exact:true}).count(),0);
 console.log('PASS desktop booking trip change, round-trip, stale async save, concurrent revision, legitimate save and revocation');
 }finally{if(browser)await browser.close();if(server)await server.close();await fs.rm(fixture,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1});
