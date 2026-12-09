const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium, devices } = require('playwright');

const root = path.resolve(__dirname, '..');
const variants = [
  '?live=1&trip=guest-startup-test',
  '?live=true&tripId=guest-startup-test',
  '?view=live&tripId=guest-startup-test',
  '?tripId=guest-startup-test#LIVE',
];
const welcomeDialog = page => page.getByRole('dialog',{name:'Segui il nostro viaggio'});
async function enterLive(page) {
  await welcomeDialog(page).getByRole('button',{name:'Entra nel LIVE',exact:true}).click();
  await welcomeDialog(page).waitFor({state:'hidden'});
}
const deferred = /\/(?:OrganizerAppEntry|MappaView|AltroView|OnboardingView|PrenotazioniWorkspaceView|GlobalSearchModal|SmartInsertModal|WalkthroughModal)-[^/]+\.js(?:$|\?)/;

async function isolatedContext(browser, origin, storageState) {
  const context = await browser.newContext({ ...devices['iPhone 15'], serviceWorkers: 'block', storageState });
  await context.route('**/*', route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  await context.addInitScript(() => {
    window.startupSawLogo = false;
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
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] });
    for (const suffix of variants) {
      const guest = await isolatedContext(browser, origin);
      const page = await guest.newPage();
      const requests = [];
      page.on('request', request => requests.push(request.url()));
      await page.goto(home + suffix, { waitUntil: 'domcontentloaded' });
      const map = page.getByTestId('live-tab-mappa');
      await welcomeDialog(page).waitFor();
      assert.equal(await welcomeDialog(page).getByRole('checkbox').isChecked(),false,'Consent starts off');
      assert.equal(await welcomeDialog(page).getByLabel('Nome da mostrare').count(),0,'No name needed to enter');
      assert.match(await welcomeDialog(page).innerText(),/Guarda senza nome/);
      assert.match(await welcomeDialog(page).getByRole('checkbox').getAttribute('type'),/checkbox/);
      assert.match(await welcomeDialog(page).getByRole('link',{name:'Come usiamo i dati delle visite'}).getAttribute('href'),/#statistiche-live$/);
      const bounds=await welcomeDialog(page).boundingBox();
      assert.ok(bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=page.viewportSize().width&&bounds.y+bounds.height<=page.viewportSize().height,'Welcome fits the iPhone viewport');
      await enterLive(page);
      await map.waitFor({ timeout: 15000 });
      assert.equal(await map.getAttribute('aria-selected'), 'true', 'Map stays the opening tab');
      assert.equal(await page.evaluate(() => window.startupSawLogo), false, 'Guest never sees an intro');
      assert.equal(requests.filter(url => deferred.test(url)).length, 0, 'No organizer entry or private tools on the guest entry path');
      assert.ok(requests.some(url => /\/ExternalLiveEntry-/.test(url)), 'The lightweight entry actually loaded');
      await page.getByTestId('live-tab-diario').click();
      await page.getByTestId('live-section-diary').waitFor();
      await map.click();
      await page.getByTestId('live-section-position').waitFor();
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
    await welcomeDialog(visiting).waitFor();
    assert.equal(await welcomeDialog(visiting).getByRole('checkbox').isChecked(),false,'A remembered comment name does not pre-check consent');
    await enterLive(visiting);
    await visiting.getByTestId('live-tab-mappa').waitFor();
    await waitForOpenings(1);
    assert.match(visitCalls[0].browser,/^[a-f0-9]{32}$/);
    assert.match(visitCalls[0].url,/insights-synthetic\/visit$/);
    assert.equal(await visiting.getByRole('button',{name:'Statistiche LIVE',exact:true}).count(),0);
    await visiting.getByTestId('live-tab-diario').click();
    await visiting.getByTestId('live-tab-mappa').click();
    assert.equal(visitCalls.length,1,'Tab switching is not a new page opening');
    await visiting.reload({waitUntil:'domcontentloaded'});
    await waitForOpenings(2);
    assert.equal(await welcomeDialog(visiting).count(),0,'Welcome does not reappear after entering unnamed');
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
    await visiting.getByLabel('Escludi le mie visite future').check();
    await visiting.reload({waitUntil:'domcontentloaded'});
    await visiting.getByTestId('live-tab-mappa').waitFor();
    await visiting.waitForTimeout(800);
    assert.equal(visitCalls.length,4,'Opt-out applies to subsequent visits');
    await visitors.close();

    const shares = await isolatedContext(browser,origin);
    await shares.route(workerOrigin+'/v1/live-insights/**',captureInsights);
    const sharing = await shares.newPage();
    await sharing.goto(publicLink,{waitUntil:'domcontentloaded'});
    const prompt = welcomeDialog(sharing);
    await prompt.getByRole('checkbox').check();
    await prompt.getByRole('button',{name:'Entra nel LIVE',exact:true}).click();
    await prompt.getByRole('alert').filter({hasText:'Scrivi il nome'}).waitFor();
    assert.equal(nameChoices.length,2,'Checking without submitting a name cannot enable consent');
    await prompt.getByLabel('Nome da mostrare').fill('Nome dalle prossime visite');
    await enterLive(sharing);
    for(let i=0;i<60&&visitCalls.length<5;i++)await sharing.waitForTimeout(100);
    assert.equal(nameChoices[2]?.name,'Nome dalle prossime visite');
    assert.equal(visitCalls.length,5,'Access with opt-in counts once');
    assert.equal(visitCalls[4].nameToken,undefined,'The welcome opt-in does not identify this opening');
    assert.equal(await sharing.evaluate(()=>localStorage.getItem('hounigo_guest_author_name')),null,'Analytics consent does not create an interaction identity');
    await sharing.reload({waitUntil:'domcontentloaded'});
    for(let i=0;i<60&&visitCalls.length<6;i++)await sharing.waitForTimeout(100);
    assert.equal(visitCalls.length,6);
    assert.equal(visitCalls[5].nameToken,nameChoices[2].nameToken);
    assert.equal(await welcomeDialog(sharing).count(),0);
    await sharing.getByText('Privacy delle visite',{exact:true}).click();
    assert.equal(await sharing.getByRole('checkbox',{name:/Mostra il mio nome/}).isChecked(),true);
    await shares.close();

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
      assert.equal(await welcomeDialog(teamPage).count(),0,'Known organizers see no guest popup');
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
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type' };
    await interactions.route(workerOrigin + '/**', async route => {
      const url = new URL(route.request().url());
      const method = route.request().method();
      const base = '/v1/live-photos/' + trip;
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const json = body => route.fulfill({ status: 200, json: body, headers });
      if (url.pathname === base + '/guest-messages' && method === 'GET') return json({ messages });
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
    await enterLive(interactiveGuest);
    await interactiveGuest.getByTestId('live-tab-foto').click();
    await interactiveGuest.getByTestId('live-section-photos').waitFor();
    assert.equal(await interactiveGuest.getByText('Bozza da non mostrare').count(), 0);
    assert.equal(await interactiveGuest.getByTestId('live-open-gallery-btn').count(), 0, 'Private draft cannot populate the gallery');
    await interactiveGuest.getByTestId('live-tab-messaggi').click();
    await interactiveGuest.getByText(row.message).waitFor();
    await interactiveGuest.locator('#live-guest-name').fill('Visitatore sintetico');
    await interactiveGuest.locator('#live-guest-message').fill('Messaggio di collaudo');
    await interactiveGuest.getByRole('button',{name:'Invia',exact:true}).click();
    await interactiveGuest.getByText('Messaggio di collaudo',{exact:true}).waitFor();
    assert.equal(await interactiveGuest.getByTestId('live-message-thread').count(),6);
    await interactiveGuest.getByText('Prima risposta visibile',{exact:true}).waitFor();
    assert.equal(await interactiveGuest.getByText('Seconda risposta da espandere',{exact:true}).count(),0);
    await interactiveGuest.getByRole('button',{name:'Mostra un’altra risposta'}).click();
    await interactiveGuest.getByText('Seconda risposta da espandere',{exact:true}).waitFor();
    await interactiveGuest.getByRole('button',{name:'Carica altri messaggi'}).click();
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
    await fresh.getByRole('button',{name:'Sosta al lago Pukaki',exact:true}).click();
    await fresh.getByText('11:30 · Sosta al lago Pukaki',{exact:true}).waitFor();
    assert.deepEqual(await fresh.evaluate(() => [localStorage.getItem('roadbook_trip_config'),localStorage.getItem('houni_trip_id'),localStorage.getItem('houni_authenticated')]),beforeSample);
    await fresh.getByRole('button',{name:/Indietro/}).click();
    await fresh.getByRole('button',{name:'Ho già un viaggio',exact:true}).waitFor();
    await fresh.getByRole('button',{name:'Crea il tuo viaggio',exact:true}).click();
    await fresh.getByText('Accedi con Google per iniziare',{exact:true}).waitFor();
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

    // A brand new browser context has no sessionStorage from the old window.
    const reopened = await isolatedContext(browser, origin, previousDeviceState);
    const returning = await reopened.newPage();
    await returning.goto(home, { waitUntil: 'domcontentloaded' });
    await returning.getByRole('button', { name: /Crea il tuo viaggio/ }).waitFor();
    assert.equal(await returning.evaluate(() => window.startupSawLogo), false, 'A new window on the same device does not replay the animation');
    await reopened.close();

    const owner = await isolatedContext(browser, origin);
    await owner.addInitScript(() => {
      const tripId = 'owner-startup-test';
      localStorage.setItem('houni_authenticated', 'true');
      localStorage.setItem('houni_trip_id', tripId);
      localStorage.setItem('houni_device_role', 'guida');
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
    await ownerPage.goto(home + '?live=1&trip=guest-startup-test',{waitUntil:'domcontentloaded'});
    await ownerPage.getByTestId('live-tab-mappa').waitFor();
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
