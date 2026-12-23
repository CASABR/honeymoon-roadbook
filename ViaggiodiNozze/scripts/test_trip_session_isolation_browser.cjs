const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { chromium, webkit, devices } = require('playwright');
const root=path.resolve(__dirname,'..');

(async()=>{
  const {createServer}=await import('vite');
  const fixture=await fs.mkdtemp(path.join(root,'qa-trip-isolation-'));
  let server,browser;
  try {
    await fs.writeFile(path.join(fixture,'index.html'),'<meta name="viewport" content="width=device-width, initial-scale=1"><script type="module" src="./entry.js"></script>');
    await fs.writeFile(path.join(fixture,'entry.js'),`
      import {saveTripConfig} from '../src/utils/tripConfig';
      import {persistDeviceSession} from '../src/utils/deviceSession';
      import {idbPut,idbGetForTrip} from '../src/storage/indexedDB';
      import {auth} from '../src/firebase';
      import {setAuthoritativeCloudRole,canMutateLocally,isCloudAuthorized,recordVerifiedTripAuth,canOpenTripWorkspace} from '../src/utils/useAuthIdentity';
      Object.assign(window,{saveTripConfig,persistDeviceSession,idbPut,idbGetForTrip,auth,setAuthoritativeCloudRole,canMutateLocally,isCloudAuthorized,recordVerifiedTripAuth,canOpenTripWorkspace});
    `);
    const firebaseStub='export const auth={currentUser:{uid:"owner-A",isAnonymous:false},authStateReady:async()=>{}};export const db={};';
    const firestoreStub='export const doc=(_db,...parts)=>parts.join("/"); export const setDoc=async(ref,data)=>{window.cloudWrites=(window.cloudWrites||[]).concat([{ref,data}])}; export const getDoc=async()=>({exists:()=>false}); export const getDocFromServer=getDoc;';
    server=await createServer({root,configFile:false,server:{host:'127.0.0.1',port:0},plugins:[{name:'synthetic-auth-only',enforce:'pre',resolveId(id){if(id.endsWith('/firebase'))return '\0qa-firebase';if(id==='firebase/firestore')return '\0qa-firestore';},load(id){if(id==='\0qa-firebase')return firebaseStub;if(id==='\0qa-firestore')return firestoreStub;}}]});
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser=process.env.HOUNIGO_TEST_WEBKIT_PATH ? await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH}) : await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
    const context=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});
    await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    const page=await context.newPage();
    await page.goto(origin+'/'+path.basename(fixture)+'/');
    await page.waitForFunction(()=>typeof window.persistDeviceSession==='function');
    const config=(id)=>({id,title:'Fixture '+id,startDate:'2027-01-01',endDate:'2027-01-02'});
    await page.evaluate(async(a)=>{
      window.saveTripConfig(a);
      await window.persistDeviceSession(a.id,'guida');
      await window.idbPut('spese',{id:'private',amount:12345},a.id);
      window.setAuthoritativeCloudRole('owner');
      window.recordVerifiedTripAuth(a.id,'owner-A','owner');
    },config('synthetic-A'));
    await page.waitForFunction(async()=>!!await window.idbGetForTrip('synthetic-A','settings','trip_config_backup'));
    await page.evaluate(async(b)=>{
      // Production switch order: persistDeviceSession first, then config.
      await window.persistDeviceSession(b.id,'copilota');
      window.saveTripConfig(b);
    },config('synthetic-B'));
    await page.waitForFunction(async()=>!!await window.idbGetForTrip('synthetic-B','settings','trip_config_backup'));
    const snapshot=await page.evaluate(async()=>({
      a:await window.idbGetForTrip('synthetic-A','settings','device_session_backup'),
      b:await window.idbGetForTrip('synthetic-B','settings','device_session_backup'),
      ac:await window.idbGetForTrip('synthetic-A','settings','trip_config_backup'),
      bc:await window.idbGetForTrip('synthetic-B','settings','trip_config_backup'),
      secretA:await window.idbGetForTrip('synthetic-A','spese','private'),
      secretB:await window.idbGetForTrip('synthetic-B','spese','private'),
      edit:window.canMutateLocally(),cloud:window.isCloudAuthorized()
    }));
    assert.equal(snapshot.a.value.tripId,'synthetic-A');
    assert.equal(snapshot.b.value.tripId,'synthetic-B');
    assert.equal(snapshot.ac.value.id,'synthetic-A');
    assert.equal(snapshot.bc.value.id,'synthetic-B');
    assert.equal(snapshot.secretA.amount,12345);
    assert.equal(snapshot.secretB,undefined);
    assert.equal(snapshot.edit,false);
    assert.equal(snapshot.cloud,false);
    // Two quick calls from the same event loop simulate a rapid account/trip switch.
    await page.evaluate(([c,d])=>{window.saveTripConfig(c);window.saveTripConfig(d)},[config('synthetic-C'),config('synthetic-D')]);
    await page.waitForFunction(async()=>!!await window.idbGetForTrip('synthetic-C','settings','trip_config_backup') && !!await window.idbGetForTrip('synthetic-D','settings','trip_config_backup'));
    const rapid=await page.evaluate(async()=>({
      c:(await window.idbGetForTrip('synthetic-C','settings','trip_config_backup')).value.id,
      d:(await window.idbGetForTrip('synthetic-D','settings','trip_config_backup')).value.id
    }));
    assert.deepEqual(rapid,{c:'synthetic-C',d:'synthetic-D'});
    // Reload actual browser page, check the separate DB backups still exist.
    await page.reload();await page.waitForFunction(()=>typeof window.idbGetForTrip==='function');
    assert.equal(await page.evaluate(async()=> (await window.idbGetForTrip('synthetic-B','settings','device_session_backup')).value.role),'copilota');
    assert.equal(await page.evaluate(async()=> (await window.idbGetForTrip('synthetic-A','spese','private')).amount),12345);
    await page.evaluate(a=>{window.saveTripConfig(a);window.setAuthoritativeCloudRole('checking')},config('synthetic-A'));
    assert.equal(await page.evaluate(()=>window.canOpenTripWorkspace('synthetic-A')),false,'Online cached identity alone cannot mount private workspace');
    await page.evaluate(()=>window.setAuthoritativeCloudRole('owner'));
    assert.equal(await page.evaluate(()=>window.canOpenTripWorkspace('synthetic-A')),true,'Verified current owner can open');
    await context.setOffline(true);
    await page.evaluate(()=>window.setAuthoritativeCloudRole('offline'));
    assert.equal(await page.evaluate(()=>window.canOpenTripWorkspace('synthetic-A')),true,'Same verified UID remains usable offline after browser reload');
    await page.evaluate(()=>{window.auth.currentUser={uid:'owner-B',isAnonymous:false}});
    assert.equal(await page.evaluate(()=>window.canOpenTripWorkspace('synthetic-A')),false,'Other account cannot open cached private workspace offline');
    await context.setOffline(false);
    console.log('PASS real IndexedDB: rapid switches, trip-pinned session/config backups, no copied private expense, stale access blocked, reload intact; verified workspace gate refuses wrong identity.');
    await context.close();
  } finally {await browser?.close();await server?.close();await fs.rm(fixture,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
