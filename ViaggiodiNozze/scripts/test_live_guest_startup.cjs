const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium, webkit, devices } = require('playwright');
require('node:child_process').execFileSync(process.execPath, [path.join(__dirname, 'test_onboarding_lookup_retry.cjs')], { stdio: 'inherit' });

const root = path.resolve(__dirname, '..');
const variants = [
  '?live=1&trip=guest-startup-test',
  '?live=true&tripId=guest-startup-test',
  '?view=live&tripId=guest-startup-test',
  '?tripId=guest-startup-test#LIVE',
  '?live=1&tripId=guest-startup-test&inizia=viaggio',
];
const deferred = /\/(?:OrganizerAppEntry|MappaView|AltroView|OnboardingView|PrenotazioniWorkspaceView|GlobalSearchModal|SmartInsertModal|WalkthroughModal)-[^/]+\.js(?:$|\?)/;

async function isolatedContext(browser, origin, storageState) {
  const context = await browser.newContext({ ...devices['iPhone 15'], serviceWorkers: 'block', storageState });
  await context.route('**/*', route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  await context.addInitScript(() => {
    window.startupSawLogo = false;
    // Observe the actual sign-in intent, even when a blocked popup fails fast
    // and the app correctly clears the pending marker before the test reads it.
    window.createTripIntentSeen=false;
    const originalSetItem=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      if(this===sessionStorage&&key==='houni_pending_action'&&value==='create_trip')window.createTripIntentSeen=true;
      return originalSetItem.call(this,key,value);
    };
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="hounigo-app-splash"]')) window.startupSawLogo = true;
    }).observe(document, { childList: true, subtree: true });
  });
  return context;
}

