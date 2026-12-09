const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, devices } = require('playwright');

const root = path.resolve(__dirname, '..');
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+AvV3AAAAAElFTkSuQmCC', 'base64');

(async () => {
  const {createServer} = await import('vite');
  const dir = fs.mkdtempSync(path.join(root, 'qa-first-diary-photo-'));
  let browser, server;
  try {
    fs.writeFileSync(path.join(dir, 'index.html'), '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="./entry.tsx"></script>');
    fs.writeFileSync(path.join(dir, 'entry.tsx'), `
import React from 'react';
import { createRoot } from 'react-dom/client';
import LiveEditorialExperience from '../src/views/altro/LiveEditorialExperience';
import '../src/index.css';
const noop = () => {};
const image = id => location.origin + '/synthetic-diary-image/' + id + '.png';
const now = Date.now();
const organizer = location.search.includes('organizer');
window.photoLinkRequests=[]; window.captionRequests=[];

const reactionCalls = [];
window.reactionCalls = reactionCalls;
const updates = [
  {id:'text',title:'Un ricordo senza foto',text:'Solo testo',timestamp:now},
  ...(organizer ? [{id:'short',title:'Tappa senza foto',text:"Card condivisa dall'itinerario",locationName:'Luogo di prova',timestamp:now-950}] : []),
  {id:'card',title:'Tappa con allegati',text:"Card condivisa dall'itinerario",timestamp:now-1000},
  {id:'photo-a',title:'Allegato A',text:'Foto collegata alla card: card',photoUrl:image('allegato-a'),timestamp:now-1100},
  {id:'photo-b',title:'Allegato B',text:'Foto collegata alla card: card',photoUrl:image('allegato-b'),timestamp:now-1200},
  ...(organizer ? [{id:'existing',title:'Foto dalla tappa',text:'Didascalia foto: Prima didascalia',photoUrl:'https://demo-photo.invalid/wellington.png',timestamp:now-1250,publicSchemaVersion:2},
    {id:'private',title:'Foto dalla tappa',text:'',photoUrl:'https://demo-photo.invalid/private.png',timestamp:now-1300}] : []),
  ...(!organizer ? [
    {id:'spacer-1',title:'Ricordo intermedio uno',text:'Un testo di esempio per spingere la foto successiva davvero fuori dallo schermo.',timestamp:now-1400},
    {id:'spacer-2',title:'Ricordo intermedio due',text:'Un altro testo di esempio tra gli allegati e la foto successiva nella stessa pagina.',timestamp:now-1500},
  ] : []),
  {id:'single',title:'Foto autonoma',text:'Didascalia foto: Prova autonoma',photoUrl:image('autonoma'),timestamp:now-2000},
];
createRoot(document.getElementById('root')!).render(
  <div className="app-safe-shell live-guest-shell min-h-screen flex flex-col items-center">
    <main className="live-guest-workspace w-full flex flex-1 flex-col pt-1 pb-10">
      <LiveEditorialExperience isExternal={!organizer} activeTripId="qa-diary-photo" location={null} realLocation={null}
        remoteGpsLocation={null} lastKnownLocation={null} mapCenterMode="both" mapSearchUrl="#map"
        tileGrid={{tiles:[],pixelOffset:{x:0,y:0}}} tileLoadFailed={false}
        onTileError={noop} gpsError={null} isDetectingGps={false} canControlGps={false} deviceLabel="Ospite" nowMs={now}
        statusMessage="" statusTimestamp={0} statusUpdatedAt="" canPublish={organizer} isEditingStatus={false} tempStatus=""
        onTempStatusChange={noop} onToggleStatusEdit={noop} onSaveStatus={noop} liveTextMessage="" onLiveTextChange={noop}
        onSendMessage={noop} isSendingMessage={false} messageError={null} messageSuccess={null}
        updates={updates} reactions={{}} onReaction={(...args)=>{reactionCalls.push(args);}} onShare={noop} copiedLink={false} online
        isOwner={organizer} isGpsHolder={false} guestMessages={[]}
        onAttachSharedCardPhoto={async()=>{}}
        onEditSharedCardCaption={async()=>{}} onDeleteUpdate={noop}
        onAttachExistingLivePhoto={async (parent,photo)=>{window.photoLinkRequests.push([parent.id,photo.id,photo.photoUrl]);return 'Foto collegata alla card: '+parent.id+'\\n\\n'+photo.text}}
        onEditPhotoCaption={async (photo,caption)=>{window.captionRequests.push([photo.id,photo.text,caption]);return photo.text.split('\\n\\n')[0]+'\\n\\nDidascalia foto: '+caption}} />
    </main>
  </div>
);
`);
    server = await createServer({root,define:{
      'import.meta.env.VITE_FIREBASE_PROJECT_ID':JSON.stringify('demo-first-diary-photo'),
      'import.meta.env.VITE_FIREBASE_API_KEY':JSON.stringify('demo-key'),
    },server:{host:'127.0.0.1',port:0}});
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser = await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
    const context = await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});
    const requested = [];
    await context.route('**/*',async route=>{
      const url = new URL(route.request().url());
      if (url.hostname === 'demo-photo.invalid') return route.fulfill({contentType:'image/png',body:pixel});
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/synthetic-diary-image/')) return route.continue();
      requested.push(url.pathname);
      // A slow origin must not change which photo the browser prioritizes.
      await new Promise(resolve=>setTimeout(resolve,300));
      return route.fulfill({status:200,contentType:'image/png',body:pixel});
    });
    const page = await context.newPage();
    await page.setViewportSize({width:320,height:568});
    page.setDefaultTimeout(10000);
    const cdp = await context.newCDPSession(page);
    const browserPriorities = new Map();
    await cdp.send('Network.enable');
    cdp.on('Network.requestWillBeSent',({request})=>{
      if(request.url.includes('/synthetic-diary-image/')) browserPriorities.set(request.url,request.initialPriority);
    });
    await page.goto(origin+'/'+path.basename(dir)+'/');
    await page.getByTestId('live-tab-mappa').waitFor();
    assert.equal(await page.getByTestId('live-tab-mappa').getAttribute('aria-selected'),'true');
    await page.getByTestId('live-dual-clock').waitFor();
    assert.equal(requested.length,0,'Map must not initiate any diary photo download');
    await page.getByTestId('live-tab-diario').click();

    const diary = page.getByTestId('live-section-diary');
    const first = diary.locator('img[src$="/allegato-a.png"]');
    await first.waitFor();
    assert.equal(await first.getAttribute('loading'),'eager');
    assert.equal(await first.getAttribute('fetchpriority'),'high');
    assert.equal(await diary.locator('img[fetchpriority="high"]').count(),1);
    assert.equal(await diary.locator('[data-update-id="card"] img').nth(1).getAttribute('loading'),'lazy');
    const remotePhoto = diary.locator('[data-update-id="single"] img');
    assert.equal(await remotePhoto.getAttribute('fetchpriority'),'low');
    await page.waitForFunction(()=>document.querySelector('img[src$="/allegato-a.png"]')?.complete);
    assert.equal(requested[0],'/synthetic-diary-image/allegato-a.png','First photo has the lead on a cold Diary');
    assert.equal(await remotePhoto.getAttribute('src'), null, 'Offscreen photo has not joined the network queue');
    assert.equal(requested.includes('/synthetic-diary-image/autonoma.png'),false,'The distant preview remains unfetched until scroll');
    await remotePhoto.scrollIntoViewIfNeeded();
    await page.waitForFunction(()=>document.querySelector('img[src$="/autonoma.png"]')?.complete);
    await diary.getByRole('button',{name:'Apri foto della card'}).first().scrollIntoViewIfNeeded();
    await page.waitForFunction(()=>document.querySelector('img[src$="/allegato-a.png"]')?.complete);
    assert.equal(browserPriorities.get(origin+'/synthetic-diary-image/allegato-a.png'),'High');
    await diary.getByRole('button',{name:'Apri foto della card'}).first().click();
    const gallery = page.locator('.app-lightbox-overlay');
    await gallery.waitFor();
    assert.equal(await gallery.locator('img').getAttribute('src'),origin+'/synthetic-diary-image/allegato-a.png','Full-size view still uses the original URL');
    await page.keyboard.press('Escape');
    await gallery.waitFor({state:'hidden'});

    assert.equal(await page.getByTestId('live-dual-clock').count(),0,'Diary gives priority to the posts; Map retains clocks');
    const field = diary.getByRole('textbox',{name:'Nome per le reazioni'});
    assert.equal(await field.count(),0,'No repeated, unsolicited name fields');
    const buttons = diary.getByRole('button',{name:/^Reazione /});
    await buttons.first().click();
    await field.waitFor();
    await field.fill('Da non salvare');
    await diary.getByRole('button',{name:'Annulla',exact:true}).click();
    assert.equal(await field.count(),0);
    assert.deepEqual(await page.evaluate(()=>window.reactionCalls),[]);
    assert.equal(await page.evaluate(()=>localStorage.getItem('hounigo_guest_author_name')),null);
    await buttons.nth(1).click();
    assert.equal(await field.inputValue(),'');
    await field.fill('Ospite di prova');
    await diary.getByRole('button',{name:'Invia 😍',exact:true}).click();
    assert.equal(await field.count(),0);
    await buttons.first().click();
    assert.deepEqual(await page.evaluate(()=>window.reactionCalls.map(call=>call.slice(1))),[['😍','Ospite di prova'],['❤️','Ospite di prova']]);
    await page.getByTestId('live-tab-mappa').click();
    await page.getByTestId('live-dual-clock').waitFor();
    await page.getByTestId('live-tab-diario').click();

    await page.getByRole('button',{name:'Inverti ordine cronologico del diario'}).click();
    await diary.locator('img[src$="/autonoma.png"][fetchpriority="high"]').waitFor();
    assert.equal(await diary.locator('[data-update-id="card"] img').first().getAttribute('loading'),'lazy');
    assert.equal(await diary.locator('img[fetchpriority="high"]').count(),1);
    assert.equal(await diary.getByRole('button',{name:'Scegli una foto già nel LIVE'}).count(),0);
    const organizer = await context.newPage();
    await organizer.goto(origin+'/'+path.basename(dir)+'/?organizer');
    await organizer.getByTestId('live-tab-diario').click();
    const card = organizer.getByTestId('live-section-diary').getByText('Tappa con allegati',{exact:true}).first();
    await card.waitFor();
    const short = organizer.locator('[data-update-id="short"]');
    const before = (await short.boundingBox()).height;
    console.log('Compact Diary: closed short-card height =',before);
    const chosenCard = organizer.locator('[data-update-id="card"]');
    assert.ok(before < 185, 'The closed action group must not occupy separate rows');
    assert.equal(await chosenCard.getByRole('button',{name:'Scegli una foto già nel LIVE'}).isVisible(),false);
    await chosenCard.locator('summary').click();
    await chosenCard.getByRole('button',{name:'Modifica didascalia',exact:true}).click();
    await chosenCard.getByRole('textbox',{name:'Didascalia pubblica'}).waitFor();
    await chosenCard.getByRole('button',{name:'Annulla',exact:true}).click();
    assert.equal(await chosenCard.getByRole('button',{name:'Elimina ricordo'}).isVisible(),true);
    await chosenCard.getByRole('button',{name:'Scegli una foto già nel LIVE'}).click();
    const selector = organizer.getByRole('button',{name:/^Foto [0-9]+,/});
    assert.equal(await selector.count(),1,'Only public photos, including previously captioned photos, are selectable');
    await selector.first().click();
    await organizer.getByRole('button',{name:'Collega al Diario',exact:true}).click();
    await chosenCard.scrollIntoViewIfNeeded();
    await organizer.locator('img[src="https://demo-photo.invalid/wellington.png"]').waitFor();
    assert.deepEqual(await organizer.evaluate(()=>window.photoLinkRequests),[['card','existing','https://demo-photo.invalid/wellington.png']]);
    assert.equal(await organizer.locator('img[src="https://demo-photo.invalid/private.png"]').count(),0);
    const photo=organizer.getByTestId('live-section-diary').getByRole('button',{name:'Apri foto della card'}).filter({has:organizer.locator('img[src="https://demo-photo.invalid/wellington.png"]')});
    await photo.click();
    const photoDialog=organizer.locator('.app-lightbox-overlay');
    await photoDialog.getByText('Prima didascalia',{exact:true}).waitFor();
    await photoDialog.getByRole('button',{name:'Modifica didascalia foto',exact:true}).click();
    await photoDialog.getByRole('textbox',{name:'Didascalia pubblica della foto'}).fill('Nuova didascalia Wellington');
    await photoDialog.getByRole('button',{name:'Salva didascalia',exact:true}).click();
    await photoDialog.getByText('Nuova didascalia Wellington',{exact:true}).waitFor();
    assert.deepEqual(await organizer.evaluate(()=>window.captionRequests),[['existing','Foto collegata alla card: card\n\nDidascalia foto: Prima didascalia','Nuova didascalia Wellington']]);
    await organizer.keyboard.press('Escape');
    await organizer.getByTestId('live-section-diary').getByText('Nuova didascalia Wellington',{exact:true}).waitFor();
    assert.equal(await organizer.getByTestId('live-section-diary').locator('img[src="https://demo-photo.invalid/wellington.png"]').count(),1);
    await context.close();
    console.log('PASS: no photo traffic on Map, one high priority diary image including shared-card attachments, order change and unchanged full-size URL.');
  }finally{
    await browser?.close();
    await server?.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
