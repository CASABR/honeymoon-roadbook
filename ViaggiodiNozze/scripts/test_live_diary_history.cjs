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
  useEffect(()=>liveService.subscribeToLiveUpdates('qa-diary',(rows,page)=>{setUpdates(rows);setHead(page);window.observedDiaryHead=page;},false,true),[]);
  return <LiveEditorialExperience isExternal activeTripId="qa-diary" location={null} realLocation={null}
   mapSearchUrl="" tileGrid={[]} tileLoadFailed={false} onTileError={noop} gpsError={null} isDetectingGps={false} canControlGps={false} deviceLabel="Ospite"
   statusMessage="" statusUpdatedAt="" canPublish={false} isEditingStatus={false} tempStatus="" onTempStatusChange={noop}
   onToggleStatusEdit={noop} onSaveStatus={noop} liveTextMessage="" onLiveTextChange={noop}
   onSendMessage={noop} isSendingMessage={false} messageError={null} messageSuccess={null}
   updates={updates} enableDiaryHistory diaryHead={head} reactions={{}} onReaction={noop} onShare={noop} copiedLink={false} online />;
}
createRoot(document.getElementById('root')!).render(<Diary/>);
`);
    const firestore = `
export * from 'firebase/firestore';
export const collection=(_db,...path)=>({path});
export const orderBy=(field,direction)=>({direction});
export const where=(field,op,value)=>({where:[field,value]});
export const limit=max=>({max});
export const startAfter=doc=>({after:doc.id});
export const query=(base,...clauses)=>Object.assign({},base,...clauses);
const reply=async(q,kind)=>{
  const result=await window.fixtureQuery(q,kind);
  if(result.missingIndex)throw Object.assign(new Error('Missing inverse index'),{code:'failed-precondition'});
  const docs=result.rows.map(({id,...data})=>({id,data:()=>data}));
  return {docs,forEach:cb=>docs.forEach(cb)};
};
export const getDocsFromServer=q=>reply(q,'older');
export const onSnapshot=(q,cb,error)=>{let listening=true;const emit=()=>reply(q,'head').then(value=>{if(listening)cb(value)},error);window.refreshFixtureHead=emit;window.failFixtureHead=()=>{if(listening)error(new Error('Synthetic watch failure'))};emit();return ()=>{listening=false}};
`;
    server = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, plugins: [{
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
    for(const forceFallback of [false,true]){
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
        const sign=q.direction==='asc'?1:-1;
        const candidates=(shiftedHead?[...rows,...laterGalleryOnly]:rows).filter(it=>!q.where||it[q.where[0]]===q.where[1])
          .sort((a,b)=>sign*((a.timestamp-b.timestamp)||(a.id<b.id?-1:a.id>b.id?1:0)));
        const offset=q.after?candidates.findIndex(it=>it.id===q.after)+1:0;
        return {rows:candidates.slice(offset,offset+q.max).map(row=>deletedIds.has(row.id)
          ? {...row,title:'[Eliminato]',text:'',photoUrl:'',deleted:true}:row)};
      });
      await page.goto(origin+'/'+path.basename(fixture)+'/');
      await page.getByTestId('live-tab-diario').click();
      const diary=page.getByTestId('live-section-diary');
      const nav=page.getByRole('navigation',{name:'Paginazione diario in basso'});
      await diary.getByText('Card con anteprime',{exact:true}).filter({visible:true}).first().waitFor();
      assert.equal(await diary.getByTestId('live-diary-entry').count(),5);
      assert.equal(reads.filter(r=>r.kind==='older').length,0,'Head rendered without reading archive');
      const heads=reads.filter(r=>r.kind==='head');
      assert.equal(heads.length,1,'Guest avoids an initial query rejected by public rules');
      assert.deepEqual(heads[0].where,['publicSchemaVersion',2]);
      assert.equal(await diary.getByRole('button',{name:'Apri foto della card'}).count(),3,'Only three previews rendered');
      assert.equal(await diary.getByRole('button',{name:'+2 foto'}).count(),1);
      assert.ok(imagePaths.filter(p=>p.startsWith('/attached')).length<=3,'Only preview images requested');
      if(!forceFallback){
        await nav.getByRole('button',{name:'Dopo →'}).click();
        await diary.getByText('Post recente 0',{exact:true}).waitFor();
        await nav.getByRole('button',{name:'Carica altri →'}).click();
        await diary.getByText('Messaggio più vecchio',{exact:true}).waitFor();
        assert.equal(await diary.getByText('Non visibile: eliminato',{exact:true}).count(),0);
        const first=reads.find(r=>r.kind==='older');
        assert.equal(first.max,25);assert.ok(first.after);assert.deepEqual(first.where,['publicSchemaVersion',2]);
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
    console.log('PASS five initial entries, limited photo previews, true cursor pagination beyond 50, oldest ordering, remote deletion after archival and head shift/failure, lightbox closure, and fallback without inverse index');
  } finally { if(browser)await browser.close(); if(server)await server.close(); fs.rmSync(fixture,{recursive:true,force:true}); }
})().catch(err=>{console.error(err);process.exitCode=1;});
