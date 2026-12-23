const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium, devices } = require('playwright');
const root = path.resolve(__dirname, '..');
function taggedJpeg(original) {
  const tiff=Buffer.alloc(128);
  tiff.write('II',0);tiff.writeUInt16LE(42,2);tiff.writeUInt32LE(8,4);
  tiff.writeUInt16LE(1,8);
  tiff.writeUInt16LE(0x8825,10);tiff.writeUInt16LE(4,12);tiff.writeUInt32LE(1,14);tiff.writeUInt32LE(26,18);
  tiff.writeUInt16LE(4,26);
  const entry=(i,tag,type,count,value)=>{
    const offset=28+i*12;
    tiff.writeUInt16LE(tag,offset);tiff.writeUInt16LE(type,offset+2);tiff.writeUInt32LE(count,offset+4);
    if(typeof value==='string')tiff.write(value,offset+8);
    else tiff.writeUInt32LE(value,offset+8);
  };
  entry(0,1,2,2,'S');entry(1,2,5,3,80);entry(2,3,2,2,'E');entry(3,4,5,3,104);
  [41,17,11,174,46,34].forEach((value,i)=>{tiff.writeUInt32LE(value,80+i*8);tiff.writeUInt32LE(1,84+i*8);});
  const app1=Buffer.from([0xff,0xe1,0,136]);
  return Buffer.concat([original.subarray(0,2),app1,Buffer.from('Exif\x00\x00','binary'),tiff,original.subarray(2)]);
}


