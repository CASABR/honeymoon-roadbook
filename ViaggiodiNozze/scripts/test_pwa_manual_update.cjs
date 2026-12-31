const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, devices } = require('playwright');

(async () => {
  const { createServer } = await import('vite');
  const root = path.resolve(__dirname, '..');
  const fixture = fs.mkdtempSync(path.join(root, 'test-pwa-manual-update-'));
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
    browser = await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,args:['--no-sandbox']});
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
      const worker=()=>({state:'activated',postMessage(){}});
      sw.controller=worker();
      const registration=new EventTarget();
      registration.active=sw.controller;
      registration.waiting=null;
      registration.installing=null;
      window.manualUpdateCalls=0;
      window.manualUpdateMode='none';
      registration.update=async()=>{
        window.manualUpdateCalls++;
        if(window.manualUpdateMode==='error')throw Error('offline test');
        if(window.manualUpdateMode==='installing'){
          registration.installing={state:'installing'};
          registration.dispatchEvent(new Event('updatefound'));
        }
        if(window.manualUpdateMode==='update'){
          window.manualUpdateMode='none';
          registration.active=sw.controller=worker();
          registration.dispatchEvent(new Event('updatefound'));
          sw.dispatchEvent(new Event('controllerchange'));
        }
      };
      sw.ready=Promise.resolve(registration);
      sw.getRegistration=async()=>registration;
      sw.getRegistrations=async()=>[registration];
      Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:sw});
      Object.defineProperty(navigator,'standalone',{configurable:true,value:false});
      window.switchLiveTestWorker=()=>{registration.installing=null;registration.active=sw.controller=worker();sw.dispatchEvent(new Event('controllerchange'));};
    });
    await page.goto(origin+'/');
    const info=page.getByTestId('app-version-button');
    const dialog=page.getByRole('dialog',{name:'Informazioni su HOUNIGO'});
    const check=page.getByTestId('pwa-check-update');
    const badge=page.getByTestId('app-version-update-badge');
    const setAvailable=available=>page.evaluate(async available=>{const state=await import('/src/utils/appUpdateState.ts'); state.setAppUpdateAvailable(available);},available);
    await info.waitFor();
    await setAvailable(true);
    assert.equal(await badge.count(),0,'browser does not show PWA badge');
    await setAvailable(false);
    await info.click();
    await dialog.waitFor();
    assert.equal(await check.count(),0,'browser must not show installed-PWA control');
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:"hidden"});
    await page.evaluate(()=>Object.defineProperty(navigator,'standalone',{configurable:true,value:true}));
    await setAvailable(true);
    await badge.waitFor();
    assert.match(await info.getAttribute('aria-label'), /aggiornamento disponibile/);
    await setAvailable(false);
    await badge.waitFor({state:'hidden'});
    await info.click();
    await check.waitFor();
    const before=await page.evaluate(()=>window.manualUpdateCalls);
    await page.evaluate(()=>Object.defineProperty(navigator,'onLine',{configurable:true,value:false}));
    await check.click();
    await dialog.getByText('Sei offline.',{exact:false}).waitFor();
    assert.equal(await page.evaluate(()=>window.manualUpdateCalls),before);
    await page.evaluate(()=>Object.defineProperty(navigator,'onLine',{configurable:true,value:true}));
    await page.evaluate(()=>window.manualUpdateMode='error');
    await check.click();
    await dialog.getByText('Verifica non riuscita.',{exact:false}).waitFor();
    await page.evaluate(()=>window.manualUpdateMode='none');
    await check.click();
    await dialog.getByText('Nessun nuovo aggiornamento rilevato.',{exact:false}).waitFor();
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('hounigo_sw_reload_at')),null);
    // A worker activated while the modal was open: the button still applies
    // the already-ready update even when the subsequent check discovers none.
    await page.evaluate(()=>window.switchLiveTestWorker());
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('hounigo_sw_reload_at')),null);
    await dialog.getByText('Nuova versione pronta:',{exact:false}).waitFor();
    await badge.waitFor();
    const reloaded=page.waitForEvent('framenavigated',frame=>frame===page.mainFrame());
    await check.click();
    await reloaded;
    assert.ok(await page.evaluate(()=>sessionStorage.getItem('hounigo_sw_reload_at')));
    await info.waitFor();
    assert.equal(await badge.count(),0,'badge cleared after reload');
    // Within automatic cooldown, a deliberate second check can apply an
    // actually new worker and must not require closing/reopening the PWA.
    await page.evaluate(()=>Object.defineProperty(navigator,'standalone',{configurable:true,value:true}));
    await info.click();
    await page.evaluate(()=>window.manualUpdateMode='installing');
    const nextReload=page.waitForEvent('framenavigated',frame=>frame===page.mainFrame());
    await check.click();
    await dialog.getByText('Aggiornamento rilevato.',{exact:false}).waitFor();
    await page.evaluate(()=>window.switchLiveTestWorker());
    await nextReload;
    await info.waitFor();
    await page.evaluate(()=>Object.defineProperty(navigator,'standalone',{configurable:true,value:true}));
    await info.click();
    await check.click();
    await dialog.getByText('Nessun nuovo aggiornamento rilevato.',{exact:false}).waitFor();
    // Explicit recovery is permitted after checking for an update, and the
    // modal has to disappear before safe reload happens.
    const manualReload=page.waitForEvent('framenavigated',frame=>frame===page.mainFrame());
    await dialog.getByRole('button',{name:'Ricarica app'}).click();
    await manualReload;
    console.log('PASS installed PWA update control: browser hidden, offline/error/current, ready update, controller change, explicit reload');
  } finally {if(browser) await browser.close();if(server) await server.close();fs.rmSync(fixture,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
