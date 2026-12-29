const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createServer } = require('node:http');
const { chromium, devices } = require('playwright');

const root = path.join(__dirname, '..', 'dist');
const prefix = '/honeymoon-roadbook/';
const mime = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.mjs':'text/javascript', '.svg':'image/svg+xml', '.png':'image/png', '.webmanifest':'application/manifest+json' };

async function readTripFixture(page) {
  return page.evaluate(async () => ({
    preference: localStorage.getItem('saved-test-preference'),
    draft: await new Promise((resolve,reject) => {
      const open = indexedDB.open('startup-recovery-fixture',1);
      open.onerror=()=>reject(open.error);
      open.onsuccess=()=>{
        const db=open.result;
        const request=db.transaction('drafts').objectStore('drafts').get('day');
        request.onsuccess=()=>{db.close();resolve(request.result);};
        request.onerror=()=>reject(request.error);
      };
    }),
    storedFile: await (await caches.match('/boot-fixture-ticket')).text(),
  }));
}

(async () => {
  const server=createServer(async (req,res)=>{
    const pathname=new URL(req.url,'http://127.0.0.1').pathname;
    if(pathname===prefix+'test-bootstrap'){ res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><title>Fixture</title>'); return; }
    if(!pathname.startsWith(prefix)){res.writeHead(404).end();return;}
    const file=path.resolve(root,pathname.slice(prefix.length)||'index.html');
    if(!file.startsWith(root+path.sep)){res.writeHead(404).end();return;}
    try {const bytes=await fs.readFile(file);res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream'}).end(bytes);}
    catch {res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try {
    browser=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
    const origin='http://127.0.0.1:'+server.address().port;
    const base=origin+prefix;
    const baseline=process.env.BOOT_BASELINE_AUDIT==='1';
    const context=await browser.newContext({...devices['iPhone 15'], serviceWorkers:'block'});
    let blockedEntries=0, sawFont=false;
    let releaseFonts;
    const fontWait=new Promise(resolve=>{releaseFonts=resolve;});
    await context.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.hostname==='fonts.googleapis.com'&&!baseline){
        sawFont=true;
        await fontWait;
        return route.abort();
      }
      if(url.origin!==origin) return route.abort();
      if(/\/assets\/index-[^/]+\.js$/.test(url.pathname)&&blockedEntries<(baseline?1:2)){
        blockedEntries++;
        return route.abort();
      }
      return route.continue();
    });
    try {
      const page=await context.newPage();
      page.setDefaultTimeout(15000);
      await page.goto(base+'test-bootstrap');
      await page.evaluate(async ()=>{
        localStorage.setItem('saved-test-preference','resta');
        const cache=await caches.open('startup-recovery-fixture');
        await cache.put('/boot-fixture-ticket',new Response('PDF sintetico'));
        await new Promise((resolve,reject)=>{
          const open=indexedDB.open('startup-recovery-fixture',1);
          open.onupgradeneeded=()=>open.result.createObjectStore('drafts');
          open.onerror=()=>reject(open.error);
          open.onsuccess=()=>{
            const db=open.result;
            const tx=db.transaction('drafts','readwrite');
            tx.objectStore('drafts').put('bozza sintetica','day');
            tx.oncomplete=()=>{db.close();resolve();};
            tx.onerror=()=>reject(tx.error);
          };
        });
      });
      const link=base+'?source=offline-fixture#home';
      await page.goto(link,{waitUntil:'commit'});
      const retry=page.locator('#hounigo-startup-retry');
      if(baseline){
        await page.getByText('Caricamento Hounigo...',{exact:true}).waitFor();
        assert.equal(await retry.count(),0,'The old loading screen cannot recover from a failed entry script');
        assert.equal(blockedEntries,1);
        console.log('Reproduced on baseline: the first JS request fails and HouniGo is stuck on its initial screen, without Retry.');
        return;
      }

      await retry.waitFor();
      assert.equal(blockedEntries,2,'A persistent failure gets only one automatic retry');
      assert.equal(sawFont,false,'No external font request in the startup path');
      assert.equal(await page.locator('#root').getAttribute('inert'),'');
      assert.deepEqual(await readTripFixture(page),{preference:'resta',draft:'bozza sintetica',storedFile:'PDF sintetico'});
      releaseFonts();
      await retry.click();
      await page.getByRole('button',{name:/Crea il tuo viaggio/}).waitFor();
      assert.equal(page.url(),link,'Retry preserves query and hash');
      assert.deepEqual(await readTripFixture(page),{preference:'resta',draft:'bozza sintetica',storedFile:'PDF sintetico'});
      assert.equal(await retry.isVisible(),false);
      assert.equal(await page.locator('#root').getAttribute('inert'),null);
    } finally {releaseFonts();await context.close();}

    const transient=await browser.newContext({...devices['iPhone 15'], serviceWorkers:'block'});
    try {
      let entryRequests=0, sawLocalFont=false;
      let releaseLocalFont;
      const localFontWait=new Promise(resolve=>{releaseLocalFont=resolve;});
      await transient.route('**/*',route=>{
        const url=new URL(route.request().url());
        if (url.origin!==origin) return route.abort();
        if (/dm-sans.*\.woff2$/.test(url.pathname)) { sawLocalFont=true; return localFontWait.then(()=>route.continue()); }
        if (/\/assets\/index-[^/]+\.js$/.test(url.pathname) && ++entryRequests===1) return route.abort();
        return route.continue();
      });
      const page=await transient.newPage();
      page.setDefaultTimeout(15000);
      const link=base+'?source=automatic-retry#home';
      await page.goto(link,{waitUntil:'commit'});
      await page.getByRole('button',{name:/Crea il tuo viaggio/}).waitFor();
      assert.equal(entryRequests,2,'A transient entry failure repaired itself without a tap');
      // A stalled local font must not prevent the application from being usable.
      assert.equal(sawLocalFont,true,'The bundled font was requested');
      releaseLocalFont();
      assert.equal(await page.locator('#hounigo-startup-retry').isVisible(),false);
      assert.equal(page.url(),link);
    } finally {await transient.close();}

    const slow=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});
    let allowModule;
    const coldModule=new Promise(resolve=>{allowModule=resolve;});
    try{
      await slow.route('**/*',async route=>{
        const url=new URL(route.request().url());
        if(url.origin!==origin)return route.abort();
        if (/\/assets\/OrganizerAppEntry-[^/]+\.js$/.test(url.pathname)) await coldModule;
        return route.continue();
      });
      const page=await slow.newPage();
      page.setDefaultTimeout(15000);
      await page.clock.install();
      await page.goto(base+'?source=slow-fixture',{waitUntil:'domcontentloaded'});
      await page.getByRole('status').getByText('Apertura HouniGo…',{exact:true}).waitFor();
      await page.clock.fastForward(12500);
      const retry=page.locator('#hounigo-startup-retry');
      await retry.waitFor();
      assert.equal(await page.locator('#root').getAttribute('inert'),'');
      allowModule();
      await page.getByRole('button',{name:/Crea il tuo viaggio/}).waitFor();
      assert.equal(await page.locator('#root').getAttribute('inert'),null);
      assert.equal(await retry.isVisible(),false,'A genuinely slow launch recovers without a reload');
    } finally {allowModule();await slow.close();}
    console.log('PASS: one automatic recovery, manual fallback if still blocked, stalled font, delayed app, and intact local data.');
  }finally{await browser?.close();server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
