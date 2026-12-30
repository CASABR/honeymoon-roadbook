const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit, devices } = require('playwright');
const root = path.resolve(__dirname, '..');
const { jsPDF } = require('jspdf');
const document = new jsPDF();
document.text('Synthetic ticket',20,20);
const pdf = Buffer.from(document.output('arraybuffer'));
const dataUrl = 'data:application/pdf;base64,' + pdf.toString('base64');

(async()=>{
  const {createServer}=await import('vite');
  const dir=fs.mkdtempSync(path.join(root,'qa-day-files-'));
  let browser,server;
  try {
    fs.writeFileSync(path.join(dir,'index.html'),'<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="./entry.tsx"></script>');
    const attachment=(id,name,local=true)=>({id,name,type:'pdf',dataUrl:local?dataUrl:'',createdAt:'2026-12-01',size:pdf.length});
    const fixture=[
      {id:'seg-a',title:'Volo prova',type:'trasporto',originalData:{id:'flight',attachments:[attachment('local','Pass già salvato.pdf'), {...attachment('remote','Voucher da scaricare.pdf',false),isChunked:true,totalChunks:2}, {...attachment('photo','Solo foto.pdf'),purpose:'photo'}]}},
      {id:'seg-b',title:'Secondo segmento',type:'trasporto',originalData:{id:'flight',attachments:[attachment('local','Pass già salvato.pdf')]}},
      {id:'ferry',title:'Traghetto prova',type:'trasporto',originalData:{id:'ferry',ticketUrl:'https://provider.test/booking'}},
      {id:'cancel',title:'Non visibile: annullato',type:'trasporto',originalData:{id:'cancel',status:'annullato',attachments:[attachment('cancelled','Vecchio biglietto.pdf')]}},
    ];
    const docs=[
      {id:'linked',title:'Camera collegata',linkedEntityType:'trasporto',linkedEntityId:'flight',attachments:[attachment('hotel','Conferma collegata.pdf')]},
      {id:'foreign',title:'Documento estraneo',linkedEntityType:'trasporto',linkedEntityId:'other',attachments:[attachment('personal','Non elencare.pdf')]},
    ];
    fs.writeFileSync(path.join(dir,'entry.tsx'),`
import React, {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import Readiness from '../src/components/common/OfflineDayReadiness';
import Tickets from '../src/components/modals/TrasportoTicketsModal';
import '../src/components/common/LightboxCarousel';
import '../src/index.css';
function Screen() {
  const [online,setOnline]=useState(navigator.onLine);
  useEffect(()=>{
    const sync=()=>setOnline(navigator.onLine);
    window.addEventListener('offline',sync);window.addEventListener('online',sync);
    return()=>{window.removeEventListener('offline',sync);window.removeEventListener('online',sync);};
  },[]);
  const otherDay=location.search.includes('other-day');
  const corruptDay=location.search.includes('corrupt-day');
  const [tickets,setTickets]=useState(false);
  const [allowTickets,setAllowTickets]=useState(true);
  useEffect(()=>{
    const revoke=()=>setAllowTickets(false);
    window.addEventListener('qa-revoke-tickets',revoke);
    return()=>window.removeEventListener('qa-revoke-tickets',revoke);
  },[]);
  return <><button onClick={()=>setTickets(true)}>Apri biglietti del traghetto</button><Tickets isOpen={tickets} showPrivateTicketUrl={allowTickets} transport={{id:'ferry',carrier:'Traghetto prova',ticketUrl:'https://provider.test/booking'}} onUpdateTransport={()=>{}} onClose={()=>setTickets(false)}/><Readiness date={otherDay?'2026-12-08':'2026-12-07'} online={online} timeline={otherDay?[]:corruptDay?[{id:'broken-legacy',title:'Biglietto da ripristinare',type:'trasporto',originalData:{id:'broken-legacy',ticketUrl:'data:image/png;base64,AAAA'}}]:${JSON.stringify(fixture)}}/></>;
}
createRoot(document.getElementById('root')!).render(<Screen/>);
`);
    const mocks={
      'qa-ready-storage':`export const storageService={ getDocuments:async()=>${JSON.stringify(docs)}};`,
      'qa-ready-identity':`const uid=()=>localStorage.getItem('qa-uid')||'owner';
        const verified=()=>uid()!=='viewer';
        export const useAuthIdentity=()=>({currentUid:uid(),cloudRole:verified()?'owner':'viewer'});
        export const getAuthorizedLocalEditorRole=(trip,id)=>verified()&&id===uid()?'owner':null;
        export const isCloudAuthorized=verified;`,
      'qa-ready-firebase':"export const auth={get currentUser(){return {uid:localStorage.getItem('qa-uid')||'owner'}}};",
      'qa-ready-chunks':`export const downloadAttachmentFromChunks=async(trip,meta)=>{await window.chunkDownload(trip,meta.id);return {...meta,dataUrl:${JSON.stringify(dataUrl)}}};`,
    };
    server=await createServer({root,server:{host:'127.0.0.1',port:0},plugins:[{
      name:'fake-day-files',enforce:'pre',resolveId(source,importer){
        if(!importer?.startsWith(root))return null;
        const id=source.endsWith('/storageService')?'qa-ready-storage':source.endsWith('/useAuthIdentity')?'qa-ready-identity':
          source.endsWith('/firebase')?'qa-ready-firebase':source.endsWith('/attachmentChunkService')?'qa-ready-chunks':null;
        return id?'\0'+id:null;
      },load(id){return mocks[id.slice(1)]||null;}
    }]});
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    const url=origin+'/'+path.basename(dir)+'/';
    browser=process.env.HOUNIGO_TEST_WEBKIT_PATH ? await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH}) : await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,args:['--no-sandbox']});
    const context=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});
    const external=[];
    await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():(external.push(r.request().url()),r.abort()));
    const page=await context.newPage();page.setDefaultTimeout(7500);
    const downloads=[];
    await page.exposeFunction('chunkDownload',(trip,id)=>downloads.push([trip,id]));
    await page.addInitScript(()=>localStorage.setItem('roadbook_trip_config',JSON.stringify({id:localStorage.getItem('qa-trip')||'qa-travel'})));
    await page.goto(url);
    const check=page.getByTestId('offline-day-readiness');
    await check.getByText('2/4 sul dispositivo').waitFor();
    await check.getByRole('button',{name:/Pronti offline/}).click();
    assert.equal(await check.getByText(/Non elencare|Solo foto|Vecchio biglietto/).count(),0);
    await check.getByRole('button',{name:'Scarica i mancanti (1)'}).click();
    await check.getByText('3/4 sul dispositivo').waitFor();
    assert.deepEqual(downloads,[['qa-travel','remote']]);
    // The provider link is not fetched, uploaded or disguised as an offline copy.
    assert.equal(await check.getByRole('link',{name:'Apri link'}).getAttribute('href'),'https://provider.test/booking');
    await check.locator('input[type=file]').setInputFiles({name:'Troncato.pdf',mimeType:'application/pdf',buffer:pdf.subarray(0,256)});
    await check.getByText('Il file non è leggibile o non è più disponibile.').waitFor();
    assert.equal(await check.getByText('3/4 sul dispositivo').isVisible(),true);
    await check.locator('input[type=file]').setInputFiles({name:'Biglietto salvato.pdf',mimeType:'application/pdf',buffer:pdf});
    await check.getByText('4/4 sul dispositivo').waitFor();
    assert.deepEqual(external,[]);
    await page.reload();
    await check.getByText('4/4 sul dispositivo').waitFor();
    await context.setOffline(true);
    await check.getByRole('button',{name:/Pronti offline/}).click();
    assert.equal(await check.getByRole('button',{name:'Apri',exact:true}).count(),4);
    await page.getByRole('button',{name:'Apri biglietti del traghetto'}).click();
    const modal=page.getByRole('dialog',{name:'Biglietti, Pass & QR Code'});
    await modal.getByText('Copia disponibile offline qui sotto.',{exact:false}).waitFor();
    // The checkout's Vite dev server is not a precached installation; the
    // production offline rendering browser test covers the PDF worker itself.
    assert.equal(await modal.getByText('Offline',{exact:true}).count(),1);
    assert.equal(await modal.getByRole('link',{name:'Biglietto sul sito del fornitore'}).count(),0);
    await context.setOffline(false);
    await modal.getByText('Biglietto salvato.pdf',{exact:true}).click();
    await page.locator('[data-testid="offline-pdf-canvas"][data-rendered-page="1"]').waitFor();
    await page.evaluate(()=>window.dispatchEvent(new Event('qa-revoke-tickets')));
    await modal.waitFor({state:'hidden'});
    await page.locator('[data-testid="offline-pdf-canvas"]').waitFor({state:'hidden'});
    assert.equal(await modal.getByText('Biglietto salvato.pdf',{exact:true}).count(),0,'Revoking access closes the open private ticket and lightbox');
    assert.deepEqual(downloads,[['qa-travel','remote']]);
    await context.setOffline(false);
    await page.evaluate(()=>localStorage.setItem('qa-uid','copilot'));
    await page.reload();
    await check.getByText('2/4 sul dispositivo').waitFor();
    await page.getByRole('button',{name:'Apri biglietti del traghetto'}).click();
    await page.getByText('Nessun file salvato offline',{exact:true}).waitFor();
    assert.equal(await page.getByText('Biglietto salvato.pdf',{exact:true}).count(),0);
    await page.evaluate(()=>{localStorage.removeItem('qa-uid');localStorage.setItem('qa-trip','different-trip');});
    await page.reload();
    await check.getByText('2/4 sul dispositivo').waitFor();
    await page.goto(url+'?other-day');
    await page.waitForFunction(()=>!document.querySelector('[data-testid="offline-day-readiness"]'));
    // A damaged historical embedded ticket remains visible as missing and
    // can be repaired by adding an actual local copy without changing the source.
    await page.goto(url+'?corrupt-day');
    await check.getByText('0/1 sul dispositivo').waitFor();
    await check.getByRole('button',{name:/Pronti offline/}).click();
    await check.getByText(/File non disponibile/).waitFor();
    await check.locator('input[type=file]').setInputFiles({name:'Copia recuperata.pdf',mimeType:'application/pdf',buffer:pdf});
    await check.getByText('1/1 sul dispositivo').waitFor();
    await page.evaluate(()=>localStorage.setItem('qa-uid','viewer'));
    await page.goto(url);
    await page.waitForFunction(()=>!document.querySelector('[data-testid="offline-day-readiness"]'));
    console.log('PASS next-day docs, existing copies, missing-only chunks, no automatic provider requests, restart/offline, UID and trip isolation');
  } finally {if(browser)await browser.close();if(server)await server.close();fs.rmSync(dir,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
