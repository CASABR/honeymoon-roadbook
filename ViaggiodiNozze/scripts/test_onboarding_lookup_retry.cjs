const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, devices } = require('playwright');

const project = path.resolve(__dirname, '..');
const fixture = fs.mkdtempSync(path.join(project, 'qa-onboarding-lookup-'));
const user = {uid:'synthetic-google-user',email:'synthetic@example.test',displayName:'Tester',isAnonymous:false};
const stubs = {
  '../firebase': 'const user='+JSON.stringify(user)+';export const db={};export const auth={get currentUser(){return window.fixtureUser || (location.search.includes("signed") ? user : null)},onAuthStateChanged(fn){fn(this.currentUser);return ()=>{};}};',
  '../storage/storageService': 'export const storageService={setDeviceRole(role){(window.fixtureLocalRoles ||= []).push(role)},ensureRefuels:async()=>{}};',
  '../utils/tripConfig': 'export const getTripConfig=()=>null;export const saveTripConfig=()=>{if(!window.allowCreate)throw Error("Unexpected persistence")};export const normalizeTripConfig=value=>value;export const addKnownTripId=()=>{};',
  '../utils/deviceSession': 'export function persistDeviceSession(id,role){if(!window.allowCreate)throw Error("Unexpected session write");window.savedRole=role}',
  'firebase/firestore': 'export const doc=(_db,...path)=>path;export const writeBatch=()=>({set(){},async commit(){if(!window.allowCreate||window.failCreate)throw Error("synthetic write failure")}});',
  '../services/userAccessService': 'export const recordUserAccess=async()=>{};',
  '../services/tripCreationService': 'export function validateTripFields(){return null} export async function createPrivateTrip(uid,fields){if(!window.allowCreate||window.failCreate)throw Error("synthetic write failure");return {id:"trip_fixture",ownerUid:uid,...fields}} export function clearPendingTripCreation(){}',
  '../services/tripInviteService': 'export async function validateTripInvite(){return {success:false}} export async function verifyInviteMembership(){return ["owner","copilota"].includes(window.verifyRole)?{tripData:{title:"Viaggio verificato",ownerUid:"owner-fixture"},role:window.verifyRole}:null} export async function redeemTripInvite(){return {success:false}}',
  '../services/accountService': [
    'const user='+JSON.stringify(user)+';',
    'const old={id:"synthetic-existing",title:"Viaggio già creato",isOwner:true,role:"owner"};',
    'export async function fetchUserTripsReport(){if(window.lookup==="failure") throw Error("synthetic network");return {trips:window.lookup==="existing"?[old]:[],failedIndexedTripIds:window.lookup==="partial"?[old.id]:[]}};',
    'export async function loginWithGoogle(){window.fixtureUser=user;return {success:true,user}}',
    'export async function loginWithEmailPassword(){return {success:false}}',
    'export async function checkPendingRedirectResult(){if(location.search.includes("redirect")){sessionStorage.setItem("houni_pending_action","create_trip");window.fixtureUser=user;return {success:true,user}}return {success:false}}',
  ].join('\n')
};
(async()=>{
  const {createServer}=await import('vite');
  let browser,server;
  try {
    fs.writeFileSync(path.join(fixture,'index.html'), '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="./entry.tsx"></script>');
    fs.writeFileSync(path.join(fixture,'entry.tsx'), `import React from 'react';import {createRoot} from 'react-dom/client';import Onboarding from '../src/views/OnboardingView';window.lookup=location.search.includes('redirect')?'partial':'failure';createRoot(document.getElementById('root')).render(<Onboarding onComplete={(cfg,created)=>{window.guideCompletion={id:cfg.id,created};}}/>);`);
    server=await createServer({root:project, plugins:[{
      name:'onboarding-lookup-fixture',enforce:'pre',
      resolveId(source,from){ if(from?.endsWith('/OnboardingView.tsx')&&Object.hasOwn(stubs,source)) return '\0recovery-test-'+Object.keys(stubs).indexOf(source); },
      load(id){if(id.startsWith('\0recovery-test-'))return Object.values(stubs)[Number(id.slice(15))];},
    }],server:{host:'127.0.0.1',port:Number(process.env.HOUNIGO_TEST_VITE_PORT)||0}});
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox','--disable-dev-shm-usage']});
    const context=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
    const page=await context.newPage();
    const url=origin+'/'+path.basename(fixture)+'/';
    const retry=page.getByRole('button',{name:'Riprova',exact:true});
    const create=page.getByRole('heading',{name:'Il tuo primo viaggio'});
    await page.goto(url+'?join=synthetic-unverified-trip&role=guida');
    await page.waitForFunction(()=>document.querySelector('input') !== null);
    assert.deepEqual(await page.evaluate(()=>window.fixtureLocalRoles || []), [], 'Unverified generic URL must never set a local role');

    // A clean create-trip intent must win over the abandoned invite still in sessionStorage.
    assert.ok(await page.evaluate(()=>sessionStorage.getItem('houni_pending_invite')));
    await page.goto(url+'?inizia=viaggio');
    await page.getByRole('button',{name:'Continua con Google',exact:true}).click();
    await retry.waitFor();
    assert.equal(await create.count(),0,'Popup lookup failure must not route to a new trip');
    await page.evaluate(()=>window.lookup='existing');
    await retry.click();
    await page.getByText('Viaggio già creato',{exact:true}).first().waitFor();
    assert.equal(await create.count(),0,'Retry must offer the existing trip');
    // The recovered list might be stale. Reverify on tapping before a single local write.
    await page.evaluate(()=>window.verifyRole='viewer');
    await page.getByRole('button',{name:'Entra nel Viaggio'}).click();
    await page.getByText('Accesso al viaggio non confermato.',{exact:false}).waitFor();
    assert.equal(await page.evaluate(()=>window.guideCompletion),undefined,'Viewer must not enter the private workspace');
    assert.equal(await page.evaluate(()=>window.savedRole),undefined,'Viewer must not receive a local copilota role');
    await page.evaluate(()=>{window.verifyRole='copilota';window.allowCreate=true});
    await page.getByRole('button',{name:'Entra nel Viaggio'}).click();
    await page.waitForFunction(()=>window.guideCompletion?.id==='synthetic-existing');
    assert.equal(await page.evaluate(()=>window.savedRole),'copilota','Use current server role, not the stale owner summary');
    assert.equal(await page.evaluate(()=>window.guideCompletion.created),false);

    await page.goto(url+'?redirect');
    await retry.waitFor();
    assert.equal(await create.count(),0,'A failed indexed trip after OAuth redirect is not verified empty');
    await page.evaluate(()=>window.lookup='empty');
    await retry.click();
    await create.waitFor();

    await page.goto(url+'?signed');
    await page.getByRole('button',{name:'Crea il tuo viaggio',exact:true}).click();
    await retry.waitFor();
    assert.equal(await create.count(),0,'A known account must not bypass a failed lookup');
    await page.evaluate(()=>window.lookup='empty');
    await retry.click();
    await create.waitFor();
    // Only a completed cloud creation may signal App to open the first-trip guide.
    await page.evaluate(()=>{window.allowCreate=true;window.failCreate=true;});
    await page.getByPlaceholder('Es. Giappone 2026 🌸').fill('Viaggio di prova');
    await page.getByPlaceholder('Es. Mario Rossi').fill('Tester');
    await page.locator('input[type=date]').nth(0).fill('2026-12-01');
    await page.locator('input[type=date]').nth(1).fill('2026-12-03');
    await page.getByRole('button',{name:'Crea viaggio',exact:true}).click();
    await page.getByText('Salvataggio non confermato.',{exact:false}).waitFor();
    assert.equal(await page.evaluate(()=>window.guideCompletion),undefined,'failed cloud write cannot open guide');
    await page.evaluate(()=>window.failCreate=false);
    await page.getByRole('button',{name:'Crea viaggio',exact:true}).click();
    await page.waitForFunction(()=>window.guideCompletion?.created===true);
    assert.match((await page.evaluate(()=>window.guideCompletion)).id,/^trip_/);
    console.log('PASS mobile: Google popup, OAuth redirect and signed-in paths; first-trip guide flag only after successful creation; recovered Viewer denied, current verified role used.');
  }finally{await browser?.close();await server?.close();fs.rmSync(fixture,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
