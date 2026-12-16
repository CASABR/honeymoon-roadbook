const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, devices } = require('playwright');

const project = path.resolve(__dirname, '..');
const fixture = fs.mkdtempSync(path.join(project, 'qa-onboarding-lookup-'));
const user = {uid:'synthetic-google-user',email:'synthetic@example.test',displayName:'Tester',isAnonymous:false};
const stubs = {
  '../firebase': 'const user='+JSON.stringify(user)+';export const db={};export const auth={currentUser:location.search.includes("signed") ? user : null,onAuthStateChanged(fn){fn(this.currentUser);return ()=>{};}};',
  '../storage/storageService': 'export const storageService={};',
  '../utils/tripConfig': 'export const getTripConfig=()=>null;export const saveTripConfig=()=>{throw Error("Unexpected persistence")};export const normalizeTripConfig=value=>value;',
  '../utils/deviceSession': 'export function persistDeviceSession(){throw Error("Unexpected session write")}',
  '../services/tripInviteService': 'export async function validateTripInvite(){return {success:false}} export async function redeemTripInvite(){return {success:false}}',
  '../services/accountService': [
    'const user='+JSON.stringify(user)+';',
    'const old={id:"synthetic-existing",title:"Viaggio già creato",isOwner:true,role:"owner"};',
    'export async function fetchUserTripsReport(){if(window.lookup==="failure") throw Error("synthetic network");return {trips:window.lookup==="existing"?[old]:[],failedIndexedTripIds:window.lookup==="partial"?[old.id]:[]}};',
    'export async function loginWithGoogle(){return {success:true,user}}',
    'export async function loginWithEmailPassword(){return {success:false}}',
    'export async function checkPendingRedirectResult(){if(location.search.includes("redirect")){sessionStorage.setItem("houni_pending_action","create_trip");return {success:true,user}}return {success:false}}',
  ].join('\n')
};
(async()=>{
  const {createServer}=await import('vite');
  let browser,server;
  try {
    fs.writeFileSync(path.join(fixture,'index.html'), '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="./entry.tsx"></script>');
    fs.writeFileSync(path.join(fixture,'entry.tsx'), `import React from 'react';import {createRoot} from 'react-dom/client';import Onboarding from '../src/views/OnboardingView';window.lookup=location.search.includes('redirect')?'partial':'failure';createRoot(document.getElementById('root')).render(<Onboarding/>);`);
    server=await createServer({root:project, plugins:[{
      name:'onboarding-lookup-fixture',enforce:'pre',
      resolveId(source,from){ if(from?.endsWith('/OnboardingView.tsx')&&Object.hasOwn(stubs,source)) return '\0recovery-test-'+Object.keys(stubs).indexOf(source); },
      load(id){if(id.startsWith('\0recovery-test-'))return Object.values(stubs)[Number(id.slice(15))];},
    }],server:{host:'127.0.0.1',port:0}});
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
    const context=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
    const page=await context.newPage();
    const url=origin+'/'+path.basename(fixture)+'/';
    const retry=page.getByRole('button',{name:'Riprova',exact:true});
    const create=page.getByRole('heading',{name:'Il tuo primo viaggio'});
    await page.goto(url+'?inizia=viaggio');
    await page.getByRole('button',{name:'Continua con Google',exact:true}).click();
    await retry.waitFor();
    assert.equal(await create.count(),0,'Popup lookup failure must not route to a new trip');
    await page.evaluate(()=>window.lookup='existing');
    await retry.click();
    await page.getByText('Viaggio già creato',{exact:true}).first().waitFor();
    assert.equal(await create.count(),0,'Retry must offer the existing trip');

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
    console.log('PASS mobile: Google popup, OAuth redirect and signed-in paths never confuse a failed lookup with an empty account.');
  }finally{await browser?.close();await server?.close();fs.rmSync(fixture,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
