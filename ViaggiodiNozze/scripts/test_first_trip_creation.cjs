const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, devices } = require('playwright');
const project=path.resolve(__dirname,'..');
const fixture=fs.mkdtempSync(path.join(project,'qa-first-trip-'));
const user={uid:'fixture-owner-01',displayName:'Tester',email:'fixture@example.test',isAnonymous:false};
const stubs={
  '../firebase': 'export const auth={currentUser:'+JSON.stringify(user)+',onAuthStateChanged(cb){cb(this.currentUser);return ()=>{}},authStateReady:async()=>{}};export const db={};',
  '../storage/storageService':'export const storageService={setDeviceRole(){},async ensureRefuels(){}};',
  '../utils/tripConfig':'export const getTripConfig=()=>null;export const saveTripConfig=x=>window.saved=x;export const addKnownTripId=()=>{};export const normalizeTripConfig=x=>x;',
  '../utils/deviceSession':'export const persistDeviceSession=(id,role)=>window.session={id,role};',
  '../services/tripInviteService':'export async function validateTripInvite(){throw Error("No invite expected")} export async function verifyInviteMembership(){throw Error("No direct membership expected")} export async function redeemTripInvite(){throw Error("No invite expected")}',
  '../services/accountService':'export async function checkPendingRedirectResult(){return {success:false}} export async function fetchUserTripsReport(){return {trips:[],failedIndexedTripIds:[],failedLocalTripIds:[]}} export async function loginWithGoogle(){throw Error("Already authenticated")} export async function loginWithEmailPassword(){throw Error("Already authenticated")}',
  'firebase/firestore': `
    export const collection=(_db,...p)=>p.join('/');
    export const doc=(db,...p)=>typeof db==='string'?{id:'fixtureId'+String(++window.idCounter).padStart(11,'0')}:p.join('/');
    export const serverTimestamp=()=>({serverTime:true});
    export const arrayUnion=id=>({arrayUnion:id});
    export async function runTransaction(_db,cb){
      window.attempts++;
      const writes=[];
      const result=await cb({get:async ref=>({exists:()=>!!window.docs[ref],data:()=>window.docs[ref]}),set:(ref,data,opts)=>writes.push({ref,data,opts})});
      for (const {ref,data,opts} of writes){
        const row=opts?.merge?{...window.docs[ref],...data}:{...data};
        if(data.associatedTripIds?.arrayUnion) row.associatedTripIds=[...new Set([...(window.docs[ref]?.associatedTripIds||[]),data.associatedTripIds.arrayUnion])];
        window.docs[ref]=row;
      }
      window.writes+=writes.length;
      if(window.attempts===1)throw Error('synthetic lost acknowledgment after commit');
      return result;
    }
  `
};
(async()=>{
  const {createServer}=await import('vite');
  let browser,server;
  try{
    fs.writeFileSync(path.join(fixture,'index.html'),'<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="./entry.tsx"></script>');
    fs.writeFileSync(path.join(fixture,'entry.tsx'),`import React from 'react';import {createRoot} from 'react-dom/client';import Onboarding from '../src/views/OnboardingView';import {validateTripFields} from '../src/services/tripCreationService';window.validate=validateTripFields;window.docs={};window.attempts=window.writes=window.idCounter=0;createRoot(document.getElementById('root')).render(<Onboarding onComplete={cfg=>window.completed=cfg}/>);`);
    server=await createServer({root:project,plugins:[{
      name:'first-trip-fixture',enforce:'pre',
      resolveId(source,from){if((from?.endsWith('/OnboardingView.tsx')||from?.endsWith('/tripCreationService.ts'))&&Object.hasOwn(stubs,source))return '\0first-trip-stub-'+Object.keys(stubs).indexOf(source);},
      load(id){if(id.startsWith('\0first-trip-stub-'))return Object.values(stubs)[Number(id.slice(17))];}
    }],server:{host:'127.0.0.1',port:0}});
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
    const context=await browser.newContext({...devices['iPhone 15'],viewport:{width:320,height:568},serviceWorkers:'block'});
    await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    const page=await context.newPage();
    await page.goto(origin+'/'+path.basename(fixture)+'/?inizia=viaggio');
    await page.getByRole('button',{name:'Crea il tuo viaggio',exact:true}).click();
    await page.getByRole('heading',{name:'Il tuo primo viaggio'}).waitFor();
    assert.equal(await page.getByLabel('Nome dell\'Organizzatore *').inputValue(),'Tester');
    await page.getByLabel('Nome del Viaggio *').fill('Fixture Giappone');
    await page.getByLabel('Partenza *').fill('2027-02-15');
    await page.getByLabel('Rientro *').fill('2027-02-14');
    await page.getByRole('button',{name:'Crea viaggio',exact:true}).click();
    await page.getByRole('alert').filter({hasText:'precedere'}).waitFor();
    assert.equal(await page.evaluate(()=>window.attempts),0);
    await page.getByLabel('Rientro *').fill('2027-02-15');
    await page.getByRole('button',{name:'Crea viaggio',exact:true}).click();
    await page.getByRole('alert').filter({hasText:'Salvataggio non confermato'}).waitFor();
    assert.equal(await page.getByLabel('Nome del Viaggio *').inputValue(),'Fixture Giappone');
    assert.equal(await page.evaluate(()=>window.writes),3);
    const pending=await page.evaluate(()=>localStorage.getItem('hounigo_pending_trip_creation_fixture-owner-01'));
    assert.match(pending,/^trip_[a-zA-Z0-9]{20}$/);
    // The previously committed trip may have been edited from another phone.
    await page.evaluate(id=>window.docs['trips/'+id].title='Edited elsewhere',pending);
    await page.getByRole('button',{name:'Crea viaggio',exact:true}).click();
    await page.waitForFunction(()=>!!window.completed);
    const result=await page.evaluate(()=>({cfg:window.completed,docs:window.docs,writes:window.writes,session:window.session,pending:localStorage.getItem('hounigo_pending_trip_creation_fixture-owner-01'),over:document.documentElement.scrollWidth>innerWidth}));
    assert.equal(result.cfg.id,pending);
    assert.equal(result.cfg.title,'Edited elsewhere');
    assert.equal(result.writes,3,'Retry must not rewrite confirmed trip/membership');
    assert.deepEqual(result.docs['users/fixture-owner-01'].associatedTripIds,[pending]);
    assert.equal(result.docs['trips/'+pending+'/members/fixture-owner-01'].role,'owner');
    assert.equal(result.session.id,pending);
    assert.equal(result.pending,null);
    assert.equal(result.over,false,'320px form may not create horizontal overflow');
    assert.equal(await page.evaluate(()=>window.validate({title:'T',ownerName:'O',startDate:'2028-02-29',endDate:'2028-02-29'})),null);
    assert.match(await page.evaluate(()=>window.validate({title:'T',ownerName:'O',startDate:'2027-02-29',endDate:'2027-03-01'})),/valide/);
    assert.match(await page.evaluate(()=>window.validate({title:'T',ownerName:'O',startDate:'2027-01-01',endDate:'2099-01-01'})),/anni/);
    console.log('PASS mobile first trip: labels, date checks, one-day trip, atomic 3 records, lost acknowledgment, stable ID, no overwrite, no duplicates, no 0000 writes.');
  }finally{await browser?.close();await server?.close();fs.rmSync(fixture,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