(async () => {
  const { preview } = await import('vite');
  const server = await preview({
    root, configFile: false, base: '/honeymoon-roadbook/',
    preview: { host: '127.0.0.1', port: 0 },
  });
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const home = origin + '/honeymoon-roadbook/';
  let browser;
  try {
    browser = process.env.HOUNIGO_TEST_WEBKIT_PATH ? await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH}) : await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] });
    for (const suffix of variants) {
      const guest = await isolatedContext(browser, origin);
      await guest.addInitScript(() => {
        localStorage.setItem('live_travel_status_message', 'Messaggio privato di un altro viaggio');
        localStorage.setItem('live_travel_status_updated_at', 'Data privata di un altro viaggio');
      });
      const page = await guest.newPage();
      const requests = [];
      page.on('request', request => requests.push(request.url()));
      await page.goto(home + suffix, { waitUntil: 'domcontentloaded' });
      const entry = page.getByTestId('live-first-entry');
      await entry.waitFor();
      assert.equal(await entry.getByRole('heading', { name: 'Viaggia con noi, anche da casa.' }).count(), 1);
      assert.equal(await entry.getByText('Foto, tappe e aggiornamenti. Non serve registrarsi.',{ exact: true }).count(), 1);
      assert.equal(await entry.getByRole('img',{name:'Hounigo'}).count(),1);
      assert.equal(await entry.getByRole('button',{name:'Entra nel LIVE'}).count(),1);
      if (suffix === variants[0]) {
        const original = page.viewportSize();
        for (const viewport of [{ width: 320, height: 568 }, { width: 768, height: 1024 }, { width: 1440, height: 900 }]) {
          await page.setViewportSize(viewport);
          const box = await entry.boundingBox();
          const policyBox = await entry.getByRole('link',{name:'Privacy e condizioni'}).boundingBox();
          const buttonBox = await entry.getByRole('button',{name:'Entra nel LIVE'}).boundingBox();
          assert.ok(box.x >= 0 && box.x + box.width <= viewport.width + 1, 'Entry fits '+viewport.width);
          assert.ok(policyBox.y + policyBox.height <= viewport.height + 1, 'Privacy link in view at '+viewport.width);
          assert.ok(buttonBox.height >= 44, 'Touch target');
        }
        await page.setViewportSize(original);
      }
      const policy = entry.getByRole('link',{name:'Privacy e condizioni'});
      assert.match(await policy.getAttribute('href'), /privacy\.html#privacy-e-condizioni-live$/);
      assert.equal(await page.getByRole('checkbox').count(),0,'Entry is not a privacy consent form');
      const map = page.getByTestId('live-tab-mappa');
      assert.equal(await map.count(),0);
      await entry.getByRole('button',{name:'Entra nel LIVE'}).click();
      await map.waitFor({ timeout: 15000 });
      assert.equal(await entry.count(),0);
      await page.getByText('Privacy delle visite',{exact:true}).waitFor();
      const offer=page.getByTestId('live-create-trip-offer');
      await offer.waitFor();
      const createLink=offer.getByRole('link',{name:'Crea il tuo viaggio con HouniGo'});
      assert.equal(await offer.getAttribute('data-mode'),'banner');
      assert.equal(await createLink.getAttribute('href'),'/honeymoon-roadbook/?inizia=viaggio');
      assert.equal(await createLink.getAttribute('referrerpolicy'),'no-referrer');
      assert.equal(await page.getByRole('button',{name:'Programma',exact:true}).isDisabled(),true,'Absent planned coordinates cannot hide a valid GPS marker');
      await page.getByText('Programma non disponibile.',{exact:false}).first().waitFor();
      assert.equal(await map.getAttribute('aria-selected'), 'true', 'Map stays the opening tab');
      assert.equal(await page.evaluate(() => window.startupSawLogo), false, 'Guest never sees an intro');
      assert.equal(requests.filter(url => deferred.test(url)).length, 0, 'No organizer entry or private tools on the guest entry path');
      assert.ok(requests.some(url => /\/ExternalLiveEntry-/.test(url)), 'The lightweight entry actually loaded');
      for(const [tab,section] of [['foto','photos'],['diario','diary'],['messaggi','messages'],['mappa','position']]) {
        await page.getByTestId('live-tab-'+tab).click();
        await page.getByTestId('live-section-'+section).waitFor();
        assert.equal(await offer.count(),1,'One invitation across LIVE tabs: '+tab);
        assert.equal(await createLink.count(),1,'One create-trip link: '+tab);
        assert.equal(await page.getByTestId('live-guest-footer').count(),1,'Single privacy footer: '+tab);
        assert.equal(await offer.getAttribute('data-mode'),'banner');
      }
      if(suffix===variants[0]) {
        const original=page.viewportSize();
        const close=offer.getByRole('button',{name:'Nascondi l’invito per quattro giorni'});
        for (const viewport of [{width:320,height:568},{width:375,height:667},{width:768,height:1024},{width:1440,height:900}]) {
          await page.setViewportSize(viewport);
          const box=await offer.boundingBox();
          const action=await createLink.boundingBox();
          const closeBox=await close.boundingBox();
          const tabs=await page.getByRole('tablist').boundingBox();
          const mapSection=await page.getByTestId('live-section-position').boundingBox();
          assert.ok(box.x>=0 && box.x+box.width<=viewport.width+1,'Invitation fits '+viewport.width);
          assert.ok(box.y>=tabs.y+tabs.height-1 && box.y+box.height<=mapSection.y+1,'Invitation sits between tabs and content in flow');
          assert.ok(action.height>=44 && closeBox.width>=44 && closeBox.height>=44,'Touch targets');
          assert.ok(box.height<=100,'Invitation stays compact');
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth)<=viewport.width,'No horizontal overflow');
          assert.notEqual(await offer.evaluate(el=>getComputedStyle(el).position),'fixed','No overlay');
        }
        await page.setViewportSize(original);
        await close.click();
        await page.waitForFunction(()=>document.querySelector('[data-testid="live-create-trip-offer"]')?.dataset.mode==='compact');
        assert.equal(await close.count(),0);
        assert.ok((await offer.boundingBox()).height<=45,'Collapsed link remains compact');
        const dismissal=await page.evaluate(()=>Number(localStorage.getItem('hounigo_live_invitation_dismissed_until_v1'))-Date.now());
        assert.ok(dismissal>3*86400000 && dismissal<=4*86400000,'A four-day preference only');
        for (const tab of ['foto','diario','messaggi','mappa']) {
          await page.getByTestId('live-tab-'+tab).click();
          assert.equal(await offer.getAttribute('data-mode'),'compact');
          assert.equal(await createLink.count(),1,'Collapsed link reachable in '+tab);
          assert.equal(await page.getByTestId('live-guest-footer').count(),1,'Single privacy footer after dismissal: '+tab);
        }
        await page.reload({waitUntil:'domcontentloaded'});
        await offer.waitFor();
        assert.equal(await offer.getAttribute('data-mode'),'compact','Dismissal survives reload');
        assert.equal(await page.getByTestId('live-first-entry').count(),0,'Banner is independent of entry gate');
        await page.evaluate(()=>localStorage.setItem('hounigo_live_invitation_dismissed_until_v1',String(Date.now()-1000)));
        await page.reload({waitUntil:'domcontentloaded'});
        await offer.waitFor();
        assert.equal(await offer.getAttribute('data-mode'),'banner','Reappears after preference expires');
      }
      await page.getByTestId('live-tab-diario').click();
      await page.getByTestId('live-section-diary').waitFor();
      await page.getByTestId('live-diary-status').getByText('Nessun aggiornamento dal viaggio.', { exact: true }).waitFor();
      assert.equal(await page.getByText('Messaggio privato di un altro viaggio', { exact: true }).count(), 0);
      assert.equal(await page.getByText('Siamo arrivati!', { exact: false }).count(), 0);
      await map.click();
      await page.getByTestId('live-section-position').waitFor();
      if(suffix===variants[0]) {
        await createLink.click();
        await page.getByTestId('onboarding-from-live').getByRole('heading',{name:'Organizza il tuo viaggio'}).waitFor();
        assert.equal(new URL(page.url()).search,'?inizia=viaggio');
        assert.deepEqual(await page.evaluate(()=>[localStorage.getItem('roadbook_trip_config'),localStorage.getItem('houni_trip_id')]),[null,null]);
      }
      await guest.close();
    }

    const env = await fs.readFile(path.join(root, '.env.production'), 'utf8');
    const workerOrigin = new URL(env.match(/^VITE_HOUNIAI_WORKER_URL=(.+)$/m)[1].trim()).origin;
    const visitors = await isolatedContext(browser, origin);
    const visitCalls=[];
    const nameChoices=[];
    await visitors.addInitScript(()=>localStorage.setItem('hounigo_guest_author_name','Nome già usato'));
    const captureInsights = async route=>{
      const request=route.request();
      const headers={
        'Access-Control-Allow-Origin':origin, 'Access-Control-Allow-Headers':'Content-Type',
        'Access-Control-Allow-Methods':'POST, OPTIONS',
      };
      if(request.method()==='POST'){
        const data=request.postDataJSON();
        if(request.url().endsWith('/name-consent')){
          nameChoices.push(data);
          return data.enabled?route.fulfill({status:200,headers,contentType:'application/json',body:JSON.stringify({expiresAt:Date.now()+86400000})}):route.fulfill({status:204,headers});
        }
        visitCalls.push({url:request.url(),...data});
      }
      return route.fulfill({status:204,headers});
    };
    await visitors.route(workerOrigin + '/v1/live-insights/**',captureInsights);
    const visiting = await visitors.newPage();
    const publicLink=home+'?live=1&trip=insights-synthetic';
    const waitForOpenings=async count=>{
      for(let i=0;i<60&&visitCalls.length<count;i++)await visiting.waitForTimeout(100);
      assert.equal(visitCalls.length,count);
    };
    await visiting.goto(publicLink,{waitUntil:'domcontentloaded'});
    const firstEntry=visiting.getByTestId('live-first-entry');
    await firstEntry.waitFor();
    await visiting.waitForTimeout(750);
    assert.equal(visitCalls.length,0,'No visit before entering');
    await firstEntry.getByRole('button',{name:'Entra nel LIVE'}).click();
    await visiting.getByTestId('live-tab-mappa').waitFor();
    await visiting.waitForTimeout(750);
    assert.equal(visitCalls.length,0,'Entry is not opt-in');
    assert.equal(await visiting.evaluate(()=>localStorage.getItem('hounigo_live_visit_v1:insights-synthetic')),null);
    await visiting.reload({waitUntil:'domcontentloaded'});
    await visiting.getByTestId('live-tab-mappa').waitFor();
    assert.equal(await firstEntry.count(),0,'Entry choice is remembered for this trip');
    assert.equal(visitCalls.length,0,'Returning guest is still not opted in');
    await visiting.getByText('Privacy delle visite',{exact:true}).click();
    const stats=visiting.getByLabel('Condividi le statistiche delle mie visite');
    assert.equal(await stats.isChecked(),false);
    assert.equal(await visiting.getByLabel('Nome da mostrare').count(),0);
    await stats.check();
    assert.equal(visitCalls.length,0,'Opt-in is not itself a visit');
    await visiting.reload({waitUntil:'domcontentloaded'});
    await waitForOpenings(1);
    assert.match(visitCalls[0].browser,/^[a-f0-9]{32}$/);
    assert.match(visitCalls[0].url,/insights-synthetic\/visit$/);
    assert.equal(await visiting.getByRole('button',{name:'Statistiche LIVE',exact:true}).count(),0);
    await visiting.getByTestId('live-tab-diario').click();
    await visiting.getByTestId('live-tab-mappa').click();
    assert.equal(visitCalls.length,1,'Tab switching is not a new page opening');
    await visiting.reload({waitUntil:'domcontentloaded'});
    await waitForOpenings(2);
    assert.equal(await visiting.getByRole('dialog').count(),0,'Returning guests see no gate either');
    assert.equal(visitCalls[0].browser,visitCalls[1].browser,'Reload adds an opening but keeps the same browser');
    assert.equal(visitCalls[0].nameToken,undefined);
    assert.equal(visitCalls[1].nameToken,undefined);
    assert.equal(nameChoices.length,0,'A saved guest name is not consent');
    await visiting.getByText('Privacy delle visite',{exact:true}).click();
    assert.equal(await visiting.getByLabel('Nome da mostrare').inputValue(),'Nome già usato');
    const shareName=visiting.getByLabel('Mostra il mio nome a chi organizza quando apro il LIVE');
    assert.equal(await shareName.isChecked(),false);
    await shareName.click();
    await visiting.getByRole('status').filter({hasText:'Scelta salvata.'}).waitFor();
    assert.equal(nameChoices[0].name,'Nome già usato');
    assert.equal(visitCalls.length,2,'Enabling is not a new opening');
    await visiting.reload({waitUntil:'domcontentloaded'});
    await waitForOpenings(3);
    assert.equal(visitCalls[2].nameToken,nameChoices[0].nameToken);
    assert.equal(visitCalls[2].name,undefined);
    await visiting.getByText('Privacy delle visite',{exact:true}).click();
    assert.equal(await shareName.isChecked(),true);
    await shareName.click();
    await visiting.getByText('Nome rimosso dalle statistiche.',{exact:true}).waitFor();
    assert.deepEqual(nameChoices[1],{enabled:false,nameToken:nameChoices[0].nameToken});
    await visiting.reload({waitUntil:'domcontentloaded'});
    await waitForOpenings(4);
    assert.equal(visitCalls[3].nameToken,undefined);
    await visiting.getByText('Privacy delle visite',{exact:true}).click();
    await stats.uncheck();
    await visiting.reload({waitUntil:'domcontentloaded'});
    await visiting.getByTestId('live-tab-mappa').waitFor();
    await visiting.waitForTimeout(800);
    assert.equal(visitCalls.length,4,'Opt-out applies to subsequent visits');
    // Choices from the previous opt-out flow are not a new stats or name opt-in.
    await visiting.evaluate(() => {
      localStorage.setItem('hounigo_live_name_choice_v1:insights-synthetic',
        JSON.stringify({token:'5'.repeat(32),name:'Nome precedente',expiresAt:Date.now()+3600000}));
    });
    await visiting.reload({waitUntil:'domcontentloaded'});
    await visiting.getByTestId('live-tab-mappa').waitFor();
    await visiting.getByText('Privacy delle visite',{exact:true}).click();
    await stats.check();
    await visiting.reload({waitUntil:'domcontentloaded'});
    await waitForOpenings(5);
    assert.equal(visitCalls[4].nameToken,undefined,'Opting into statistics does not reconfirm a legacy name');
    await visiting.getByText('Privacy delle visite',{exact:true}).click();
    assert.equal(await shareName.isChecked(),false);
    await visitors.close();

    // The public link can also be opened from an organizer's existing browser.
    for(const role of ['owner','copilota']){
      const team = await isolatedContext(browser,origin);
      await team.addInitScript(({role,trip})=>{
        localStorage.setItem('houni_authenticated','true');
        localStorage.setItem('houni_trip_id',trip);
        localStorage.setItem('houni_device_role',role==='owner'?'guida':role);
        localStorage.setItem('walkthrough_seen','true');
        localStorage.setItem('roadbook_trip_config',JSON.stringify({id:trip,title:'LIVE test',startDate:'2026-12-01',endDate:'2026-12-31'}));
        localStorage.setItem('houni_verified_trip_auth',JSON.stringify({tripId:trip,role,uid:`test-${role}`,verifiedAt:Date.now()}));
      },{role,trip:'insights-synthetic'});
      let teamCalls=0;
      await team.route(workerOrigin+'/v1/live-insights/**',route=>{
        if(route.request().method()==='POST')teamCalls++;
        return route.abort();
      });
      const teamPage=await team.newPage();
      await teamPage.goto(publicLink,{waitUntil:'domcontentloaded'});
      await teamPage.getByTestId('live-tab-mappa').waitFor();
      assert.equal(await teamPage.getByTestId('live-first-entry').count(),0,'Known organizers see no guest entry panel');
      assert.equal(await teamPage.getByTestId('live-create-trip-offer').count(),0,'Known organizers do not see a signup invitation');
      await teamPage.waitForTimeout(900);
      assert.equal(teamCalls,0,`The ${role} does not increment visits when opening the public link from a known browser`);
      await team.close();
    }


    const interactions = await isolatedContext(browser, origin);
    const calls = [];
    const trip = 'guest-interactions-test';
    const row = { id: 'd1_' + '1'.repeat(32), authorName: 'Ospite fittizio', message: 'Dal registro pubblico', createdAt: Date.now() - 3000 };
    const older = Array.from({length: 9}, (_, i) => ({
      id: 'd1_' + (100 + i).toString(16).padStart(32, '0'), authorName:'Ospite fittizio',
      message: 'Conversazione precedente ' + i, createdAt: row.createdAt - 1000 - i,
    }));
    const firstReply = {...older[0], id:'d1_'+ '3'.repeat(32), replyToId:row.id, message:'Prima risposta visibile'};
    const secondReply = {...older[0], id:'d1_'+ '4'.repeat(32), createdAt:older[0].createdAt + 1, replyToId:row.id, message:'Seconda risposta da espandere'};
    const messages = [row,firstReply,secondReply,...older];
    let beforeReads=0, failOlderOnce=true, failHead=true, headReads=0;

    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type' };
    await interactions.route(workerOrigin + '/**', async route => {
      const url = new URL(route.request().url());
      const method = route.request().method();
      const base = '/v1/live-photos/' + trip;
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const json = body => route.fulfill({ status: 200, json: body, headers });
      if (url.pathname === base + '/guest-messages' && method === 'GET') {
        const before = url.searchParams.get('before');
        const cursorId = url.searchParams.get('beforeId');
        if (!before) {
          headReads++;
          if (failHead) return route.fulfill({ status:503, json:{}, headers });
        }
        if (before) {
          beforeReads++;
          assert.ok(cursorId);
          if (failOlderOnce) {
            failOlderOnce=false;
            return route.fulfill({ status:503, json:{}, headers });
          }
        }
        const ordered=messages.slice().sort((a,b)=>b.createdAt-a.createdAt || (a.id>b.id?-1:1));
        const matched=before ? ordered.filter(m=>m.createdAt<Number(before) || (m.createdAt===Number(before) && m.id<cursorId)) : ordered;
        return json({messages:matched.slice(0,50),hasMore:matched.length>50});
      }
      if (url.pathname === base + '/guest-messages' && method === 'POST') {
        const input = route.request().postDataJSON();
        calls.push({ kind: 'message', input, authorization: route.request().headers().authorization });
        const message = { id: 'd1_' + '2'.repeat(32), authorName: input.authorName, message: input.message, createdAt: Date.now() };
        messages.push(message);
        return json({ id: message.id });
      }
      if (url.pathname === base + '/reactions' && method === 'POST') {
        const input = route.request().postDataJSON();
        calls.push({ kind: 'reaction', input, authorization: route.request().headers().authorization });
        row.reactionCounts = { [input.type]: 1 };
        return json({ selected: input.type, reactionCounts: row.reactionCounts });
      }
      return route.fulfill({ status: 404, json: {}, headers });
    });
    await interactions.addInitScript(() => {
      localStorage.setItem('hounigo_live_gallery', JSON.stringify([{
        id: 'private-draft', caption: 'Bozza da non mostrare', tripId: 'guest-interactions-test',
        url: 'https://example.test/never-request-this.png', pendingSync: true,
      }]));
    });
    const interactiveGuest = await interactions.newPage();
    await interactiveGuest.goto(home + '?live=1&tripId=' + trip, {waitUntil:'domcontentloaded'});
    await interactiveGuest.getByRole('button',{name:'Entra nel LIVE'}).click();
    await interactiveGuest.getByTestId('live-tab-foto').click();
    await interactiveGuest.getByTestId('live-section-photos').waitFor();
    assert.equal(await interactiveGuest.getByText('Bozza da non mostrare').count(), 0);
    assert.equal(await interactiveGuest.getByTestId('live-open-gallery-btn').count(), 0, 'Private draft cannot populate the gallery');
    await interactiveGuest.getByTestId('live-tab-messaggi').click();
    // A failed initial registry request is not an empty guestbook.
    const initialRetry=interactiveGuest.getByRole('button',{name:'Riprova a caricare'});
    await initialRetry.waitFor({timeout:8000});
    assert.ok(headReads>0);
    assert.equal(await interactiveGuest.getByText('Nessun messaggio dagli ospiti per ora.',{exact:true}).count(),0);
    assert.equal(await interactiveGuest.getByText('0 messaggi',{exact:true}).count(),0);
    failHead=false;
    await initialRetry.click();
    await interactiveGuest.getByText(row.message).waitFor();
    // A temporary failure after a successful head must not remove loaded rows.
    failHead=true;
    await interactiveGuest.evaluate(()=>window.dispatchEvent(new Event('hounigo-guest-message-saved')));
    await initialRetry.waitFor({timeout:8000});
    assert.equal(await interactiveGuest.getByText(row.message,{exact:true}).count(),1);
    assert.equal(await interactiveGuest.getByTestId('live-message-thread').count(),6);
    failHead=false;
    await initialRetry.click();
    await initialRetry.waitFor({state:'hidden'});
    await interactiveGuest.getByText(row.message).waitFor();
    assert.equal(await interactiveGuest.getByTestId('live-message-thread').count(),6);
    await interactiveGuest.locator('#live-guest-name').fill('Visitatore sintetico');
    await interactiveGuest.locator('#live-guest-message').fill('Messaggio di collaudo');
    await interactiveGuest.getByRole('button',{name:'Invia',exact:true}).click();
    await interactiveGuest.getByText('Messaggio di collaudo',{exact:true}).waitFor();
    assert.equal(await interactiveGuest.getByTestId('live-message-thread').count(),6);
    await interactiveGuest.getByText('Prima risposta visibile',{exact:true}).waitFor();
    assert.equal(await interactiveGuest.getByText('Seconda risposta da espandere',{exact:true}).count(),0);
    await interactiveGuest.getByRole('button',{name:'Mostra un’altra risposta'}).click();
    await interactiveGuest.getByText('Seconda risposta da espandere',{exact:true}).waitFor();
    const swipeForOlderMessages = async () => {
      const edge=interactiveGuest.getByTestId('live-message-scroll-more');
      await edge.scrollIntoViewIfNeeded();
      await edge.evaluate(node=>{
        // WebKit exposes Touch but cannot construct it in some Linux test builds.
        // Keep the native path when available; otherwise dispatch the same event
        // fields to the real React touch handlers (not a physical gesture test).
        const emit=(type,position,key)=>{
          const fields={identifier:1,target:node,...position};
          let event;
          try { event=new TouchEvent(type,{bubbles:true,[key]:[new Touch(fields)]}); }
          catch { event=new Event(type,{bubbles:true}); Object.defineProperties(event,{touches:{value:type==='touchstart'?[fields]:[]},changedTouches:{value:[fields]},targetTouches:{value:type==='touchstart'?[fields]:[]}}); }
          node.dispatchEvent(event);
        };
        emit('touchstart',{clientX:110,clientY:500},'touches');
        emit('touchend',{clientX:111,clientY:390},'changedTouches');
      });
    };
    await swipeForOlderMessages();
    await interactiveGuest.getByText('Conversazione precedente 8',{exact:true}).waitFor();
    assert.equal(await interactiveGuest.getByTestId('live-message-thread').count(),11);
    assert.equal(await interactiveGuest.getByRole('button',{name:'Carica altri messaggi'}).count(),0);
    const publicThread = interactiveGuest.getByTestId('live-message-thread').filter({ hasText: row.message });
    await publicThread.getByRole('button',{name:/^Reazione /}).first().click();
    await publicThread.locator('button[aria-label^="Reazione "][aria-pressed="true"]').waitFor();
    assert.deepEqual(calls.map(call => call.kind), ['message','reaction']);
    assert.equal(calls[0].input.authorName,'Visitatore sintetico');
    assert.equal(calls[1].input.updateId,row.id);
    assert.ok(calls.every(call => !call.authorization), 'Public actions are sent without private credentials');
    messages.push(...Array.from({length:45},(_, i)=>({
      id:'d1_'+(800+i).toString(16).padStart(32,'0'), authorName:'Ospite fittizio',
      message:'Archivio messaggio '+i, createdAt:row.createdAt-3000-i,
    })));
    await interactiveGuest.evaluate(()=>window.dispatchEvent(new Event('hounigo-guest-message-saved')));
    await interactiveGuest.getByText('50+ messaggi',{exact:true}).waitFor();
    assert.equal(beforeReads,0,'No historical request before the user reaches the end');
    const more=interactiveGuest.getByRole('button',{name:'Carica altri messaggi'});
    for(let i=0;i<7;i++) await more.click();
    await interactiveGuest.getByRole('button',{name:'Riprova a caricare'}).click();
    await interactiveGuest.getByText('Archivio messaggio 44',{exact:true}).waitFor();
    assert.ok(beforeReads>=2,'The failed archive request was retried; periodic refresh can revalidate it again');
    assert.equal(await interactiveGuest.getByText('Archivio messaggio 44',{exact:true}).count(),1,'Refreshing history never duplicates a message');
    assert.equal(await interactiveGuest.getByText('58 messaggi',{exact:true}).count(),1);
    assert.equal(await interactiveGuest.getByRole('button',{name:'Carica altri messaggi'}).count(),0);
    await interactions.close();

    const normal = await isolatedContext(browser, origin);
    const fresh = await normal.newPage();
    await fresh.goto(home, { waitUntil: 'domcontentloaded' });
    await fresh.waitForFunction(() => window.startupSawLogo);
    await fresh.getByTestId('hounigo-app-splash').waitFor({ state: 'hidden' });
    await fresh.getByRole('button', { name: /Crea il tuo viaggio/ }).waitFor();
    const trySample = fresh.getByRole('button',{name:'Guarda un viaggio di esempio'});
    await trySample.waitFor();
    const beforeSample = await fresh.evaluate(() => [localStorage.getItem('roadbook_trip_config'),localStorage.getItem('houni_trip_id'),localStorage.getItem('houni_authenticated')]);
    await trySample.click();
    await fresh.getByTestId('onboarding-example').waitFor();
    await fresh.getByRole('heading',{name:'Un giorno in città'}).waitFor();
    await fresh.getByRole('button',{name:'Visita al museo',exact:true}).click();
    await fresh.getByText('11:30 · Visita al museo',{exact:true}).waitFor();
    await fresh.getByRole('button',{name:'Mostra biglietto'}).click();
    await fresh.getByTestId('sample-ticket').getByText('Biglietto di esempio · non valido').waitFor();
    await fresh.getByRole('button',{name:/Spesa 12/}).click();
    await fresh.getByTestId('sample-expense').getByRole('button',{name:'Segna come pagata'}).click();
    await fresh.getByTestId('sample-expense').getByText('Pagata',{exact:true}).waitFor();
    await fresh.getByText(/Pagato 12,00/).waitFor();
    await fresh.getByRole('button',{name:'Tappa successiva →'}).click();
    await fresh.getByText('13:00 · Pranzo in centro',{exact:true}).waitFor();
    assert.equal(await fresh.getByTestId('sample-ticket').count(),0);
    assert.equal(await fresh.getByTestId('sample-expense').count(),0);
    assert.deepEqual(await fresh.evaluate(() => [localStorage.getItem('roadbook_trip_config'),localStorage.getItem('houni_trip_id'),localStorage.getItem('houni_authenticated')]),beforeSample);
    await fresh.getByRole('button',{name:/Indietro/}).click();
    await fresh.getByRole('button',{name:'Ho già un viaggio',exact:true}).waitFor();
    await fresh.getByText('Per creare e ritrovare il viaggio userai il tuo account Google.', { exact: true }).waitFor();
    await fresh.getByRole('button',{name:'Crea il tuo viaggio',exact:true}).click();
    await fresh.waitForFunction(() => window.createTripIntentSeen === true);
    assert.equal(await fresh.getByRole('button',{name:'Ho già un viaggio',exact:true}).count(),1,
      'Create starts Google access on the entry page instead of opening an extra introduction page');
    const browserIconSize = await fresh.evaluate(async () => {
      const icon = document.querySelector('link[rel="icon"]');
      const image = new Image();
      image.src = icon.href;
      await image.decode();
      return { width: image.naturalWidth, height: image.naturalHeight };
    });
    assert.deepEqual(browserIconSize, { width: 128, height: 128 }, 'Browser icon decodes at its new resolution');
    const previousDeviceState = await normal.storageState();
    await normal.close();

    // The LIVE CTA targets the clean organizer entry without a trip ID.
    const liveToApp = await isolatedContext(browser, origin);
    const fromLive = await liveToApp.newPage();
    await fromLive.goto(home + '?inizia=viaggio', { waitUntil: 'domcontentloaded' });
    const directEntry = fromLive.getByTestId('onboarding-from-live');
    await directEntry.getByRole('heading', { name: 'Organizza il tuo viaggio' }).waitFor();
    assert.equal(await fromLive.getByTestId('live-first-entry').count(), 0);
    assert.deepEqual(await fromLive.evaluate(() => [localStorage.getItem('roadbook_trip_config'), localStorage.getItem('houni_trip_id')]), [null, null]);
    assert.equal(await directEntry.getByRole('button', { name: 'Continua con Google', exact: true }).count(), 1);
    await directEntry.getByRole('button', { name: 'Guarda un esempio senza accedere' }).click();
    await fromLive.getByTestId('onboarding-example').waitFor();
    assert.equal(await fromLive.evaluate(() => sessionStorage.getItem('houni_pending_action')), null);
    await fromLive.getByRole('button', { name: /Indietro/ }).click();
    await directEntry.getByRole('button', { name: 'Continua con Google', exact: true }).click();
    await fromLive.waitForFunction(() => window.createTripIntentSeen === true);
    await liveToApp.close();

    // A brand new browser context has no sessionStorage from the old window.
    const reopened = await isolatedContext(browser, origin, previousDeviceState);
    const returning = await reopened.newPage();
    await returning.goto(home, { waitUntil: 'domcontentloaded' });
    await returning.getByRole('button', { name: /Crea il tuo viaggio/ }).waitFor();
    assert.equal(await returning.evaluate(() => window.startupSawLogo), false, 'A new window on the same device does not replay the animation');
    await reopened.close();

    const owner = await isolatedContext(browser, origin);
    await owner.addInitScript(() => {
      const tripId = 'local_owner-startup-test'; // Explicit read-only local fixture.
      localStorage.setItem('live_travel_status_message', 'Messaggio privato di un altro viaggio');
      localStorage.setItem('live_travel_status_updated_at', 'Data privata di un altro viaggio');
      localStorage.setItem('houni_authenticated', 'true');
      localStorage.setItem('houni_trip_id', tripId);
      localStorage.setItem('houni_device_role', 'viewer');
      localStorage.setItem('walkthrough_seen', 'true');
      localStorage.setItem('ios_install_prompt_dismissed', 'true');
      localStorage.setItem('hounigo_predeparture_dismissed_v1', 'true');
      localStorage.setItem('roadbook_trip_config', JSON.stringify({
        id: tripId, title: 'Viaggio di prova', startDate: '2026-12-01', endDate: '2026-12-10',
      }));
      localStorage.setItem('houni_verified_trip_auth', JSON.stringify({ tripId, role: 'owner', verifiedAt: Date.now() }));
    });
    const ownerPage = await owner.newPage();
    const ownerRequests = [];
    ownerPage.on('request', request => ownerRequests.push(request.url()));
    await ownerPage.goto(home, { waitUntil: 'domcontentloaded' });
    await ownerPage.getByRole('button', { name: 'Ricerca globale nel viaggio' }).waitFor();
    assert.equal(await ownerPage.evaluate(() => window.startupSawLogo), false, 'An existing owner does not see the animation again after update');
    assert.ok(!ownerRequests.some(url => /\/GlobalSearchModal-/.test(url)), 'Search waits for a tap');
    await ownerPage.getByRole('button', { name: 'Ricerca globale nel viaggio' }).click();
    await ownerPage.getByRole('dialog', { name: 'Ricerca globale nel viaggio' }).waitFor();
    await ownerPage.keyboard.press('Escape');
    await ownerPage.getByRole('dialog', { name: 'Ricerca globale nel viaggio' }).waitFor({ state: 'hidden' });
    assert.ok(ownerRequests.some(url => /\/OrganizerAppEntry-/.test(url)), 'The organizer still loads the full entry');
    await ownerPage.goto(home + '?pushView=live&liveTab=diario', { waitUntil: 'domcontentloaded' });
    await ownerPage.getByTestId('live-tab-diario').waitFor();
    await ownerPage.getByTestId('live-tab-diario').click();
    await ownerPage.getByTestId('live-diary-status').getByText('Nessun aggiornamento dal viaggio.', { exact: true }).waitFor();
    assert.equal(await ownerPage.getByText('Messaggio privato di un altro viaggio', { exact: true }).count(), 0);
    assert.equal(await ownerPage.getByText('Siamo arrivati!', { exact: false }).count(), 0);
    await ownerPage.goto(home + '?live=1&trip=guest-startup-test',{waitUntil:'domcontentloaded'});
    const otherEntry=ownerPage.getByTestId('live-first-entry');
    await otherEntry.waitFor();
    await otherEntry.getByRole('button',{name:'Entra nel LIVE'}).click();
    await ownerPage.getByTestId('live-tab-mappa').waitFor();
    assert.equal(await ownerPage.evaluate(()=>localStorage.getItem('hounigo_live_guest_entered_v1:guest-startup-test')),'1','Use explicit public trip link, not organizer cache');
    assert.equal(await ownerPage.evaluate(()=>localStorage.getItem('houni_trip_id')),'local_owner-startup-test','Guest entry does not change owner session');
    assert.equal(await ownerPage.getByTestId('live-tab-mappa').getAttribute('aria-selected'),'true');
    assert.equal(await ownerPage.evaluate(() => window.startupSawLogo),false,'External link still skips the logo on an organizer device');
    await owner.close();

    const sw = await fs.readFile(path.join(root, 'dist', 'sw.js'), 'utf8');
    const icon = await fs.readFile(path.join(root, 'dist', 'favicon.svg'));
    assert.ok(icon.byteLength <= 32 * 1024, 'Keep the browser icon below 32 KiB');
    assert.match(sw, /url:\s*["']favicon\.svg["']/, 'The icon remains part of the offline app');

    for (const section of ['OrganizerAppEntry','AltroView','OnboardingView','PrenotazioniWorkspaceView','GlobalSearchModal','SmartInsertModal','WalkthroughModal']) {
      assert.match(sw, new RegExp(`assets/${section}-[^"]+\\.js`), `${section} must still be precached for offline use`);
    }
    console.log('PASS: same public links, guest messages/reactions and photo-draft privacy; full organizer entry, intro, search and offline modules preserved.');
  } finally {
    await browser?.close();
    server.httpServer.closeAllConnections?.();
    await new Promise(resolve => server.httpServer.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