(async () => {
  const { createServer } = await import('vite');
  const dir = await fs.mkdtemp(path.join(root, 'qa-live-actions-'));
  let browser, server;
  try {
    await fs.writeFile(path.join(dir,'index.html'), '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="entry.tsx"></script>');
    await fs.writeFile(path.join(dir,'entry.tsx'), `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import Live from '../src/views/altro/LiveEditorialExperience';
import {liveService} from '../src/services/liveService';
import {suggestPhotoCapturePlace} from '../src/utils/livePhotoCaptureLocation';
liveService.getReactionNames = async (_trip, _id, emoji, _count, target) => ({names:target==='message'?[{name:emoji==='❤️'?'Persona cuore':'Persona risata',source:'fixture'}]:[],truncated:false});
import {sharedCardText,livePhotoCaptionText} from '../src/utils/liveSharedCards';
import '../src/index.css';
const noop = ()=>{};
const messages=[
{id:'d1_'+ '1'.repeat(32),authorName:'Primo ospite',message:"Primo testo con abbastanza parole per verificare che prima di leggere tutto si veda un estratto breve e che l’intero messaggio rimanga comunque disponibile senza alterare la posizione delle azioni.",createdAt:100,reactionCounts:{'❤️':2,'😂':1}},
{id:'d1_'+ '2'.repeat(32),authorName:'Secondo ospite',message:'Secondo testo',createdAt:200},
{id:'d1_'+ '3'.repeat(32),authorName:'Risposta',message:'Risposta nel suo gruppo',createdAt:300,replyToId:'d1_'+ '1'.repeat(32)}
];
function Fixture(){
const external=location.search.includes('guest');
const copilot=location.search.includes('copilot');
const historyFixture=location.search.includes('history');
const [historyLoaded,setHistoryLoaded]=useState(false);
const [updates,set]=useState([
{id:'fixture-photo',title:'Foto in Diario',locationName:'Posizione vecchia',text:livePhotoCaptionText('Didascalia originale'),photoUrl:'https://fixture.invalid/photo.jpg',timestamp:900,publicSchemaVersion:2},
{id:'fixture-card',title:'Check-in: Post storico',text:'Aggiornamento dal diario di viaggio',timestamp:800,publicSchemaVersion:2},
{id:'fixture-private',title:'Check-in: non pubblicato',text:'Aggiornamento dal diario di viaggio',timestamp:700,publicSchemaVersion:1}
]);
const write = (update,text) => {set(prev=>prev.map(row=>row.id===update.id?{...row,text}:row));return text;};
return <Live isExternal={external} isOwner={!external && !copilot} isCopilota={copilot} canPublish={!external} activeTripId="fixture-actions" online
  location={null} realLocation={null} tileGrid={[]} mapSearchUrl="" deviceLabel={external?'Ospite':'Organizzatore'}
  statusMessage="" updates={updates} guestMessages={historyFixture && !historyLoaded ? [] : messages} guestHistoryHasMore={historyFixture && !historyLoaded} onLoadOlderGuestMessages={()=>setHistoryLoaded(true)} reactions={{[messages[0].id]:"❤️"}} onReaction={noop} onTileError={noop}
  onShare={noop} onSendGuestMessage={noop} onModerateGuestMessage={noop}
  onSuggestPhotoLocation={suggestPhotoCapturePlace}
  onUploadPhoto={async (_file,_caption,place)=>{(window.savedPlaces??=[]).push(place);}}
  onEditDiaryLocation={async (update,place)=>{set(prev=>prev.map(row=>row.id===update.id?{...row,locationName:place}:row));return place;}}
  onEditPhotoCaption={async (update,caption)=>write(update,livePhotoCaptionText(caption))}
  onEditSharedCardCaption={async (update,caption)=>write(update,sharedCardText(undefined,caption))}
  onAttachSharedCardPhoto={async ()=>{}} />;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
`);
    server=await createServer({root,server:{host:'127.0.0.1',port:0,hmr:false}});
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,args:['--no-sandbox']});
    {
      // Filtering a raw page can leave zero visible messages, although older
      // public messages still exist. The guest must retain the history control.
      const ctx=await browser.newContext({...devices['iPhone 13 mini'],serviceWorkers:'block'});
      await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin ? r.continue() : r.abort());
      const page=await ctx.newPage();
      await page.goto(origin+'/'+path.basename(dir)+'/?guest-history',{waitUntil:'domcontentloaded'});
      await page.getByTestId('live-tab-messaggi').click();
      const load=page.getByRole('button',{name:'Carica altri messaggi'});
      assert.equal(await load.count(),1,'An empty filtered page must allow older public history');
      await load.click();
      await page.getByTestId('live-message-thread').first().getByText('Secondo ospite',{exact:true}).waitFor();
      assert.equal(await load.count(),0);
      await ctx.close();
    }
    for(const mode of ['owner','guest','copilot']){
      const guest=mode==='guest';
      const ctx=await browser.newContext({...devices['iPhone 13 mini'],serviceWorkers:'block'});
      await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin ? r.continue() : r.abort());
      const page=await ctx.newPage();
      await page.goto(origin+'/'+path.basename(dir)+'/'+('?'+mode),{waitUntil:'domcontentloaded'});
      await page.getByTestId('live-tab-messaggi').click();
      const threads=page.getByTestId('live-message-thread');
      await threads.first().getByText('Secondo ospite',{exact:true}).waitFor();
      const order=page.getByRole('button',{name:'Inverti ordine cronologico dei messaggi'});
      await order.click();
      await threads.first().getByText('Primo ospite',{exact:true}).waitFor();
      assert.equal(await threads.first().getByText('Risposta nel suo gruppo',{exact:true}).count(),1);
      assert.equal(await threads.first().getByLabel(/^Reazioni: 3/).count(),0);
      for (const [emoji, n] of [['❤️','2'],['😂','1']]) {
        const reaction=threads.first().getByRole('button',{name:new RegExp('^Reazione '+emoji+' '+n)});
        const badge=reaction.getByTestId('live-message-reaction-count');
        assert.equal(await badge.textContent(),n);
        assert.equal(await badge.evaluate(e=>getComputedStyle(e).position),'absolute');
      }
      assert.equal(await threads.first().getByRole('button',{name:/^Reazione 😍/}).getByTestId('live-message-reaction-count').count(),0);
      const selected=threads.first().getByRole('button',{name:/^Reazione ❤️ 2/});
      assert.equal(await selected.getAttribute('aria-pressed'),'true');
      const style=await selected.evaluate(e=>{
        const s=getComputedStyle(e,'::before');
        return {border:s.borderTopWidth,background:s.backgroundColor,minHeight:getComputedStyle(e).minHeight};
      });
      assert.equal(style.border,'0px','Selected message reaction must not have a frame');
      assert.notEqual(style.background,'rgba(0, 0, 0, 0)','Selection still has a soft fill');
      assert.equal(style.minHeight,'44px','Tap target stays accessible');
      const report=threads.first().getByRole('button',{name:'Chi ha reagito',exact:true});
      const reportDialog=page.getByRole('dialog',{name:'Chi ha reagito'});
      const thread=threads.first();
      const longMessage=thread.locator('p').filter({hasText:/^Primo testo/});
      const preview=await longMessage.textContent();
      assert.ok(preview.endsWith('…') && preview.length<=73,'Visible message preview stays short');
      await thread.getByRole('button',{name:'Leggi tutto',exact:true}).click();
      assert.equal(await longMessage.textContent(),"Primo testo con abbastanza parole per verificare che prima di leggere tutto si veda un estratto breve e che l’intero messaggio rimanga comunque disponibile senza alterare la posizione delle azioni.");
      await thread.getByRole('button',{name:'Mostra meno',exact:true}).click();
      const reply=thread.getByRole('button',{name:'Rispondi',exact:true}).first();
      assert.equal((await reply.textContent()).trim(),'','Reply is icon-only');
      assert.ok((await reply.boundingBox()).width>=44,'Reply retains a touch target');
      if(!guest){
        assert.equal((await report.textContent()).trim(),'','Reaction report is icon-only');
        const textBox=await longMessage.boundingBox(), reportBox=await report.boundingBox();
        assert.ok(textBox.y>=reportBox.y+reportBox.height,'Actions are above, not next to the body');
        assert.ok(textBox.x+textBox.width>reportBox.x+reportBox.width,'Text spans the actions column');
      }
      if(!guest){
        await report.click();
        await reportDialog.getByText('Persona cuore',{exact:true}).waitFor();
        await reportDialog.getByRole('button',{name:'Mostra 😂, 1',exact:true}).click();
        await reportDialog.getByText('Persona risata',{exact:true}).waitFor();
        assert.equal(await reportDialog.getByText('Persona cuore',{exact:true}).count(),0);
        await reportDialog.getByRole('button',{name:'Chiudi elenco reazioni'}).click();
        await threads.first().getByLabel('Opzioni messaggio',{exact:true}).first().click();
        await threads.first().getByRole('button',{name:'Nascondi',exact:true}).first().waitFor();
        await threads.first().getByLabel('Opzioni messaggio',{exact:true}).first().click();
      }else{
        assert.equal(await report.count(),0);
        await selected.click();
        assert.equal(await reportDialog.count(),0);
      }
      await order.click();
      await threads.first().getByText('Secondo ospite',{exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth===document.documentElement.clientWidth),true);
      if(mode==='copilot'){await ctx.close();continue;}
      await page.getByTestId('live-tab-diario').click();
      const entry=id=>page.locator(`[data-update-id="${id}"]`);
      if(guest){
        assert.equal(await page.getByRole('button',{name:'Modifica didascalia',exact:true}).count(),0);
        assert.equal(await page.getByRole('button',{name:'Modifica posizione',exact:true}).count(),0);
      }else{
        for(const [id,caption] of [['fixture-photo','Foto corretta'],['fixture-card','Card corretta']]){
          const row=entry(id);
          await row.locator('summary').click();
          await row.getByRole('button',{name:'Modifica didascalia',exact:true}).click();
          await row.getByRole('textbox',{name:'Didascalia pubblica'}).fill(caption);
          await row.getByRole('button',{name:'Salva didascalia'}).click();
          await row.getByText(caption,{exact:true}).waitFor();
        }
        assert.equal(await entry('fixture-card').getByLabel('Aggiungi foto alla card LIVE').count(),1);
        assert.equal(await entry('fixture-private').getByRole('button',{name:'Modifica didascalia',exact:true}).count(),0);
        const photo=entry('fixture-photo');
        await photo.getByRole('button',{name:'Modifica posizione'}).click();
        const place=photo.getByRole('textbox',{name:'Posizione pubblica'});
        assert.equal(await place.inputValue(),'Posizione vecchia');
        await place.fill('Porto di prova');
        await photo.getByRole('button',{name:'Salva posizione'}).click();
        await photo.getByText('⌖ Porto di prova',{exact:true}).waitFor();
        await photo.getByText('Foto corretta',{exact:true}).waitFor();
        await photo.getByRole('button',{name:'Modifica posizione'}).click();
        await place.fill('');
        await photo.getByRole('button',{name:'Salva posizione'}).click();
        await photo.getByText('⌖ Porto di prova',{exact:true}).waitFor({state:'hidden'});
        await page.getByTestId('live-tab-foto').click();
        const bytes=Buffer.from(await page.evaluate(()=>document.createElement('canvas').toDataURL('image/jpeg').split(',')[1]),'base64');
        await page.getByTestId('live-section-photos').locator('input[type=file]').setInputFiles([
          {name:'originale.jpg',mimeType:'image/jpeg',buffer:taggedJpeg(bytes)},
          {name:'senza-gps.jpg',mimeType:'image/jpeg',buffer:bytes},
        ]);
        const suggested=page.getByRole('textbox',{name:'Località pubblica: originale.jpg'});
        await page.waitForFunction(()=>document.querySelector('[aria-label="Località pubblica: originale.jpg"]')?.value==='Wellington');
        assert.equal(await suggested.inputValue(),'Wellington');
        assert.equal(await page.getByRole('textbox',{name:'Località pubblica: senza-gps.jpg'}).inputValue(),'');
        await suggested.fill('Wellington, NZ');
        await page.getByRole('button',{name:'Pubblica nel LIVE',exact:true}).click();
        await page.waitForFunction(()=>window.savedPlaces?.length===2);
        assert.deepEqual(await page.evaluate(()=>window.savedPlaces),['Wellington, NZ','']);

      }
      await ctx.close();
    }
    console.log('PASS ordine dei gruppi e risposte, numeri sulle emoji, modifica in loco, ruoli e layout mobile');
  } finally {
    await browser?.close();
    await server?.close();
    await fs.rm(dir,{recursive:true,force:true});
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
