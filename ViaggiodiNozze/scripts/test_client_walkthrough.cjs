const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { chromium, devices } = require('playwright');
const root = path.resolve(__dirname, '..');

(async () => {
  const {createServer} = await import('vite');
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(),'hounigo-guide-vite-'));
  const server = await createServer({root,cacheDir, define:{
    'import.meta.env.VITE_FIREBASE_PROJECT_ID': JSON.stringify('demo-hounigo-guide'),
    'import.meta.env.VITE_FIREBASE_API_KEY': JSON.stringify('demo-key'),
  },server:{host:'127.0.0.1',port:0,hmr:false}});
  await server.listen();
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  const url=origin+'/honeymoon-roadbook/';
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,args:['--no-sandbox']});
  try {
    for (const width of [320,375,393,1280]) {
      const context=await browser.newContext(width<600?{...devices['iPhone 13 mini'],viewport:{width,height:720},serviceWorkers:'block'}:{viewport:{width,height:900},serviceWorkers:'block'});
      await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
      await context.addInitScript(()=>{
        sessionStorage.setItem('hounigo_motion_splash_seen_v1','1');
        sessionStorage.setItem('houni_dev_simulated_role','owner');
        for(const [k,v] of Object.entries({houni_authenticated:'true',houni_trip_id:'guide-fixture',houni_device_role:'guida',houni_onboarding_completed_v1:'true',ios_install_prompt_dismissed:'true',hounigo_predeparture_dismissed_v1:'true'}))localStorage.setItem(k,v);
        localStorage.setItem('roadbook_trip_config',JSON.stringify({id:'guide-fixture',title:'Viaggio sintetico',startDate:'2026-12-01',endDate:'2026-12-10'}));
        localStorage.setItem('houni_verified_trip_auth',JSON.stringify({tripId:'guide-fixture',role:'owner',verifiedAt:Date.now()}));
      });
      const page=await context.newPage();page.setDefaultTimeout(18000);
      await page.clock.setFixedTime(new Date('2026-12-01T10:00:00Z'));
      await page.goto(url,{waitUntil:'domcontentloaded'});
      await page.getByRole('button',{name:'Non ora',exact:true}).click({timeout:2000}).catch(()=>{});
      const settings=page.getByRole('button',{name:'Apri menu impostazioni'}).first();
      await settings.waitFor();
      const guide=page.getByTestId('hounigo-guide');
      assert.equal(await guide.count(),0,'An existing trip is never interrupted by a new guide');
      await settings.click();
      if(width===320){
        // Exercise the real update control with an isolated fake registration.
        await page.evaluate(()=>{
          const worker={state:'activated'};
          const registration=new EventTarget();
          Object.assign(registration,{active:worker,waiting:null,installing:null,update:async()=>{
            registration.installing={state:'installing'};
            registration.dispatchEvent(new Event('updatefound'));
          }});
          Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:{controller:worker,getRegistration:async()=>registration}});
        });
        await page.getByRole('button',{name:'Opzioni Avanzate'}).click();
        await page.getByRole('button',{name:'Verifica aggiornamenti PWA'}).click();
        await page.getByText('Aggiornamento rilevato. Si applicherà appena possibile.',{exact:true}).waitFor();
        await page.getByRole('button',{name:'Opzioni Avanzate'}).click();
      }
      await page.getByText('Aiuto e informazioni').click();
      await page.getByRole('button',{name:'Guida',exact:true}).click();
      await guide.waitFor();
      for(let i=0;i<5;i++){
        const b=await guide.boundingBox();
        assert.ok(b.x>=0&&b.x+b.width<=width+1&&b.y>=0&&b.y+b.height<=(width<600?721:901),'Guide fits viewport');
        assert.equal(await guide.getByRole('progressbar').getAttribute('aria-valuenow'),String(i+1));
        if(i===0){
          await guide.getByTestId('guide-pointer').waitFor();
          await guide.getByTestId('guide-highlight').waitFor();
          const target=page.locator(width<600?'[data-guide-target=oggi]':'[data-guide-target=itinerario]').first();
          const targetRect=await target.boundingBox(), ring=await guide.getByTestId('guide-highlight').boundingBox();
          assert.ok(Math.abs(targetRect.x-ring.x)<=3&&Math.abs(targetRect.y-ring.y)<=3,'Ring surrounds actual navigation button');
          await guide.getByRole('button',{name:'Mostra Viaggio'}).click();
          if(width<600) assert.equal(await page.locator('[data-guide-target=oggi]').first().getAttribute('aria-current'),'page');
        }
        if(i===1){
          await guide.getByRole('button',{name:'Indietro'}).click();
          assert.equal(await guide.getByRole('progressbar').getAttribute('aria-valuenow'),'1');
          await guide.getByRole('button',{name:'Avanti →'}).click();
        }
        await guide.getByRole('button',{name:'Avanti →'}).click();
      }
      await guide.getByText('Buon viaggio!',{exact:true}).waitFor();
      if(width===320){
        await guide.getByRole('button',{name:'Segnala un problema'}).click();
        const feedback=page.getByRole('dialog',{name:'Qualcosa non torna?'});
        await feedback.waitFor();
        const bounds=await feedback.boundingBox();
        assert.ok(bounds.x>=0&&bounds.x+bounds.width<=width+1&&bounds.y>=0&&bounds.y+bounds.height<=721);
        const submit=feedback.getByRole('button',{name:'Invia segnalazione'});
        assert.equal(await submit.isDisabled(),true);
        await feedback.getByRole('textbox').fill('Problema sintetico');
        await context.setOffline(true);await submit.click();
        const notice=feedback.getByRole('alert');await notice.waitFor();assert.match(await notice.innerText(),/Sei offline/);
        assert.equal(await feedback.getByRole('textbox').inputValue(),'Problema sintetico');
        await feedback.getByRole('button',{name:'Chiudi segnalazione'}).click();
        await context.setOffline(false);
        // Report form stays accessible after the guide is dismissed.
        await settings.click();await page.getByText('Aiuto e informazioni').click();
        await page.getByRole('button',{name:'Segnala un problema'}).click();
        await feedback.waitFor();await feedback.getByRole('button',{name:'Chiudi segnalazione'}).click();
      }else await guide.getByRole('button',{name:'Torna al viaggio'}).click();
      await guide.waitFor({state:'hidden'});
      assert.equal(await page.evaluate(()=>localStorage.getItem('walkthrough_seen')),'true');
      await page.reload({waitUntil:'domcontentloaded'});await settings.waitFor();
      assert.equal(await guide.count(),0,'Guide dismissal survives reload');
      await page.evaluate(()=>window.dispatchEvent(new Event('replay_tutorial_requested')));
      await guide.waitFor();
      assert.equal(await guide.getByRole('progressbar').getAttribute('aria-valuenow'),'1');
      await guide.getByRole('button',{name:'Salta'}).click();
      await guide.waitFor({state:'hidden'});
      await context.close();
      console.log('PASS isolated client guide, settings, skip, replay, fit at',width);
    }
  }finally{await browser.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
