const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, devices } = require('playwright');

const project = path.resolve(__dirname, '..');
const fixture = fs.mkdtempSync(path.join(project, 'qa-copilot-invite-'));
const stubs = {
  '../firebase': `export const db = {};
    export const anon = {uid:'anon-test',isAnonymous:true};
    export const member = {uid:'registered-test',displayName:'Tester',isAnonymous:false};
    export const auth = {currentUser:location.search.includes('signed') ? member : anon,
      onAuthStateChanged(fn){fn(this.currentUser);return ()=>{};}};
    export const register = () => {auth.currentUser=member;return member;};`,
  'firebase/firestore': `export const doc=()=>({});
    export async function getDoc(){return {
      exists:()=>window.fixtureQuery.includes('existing') || window.fixtureQuery.includes('viewer') || !!window.redeems,
      data:()=>({title:'Viaggio di prova',ownerUid:'owner-test',members:['anon-test','registered-test']})
    }}`,
  '../services/tripCreationService': 'export async function createPrivateTrip(){throw Error("No trip creation expected")} export function validateTripFields(){return null} export function clearPendingTripCreation(){}',
  '../storage/storageService': 'export const storageService={setDeviceRole(){},async ensureRefuels(){}};',
  '../utils/tripConfig': 'export const getTripConfig=()=>null;export const saveTripConfig=()=>{};export const normalizeTripConfig=x=>x;export const addKnownTripId=()=>{};',
  '../utils/deviceSession': 'export function persistDeviceSession(){}',
  '../services/tripInviteService': `export async function validateTripInvite(){
    return {valid:true,tripTitle:'Viaggio di prova',isAlreadyMember:window.fixtureQuery.includes('existing')};}
    export async function verifyInviteMembership(){
      return (window.fixtureQuery.includes('existing') || !!window.redeems) && !window.fixtureQuery.includes('viewer')
        ? {tripData:{title:'Viaggio di prova',ownerUid:'owner-test'},role:'copilota'} : null;
    }
    export async function redeemTripInvite(id,token,user){
      if(user.isAnonymous) throw Error('Anonymous redemption');
      if(window.fixtureQuery.includes('viewer')) return {success:false,error:'Non autorizzato'};
      window.redeems=(window.redeems||0)+1;return {success:true};}`,
  '../services/accountService': `import {register} from '../firebase';
    export async function fetchUserTripsReport(){throw Error('Invite must not open account recovery');}
    export async function loginWithGoogle(){return {success:true,user:register()};}
    export async function loginWithEmailPassword(){return {success:true,user:register()};}
    export async function checkPendingRedirectResult(){return location.search.includes('redirect') ?
      {success:true,user:register()} : {success:false};}`,
};

(async()=>{
  const {createServer}=await import('vite');
  let browser,server;
  try {
    fs.writeFileSync(path.join(fixture,'index.html'), '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="./entry.tsx"></script>');
    fs.writeFileSync(path.join(fixture,'entry.tsx'), `import React from 'react';import {createRoot} from 'react-dom/client';import Onboarding from '../src/views/OnboardingView';window.fixtureQuery=location.search;createRoot(document.getElementById('root')).render(<Onboarding onComplete={config=>{window.completed=config.id}}/>);`);
    server=await createServer({root:project,plugins:[{
      name:'copilot-invite-fixture',enforce:'pre',
      resolveId(source,from){if((from?.endsWith('/OnboardingView.tsx')||from?.startsWith('\0copilot-stub-'))&&Object.hasOwn(stubs,source))return '\0copilot-stub-'+Object.keys(stubs).indexOf(source)},
      load(id){if(id.startsWith('\0copilot-stub-'))return Object.values(stubs)[Number(id.slice(14))];},
    }],server:{host:'127.0.0.1',port:Number(process.env.HOUNIGO_TEST_VITE_PORT)||0}});
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    const url=origin+'/'+path.basename(fixture)+'/?join=trip_fixture&token=fixture-token';
    browser=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox','--disable-dev-shm-usage']});
    for (const scenario of ['google','email','existing','redirect','signed','viewer']) {
      const context=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});
      await context.route('**/*',route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
      const page=await context.newPage();
      if(scenario==='redirect') await page.addInitScript(()=>{
        sessionStorage.setItem('houni_pending_action','accept_copilot_invite');
        sessionStorage.setItem('houni_pending_invite',JSON.stringify({joinCode:'trip_fixture',tokenParam:'fixture-token'}));
      });
      await page.goto(scenario==='redirect' ? url.split('?')[0]+'?redirect' : url+'&'+scenario);
      if(scenario==='existing') {
        await page.waitForFunction(()=>window.completed==='trip_fixture');
        assert.equal(await page.evaluate(()=>window.redeems||0),0);
      } else if(scenario==='viewer') {
        await page.getByRole('button',{name:'Continua con Google'}).click();
        await page.getByRole('button',{name:'Accetta invito',exact:true}).click();
        await page.getByText('Non autorizzato').waitFor();
        assert.equal(await page.evaluate(()=>window.completed),undefined,'Viewer in the root array must not enter as a copilot');
      } else {
        const accept=page.getByRole('button',{name:'Accetta invito',exact:true});
        await page.getByRole('heading',{name:'Viaggio di prova'}).waitFor();
        if(scenario==='google'||scenario==='email') {
          assert.equal(await accept.count(),0);
          if(scenario==='google') await page.getByRole('button',{name:'Continua con Google'}).click();
          else {
            await page.getByRole('button',{name:'Ho già un account con email e password'}).click();
            await page.getByRole('textbox',{name:'Email'}).fill('tester@example.test');
            await page.getByLabel('Password',{exact:true}).fill('synthetic-password');
            await page.getByRole('button',{name:'Accedi con email'}).click();
          }
        }
        await accept.waitFor();
        assert.equal(await page.evaluate(()=>window.redeems||0),0,'Signing in must not redeem');
        await accept.click();
        await page.waitForFunction(()=>window.completed==='trip_fixture');
        assert.equal(await page.evaluate(()=>window.redeems),1);
      }
      await context.close();
    }
    console.log('PASS mobile Copilota: anonymous preview, Google popup and redirect, existing email account, returning member, read-only viewer denial.');
  }finally{await browser?.close();await server?.close();fs.rmSync(fixture,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
