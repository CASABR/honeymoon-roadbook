const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit, devices } = require('playwright');

const root = path.resolve(__dirname, '..');
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+AvV3AAAAAElFTkSuQmCC', 'base64');
const stubs = {
  '../../firebase': 'export const auth={currentUser:{uid:"owner-fixture"}, authStateReady:async()=>{}};',
  '../../utils/tripConfig': 'export const getTripConfig=()=>({id:"trip-fixture",title:"Fixture"});',
  '../../utils/useDeviceRole': 'export const useDeviceRole=()=>({canEdit:true});',
  '../../hooks/usePresence': 'export const usePresence=()=>({isLockedByOther:false});',
  '../../utils/mapsHelper': 'export const getCoordinatesFromAddress=async()=>undefined; export const extractMapsUrlFromText=()=>undefined;',
  '../../storage/storageService': 'export const storageService={getActivities:async()=>[]};',
  '../modals/DestinationSearchModal': 'export default function Modal(){return null;}',
  '../common/PlaceAutocompleteInput': `import React from 'react'; export default function Place({value,onChange,label,required}){return React.createElement('label',{},label,React.createElement('input',{value,onChange:e=>onChange(e.target.value),required}));}`,
  './ShareTripPhotoButton': 'export const isShareableTripPhoto=()=>false;',
  '../../services/liveService': `export const ensureStablePhotoVisible=async()=>{};
    export const liveService={inspectSharedCard:async()=>null,publishSharedCardOnce:async(trip,id,data)=>{
      window.calls.push(['public',trip,data]); return {created:true,publication:{id}};
    }};`,
  '../../utils/livePhotoImage': 'export const compressLivePhotoToDataUrl=async(file)=>file.name;',
  '../../services/livePhotoPublication': 'export const publishLivePhotoOnce=async(trip,name,data)=>{window.calls.push(["photo",trip,name,data]);};',
};

(async () => {
  const {createServer} = await import('vite');
  const dir = fs.mkdtempSync(path.join(root, 'qa-tappa-share-'));
  let browser, server;
  try {
    fs.writeFileSync(path.join(dir, 'index.html'), '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="./entry.tsx"></script>');
    fs.writeFileSync(path.join(dir, 'entry.tsx'), `
import React from 'react';
import {createRoot} from 'react-dom/client';
import TappaForm from '../src/components/forms/TappaForm';
import Modal from '../src/components/common/Modal';
import '../src/index.css';
window.calls=[];
const initialData = {id:'tappa-fixture',titolo:'Tappa di prova',date:location.search ? '2026-12-07' : '07/12/2026',
  sottocategoria:'Spot fotografico',noteCopilota:'nota privata',createdAt:1,updatedAt:2};
createRoot(document.getElementById('root')).render(<Modal isOpen title="Modifica tappa" onClose={()=>{}}><TappaForm initialData={initialData} onCancel={()=>{}}
  onSave={async(data,afterSave)=>{window.calls.push(['private',data]); if(afterSave) await afterSave(data);}} /></Modal>);
`);
    server = await createServer({root,plugins:[{
      name:'tappa-live-fixtures',enforce:'pre',
      resolveId(source, importer) {
        if (Object.hasOwn(stubs,source) && /\/(TappaForm|ShareItineraryCard)\.tsx$/.test(importer || '')) return '\0qa:'+Object.keys(stubs).indexOf(source);
      },
      load(id) { if (id.startsWith('\0qa:')) return Object.values(stubs)[Number(id.slice(4))]; },
    }],define:{
      'import.meta.env.VITE_FIREBASE_PROJECT_ID':JSON.stringify('demo-tappa-share'),
      'import.meta.env.VITE_FIREBASE_API_KEY':JSON.stringify('demo-key'),
    },server:{host:'127.0.0.1',port:0}});
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser = process.env.TEST_WEBKIT === '1' ? await webkit.launch() : await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
    const context = await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});
    await context.route('**/*',route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    page.on('pageerror', error => console.error(error));
    page.on('response', r => {if(r.status()>=400) console.error(r.status(),r.url());});
    page.setDefaultTimeout(15000);
    const url = origin+'/'+path.basename(dir)+'/';
    const dialog = page.getByTestId('live-share-popup');
    const confirm = page.getByTestId('confirm-live-composer');
    const open = () => page.getByTestId('open-live-composer').click();
    const photos = async () => {
      const row = dialog.getByTestId('live-photo-picker-row');
      await row.scrollIntoViewIfNeeded();
      const bounds = await row.boundingBox();
      const x = bounds.x + 25, y = bounds.y + bounds.height / 2;
      assert.equal(await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.matches('input[type=file]'),{x,y}), true, 'Tap hits the native input directly');
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'),page.touchscreen.tap(x,y)]);
      assert.equal(chooser.isMultiple(),true);
      await chooser.setFiles(['one.png','two.png'].map(name=>({name,mimeType:'image/png',buffer:pixel})));
      assert.match(await row.textContent(), /2\/10 selezionate/);
    };
    const caption = dialog.locator('textarea');

    await page.goto(url);
    assert.equal(await page.getByLabel('Data',{exact:true}).inputValue(),'','Legacy date deliberately invalid in native form');
    await open();
    await photos();
    await caption.fill('Didascalia conservata');
    assert.match(await confirm.textContent(),/^Pubblica nel LIVE$/);
    await confirm.click();
    await dialog.waitFor({state:'hidden'});
    let calls = await page.evaluate(()=>window.calls);
    assert.deepEqual(calls.map(call=>call[0]),['public','photo','photo']);
    assert.match(calls[0][2].text,/Didascalia conservata/);
    assert.ok(!JSON.stringify(calls).includes('nota privata'));
    assert.ok(calls.slice(1).every(call=>/Foto collegata alla card:/.test(call[3].text)));
    console.log('PASS tappa salvata: due foto senza risalvataggio o dati privati');

    await page.goto(url+'?valid');
    await page.getByLabel('Data',{exact:true}).fill('');
    await open();
    await photos();
    await caption.fill('Bozza da conservare');
    await dialog.getByRole('button',{name:'Annulla',exact:true}).click();
    await open();
    assert.equal(await caption.inputValue(),'Bozza da conservare');
    assert.equal(await dialog.getByText('2/10 selezionate',{exact:false}).count(),1);
    assert.match(await confirm.textContent(),/^Pubblica nel LIVE$/);
    await confirm.click();
    await dialog.waitFor({state:'hidden'});
    calls = await page.evaluate(()=>window.calls);
    assert.deepEqual(calls.map(call=>call[0]),['public','photo','photo']);
    assert.match(calls[0][2].text,/2026-12-07|07\/12\/2026/);
    assert.match(calls[0][2].text,/Bozza da conservare/);
    assert.equal(await page.getByLabel('Data',{exact:true}).inputValue(),'');
    await page.getByLabel('Data',{exact:true}).fill('2026-12-08');
    await page.getByTestId('itinerary-form-save').click();
    calls = await page.evaluate(()=>window.calls);
    assert.deepEqual(calls.map(call=>call[0]),['public','photo','photo','private']);
    assert.equal(calls[3][1].date,'2026-12-08');
    console.log('PASS tappa modificata: bozza LIVE integra, pubblicazione e salvataggio privato indipendenti');
  } finally {
    await browser?.close();
    await server?.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
