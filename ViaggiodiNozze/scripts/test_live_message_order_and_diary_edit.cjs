const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium, devices } = require('playwright');
const root = path.resolve(__dirname, '..');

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
liveService.getReactionNames = async (_trip, _id, emoji, _count, target) => ({names:target==='message'?[{name:emoji==='❤️'?'Persona cuore':'Persona risata',source:'fixture'}]:[],truncated:false});
import {sharedCardText,livePhotoCaptionText} from '../src/utils/liveSharedCards';
import '../src/index.css';
const noop = ()=>{};
const messages=[
{id:'d1_'+ '1'.repeat(32),authorName:'Primo ospite',message:'Primo testo',createdAt:100,reactionCounts:{'❤️':2,'😂':1}},
{id:'d1_'+ '2'.repeat(32),authorName:'Secondo ospite',message:'Secondo testo',createdAt:200},
{id:'d1_'+ '3'.repeat(32),authorName:'Risposta',message:'Risposta nel suo gruppo',createdAt:300,replyToId:'d1_'+ '1'.repeat(32)}
];
function Fixture(){
const external=location.search.includes('guest');
const [updates,set]=useState([
{id:'fixture-photo',title:'Foto in Diario',text:livePhotoCaptionText('Didascalia originale'),photoUrl:'https://fixture.invalid/photo.jpg',timestamp:900,publicSchemaVersion:2},
{id:'fixture-card',title:'Check-in: Post storico',text:'Aggiornamento dal diario di viaggio',timestamp:800,publicSchemaVersion:2},
{id:'fixture-private',title:'Check-in: non pubblicato',text:'Aggiornamento dal diario di viaggio',timestamp:700,publicSchemaVersion:1}
]);
const write = (update,text) => {set(prev=>prev.map(row=>row.id===update.id?{...row,text}:row));return text;};
return <Live isExternal={external} isOwner={!external} canPublish={!external} activeTripId="fixture-actions" online
  location={null} realLocation={null} tileGrid={[]} mapSearchUrl="" deviceLabel={external?'Ospite':'Organizzatore'}
  statusMessage="" updates={updates} guestMessages={messages} reactions={{[messages[0].id]:"❤️"}} onReaction={noop} onTileError={noop}
  onShare={noop} onSendGuestMessage={noop} onModerateGuestMessage={noop}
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
    for(const guest of [false,true]){
      const ctx=await browser.newContext({...devices['iPhone 13 mini'],serviceWorkers:'block'});
      await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin ? r.continue() : r.abort());
      const page=await ctx.newPage();
      await page.goto(origin+'/'+path.basename(dir)+'/'+(guest?'?guest':''),{waitUntil:'domcontentloaded'});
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
      await page.getByTestId('live-tab-diario').click();
      const entry=id=>page.locator(`[data-update-id="${id}"]`);
      if(guest){
        assert.equal(await page.getByRole('button',{name:'Modifica didascalia',exact:true}).count(),0);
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
