const assert=require('node:assert/strict');
const path=require('node:path');
const { chromium,webkit,devices }=require('playwright');
const root=path.resolve(__dirname,'..');

(async()=>{
  const {preview}=await import('vite');
  const server=await preview({root,configFile:false,base:'/honeymoon-roadbook/',preview:{host:'127.0.0.1',port:0}});
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  const home=origin+'/honeymoon-roadbook/';
  const browser=process.env.HOUNIGO_TEST_WEBKIT_PATH ? await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH}) : await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
  try {
    async function fixture(tripId,role='viewer') {
      const context=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});
      await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
      await context.addInitScript(({tripId,role})=>{
        sessionStorage.setItem('hounigo_motion_splash_seen_v1','1');
        localStorage.setItem('houni_authenticated','true');
        localStorage.setItem('houni_trip_id',tripId);
        localStorage.setItem('houni_device_role',role);
        localStorage.setItem('houni_onboarding_completed_v1','true');
        localStorage.setItem('walkthrough_seen','true');
        localStorage.setItem('hounigo_predeparture_dismissed_v1','true');
        localStorage.setItem('roadbook_trip_config',JSON.stringify({id:tripId,title:'Private title sentinel',startDate:'2026-12-01',endDate:'2026-12-31'}));
        // A legacy local flag is not cloud membership for a shared trip.
        localStorage.setItem('houni_verified_trip_auth',JSON.stringify({tripId,uid:'previous-fixture-account',role:'owner',verifiedAt:Date.now()}));
      },{tripId,role});
      const page=await context.newPage();page.setDefaultTimeout(16000);
      return {context,page};
    }
    const blocked=await fixture('shared-fixture-private','guida');
    await blocked.page.goto(home);
    await blocked.page.getByTestId('private-workspace-locked').waitFor();
    assert.equal(await blocked.page.getByText('Private title sentinel',{exact:true}).count(),0);
    assert.equal(await blocked.page.getByRole('button',{name:'Ricerca globale nel viaggio'}).count(),0);
    await blocked.page.getByRole('button',{name:'Accedi al tuo viaggio',exact:true}).click();
    await blocked.page.getByRole('heading',{name:'Accedi al tuo Account',exact:true}).waitFor();
    assert.equal(await blocked.page.getByRole('button',{name:'Continua il viaggio',exact:true}).count(),0);
    await blocked.page.goto(home+'?live=1&trip=public-fixture-other');
    const guest=blocked.page.getByTestId('live-first-entry');
    await guest.waitFor();
    await guest.getByRole('button',{name:'Entra nel LIVE'}).click();
    await blocked.page.getByTestId('live-tab-mappa').waitFor();
    assert.equal(await blocked.page.getByTestId('private-workspace-locked').count(),0);
    assert.equal(await blocked.page.getByText('Private title sentinel',{exact:true}).count(),0);
    assert.equal(await blocked.page.evaluate(()=>localStorage.getItem('houni_trip_id')),'shared-fixture-private');
    await blocked.context.close();

    for(const trip of ['local_fixture-private-workspace','0000']){
      const allowed=await fixture(trip,trip==='0000'?'guida':'viewer');
      await allowed.page.goto(home);
      await allowed.page.getByRole('button',{name:'Ricerca globale nel viaggio'}).waitFor();
      assert.equal(await allowed.page.getByTestId('private-workspace-locked').count(),0);
      await allowed.context.close();
    }
    console.log('PASS production PWA: stale shared workspace locked, account recovery preserves cached trip, explicit public LIVE independent, local demo and legacy 0000 reopen');
  } finally {await browser.close();await server.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
