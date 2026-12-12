const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit, devices } = require('playwright');
const root = path.resolve(__dirname, '..');

(async () => {
  const { createServer } = await import('vite');
  const dir = fs.mkdtempSync(path.join(root, 'qa-photo-comments-'));
  let browser, server;
  try {
    fs.writeFileSync(path.join(dir, 'index.html'), '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><div id="root"></div><script type="module" src="./entry.tsx"></script>');
    fs.writeFileSync(path.join(dir, 'entry.tsx'), `
import React from 'react';
import {createRoot} from 'react-dom/client';
import LiveEditorialExperience from '../src/views/altro/LiveEditorialExperience';
import '../src/index.css';
const params=new URLSearchParams(location.search);
const guest=params.has('guest'), readonly=params.has('readonly');
const noop=()=>{}, t=Date.now();
const updates=[{id:'p1',title:'Prima',photoUrl:'/fixture-first.svg',timestamp:t},{id:'p2',title:'Seconda',photoUrl:'/fixture-second.svg',timestamp:t-1000}];
const photoComments={p1:[{id:'c1',photoId:'p1',authorName:'Amica',text:'Che bella!',createdAt:t}]};
window.commentCalls=[];window.reactionCalls=[];
createRoot(document.getElementById('root')!).render(<LiveEditorialExperience isExternal={guest} activeTripId="qa-photo-comments"
location={null} realLocation={null} remoteGpsLocation={null} lastKnownLocation={null} mapSearchUrl="#map" gpsError={null}
isDetectingGps={false} canControlGps={false} deviceLabel="Owner" nowMs={t}
statusMessage="" statusUpdatedAt="" canPublish={!guest} isEditingStatus={false} tempStatus=""
onTempStatusChange={noop} onToggleStatusEdit={noop} onSaveStatus={noop} liveTextMessage="" onLiveTextChange={noop}
onSendMessage={noop} isSendingMessage={false} messageError={null} messageSuccess={null}
updates={updates} reactions={{}} organizerReactionName={guest ? undefined : 'Organizzatore test'}
onReaction={(...args)=>window.reactionCalls.push(args)} onShare={noop} copiedLink={false} online
photoComments={photoComments} onAddPhotoComment={readonly ? undefined : async (...args)=>window.commentCalls.push(args)}
/>);
`);
    server = await createServer({root,define:{'import.meta.env.VITE_FIREBASE_PROJECT_ID':JSON.stringify('demo-photo-comments'),'import.meta.env.VITE_FIREBASE_API_KEY':JSON.stringify('demo-key')},server:{host:'127.0.0.1',port:0}});
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser = process.env.TEST_WEBKIT === '1' ? await webkit.launch() :
      await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,args:['--no-sandbox']});
    for (const [mode,width,height] of [['owner',320,568],['guest',393,852],['guest&readonly',375,667]]) {
      const context=await browser.newContext({...devices['iPhone 15'],viewport:{width,height},serviceWorkers:'block'});
      await context.route('**/*', r=>new URL(r.request().url()).origin===origin ? r.continue() : r.abort());
      await context.route('**/fixture-*.svg',r=>r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="300" height="500"><rect width="300" height="500" fill="#abc"/></svg>'}));
      await context.addInitScript(()=>{
        const vv=new EventTarget();
        vv.height=window.innerHeight;vv.scale=1;vv.offsetTop=0;
        Object.defineProperty(window,'visualViewport',{configurable:true,value:vv});
        window.fakeKeyboard=(height,top=0)=>{vv.height=height;vv.offsetTop=top;vv.dispatchEvent(new Event('resize'));};
      });
      const p=await context.newPage(); p.setDefaultTimeout(7500);
      await p.goto(origin+'/'+path.basename(dir)+'/?'+mode);
      await p.getByTestId('live-tab-foto').click();
      await p.getByTestId('live-open-gallery-btn').click();
      const dlg=p.getByRole('dialog',{name:'Foto a schermo intero'});
      const open=dlg.getByRole('button',{name:/Commenta/});
      const panel=dlg.getByTestId('live-photo-comments-panel');
      const reactions=dlg.getByRole('button',{name:'Reazioni alla foto'});
      assert.equal(await panel.count(),0);
      if (mode.includes('readonly')) {
        assert.equal(await open.count(),0,'No callback must mean no comment control');
        await reactions.click();
        await dlg.getByRole('button',{name:'Reazione ❤️'}).waitFor();
        await context.close();
        continue;
      }
      await open.click();
      const field=dlg.getByRole('textbox',{name:'Scrivi un commento'});
      if(mode==='guest') {
        const name=dlg.getByRole('textbox',{name:'Il tuo nome'});
        assert.ok(await name.evaluate(e=>document.activeElement===e));
        await name.fill('Ospite test');
        await field.focus();
      } else {
        assert.ok(await field.evaluate(e=>document.activeElement===e));
        assert.equal(await dlg.getByRole('textbox',{name:'Il tuo nome'}).count(),0);
      }
      assert.equal(await panel.getByText('Che bella!').count(),1);
      await p.evaluate(()=>window.fakeKeyboard(360,12));
      const submit=dlg.getByRole('button',{name:'Invia',exact:true});
      const box=await submit.boundingBox();
      assert.ok(box && box.y+box.height<=373,'Send button must fit above the simulated keyboard');
      await field.fill('Bozza uno');
      await field.press('ArrowLeft');
      assert.match(await dlg.innerText(),/1 \/ 2/);
      await p.evaluate(()=>window.fakeKeyboard(window.innerHeight));
      await dlg.getByRole('button',{name:'Foto successiva'}).click();
      await open.click();
      assert.equal(await field.inputValue(),'','Drafts must not bleed between photos');
      await dlg.getByRole('button',{name:'Foto precedente'}).click();
      await open.click();
      assert.equal(await field.inputValue(),'Bozza uno');
      await panel.getByRole('button',{name:'Rispondi',exact:true}).click();
      await dlg.getByTestId('live-photo-reply-preview').waitFor();
      await submit.click();
      const calls=await p.evaluate(()=>window.commentCalls);
      assert.equal(calls.length,1);
      assert.deepEqual(calls[0].slice(0,3),['p1',mode==='owner'?'Organizzatore test':'Ospite test','Bozza uno']);
      assert.equal(calls[0][3].id,'c1');
      await reactions.click();
      assert.equal(await panel.count(),0);
      await dlg.getByRole('button',{name:/Reazione ❤️/}).click();
      assert.equal((await p.evaluate(()=>window.reactionCalls))[0][0],'p1');
      await dlg.getByRole('button',{name:'Chiudi',exact:true}).click();
      await p.evaluate(()=>window.dispatchEvent(new CustomEvent('hounigo_live_deeplink',{detail:{photoId:'p1',commentId:'c1'}})));
      await dlg.locator('#live-comment-c1').waitFor();
      await p.waitForFunction(()=>document.querySelector('#live-comment-c1')?.className.includes('ring-2'));
      await context.close();
    }
    console.log('PASS photo composer: compact mobile layout, keyboard focus and fit, drafts scoped, reply, emoji, deep link, readonly');
  } finally {
    await browser?.close();
    await server?.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
