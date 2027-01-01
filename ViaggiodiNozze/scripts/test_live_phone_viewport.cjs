const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit, devices } = require('playwright');
const root = path.resolve(__dirname, '..');

(async () => {
  const {createServer}=await import('vite');
  const dir=fs.mkdtempSync(path.join(root,'qa-live-phone-'));
  let browser,server;
  try {
    fs.writeFileSync(path.join(dir,'index.html'),'<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><div id="root"></div><script type="module" src="./entry.tsx"></script>');
    fs.writeFileSync(path.join(dir,'entry.tsx'),`
import React from 'react';
import {createRoot} from 'react-dom/client';
import LiveEditorialExperience from '../src/views/altro/LiveEditorialExperience';
import NavBar from '../src/components/NavBar';
import LiveVisitPrivacy from '../src/components/common/LiveVisitPrivacy';
import '../src/index.css';
import {liveService} from '../src/services/liveService';
import {blocksMainNavigationSwipe} from '../src/utils/mainNavigation';
const guest=location.search.includes('guest');
const flightSoon=location.search.includes('flight-soon');
const noop=()=>{};
window.navigationCalls=[];window.moderationCalls=[]; window.messageRequests=[]; window.reactionRequests=[]; window.reportRequests=[];
window.blocksMainNavigationSwipe=blocksMainNavigationSwipe;
liveService.getReactionNames=async (...args)=>{window.reportRequests.push(args.slice(0,5));if(window.failReactionReport){window.failReactionReport=false;throw new Error('Il LIVE non ha risposto in tempo. Riprova.');}return {names:[{name:'Ospite test',source:'declared'}],truncated:false};};
const now=Date.now();
const updates=Array.from({length:9},(_,i)=>({id:'m'+i,title:'Ricordo fittizio '+i,text:'Riga di prova. '.repeat(11),timestamp:now-i*1000}));
function Shell() {
const [zoom, setZoom] = React.useState(12);
return <LiveEditorialExperience isExternal={guest} guestFooter={guest ? <LiveVisitPrivacy tripId="qa-screen" excluded={false} /> : undefined} activeTripId="qa-screen" location={null} realLocation={null}
  galleryPhotos={[
    {id:'preview-a',url:'/mock-map-visible.svg?zoom=photo-a',caption:'Anteprima prima foto',timestamp:now},
    {id:'preview-b',url:'/mock-map-visible.svg?zoom=photo-b',caption:'Anteprima seconda foto',timestamp:now-1000}
  ]}
  remoteGpsLocation={{coords:{lat:-41.3,lng:174.8},city:'Wellington',status:'active',updatedAt:new Date(now)}}
  lastKnownLocation={null} mapCenterMode="both" mapSearchUrl="#map" tileGrid={{tiles:[
    {key:'tile0-'+zoom,url:'/mock-map-broken.svg'},
    {key:'tile1-'+zoom,url:'/mock-map-visible.svg?zoom='+zoom},
  ],pixelOffset:{x:0,y:0}}} mapZoom={zoom} onChangeMapZoom={step=>setZoom(z=>Math.max(2,Math.min(16,z+step)))} gpsError={null} isDetectingGps={false} canControlGps={false} deviceLabel="Owner" nowMs={now}
  statusMessage="Aggiornamento sintetico" statusTimestamp={now-10000} statusUpdatedAt="" canPublish={!guest} isEditingStatus={false} tempStatus=""
  onTempStatusChange={noop} onToggleStatusEdit={noop} onSaveStatus={noop} liveTextMessage="" onLiveTextChange={noop} onSendMessage={noop} isSendingMessage={false} messageError={null} messageSuccess={null}
  updates={updates.map((row,i)=>i===0?{...row,reactionCounts:{'❤️':2,'😍':42,'😂':7,'👋':104}}:row)} onDeleteUpdate={noop} reactions={{}} organizerReactionName={guest ? undefined : "Organizzatore test"} onReaction={(...args)=>{window.reactionRequests.push(args);}} onShare={noop} copiedLink={false} online
  isOwner={!guest} isGpsHolder={!guest} onModerateGuestMessage={(...args)=>{window.moderationCalls.push(args);}}
  onSendGuestMessage={async (...args)=>{window.messageRequests.push(args);}}
  guestMessages={[
    {id:'d1_'+ 'a'.repeat(32),authorName:'Amico',message:'Che bei posti!',createdAt:now+1000,reactionCounts:{'❤️':1}},
    {id:'d1_'+ 'b'.repeat(32),authorName:'Organizzatore',message:'Grazie!',createdAt:now,replyToId:'d1_'+ 'a'.repeat(32)},
    ...updates.map(x=>({id:x.id,authorName:'Amico',message:x.text,createdAt:x.timestamp})),
  ]}
  nextImportantTransport={{id:'test-transport',type:flightSoon?'volo':'traghetto',typeLabel:flightSoon?'Volo':'Traghetto',icon:flightSoon?'✈️':'⛴️',fromLabel:'Wellington',toLabel:'Picton',routeLabel:'Wellington → Picton',date:'2026-12-06',dateLabel:'6 dic',departureTime:'14:00',timeZone:'Pacific/Auckland',departureUtcMs:now+(flightSoon?15*60000:36*3600000),serviceNumber:'TEST123'}} />;
}
const shell=<Shell/>;
createRoot(document.getElementById('root')!).render(guest
  ? <div className="app-safe-shell live-guest-shell min-h-screen flex flex-col items-center"><header className="app-mobile-header live-guest-brand pb-2">HouniGo LIVE duplicato</header><main className="live-guest-workspace w-full md:max-w-2xl lg:max-w-7xl mx-auto flex flex-1 flex-col md:px-4 lg:px-8 pt-1 pb-10">{shell}</main></div>
  : <div className="app-safe-shell flex flex-col min-h-screen overflow-x-clip"><div className="flex-1 min-h-screen flex flex-col"><div data-main-scroll-container="true" className="flex-1 flex flex-col min-h-[100svh]"><header className="app-mobile-header sticky top-0 pb-1.5"><button className="min-h-11">HouniGo</button></header><main className="app-workspace flex-1 py-3 pb-24"><div>{shell}</div></main><NavBar activeTab="mappa" onTabChange={section=>window.navigationCalls.push(section)} onOpenCategorie={()=>window.navigationCalls.push("aggiungi")} onOpenSmartInsert={()=>window.navigationCalls.push("ai")}/></div></div></div>);
`);
    server=await createServer({root,define:{'import.meta.env.VITE_FIREBASE_PROJECT_ID':JSON.stringify('demo-phone-layout'),'import.meta.env.VITE_FIREBASE_API_KEY':JSON.stringify('demo-key')},server:{host:'127.0.0.1',port:0}});
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser=process.env.TEST_WEBKIT==='1' ? await webkit.launch() : await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,args:['--no-sandbox']});
    for(const [w,h,guest] of [[393,852,true],[375,667,true],[320,568,true],[393,852,false],[375,667,false],[320,568,false]]){
      const ctx=await browser.newContext({...devices['iPhone 15'],viewport:{width:w,height:h},serviceWorkers:'block'});
      await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
      await ctx.route('**/mock-map-broken.svg',r=>r.abort());
      let tilesAvailable = !(guest && w===393);
      await ctx.route('**/mock-map-visible.svg?zoom=*',r=>!tilesAvailable?r.abort():r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#ddd"/></svg>'}));
      await ctx.addInitScript(()=>{
        const vv=new EventTarget();
        vv.height=window.innerHeight;vv.scale=1;vv.offsetTop=0;
        Object.defineProperty(window,'visualViewport',{configurable:true,value:vv});
        window.fakeKeyboard=height=>{vv.height=height;vv.dispatchEvent(new Event('resize'));};
      });
      const p=await ctx.newPage();p.setDefaultTimeout(7500);
      await p.goto(origin+'/'+path.basename(dir)+'/'+(guest?'?guest':'')); 
      await p.getByTestId('live-tab-mappa').waitFor();
      await p.addStyleTag({content:':root {--app-safe-top: '+(h>=800?54:20)+'px; --app-safe-bottom: '+(h>=800?34:0)+'px;}'});
      await p.getByTestId('live-tab-panel').waitFor();
      await p.getByTestId('live-next-transport-card').waitFor();
      assert.equal(await p.getByTestId('live-departure-soon').count(),0,'Distant departures are not emphasized');
      await p.waitForFunction(()=>getComputedStyle(document.querySelector('[data-testid="live-tab-panel"]')).overflowY==='auto');
      if(!guest) await p.waitForFunction(()=>{
        const footer=document.querySelector('.app-bottom-nav');
        const shell=document.querySelector('.app-safe-shell');
        return Number.parseInt(shell.style.getPropertyValue('--live-app-nav-height'))===Math.ceil(footer.getBoundingClientRect().height);
      });
      if(!tilesAvailable) {
        const retry=p.getByRole('button',{name:'Riprova mappa'});
        await retry.waitFor();
        await p.getByTestId('live-map-summary').getByRole('link',{name:/Apri mappa/}).waitFor();
        tilesAvailable=true;
        await retry.click();
      }
      await p.waitForFunction(()=>document.querySelector('[src^="/mock-map-visible.svg?zoom="]')?.naturalWidth > 0);
      assert.equal(await p.getByTestId('live-map-empty-state').count(),0,'One failed tile must not hide the map');
      assert.equal(await p.getByTestId('live-map-canvas').getByRole('link',{name:/Apri mappa/}).count(),0,'Location summary must not overlay the map');
      await p.getByTestId('live-map-summary').getByRole('link',{name:/Apri mappa/}).waitFor();
      const fit=await p.evaluate(()=>{
        const box=s=>document.querySelector(s)?.getBoundingClientRect();
        const panel=box('[data-testid="live-tab-panel"]');
        const tabs=box('[role="tablist"]');
        const map=box('.live-phone-map');
        const next=box('[data-testid="live-next-transport-card"]');
        const bottom=box('.app-bottom-nav');
        const workspace=document.querySelector('.app-workspace');
        const rootShell=document.querySelector('.app-safe-shell');
        return {panel:panel.bottom,tabs:tabs.top,tabsBottom:tabs.bottom,map:map?.bottom,next:next?.bottom,viewport:innerHeight,
          bodyHeight:document.documentElement.scrollHeight,scrollWidth:document.documentElement.scrollWidth,bottom:bottom?.top,
          workspaceBottom:workspace&&workspace.getBoundingClientRect().bottom,workspacePad:workspace&&getComputedStyle(workspace).paddingBottom,
          navVar:rootShell.style.getPropertyValue('--live-app-nav-height'),
          onlyPanel:document.querySelector('[data-testid="live-tab-panel"]').scrollHeight,
          guestTitle:document.querySelector('.live-guest-brand')&&getComputedStyle(document.querySelector('.live-guest-brand')).display};
      });
      assert.ok(fit.map<=fit.panel+1,JSON.stringify({w,h,guest,fit}));
      assert.ok(fit.next<=fit.onlyPanel+fit.tabsBottom+1,JSON.stringify({w,h,guest,fit}));
      assert.ok(fit.panel<=(fit.bottom??h)+1,JSON.stringify({w,h,guest,fit}));
      assert.equal(fit.bodyHeight,h);
      assert.ok(fit.scrollWidth<=w);
      if(guest)assert.equal(fit.guestTitle,'none');
      const canvas=p.getByTestId('live-map-canvas');
      assert.equal(await canvas.evaluate(node=>window.blocksMainNavigationSwipe(node)),true,'LIVE map swipes never navigate the organizer workspace');
      assert.equal(await p.getByTestId('live-section-header').evaluate(node=>window.blocksMainNavigationSwipe(node)),true,'Whole LIVE prevents accidental outer navigation');
      assert.equal(await p.evaluate(()=>window.blocksMainNavigationSwipe(document.body)),false,'Outside LIVE, swipe handling is unchanged');
      if(w===393 && process.env.TEST_WEBKIT!=='1') {
        // Use the browser input pipeline (move/scroll/gesture arbitration), not dispatchEvent.
        const input=await ctx.newCDPSession(p);
        const drag=async (x,y,dx,dy)=>{
          await input.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y,id:0}]});
          for(let i=1;i<=5;i++) await input.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+dx*i/5,y:y+dy*i/5,id:0}]});
          await input.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        };
        const mapPos=await canvas.boundingBox();
        await drag(mapPos.x+mapPos.width/2,mapPos.y+55,-100,4);
        assert.equal(await p.getByTestId('live-tab-mappa').getAttribute('aria-selected'),'true','Dragging the map must not change tab');
        const tabsPos=await p.getByRole('tablist').boundingBox();
        await drag(tabsPos.x+tabsPos.width/2,tabsPos.y+tabsPos.height/2,-52,5);
        await p.waitForFunction(()=>document.querySelector('[data-testid="live-tab-foto"]')?.getAttribute('aria-selected')==='true',null,{timeout:1600});
        const hero=p.getByTestId('live-latest-photo-trigger');
        await hero.getByRole('img',{name:'Anteprima prima foto'}).waitFor();
        const heroPos=await hero.boundingBox();
        await drag(heroPos.x+heroPos.width*.65,heroPos.y+heroPos.height*.45,-90,4);
        await hero.getByRole('img',{name:'Anteprima seconda foto'}).waitFor();
        assert.equal(await p.getByTestId('live-tab-foto').getAttribute('aria-selected'),'true','Preview swipes stay in Photos');
        assert.equal(await p.getByRole('dialog',{name:'Foto a schermo intero'}).count(),0,'A swipe must not be interpreted as a tap');
        await drag(heroPos.x+heroPos.width*.35,heroPos.y+heroPos.height*.45,90,4);
        await hero.getByRole('img',{name:'Anteprima prima foto'}).waitFor();
        const photoPos=await p.getByTestId('live-section-photos').boundingBox();
        await drag(photoPos.x+photoPos.width/2,photoPos.y+30,-100,12);
        await p.waitForFunction(()=>document.querySelector('[data-testid="live-tab-diario"]')?.getAttribute('aria-selected')==='true',null,{timeout:1600});
        const diaryPos=await p.getByTestId('live-section-diary').boundingBox();
        await drag(diaryPos.x+diaryPos.width/2,Math.min(diaryPos.y+150,630),12,-100);
        assert.equal(await p.getByTestId('live-tab-diario').getAttribute('aria-selected'),'true','Scrolling the diary is not a tab gesture');
        await p.getByTestId('live-tab-mappa').click();
        await input.detach();
      }
      const plus=canvas.getByRole('button',{name:'Ingrandisci mappa'});
      const minus=canvas.getByRole('button',{name:'Riduci mappa'});
      await plus.tap();
      await canvas.locator('[src$="zoom=13"]').waitFor();
      await minus.tap();
      await canvas.locator('[src$="zoom=12"]').waitFor();
      const bounds=await plus.boundingBox();
      assert.ok(bounds.width>=44 && bounds.height>=44,'Zoom keeps a phone-sized touch target');
      if(w===393) {
        for(let z=12; z<16; z++) await plus.tap();
        assert.equal(await plus.isDisabled(),true);
        await minus.tap();
        await canvas.locator('[src$="zoom=15"]').waitFor();
      }
      const detail=p.getByRole('button',{name:guest?/Dettagli del LIVE/:/Controlli GPS e dettagli/});
      await detail.click();
      assert.equal(await detail.getAttribute('aria-expanded'),'true');
      if(guest) {
        assert.equal(await p.getByText('Cosa vedono gli ospiti',{exact:true}).count(),0,'Do not repeat the organizer-only disclosure to guests');
        await p.getByText('Privacy posizione',{exact:true}).waitFor();
      } else await p.getByText('Cosa vedono gli ospiti',{exact:true}).waitFor();
      await p.getByTestId('live-tab-diario').click();
      const atDiaryOpen=await p.getByRole('tablist').boundingBox();
      assert.ok(atDiaryOpen.y < fit.tabs,'Diary uses its own shorter header');
      const diaryCount = p.getByTestId('live-section-diary').getByRole('button',{name:/^Reazione ❤️ 2/});
      const diaryRow = p.locator('.live-diary-actions-bar').filter({has:p.getByRole('button',{name:/^Reazione ❤️ 2/})});
      await diaryCount.waitFor();
      assert.equal(await diaryRow.locator('button.live-diary-reaction').count(),4);
      const pills=await diaryRow.locator('button.live-diary-reaction').evaluateAll(els=>els.map(el=>{const box=el.getBoundingClientRect();return [box.top,box.width,box.height];}));
      assert.ok(pills.every(([top,width,height])=>Math.abs(top-pills[0][0])<1&&width>=44&&height>=44));
      assert.ok(await diaryRow.evaluate(el=>el.scrollWidth<=el.clientWidth));
      const diaryActions=diaryRow.getByText('Azioni',{exact:false}).first();
      if(guest) {
        assert.equal(await diaryRow.getByTestId('live-diary-actions').count(),0);
      } else {
        const actionBox=await diaryActions.boundingBox();
        assert.ok(Math.abs(actionBox.y-pills[0][0])<1,'Closed reactions and Actions share one row even at 320px');
        await diaryActions.click();
        await diaryRow.getByRole('button',{name:'Vedi chi ha reagito ❤️, 2'}).click();
        const diaryReport=p.getByRole('dialog',{name:'Chi ha reagito'});
        await diaryReport.getByText('Ospite test',{exact:true}).waitFor();
        await diaryReport.getByRole('button',{name:'Chiudi elenco reazioni'}).click();
        await diaryActions.click();
        await p.evaluate(()=>{window.reportRequests=[];});
      }
      const pane=p.getByTestId('live-tab-panel');
      await pane.evaluate(el=>el.scrollTop=10000);
      assert.ok(await pane.evaluate(el=>el.scrollTop)>0);
      const tabs=await p.getByRole('tablist').boundingBox();
      assert.ok(Math.abs(tabs.y-atDiaryOpen.y)<1,'Tab strip stays fixed when diary content scrolls');
      assert.equal(await p.evaluate(()=>window.scrollY),0);
      await p.getByTestId('live-tab-messaggi').click();
      assert.equal(await pane.evaluate(el=>el.scrollTop),0,'New tab starts at its first content');
      await p.waitForFunction(()=>{const n=document.querySelector('[role="tablist"]');const a=n?.querySelector('.hounigo-menu-indicator'),b=n?.querySelector('[aria-selected="true"]');if(!a||!b)return false;const x=a.getBoundingClientRect(),y=b.getBoundingClientRect();return Math.abs(x.x-y.x)<1.5&&Math.abs(x.y-y.y)<1.5&&Math.abs(x.width-y.width)<1.5;});
      assert.equal(await p.getByRole('tablist').getAttribute('data-menu-indicator-ready'),'true');
      assert.equal(await p.getByRole('tablist').getAttribute('data-menu-glide'),'true','Normal LIVE tab switch glides');
      await p.emulateMedia({reducedMotion:'reduce'});
      await p.getByTestId('live-tab-diario').click();
      assert.equal(await p.getByRole('tablist').getAttribute('data-menu-glide'),'false');
      assert.equal(await pane.getAttribute('data-nav-reveal'),null);
      await p.getByTestId('live-tab-messaggi').click();
      await p.emulateMedia({reducedMotion:'no-preference'});

      const thread = p.getByTestId('live-message-thread').first();
      await thread.waitFor();
      const reaction=thread.getByRole('button',{name:/^(Vedi chi ha reagito|Reazione) ❤️/}).first();
      const reply=thread.getByRole('button',{name:'Rispondi',exact:true}).first();
      const visualReaction = thread.locator('button.live-message-reaction').first();
      const reactionSizes = await visualReaction.evaluate(el=>{
        const target = el.getBoundingClientRect();
        const art = getComputedStyle(el, '::before');
        return {height:target.height,width:target.width,verticalInset:Number.parseFloat(art.top)+Number.parseFloat(art.bottom)};
      });
      assert.ok(reactionSizes.height>=44 && reactionSizes.width>=44,'The reaction is still easy to tap');
      assert.ok(reactionSizes.height-reactionSizes.verticalInset<=30,'The visible reaction outline is compact');
      if (!guest && w>=375) {
        const [reactionBox,replyBox,threadBox]=await Promise.all([reaction.boundingBox(),reply.boundingBox(),thread.boundingBox()]);
        console.log('Compact Messages',w,'two-message thread height =',threadBox.height);
        assert.ok(Math.abs(reactionBox.y-replyBox.y)<1,'Reply and reactions fit on the same row');
        assert.ok(threadBox.height<216,'Thread with one short reply takes under 216px');
        await reply.click();
        await p.getByTestId('live-guest-reply-preview').getByText('Risposta a Amico').waitFor();
        const inline=thread.getByTestId('live-inline-reply');
        assert.equal(await inline.count(),1);
        assert.equal(await inline.getByText('Come Organizzatore test').count(),1);
        assert.equal(await reply.evaluate(el=>window.blocksMainNavigationSwipe(el)),true);
        await inline.getByRole('textbox',{name:'Messaggio'}).fill('Risposta di prova');
        await p.evaluate(()=>window.fakeKeyboard(500));
        assert.equal(await p.getByTestId('live-tab-messaggi').getAttribute('aria-selected'),'true');
        await p.getByRole('button',{name:'Invia',exact:true}).click();
        await p.waitForFunction(()=>window.messageRequests.length===1);
        assert.deepEqual(await p.evaluate(()=>window.messageRequests),[['Organizzatore test','Risposta di prova',{id:'d1_'+'a'.repeat(32),authorName:'Amico',preview:'Che bei posti!'}]]);
        await p.evaluate(h=>window.fakeKeyboard(h),h);
        assert.equal(await p.getByTestId('live-tab-messaggi').getAttribute('aria-selected'),'true');
        await reaction.click();
        assert.deepEqual(await p.evaluate(()=>window.reactionRequests),[['d1_'+'a'.repeat(32),'❤️','Organizzatore test','message']]);
        assert.equal(await p.getByRole('dialog',{name:'Chi ha reagito'}).count(),0);
        await thread.getByRole('button',{name:'Chi ha reagito',exact:true}).click();
        const report=p.getByRole('dialog',{name:'Chi ha reagito'});
        await report.getByText('Ospite test',{exact:true}).waitFor();
        assert.deepEqual(await p.evaluate(()=>window.reportRequests),[['qa-screen','d1_'+'a'.repeat(32),'❤️',1,'message']]);
        await report.getByRole('button',{name:'Chiudi elenco reazioni'}).click();
        if(w===393) {
          await p.evaluate(()=>window.failReactionReport=true);
          await thread.getByRole('button',{name:'Chi ha reagito',exact:true}).click();
          await report.getByRole('alert').getByText(/non ha risposto in tempo/).waitFor();
          await report.getByRole('button',{name:'Riprova'}).click();
          await report.getByText('Ospite test',{exact:true}).waitFor();
          await report.getByRole('button',{name:'Chiudi elenco reazioni'}).click();
        }
      }
      if (guest) {
        assert.equal(await thread.getByLabel('Opzioni messaggio').count(),0);
        const footer=p.getByTestId('live-guest-footer');
        assert.equal(await pane.locator('footer').count(),1,'Privacy grows with the after-list content rather than shrinking the viewport');
        const panelBottom=await pane.boundingBox();
        assert.ok(panelBottom.y + panelBottom.height >= h - (h>=800?35:10),'Messages reach the safe bottom with no reserved footer band');
        await footer.getByText('Privacy delle visite',{exact:true}).click();
        assert.equal(await footer.getByLabel('Condividi le statistiche delle mie visite').isChecked(),false);
        await footer.getByText('Privacy delle visite',{exact:true}).click();
      } else {
        const hide = thread.getByRole('button',{name:'Nascondi',exact:true});
        assert.equal(await hide.isVisible(),false,'Moderation does not occupy space beside the text');
        await thread.getByLabel('Opzioni messaggio').first().click();
        await hide.click();
        assert.equal(await hide.isVisible(),false);
        assert.deepEqual(await p.evaluate(()=>window.moderationCalls),[['d1_'+'a'.repeat(32),'hide']]);
      }
      if(!guest && h>=800){
        await p.getByTestId('live-tab-diario').click();
        await p.getByRole('button',{name:'Nuovo ricordo'}).click();
        await p.getByPlaceholder('Racconta un momento…').focus();
        await p.evaluate(()=>window.fakeKeyboard(500));
        await p.waitForFunction(()=>document.querySelector('.app-safe-shell').getBoundingClientRect().height<=500);
        assert.equal(await p.locator('.app-bottom-nav').evaluate(x=>getComputedStyle(x).visibility),'hidden');
        await p.getByPlaceholder('Racconta un momento…').blur();
        await p.waitForFunction(()=>document.querySelector('.app-safe-shell').getBoundingClientRect().height>500);
      }
      await ctx.close();
    }
    const mini=await browser.newContext({...devices['iPhone 15'],viewport:{width:320,height:568},serviceWorkers:'block'});
    await mini.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    const mp=await mini.newPage();
    await mp.goto(origin+'/'+path.basename(dir)+'/?owner');
    const dock=mp.getByRole('navigation',{name:'Navigazione del viaggio'});
    await dock.waitFor();
    assert.deepEqual(await dock.getByRole('button').allTextContents(),['Viaggio','Aggiungi','HouniAI','Mappa','Altro']);
    assert.equal(await dock.getByRole('button',{name:'Mappa',exact:true}).getAttribute('aria-current'),'page');
    const dockLayout=await dock.evaluate(el=>{
      const pill=el.firstElementChild, box=pill.getBoundingClientRect(), style=getComputedStyle(pill);
      return {left:box.left,right:box.right,radius:parseFloat(style.borderRadius),background:style.backgroundColor,
        buttons:[...pill.querySelectorAll('button')].map(b=>{const r=b.getBoundingClientRect();return [r.width,r.height,r.left,r.right];})};
    });
    assert.ok(dockLayout.left>=8 && dockLayout.right<=312 && dockLayout.radius>50,'The dock floats on the smallest phone');
    assert.match(dockLayout.background,/^rgb\(/,'The bar itself is opaque');
    assert.ok(dockLayout.buttons.every(([w,h,l,r])=>w>=44 && h>=44 && l>=dockLayout.left && r<=dockLayout.right),'All targets fit');
    for (const label of ['Viaggio','Aggiungi','HouniAI','Mappa','Altro']) await dock.getByRole('button',{name:label,exact:true}).tap();
    assert.deepEqual(await mp.evaluate(()=>window.navigationCalls),['oggi','aggiungi','ai','mappa','altro']);
    await mini.close();
    const tablet=await browser.newPage({viewport:{width:1133,height:744}});
    await tablet.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    await tablet.goto(origin+'/'+path.basename(dir)+'/?guest&flight-soon');
    await tablet.getByTestId('live-tab-mappa').waitFor();
    await tablet.getByTestId('live-next-transport-card').waitFor();
    await tablet.getByTestId('live-departure-soon').getByText('Partenza entro 24 ore').waitFor();
    assert.equal(await tablet.getByTestId('live-tab-panel').evaluate(x=>getComputedStyle(x).display),'contents');
    assert.equal(await tablet.getByRole('button',{name:'Dettagli del LIVE'}).isVisible(),false);
    // Large public screens must not revert from a two-column map to a stretched phone layout.
    for(const [w,h] of [[768,1024],[820,1180],[1024,768],[1133,744],[1280,800],[1440,900],[1920,1080]]){
       const ctx=await browser.newContext({viewport:{width:w,height:h},hasTouch:w<1200,isMobile:false,serviceWorkers:'block'});
       await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
       await ctx.route('**/mock-map-broken.svg',r=>r.abort());
       await ctx.route('**/mock-map-visible.svg?zoom=*',r=>r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#ddd"/></svg>'}));
       const p=await ctx.newPage();p.setDefaultTimeout(12000);
       await p.goto(origin+'/'+path.basename(dir)+'/?guest&flight-soon');
       for(const [id,section] of [['mappa','position'],['foto','photos'],['diario','diary'],['messaggi','messages']]){
         await p.getByTestId('live-tab-'+id).click();
         const content=p.getByTestId('live-section-'+section);await content.waitFor();
         const fit=await p.evaluate(()=>document.documentElement.scrollWidth);
         assert.ok(fit<=w,`No horizontal overflow: ${w} ${id}`);
         const bounds=await content.boundingBox();assert.ok(bounds.x>=0&&bounds.x+bounds.width<=w+1);
         assert.equal(await p.getByTestId('live-tab-panel').evaluate(x=>getComputedStyle(x).display),'contents');
         if(w>=1024 && id==='mappa'){
           const map=await p.getByTestId('live-map-canvas').boundingBox(), transport=await p.getByTestId('live-next-transport-card').boundingBox();
           assert.ok(transport.x>=map.x+map.width && transport.y+transport.height<=h,`Transport visible beside map: ${w}x${h}`);
         }
         if(w>=1024 && id!=='mappa'){
           assert.ok(bounds.width<=769 && Math.abs(bounds.x+bounds.width/2-w/2)<3,`Readable centered column: ${w} ${id}`);
         }
         if(id==='foto'){
           const preview=p.getByTestId('live-latest-photo-trigger');
           await preview.getByRole('img',{name:'Anteprima prima foto'}).waitFor();
           await preview.click();
           const gallery=p.getByRole('dialog',{name:'Foto a schermo intero'});
           await gallery.getByRole('img',{name:'Anteprima prima foto'}).waitFor();
           await gallery.getByRole('button',{name:'Foto successiva',exact:true}).click();
           await gallery.getByRole('img',{name:'Anteprima seconda foto'}).waitFor();
           await gallery.getByRole('button',{name:'Chiudi',exact:true}).click();
           await gallery.waitFor({state:'hidden'});
         }
       }
       console.log('PASS wide guest LIVE:',w,h);
       await ctx.close();
    }
    console.log('PASS iPhone portrait Owner and Guest: map visible, transport reachable, fixed tabs, inner scrolling, safe insets, keyboard and unchanged tablet layout');
  } finally {if(browser)await browser.close();if(server)await server.close();fs.rmSync(dir,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
