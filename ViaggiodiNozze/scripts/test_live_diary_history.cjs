const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, devices } = require('playwright');
const root = path.resolve(__dirname, '..');

(async () => {
  const { createServer } = await import('vite');
  const fixture = fs.mkdtempSync(path.join(root, 'qa-live-diary-'));
  let browser, server;
  try {
    fs.writeFileSync(path.join(fixture, 'index.html'), '<div id="root"></div><script type="module" src="./entry.tsx"></script>');
    fs.writeFileSync(path.join(fixture, 'entry.tsx'), `
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import LiveEditorialExperience from '../src/views/altro/LiveEditorialExperience';
import { liveService } from '../src/services/liveService';
import '../src/index.css';
const noop = ()=>{};
function Diary() {
  const [updates,setUpdates]=useState([]),[head,setHead]=useState();
  const [photoComments,setPhotoComments]=useState({});
  const subscribeComments=(id,pages,onHistory)=>{
    if(!location.search.includes('comments')) return;
    if(id!=='gallery-7'){onHistory({hasMore:false});return;}
    const base=Array.from({length:pages===1?50:55},(_,i)=>({id:'c'+i,photoId:id,authorName:'Amica',text:'Commento finto '+i,createdAt:i}));
    if(pages>1&&window.failCommentsOnce!==false){window.failCommentsOnce=false;onHistory({hasMore:true,error:true});return;}
    setPhotoComments(old=>({...old,[id]:base}));
    onHistory({hasMore:pages===1});
  };

  useEffect(()=>liveService.subscribeToLiveUpdates('qa-diary',(rows,page)=>{setUpdates(rows);setHead(page);window.observedDiaryHead=page;},false,true),[]);
  return <LiveEditorialExperience isExternal activeTripId="qa-diary" location={null} realLocation={null}
   mapSearchUrl="" tileGrid={[]} tileLoadFailed={false} onTileError={noop} gpsError={null} isDetectingGps={false} canControlGps={false} deviceLabel="Ospite"
   statusMessage="" statusUpdatedAt="" canPublish={false} isEditingStatus={false} tempStatus="" onTempStatusChange={noop}
   onToggleStatusEdit={noop} onSaveStatus={noop} liveTextMessage="" onLiveTextChange={noop}
   onSendMessage={noop} isSendingMessage={false} messageError={null} messageSuccess={null}
   updates={updates} enableDiaryHistory diaryHead={head}
   photoComments={photoComments} onSubscribePhotoComments={subscribeComments} onAddPhotoComment={noop} reactions={{}} onReaction={noop} onShare={noop} copiedLink={false} online />;
}
createRoot(document.getElementById('root')!).render(<Diary/>);
`);
    const firestore = `
export * from 'firebase/firestore';
export const collection=(_db,...path)=>({path});
export const orderBy=(field,direction)=>({direction});
export const where=(field,op,value)=>({where:[field,value,op]});
export const and=(...parts)=>parts[1].ranges?{where:parts[0].where,ranges:parts[1].ranges}:{ranges:[parts.map(part=>part.where)]};
export const or=(...groups)=>({ranges:groups.flatMap(group=>group.ranges)});
export const limit=max=>({max});
export const startAfter=doc=>({after:doc.id});
export const query=(base,...clauses)=>Object.assign({},base,...clauses);
const reply=async(q,kind)=>{
  const result=await window.fixtureQuery(q,kind);
  if(result.missingIndex)throw Object.assign(new Error('Missing inverse index'),{code:'failed-precondition'});
  const docs=result.rows.map(({id,...data})=>({id,data:()=>data}));
  return {docs,metadata:{fromCache:false},forEach:cb=>docs.forEach(cb)};
};
export const getDocsFromServer=q=>reply(q,'older');
export const onSnapshot=(q,options,cb,error)=>{
  let listening=true;
  if(typeof options==='function'){error=cb;cb=options;}
  const kind=q.ranges?'attachments':'head';
  const emit=()=>reply(q,kind).then(value=>{if(listening)cb(value)},error);
  if(q.ranges)window.refreshFixtureAttachments=emit;
  else{window.refreshFixtureHead=emit;window.failFixtureHead=()=>{if(listening)error(new Error('Synthetic watch failure'))};}
  emit();return ()=>{listening=false}
};
`;
    server = await createServer({ root, server: { host: '127.0.0.1', port: 0, hmr: false }, plugins: [{
      name:'fake-diary-history', enforce:'pre',
      resolveId(source,importer){
        if(!importer?.startsWith(root))return null;
        if(source==='firebase/firestore')return '\0qa-diary-firestore';
        if(/^(?:\.\.\/)+firebase$/.test(source))return '\0qa-diary-firebase';
        return null;
      },
      load(id){
        if(id==='\0qa-diary-firestore')return firestore;
        if(id==='\0qa-diary-firebase')return 'export const db={}; export const auth={currentUser:{uid:"guest-synthetic",isAnonymous:true}};';
      }
    }] });
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,args:['--no-sandbox']});
    const rows=[
      {id:'old-first',title:'Messaggio più vecchio',text:'Fittizio uno',timestamp:1},
      {id:'old-delete',title:'Non visibile: eliminato',text:'Test',timestamp:2,deleted:true},
      ...Array.from({length:51},(_,i)=>({id:'photo_'+(i+6).toString(16).padStart(64,'0'), title:'Foto dal viaggio', photoUrl:origin+'/test-photo-'+i+'.jpg', timestamp:10+i})),
      ...Array.from({length:5},(_,i)=>({id:'recent-'+i,title:'Post recente '+i,text:'Test recente',timestamp:100+i})),
      {id:'recent-card',title:'Card con anteprime',text:"Card condivisa dall'itinerario",timestamp:110},
      ...Array.from({length:5},(_,i)=>({id:'attached-'+i,title:'Allegato',text:'Foto collegata alla card: recent-card',photoUrl:origin+'/attached-'+i+'.jpg',timestamp:111+i}))
    ].map(row=>({...row,publicSchemaVersion:2}));
    {
      // The public 50-row head has exactly six photos; the seventh is older.
      const photo = i => ({id:'gallery-'+i, title:'Foto '+i, photoUrl:origin+'/gallery-'+i+'.svg',
        timestamp:1000-i, publicSchemaVersion:2});
      const galleryRows = [
        ...Array.from({length:6},(_,i)=>photo(i+1)),
        ...Array.from({length:44},(_,i)=>({id:'msg-'+i,title:'Messaggio',timestamp:900-i,publicSchemaVersion:2})),
        {...photo(88),timestamp:850,publicSchemaVersion:1}, {...photo(89),timestamp:849,deleted:true},
        {...photo(7),timestamp:800}, {...photo(8),timestamp:790}
      ];
      const context=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});
      const page=await context.newPage();
      page.setDefaultTimeout(9000);
      const older=[], imageRequests=[];
      let failOnce=true;
      await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin!==origin)return route.abort();
        if(url.pathname.startsWith('/gallery-')) {
          imageRequests.push(url.pathname);
          return route.fulfill({status:200,contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>'});
        }
        return route.continue();
      });
      await page.exposeFunction('fixtureQuery',(q,kind)=>{
        assert.deepEqual(q.where,['publicSchemaVersion',2,'==']);
        if(kind==='older'){older.push(q);if(failOnce){failOnce=false;throw new Error('Temporary mobile network failure');}}
        const allowed=galleryRows.filter(row=>row.publicSchemaVersion===2);
        const offset=q.after?allowed.findIndex(row=>row.id===q.after)+1:0;
        return {rows:allowed.slice(offset,offset+q.max)};
      });
      await page.goto(origin+'/'+path.basename(fixture)+'/?comments');
      await page.getByTestId('live-tab-foto').click();
      await page.getByRole('button',{name:'Apri galleria (6+)'}).click();
      const viewer=page.getByRole('dialog',{name:'Foto a schermo intero'});
      const next=viewer.getByRole('button',{name:'Foto successiva'});
      const revealed=viewer.locator('img[data-hounigo-photo-reveal="true"]');
      await revealed.waitFor();
      assert.equal(await revealed.evaluate(el=>getComputedStyle(el).animationName),'hounigoPhotoSettle');

      for(let i=0;i<5;i++) await next.click();
      await viewer.getByText('6 / 6+',{exact:true}).waitFor();
      assert.equal(older.length,0,'No archive reads while swiping the first six photos');
      await next.click();
      await viewer.getByText('Foto non caricate. Riprova con la freccia.',{exact:true}).waitFor();
      await viewer.getByText('6 / 6+',{exact:true}).waitFor();
      await viewer.locator('img').evaluate(img=>{
        const start=new Touch({identifier:1,target:img,clientX:240,clientY:120});
        const end=new Touch({identifier:1,target:img,clientX:100,clientY:122});
        img.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,touches:[start]}));
        img.dispatchEvent(new TouchEvent('touchend',{bubbles:true,changedTouches:[end]}));
      });
      await viewer.getByText('7 / 8',{exact:true}).waitFor();
      await viewer.locator('img[src$="/gallery-7.svg"]').waitFor();
      assert.equal(older[1].after,'msg-43','Archive resumes after the public head cursor');
      assert.ok(!imageRequests.includes('/gallery-8.svg'),'Only the visible photo is fetched');
      await page.emulateMedia({reducedMotion:'reduce'});
      await page.keyboard.press('ArrowRight');
      await viewer.getByText('8 / 8',{exact:true}).waitFor();
      await revealed.waitFor();
      assert.equal(await revealed.evaluate(el=>getComputedStyle(el).animationName),'none','Reduced motion is honored for loaded photos');
      await page.emulateMedia({reducedMotion:'no-preference'});
      assert.equal(await next.isDisabled(),true);
      assert.ok(!imageRequests.some(p=>/gallery-8[89]/.test(p)),'Private and deleted photos are never loaded');
      await viewer.getByRole('button',{name:'Foto precedente'}).click();
      await viewer.getByText('7 / 8',{exact:true}).waitFor();
      await viewer.getByRole('button',{name:/Commenta/}).click();
      const comments=viewer.getByTestId('live-photo-comments-panel');
      await comments.getByRole('button',{name:'Carica commenti precedenti'}).click();
      await comments.getByRole('button',{name:'Riprova a caricare'}).click();
      await comments.getByText('Commento finto 54',{exact:true}).waitFor({state:'attached'});
      assert.equal(await comments.getByRole('button',{name:'Carica commenti precedenti'}).count(),0);
      assert.equal(await comments.getByTestId('live-photo-comment-thread').count(),55);
      await context.close();
    }
    {
      // Switching sort order while a slow archive read is in flight must not
      // leave that order marked as "loading" after the abandoned read ends.
      const context=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});
      const page=await context.newPage();
      page.setDefaultTimeout(9000);
      let releaseFirst, finishedFirst=false, oldestReads=0;
      const gate=new Promise(resolve=>{releaseFirst=resolve;});
      await context.route('**/*',route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
      await page.exposeFunction('fixtureQuery',async(q,kind)=>{
        if(kind==='older' && q.direction==='asc'){
          oldestReads++;
          if(oldestReads===1){await gate;finishedFirst=true;}
        }
        const sign=q.direction==='asc'?1:-1;
        const candidates=rows.filter(it=>!q.where||it[q.where[0]]===q.where[1])
          .sort((a,b)=>sign*((a.timestamp-b.timestamp)||(a.id<b.id?-1:a.id>b.id?1:0)));
        const offset=q.after?candidates.findIndex(it=>it.id===q.after)+1:0;
        return {rows:candidates.slice(offset,offset+q.max)};
      });
      try {
        await page.goto(origin+'/'+path.basename(fixture)+'/');
        await page.waitForFunction(()=>!!window.observedDiaryHead);
        await page.getByTestId('live-tab-diario').click();
        const diary=page.getByTestId('live-section-diary');
        const sort=diary.getByRole('button',{name:'Inverti ordine cronologico del diario'});
        await diary.getByText('Card con anteprime',{exact:true}).first().waitFor();
        await sort.click();
        await page.waitForFunction(()=>document.body.textContent.includes('Caricamento'));
        await sort.click();
        releaseFirst();
        await diary.getByText('Card con anteprime',{exact:true}).first().waitFor();
        for(let i=0;i<30 && !finishedFirst;i++) await new Promise(resolve=>setTimeout(resolve,30));
        assert.equal(finishedFirst,true);
        await page.waitForTimeout(100); // allow the abandoned query callback to settle before re-entry
        await sort.click();
        await diary.getByText('Messaggio più vecchio',{exact:true}).waitFor();
        assert.ok(oldestReads>=2,'Re-entering the oldest order triggers a fresh archive lookup');
      } finally {releaseFirst();await context.close();}
    }
    for(const [attachmentMode,forceFallback] of [['',false],['',true],['indexed',false],['fallback',false]]){
      const attachmentRows = attachmentMode ? [
        {id:'visible-second',title:'Seconda card visibile',text:"Card condivisa dall'itinerario",timestamp:109},
        ...Array.from({length:27},(_,i)=>({id:'filler-'+i,title:'Foto dal viaggio',photoUrl:origin+'/test-photo-filler.jpg',timestamp:61+i})),
        {id:'linked-another-parent',title:'Foto altro genitore',text:'Foto collegata alla card: visible-second-extra\n\nDidascalia foto: Altro genitore',photoUrl:origin+'/attached-neighbor.jpg',timestamp:6},
        {id:'linked-without-caption',title:'Collegata senza testo',text:'Foto collegata alla card: visible-second',photoUrl:origin+'/attached-no-caption.jpg',timestamp:5},
        {id:'linked-with-caption',title:'Collegata con testo',text:'Foto collegata alla card: visible-second\n\nDidascalia foto: Didascalia storica',photoUrl:origin+'/attached-old.jpg',timestamp:4},
        {id:'linked-private',title:'Foto privata',text:'Foto collegata alla card: visible-second\n\nDidascalia foto: Testo privato',photoUrl:origin+'/attached-private.jpg',timestamp:3,publicSchemaVersion:0},
      ].map(row=>({publicSchemaVersion:2,...row})) : [];

      const context=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});
      const page=await context.newPage();
      page.setDefaultTimeout(9000);
      const reads=[], imagePaths=[];
      const deletedIds=new Set();
      const laterGalleryOnly=Array.from({length:50},(_,i)=>({id:'later-'+i,title:'Foto dal viaggio',photoUrl:origin+'/test-photo-later.jpg',timestamp:1000+i,publicSchemaVersion:2}));
      let shiftedHead=false;
      await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin!==origin)return route.abort();
        if(/^\/(test-photo|attached)-/.test(url.pathname)){imagePaths.push(url.pathname);return route.fulfill({status:200,contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>'});}
        return route.continue();
      });
      await page.exposeFunction('fixtureQuery',(q,kind)=>{
        reads.push({kind,...q});
        if(kind==='older'&&q.direction==='asc'&&forceFallback)return {missingIndex:true};
        if(kind==='attachments'&&attachmentMode==='fallback')return {missingIndex:true};
        const sign=q.direction==='asc'?1:-1;
        const candidates=[...rows,...attachmentRows,...(shiftedHead?laterGalleryOnly:[])]
          .map(row=>deletedIds.has(row.id)? {...row,title:'[Eliminato]',text:'',photoUrl:'',deleted:true}:row)
          .filter(it=>!q.where||it[q.where[0]]===q.where[1])
          .filter(it=>!q.ranges||q.ranges.some(range=>range.every(([field,value,op])=>op==='>='?it[field]>=value:it[field]<value)))
          .sort((a,b)=>kind==='attachments'?a.text.localeCompare(b.text):sign*((a.timestamp-b.timestamp)||(a.id<b.id?-1:a.id>b.id?1:0)));
        const offset=q.after?candidates.findIndex(it=>it.id===q.after)+1:0;
        return {rows:candidates.slice(offset,offset+q.max)};
      });
      await page.goto(origin+'/'+path.basename(fixture)+'/');
      await page.getByTestId('live-tab-mappa').waitFor();
      if(attachmentMode){
        await page.waitForFunction(()=>!!window.observedDiaryHead);
        assert.equal(reads.filter(r=>r.kind!=='head').length,0,'Map never opens an attachment lookup or fallback');
      }
      await page.getByTestId('live-tab-diario').click();
      const diary=page.getByTestId('live-section-diary');
      const nav=page.getByRole('navigation',{name:'Paginazione diario in basso'});
      await diary.getByText('Card con anteprime',{exact:true}).filter({visible:true}).first().waitFor();
      if(attachmentMode){
        const card=diary.locator('[data-update-id="visible-second"]');
        const caption=card.getByText('Didascalia storica',{exact:true});
        await caption.waitFor();
        assert.equal(await card.getByRole('button',{name:'Apri foto della card'}).count(),2);
        assert.equal(await page.getByText('Testo privato',{exact:true}).count(),0);
        assert.equal(await page.getByText('Altro genitore',{exact:true}).count(),0);
        assert.equal(await diary.getByTestId('live-diary-entry').count(),5);
        assert.equal(await diary.getByRole('button',{name:'Apri foto della card'}).count(),5);
        assert.equal(await nav.getByText('Pagina 1',{exact:true}).count(),1);
        assert.ok(imagePaths[0]?.startsWith('/attached-4'),'Known first photo starts before the archival lookup');
        const attachmentQuery=reads.find(r=>r.kind==='attachments');
        assert.deepEqual(attachmentQuery.where,['publicSchemaVersion',2,'==']);
        assert.equal(attachmentQuery.ranges.length,2,'One single scoped lookup for two visible cards');
        assert.equal(attachmentQuery.max,60);
        assert.equal(reads.filter(r=>r.kind==='older').length,attachmentMode==='fallback'?2:0);
        assert.equal(await card.locator('img[loading="eager"]').count(),0,'Old previews do not steal first-photo priority');
        await caption.click();
        const lightbox=page.locator('.app-lightbox-overlay');
        await lightbox.locator('img[src$="/attached-old.jpg"]').waitFor();
        assert.equal(await lightbox.locator('img').getAttribute('alt'),'Didascalia storica');
        if(attachmentMode==='indexed'){
          deletedIds.add('linked-with-caption');
          await page.evaluate(()=>window.refreshFixtureAttachments());
          await lightbox.waitFor({state:'hidden'});
          await caption.waitFor({state:'hidden'});
        }else{
          await page.keyboard.press('Escape');
          await page.getByTestId('live-tab-mappa').click();
          await page.getByTestId('live-tab-diario').click();
          await caption.waitFor();
          assert.equal(reads.filter(r=>r.kind==='attachments').length,1,'Missing index is remembered');
          assert.equal(reads.filter(r=>r.kind==='older').length,2,'Fallback cursor window shared across cards/revisits');
        }
        await context.close();
        continue;
      }
      assert.equal(await diary.getByTestId('live-diary-entry').count(),5);
      assert.equal(reads.filter(r=>r.kind==='older').length,0,'Head rendered without reading archive');
      const heads=reads.filter(r=>r.kind==='head');
      assert.equal(heads.length,1,'Guest avoids an initial query rejected by public rules');
      assert.deepEqual(heads[0].where,['publicSchemaVersion',2,'==']);
      assert.equal(await diary.getByRole('button',{name:'Apri foto della card'}).count(),3,'Only three previews rendered');
      assert.equal(await diary.getByRole('button',{name:'+2 foto'}).count(),1);
      assert.ok(imagePaths.filter(p=>p.startsWith('/attached')).length<=3,'Only preview images requested');
      if(!forceFallback){
        const edge = diary.getByTestId('live-diary-scroll-more');
        await edge.scrollIntoViewIfNeeded();
        assert.equal(await diary.getByText('Post recente 0',{exact:true}).count(),0,'Scrolling the marker into view programmatically does not consume a page');
        await edge.evaluate(node=>{
          const move=(type,x,y)=>{const touch=new Touch({identifier:1,target:node,clientX:x,clientY:y});node.dispatchEvent(new TouchEvent(type,{bubbles:true,touches:type==='touchend'?[]:[touch],changedTouches:[touch]}));};
          move('touchstart',100,480);move('touchend',220,474);
        });
        await page.getByTestId('live-section-photos').waitFor();
        assert.equal(reads.filter(r=>r.kind==='older').length,0,'Horizontal swipe switches tabs without reading diary history');
        await page.getByTestId('live-section-photos').evaluate(node=>{
          const start=new Touch({identifier:1,target:node,clientX:240,clientY:490});
          const end=new Touch({identifier:1,target:node,clientX:120,clientY:490});
          node.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,touches:[start]}));
          node.dispatchEvent(new TouchEvent('touchend',{bubbles:true,changedTouches:[end]}));
        });
        await diary.waitFor();
        await edge.scrollIntoViewIfNeeded();
        await edge.evaluate(node=>{
          const start=new Touch({identifier:1,target:node,clientX:120,clientY:490});
          const end=new Touch({identifier:1,target:node,clientX:122,clientY:400});
          node.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,touches:[start]}));
          node.dispatchEvent(new TouchEvent('touchend',{bubbles:true,changedTouches:[end]}));
        });
        await diary.getByText('Post recente 0',{exact:true}).waitFor();
        await diary.getByText('Card con anteprime',{exact:true}).first().waitFor();
        await nav.getByText('Pagine 1–2',{exact:true}).waitFor();
        assert.equal(reads.filter(r=>r.kind==='older').length,0,'Cached pages are added without a network read');
        await nav.getByRole('button',{name:'Dopo →'}).click();
        await diary.getByText('Post recente 0',{exact:true}).waitFor();
        await nav.getByRole('button',{name:'Carica altri →'}).click();
        await diary.getByText('Messaggio più vecchio',{exact:true}).waitFor();
        assert.equal(await diary.getByText('Non visibile: eliminato',{exact:true}).count(),0);
        const first=reads.find(r=>r.kind==='older');
        assert.equal(first.max,25);assert.ok(first.after);assert.deepEqual(first.where,['publicSchemaVersion',2,'==']);
        await nav.getByRole('button',{name:'← Prima'}).click();
        await diary.getByText('Card con anteprime',{exact:true}).first().waitFor();
        const visiblePost = diary.getByText('Post recente 4',{exact:true});
        await visiblePost.waitFor();
        await diary.getByRole('button',{name:'Apri foto della card'}).first().click();
        const lightbox = page.locator('.app-lightbox-overlay');
        await lightbox.waitFor();
        await lightbox.locator('img[src$="/attached-4.jpg"]').waitFor();
        deletedIds.add('attached-4');
        deletedIds.add('recent-4');
        await page.evaluate(()=>window.refreshFixtureHead());
        await lightbox.waitFor({state:'hidden'});
        await visiblePost.waitFor({state:'hidden'});
        assert.equal(await visiblePost.count(),0,'A remote tombstone cannot resurrect from the previously loaded archive');
        await diary.getByText('Post recente 0',{exact:true}).waitFor();
        shiftedHead=true;
        await page.evaluate(()=>window.refreshFixtureHead());
        await page.waitForFunction(()=>window.observedDiaryHead?.boundary===1000);
        assert.equal(await visiblePost.count(),0,'Removing the tombstone from the raw head never revives the stale archive copy');
        assert.equal(await diary.locator('img[src$="/attached-4.jpg"]').count(),0);
        await page.evaluate(()=>window.failFixtureHead());
        await page.waitForFunction(()=>window.observedDiaryHead?.boundary===null);
        assert.equal(await visiblePost.count(),0,'A subsequent watch error does not forget observed tombstones');
        assert.equal(await lightbox.count(),0);
        await diary.getByText('Card con anteprime',{exact:true}).first().waitFor();
      }
      await diary.getByRole('button',{name:'Inverti ordine cronologico del diario'}).click();
      await diary.getByText('Messaggio più vecchio',{exact:true}).waitFor();
      assert.ok(reads.some(r=>r.kind==='older'&&r.direction==='asc'));
      if(forceFallback)assert.ok(reads.some(r=>r.kind==='older'&&r.direction==='desc'&&!r.after));
      await context.close();
    }
    console.log('PASS five initial entries, limited photo previews, true cursor pagination beyond 50, oldest ordering, remote deletion after archival and head shift/failure, lightbox closure, fallback without inverse index, and linked older photos with/without attachment index');
  } finally { if(browser)await browser.close(); if(server)await server.close(); fs.rmSync(fixture,{recursive:true,force:true}); }
})().catch(err=>{console.error(err);process.exitCode=1;});
