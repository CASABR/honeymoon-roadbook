const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit, devices } = require('playwright');

const project = path.resolve(__dirname, '..');
const fixture = fs.mkdtempSync(path.join(project, 'qa-onboarding-lookup-'));
const user = {uid:'synthetic-google-user',email:'synthetic@example.test',displayName:'Tester',isAnonymous:false};
const stubs = {
  '../firebase': 'const user='+JSON.stringify(user)+';export const db={};export const auth={get currentUser(){return window.fixtureAuthOverride!==undefined?window.fixtureAuthOverride:window.fixtureUser || (location.search.includes("signed") ? user : null)},onAuthStateChanged(fn){window.fixtureAuthObserver=fn;fn(this.currentUser);return ()=>{delete window.fixtureAuthObserver};}};',
  '../storage/storageService': 'export const storageService={setDeviceRole(role){(window.fixtureLocalRoles ||= []).push(role)},ensureRefuels:async()=>{}};',
  '../utils/tripConfig': 'export const getTripConfig=()=>null;export const saveTripConfig=()=>{if(!window.allowCreate)throw Error("Unexpected persistence")};export const normalizeTripConfig=value=>value;export const addKnownTripId=()=>{};',
  '../utils/deviceSession': 'export function persistDeviceSession(id,role){window.sessionWrites=(window.sessionWrites||0)+1;if(!window.allowCreate)throw Error("Unexpected session write");window.savedRole=role}',
  'firebase/firestore': 'export const doc=(_db,...path)=>path;export const writeBatch=()=>({set(){},async commit(){if(!window.allowCreate||window.failCreate)throw Error("synthetic write failure")}});',
  '../services/userAccessService': 'export const recordUserAccess=async()=>{};',
  '../services/tripCreationService': 'export function validateTripFields(){return null} export async function createPrivateTrip(uid,fields){if(!window.allowCreate||window.failCreate)throw Error("synthetic write failure");if(window.holdCreate)await new Promise(resolve=>window.releaseCreate=resolve);return {id:"trip_fixture",ownerUid:uid,...fields}} export function clearPendingTripCreation(){}',
  '../services/tripInviteService': 'export async function validateTripInvite(){return {success:false}} export async function verifyInviteMembership(){return ["owner","copilota"].includes(window.verifyRole)?{tripData:{title:"Viaggio verificato",ownerUid:"owner-fixture"},role:window.verifyRole}:null} export async function redeemTripInvite(){return {success:false}}',
  '../services/accountService': [
    'const user='+JSON.stringify(user)+';',
    'const old={id:"synthetic-existing",title:"Viaggio già creato",isOwner:true,role:"owner"};',
    'export async function fetchUserTripsReport(){const lookup=window.lookup;if(lookup==="failure") throw Error("synthetic network");if(lookup==="hold")await new Promise(resolve=>window.releaseLookup=resolve);return {trips:lookup==="viewer-only"?[{id:"0000",title:"Via privata estranea",isOwner:false,role:"viewer"}]:["existing","partial-existing","hold"].includes(lookup)?[old]:[],failedIndexedTripIds:["partial","partial-existing"].includes(lookup)?["unresolved"]:[]}};',
    'export async function loginWithGoogle(){if(window.failGoogle)return {success:false,error:"Accesso non completato"};window.fixtureUser=user;return {success:true,user}}',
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
    }],server:{host:'127.0.0.1',port:Number(process.env.HOUNIGO_TEST_VITE_PORT)||0,hmr:false}});
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser=process.env.HOUNIGO_TEST_WEBKIT_PATH ? await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH}) : await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox','--disable-dev-shm-usage']});
    const context=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
    const page=await context.newPage();
    const url=origin+'/'+path.basename(fixture)+'/';
    // Instagram adds tracking parameters and Google rejects embedded webviews.
    // The sample remains usable without an account; external-browser copy is clean.
    const social=await browser.newContext({...devices['iPhone 15'],userAgent:devices['iPhone 15'].userAgent+' Instagram 400.0.0',serviceWorkers:'block'});
    await social.route('**/*',route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
    const socialPage=await social.newPage();
    await socialPage.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{throw Error('clipboard unavailable')}}}));
    await socialPage.goto(url+'?inizia=viaggio&fbclid=test&utm_source=instagram');
    await socialPage.getByTestId('onboarding-from-live').waitFor();
    await socialPage.getByTestId('social-browser-help').waitFor();
    assert.equal(await socialPage.getByRole('button',{name:'Continua con Google',exact:true}).count(),0);
    await socialPage.getByRole('button',{name:'Copia link per Safari o Chrome'}).click();
    const copy= socialPage.getByLabel('Link pubblico HouniGo');
    await copy.waitFor();
    assert.equal(new URL(await copy.inputValue()).search,'?inizia=viaggio');
    assert.equal(await socialPage.evaluate(()=>sessionStorage.getItem('houni_pending_action')),null);
    await socialPage.getByRole('button',{name:'Guarda un esempio senza accedere'}).click();
    await socialPage.getByTestId('onboarding-example').waitFor();
    await social.close();
    await page.goto(url+'?inizia=viaggio&fbclid=test&utm_source=instagram');
    await page.getByTestId('onboarding-from-live').waitFor();
    assert.equal(await page.getByTestId('social-browser-help').count(),0,'normal Safari keeps Google sign-in');
    await page.goto(url+'?inizia=viaggio&tripId=private');
    await page.getByRole('button',{name:'Guarda un viaggio di esempio'}).waitFor();
    assert.equal(await page.getByTestId('onboarding-from-live').count(),0,'private routing params must not be reinterpreted as social tracking');
    const retry=page.getByRole('button',{name:'Riprova',exact:true});
    const create=page.getByRole('heading',{name:'Il tuo primo viaggio'});
    await page.goto(url+'?join=synthetic-unverified-trip&role=guida');
    await page.waitForFunction(()=>document.querySelector('input') !== null);
    assert.deepEqual(await page.evaluate(()=>window.fixtureLocalRoles || []), [], 'Unverified generic URL must never set a local role');

    // A clean create-trip intent must win over the abandoned invite still in sessionStorage.
    assert.ok(await page.evaluate(()=>sessionStorage.getItem('houni_pending_invite')));
    await page.goto(url+'?inizia=viaggio');
    await page.evaluate(()=>window.failGoogle=true);await page.getByRole('button',{name:'Continua con Google',exact:true}).click();
    await page.getByText('Accesso non completato',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('houni_pending_action')),null,'Cancelled login must not leave a stale creation intent');
    await page.evaluate(()=>window.failGoogle=false);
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
    // Existing signed-in user recovers directly without redundant Google sign-in.
    await page.goto(url+'?signed');await page.evaluate(()=>window.lookup='partial-existing');
    await page.getByRole('button',{name:'Ho già un viaggio',exact:true}).click();
    await page.getByText('Viaggio già creato',{exact:true}).waitFor();await retry.waitFor();
    assert.equal(await page.getByRole('button',{name:'Crea un altro viaggio'}).count(),0,'Incomplete list must not invite duplicate creation');
    await page.evaluate(()=>window.lookup='existing');await retry.click();await page.getByRole('button',{name:'Crea un altro viaggio'}).waitFor();
    const switchAccount=()=>page.evaluate(()=>{window.fixtureAuthOverride={uid:'second-fixture-user',email:'other@example.test',displayName:'Secondo',isAnonymous:false};window.fixtureAuthObserver(window.fixtureAuthOverride);});
    await switchAccount();await page.getByRole('button',{name:'Continua con Google',exact:true}).waitFor();
    assert.equal(await page.getByText('Viaggio già creato',{exact:true}).count(),0,'Another account must not see the previous trip list');
    await page.goto(url+'?signed');await page.evaluate(()=>window.lookup='hold');
    await page.getByRole('button',{name:'Ho già un viaggio',exact:true}).click();await page.waitForFunction(()=>typeof window.releaseLookup==='function');
    await switchAccount();await page.evaluate(()=>window.releaseLookup());
    await page.getByRole('button',{name:'Continua con Google',exact:true}).waitFor();
    assert.equal(await page.getByText('Viaggio già creato',{exact:true}).count(),0,'Late old lookup must not publish');
    // Back during an in-flight lookup must leave the welcome screen in place.
    await page.goto(url+'?signed');await page.evaluate(()=>window.lookup='hold');
    await page.getByRole('button',{name:'Crea il tuo viaggio',exact:true}).click();await page.waitForFunction(()=>typeof window.releaseLookup==='function');
    await page.getByRole('button',{name:'Torna alla schermata iniziale'}).click();await page.evaluate(()=>window.releaseLookup());
    await page.getByRole('button',{name:'Crea il tuo viaggio',exact:true}).waitFor();
    assert.equal(await page.getByText('Viaggio già creato',{exact:true}).count(),0,'Abandoned lookup cannot take over welcome screen');
    // A read-only legacy summary is not an editable trip or a copilota.
    await page.goto(url+'?signed');await page.evaluate(()=>window.lookup='viewer-only');
    await page.getByRole('button',{name:'Crea il tuo viaggio',exact:true}).click();await create.waitFor();
    assert.equal(await page.getByText('Via privata estranea',{exact:true}).count(),0);
    // Cloud response in flight must not select or persist a trip under another UID.
    await page.goto(url+'?signed');await page.evaluate(()=>window.lookup='empty');await page.getByRole('button',{name:'Crea il tuo viaggio',exact:true}).click();await create.waitFor();
    await page.evaluate(()=>{window.allowCreate=true;window.holdCreate=true;});
    await page.getByPlaceholder('Es. Giappone 2026 🌸').fill('Viaggio privato A');await page.getByPlaceholder('Es. Mario Rossi').fill('Tester');
    await page.locator('input[type=date]').nth(0).fill('2026-12-01');await page.locator('input[type=date]').nth(1).fill('2026-12-03');
    await page.getByRole('button',{name:'Crea viaggio',exact:true}).click();await page.waitForFunction(()=>typeof window.releaseCreate==='function');
    await switchAccount();await page.evaluate(()=>window.releaseCreate());await page.getByRole('button',{name:'Continua con Google',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>window.sessionWrites||0),0,'Stale creation response must not persist another account session');
    assert.equal(await page.evaluate(()=>window.guideCompletion),undefined);
    console.log('PASS mobile: Google popup, OAuth redirect and signed-in paths; first-trip guide flag only after successful creation; recovered Viewer denied; partial list, abandoned lookup, other-account state and delayed creation protected.');
  }finally{await browser?.close();await server?.close();fs.rmSync(fixture,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
