const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit, devices } = require('playwright');

(async () => {
  const { createServer } = await import('vite');
  const root = path.resolve(__dirname, '..');
  const fixture = fs.mkdtempSync(path.join(root, 'test-live-defer-update-'));
  let browser, server;
  try {
    fs.writeFileSync(path.join(fixture,'entry.tsx'), `export default function LiveStub({onBack}: {onBack?:()=>void}) {
      return <div data-testid="live-tab-panel"><button type="button" onClick={onBack}>Esci dal LIVE fittizio</button></div>;
    }`);
    server = await createServer({root, define:{
      'import.meta.env.VITE_FIREBASE_PROJECT_ID':JSON.stringify('demo-notifications'),
      'import.meta.env.VITE_FIREBASE_API_KEY':JSON.stringify('demo-key'),
    },server:{host:'127.0.0.1',port:0}});
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser = process.env.HOUNIGO_TEST_WEBKIT === '1' ? await webkit.launch() :
      await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,args:['--no-sandbox']});
    const page=await browser.newPage({...devices['iPhone 15']});
    page.setDefaultTimeout(9000);
    await page.route('**/*', route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin) return route.abort();
      if(url.pathname==='/src/views/altro/LiveView.tsx') return route.fulfill({
        contentType:'application/javascript',body:'export { default } from '+JSON.stringify('/'+path.basename(fixture)+'/entry.tsx')+';',
      });
      return route.continue();
    });
    await page.addInitScript(()=>{
      sessionStorage.setItem('hounigo_motion_splash_seen_v1','1');
      sessionStorage.setItem('houni_dev_simulated_role','owner');
      localStorage.setItem('houni_authenticated','true');
      localStorage.setItem('houni_trip_id','test-live-update');
      localStorage.setItem('houni_device_role','guida');
      localStorage.setItem('houni_onboarding_completed_v1','true');
      localStorage.setItem('walkthrough_seen','true');
      localStorage.setItem('ios_install_prompt_dismissed_v1','true');
      localStorage.setItem('hounigo_predeparture_dismissed_v1','true');
      localStorage.setItem('roadbook_trip_config',JSON.stringify({id:'test-live-update',title:'Collaudo',startDate:'2026-12-01',endDate:'2026-12-08'}));
      localStorage.setItem('houni_verified_trip_auth',JSON.stringify({tripId:'test-live-update',role:'owner',verifiedAt:Date.now()}));
      const sw=new EventTarget();
      const worker=()=>({postMessage(){}});
      sw.controller=worker();
      const registration={update:async()=>{}};
      sw.ready=Promise.resolve(registration);
      sw.getRegistration=async()=>registration;
      sw.getRegistrations=async()=>[registration];
      Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:sw});
      window.switchLiveTestWorker=()=>{sw.controller=worker();sw.dispatchEvent(new Event('controllerchange'));};
    });
    await page.goto(origin+'/?pushView=live&liveTab=mappa');
    const exitLive=page.getByRole('button',{name:'Esci dal LIVE fittizio'});
    await exitLive.waitFor();
    await page.evaluate(()=>window.switchLiveTestWorker());
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('hounigo_sw_reload_at')),null,
      'A new release must not request a reload while LIVE is open');
    await exitLive.waitFor();
    const reloaded=page.waitForEvent('framenavigated', frame=>frame===page.mainFrame());
    await exitLive.click();
    await reloaded;
    assert.ok(await page.evaluate(()=>sessionStorage.getItem('hounigo_sw_reload_at')),
      'The deferred update must apply after leaving LIVE');
    console.log('PASS active LIVE stays open during a worker change; reload applies after leaving');
  } finally {if(browser) await browser.close();if(server) await server.close();fs.rmSync(fixture,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
