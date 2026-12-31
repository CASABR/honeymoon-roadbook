const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, devices } = require('playwright');

const root = path.resolve(__dirname, '..');
const trip = 'qa-photo-trip';
const photoOrigin = 'https://live-photos.test';
const firestore = `
export * from 'firebase/firestore';
const watchers = new Set();
const snap = (ref,data) => ({ id:ref.id, ref, exists:()=>!!data, data:()=>data, metadata:{hasPendingWrites:false,fromCache:false} });
const ref=(p)=>({path:p,id:p.split('/').at(-1)});
const child=(p,parts)=>ref([p?.path,...parts].filter(Boolean).join('/'));
export const collection=(p,...parts)=>child(p,parts);
export const doc=(p,...parts)=>child(p,parts);
export const query=(p)=>p;
export const getDoc=async p=>snap(p,await window.fakeCloud('get',p.path));
export const getDocFromServer=getDoc;
export const getDocs=async p=>{
 const docs=(await window.fakeCloud('list',p.path)).map(([key,data])=>snap(ref(key),data));
 return {docs,forEach:fn=>docs.forEach(fn),metadata:{fromCache:false}};
};
export const runTransaction=async(_,fn)=>{
  const writes=[];
  const ret=await fn({get:getDoc,set:(p,d)=>writes.push([p.path,d]),update:(p,d)=>writes.push([p.path,d])});
  if(writes.length) await window.fakeCloud('commit',writes);
  return ret;
};
export const onSnapshot=(p,...args)=>{
  const fn=args.find(x=>typeof x==='function');
  const notify=async()=> {
    const s=p.path?.endsWith('/updates') || p.path?.endsWith('/members') ? await getDocs(p) : await getDoc(p);
    if(watchers.has(notify)) fn(s);
  };
  watchers.add(notify);void notify().catch(()=>{});
  return ()=>watchers.delete(notify);
};
window.cloudUpdate=()=>Promise.allSettled([...watchers].map(fn=>fn()));
`;

async function until(fn, msg, timeout=10000) {
  const end=Date.now()+timeout;
  do { if(await fn())return; await new Promise(r=>setTimeout(r,45)); } while(Date.now()<end);
  throw new Error(msg);
}

(async()=>{
  const {createServer}=await import('vite');
  const fixtures=fs.mkdtempSync(path.join(root,'qa-live-network-'));
  let browser,server;
  try {
    fs.writeFileSync(path.join(fixtures,'index.html'),'<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="./entry.tsx"></script>');
    fs.writeFileSync(path.join(fixtures,'entry.tsx'),`
import React from 'react';
import {createRoot} from 'react-dom/client';
import LiveView from '../src/views/altro/LiveView';
import '../src/index.css';
createRoot(document.getElementById('root')!).render(<LiveView isStandaloneExternal={window.name==='guest'} tripId="${trip}"/>);
`);
    const aliases={
      'virtual:qa-auth':"export const auth={currentUser:window.name==='guest'?{uid:'guest',isAnonymous:true}:{uid:'qa-'+window.name,isAnonymous:false,getIdToken:async()=> 'synthetic-only'},authStateReady:async()=>{}}; export const db={};",
      'virtual:qa-role':"export { assertCanMutate, getAuthoritativeCloudRole, isCloudAuthorized } from '/src/utils/useAuthIdentity.ts'; export const useAuthIdentity=()=>({cloudRole:window.name==='guest'?'viewer':window.name,currentUid:window.name==='guest'?'guest':'qa-'+window.name}); export const getAuthorizedLocalEditorRole=()=>window.name==='guest'?null:window.name;export const isTripAuthRevoked=()=>false;",
      'virtual:qa-firestore':firestore
    };
    server=await createServer({root,define:{'import.meta.env.VITE_LIVE_PHOTOS_WORKER_URL':JSON.stringify(photoOrigin)},server:{host:'127.0.0.1',port:0},plugins:[{
      name:'fake-cloud-for-live-photo-qa',enforce:'pre',
      resolveId(source,importer){
        if(!importer?.startsWith(root))return null;
        if(/^\.\.?\/(?:\.\.\/)?firebase$/.test(source))return '\0virtual:qa-auth';
        if(/\/useAuthIdentity$/.test(source))return '\0virtual:qa-role';
        if(source==='firebase/firestore')return '\0virtual:qa-firestore';
        return null;
      },
      load(id){return aliases[id.slice(1)]||null;}
    }]});
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,args:['--no-sandbox']});
    const docs=new Map([['trips/'+trip,{ownerUid:'qa-owner',title:'Viaggio fittizio'}]]);
    docs.set('trips/'+trip+'/members/qa-copilota',{role:'copilota'});
    const images=new Map(), slots=[];
    const postPrefix='live_feeds/'+trip+'/updates/';
    const cardText = "Card condivisa dall'itinerario";
    const cardId = 'synthetic-parent';
    const removedCardId = 'synthetic-parent-to-delete';
    const addCard=(id,title)=>docs.set(postPrefix+id,{title,text:cardText,timestamp:123456,publicSchemaVersion:2});
    const getPosts=()=>[...docs.entries()].filter(([key,doc])=>key.startsWith(postPrefix)&&doc.photoUrl);
    const pages=[];
    let uploads=0, failedActivation=false, lostCommit=false, permitActivation=false, dropUpload=false, limitUpload=false;
    const publishCloud=()=>{
      for(const page of pages)page.evaluate(()=>window.cloudUpdate?.()).catch(()=>{});
    };
    async function device(role) {
      const ctx=await browser.newContext({...devices['iPhone 15'], serviceWorkers:'block'});
      await ctx.addInitScript(({role,trip})=>{
        window.name=role;
        if (role !== 'guest') {
          localStorage.setItem('houni_device_role','guida');
          localStorage.setItem('is_sposi_admin','true');
          localStorage.setItem('roadbook_trip_config',JSON.stringify({id:trip,title:'Viaggio fittizio',startDate:'2026-12-01',endDate:'2026-12-20'}));
        }
      },{role,trip});
      const page=await ctx.newPage();
      pages.push(page);
      page.on('pageerror',err=>console.error('BROWSER',err.message));
      page.setDefaultTimeout(7500);
      await page.exposeFunction('fakeCloud',async(action,arg)=>{
        if(action==='get')return docs.get(arg)||null;
        if(action==='list')return [...docs.entries()].filter(([key])=>key.slice(0,key.lastIndexOf('/'))===arg);
        if(action==='commit'){
          for(const [key,data] of arg)docs.set(key,{...docs.get(key),...data});
          publishCloud();
          if(!lostCommit && arg.some(([key,data])=>key.startsWith(postPrefix)&&data.photoUrl)){
            lostCommit=true;
            throw new Error('Acknowledgement lost after Firestore commit');
          }
        }
      });
      await ctx.route('**/*',async r=>{
        const url=new URL(r.request().url()), method=r.request().method();
        if(url.origin===origin)return r.continue();
        if(url.origin!==photoOrigin)return r.abort();
        const headers={'access-control-allow-origin':'*','access-control-allow-methods':'GET,POST,OPTIONS','access-control-allow-headers':'authorization,content-type'};
        if(method==='OPTIONS')return r.fulfill({status:204,headers});
        const respond=(status,json)=>r.fulfill({status,headers,contentType:'application/json',body:JSON.stringify(json)});
        const id=url.pathname.split('/')[4];
        if(method==='POST'&&!id){
          if (limitUpload) { limitUpload = false; return respond(429,{error:'Simulated burst limit'}); }
          if (dropUpload) { dropUpload = false; return r.abort(); }
          const photoId=(++uploads).toString(16).padStart(48,'0');
          images.set(photoId,{bytes:r.request().postDataBuffer(),public:false});
          return respond(201,{photoId,downloadUrl:photoOrigin+'/v1/live-photos/'+trip+'/'+photoId});
        }
        const item=images.get(id);
        if(method==='POST' && url.pathname.endsWith('/publish')){
          if(!permitActivation){failedActivation=true;return r.abort();}
          assert.ok(item);
          item.public=true;
          slots.push(url.searchParams.get('postId'));
          return respond(200,{published:true});
        }
        if(method==='GET' && item?.public)return r.fulfill({status:200,headers,contentType:'image/jpeg',body:item.bytes});
        return respond(404,{error:'Pending'});
      });
      // Keep publisher fixtures isolated, but open the real public URL as a fresh guest.
      await page.goto(role === 'guest'
        ? origin + '/?live=1&tripId=' + encodeURIComponent(trip)
        : origin + '/' + path.basename(fixtures) + '/');
      if (role === 'guest') await page.getByRole('button',{name:'Entra nel LIVE'}).click();
      await page.getByTestId('live-tab-foto').click();
      return {page,ctx};
    }
    const owner=await device('copilota'), guest=await device('guest');
    const gallery=()=>owner.page.evaluate(()=>JSON.parse(localStorage.getItem('hounigo_live_gallery')||'[]'));
    const files=await owner.page.evaluate(async()=>{
      return Promise.all(['red','blue','green','magenta','yellow'].map(async(color,i)=>{
        const cv=document.createElement('canvas');cv.width=31;cv.height=39;
        const c=cv.getContext('2d');c.fillStyle=color;c.fillRect(0,0,31,39);
        return {name:'foto-'+i+'.png',bytes:[...new Uint8Array(await (await new Promise(r=>cv.toBlob(r,'image/png'))).arrayBuffer())]};
      }));
    });
    const add=async indices=>{
      await owner.page.locator('[data-testid="live-section-photos"] input[type=file]').setInputFiles(indices.map(i=>({name:files[i].name,mimeType:'image/png',buffer:Buffer.from(files[i].bytes)})));
      await owner.page.getByRole('button',{name:'Pubblica nel LIVE',exact:true}).click();
    };
    const compactPhotoTab = owner.page.getByTestId('live-section-photos');
    const cardButton = compactPhotoTab.getByRole('button',{name:'Cartolina per Instagram'});
    assert.equal(await guest.page.getByRole('button',{name:'Cartolina per Instagram'}).count(),0);
    await cardButton.click();
    const cardDialog = owner.page.getByRole('dialog',{name:'Cartolina per Instagram'});
    await cardDialog.getByLabel('Foto per la cartolina').setInputFiles({name:files[0].name,mimeType:'image/png',buffer:Buffer.from(files[0].bytes)});
    const preview = cardDialog.getByRole('img',{name:'Anteprima della cartolina HouniGo'});
    await preview.waitFor();
    assert.deepEqual(await preview.evaluate(async img=>{await img.decode(); return [img.naturalWidth,img.naturalHeight]}),[1080,1920]);
    assert.ok(await cardDialog.evaluate(el=>el.clientWidth<=window.innerWidth&&el.scrollWidth===el.clientWidth));
    await cardDialog.getByRole('textbox',{name:'Titolo',exact:true}).fill('Da una tappa');
    await preview.waitFor();
    await owner.page.evaluate(()=>{
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.qaStoryLink=text;}}});
      Object.defineProperty(navigator,'canShare',{value:()=>true});
      Object.defineProperty(navigator,'share',{value:async data=>{window.qaStoryShare={keys:Object.keys(data),type:data.files[0].type,size:data.files[0].size};}});
    });
    await cardDialog.getByRole('button',{name:'Copia link HouniGo'}).click();
    const storyLink = new URL(await owner.page.evaluate(()=>window.qaStoryLink));
    assert.deepEqual([...storyLink.searchParams],[['inizia','viaggio']]);
    assert.equal(storyLink.hash,'');
    await cardDialog.getByRole('button',{name:'Condividi cartolina per Instagram',exact:true}).click();
    const shared = await owner.page.evaluate(()=>window.qaStoryShare);
    assert.deepEqual(shared.keys,['files']); assert.equal(shared.type,'image/jpeg'); assert.ok(shared.size>1000);
    const download = owner.page.waitForEvent('download');
    await cardDialog.getByRole('button',{name:'Salva',exact:true}).click();
    assert.equal((await download).suggestedFilename(),'cartolina-hounigo.jpg');
    assert.equal(getPosts().length,0,'The postcard must never publish to LIVE');
    await cardDialog.getByRole('button',{name:'Chiudi cartolina'}).click();
    assert.equal(await cardDialog.count(),0);
    console.log('PASS branded vertical postcard, safe onboarding link, native share, device download and guest separation');
    await owner.ctx.setOffline(true);
    await add([0,1,2]);
    await owner.page.getByRole('dialog',{name:'Aggiungi fotografie'}).waitFor({state:'hidden'});
    assert.equal((await gallery()).filter(p=>p.pendingSync===true).length,3,'Every selected photo must survive an offline batch');
    await owner.page.getByTestId('live-photo-queue-status').getByText('3 foto salvate sul dispositivo.').waitFor();
    assert.equal(await guest.page.getByTestId('live-photo-queue-status').count(),0);
    assert.equal(await guest.page.getByTestId('live-open-gallery-btn').count(),0,'Guest never sees local drafts');
    console.log('PASS multiple offline images are retained privately');
    await owner.ctx.setOffline(false);
    await until(()=>getPosts().length>0,'Expected a stable post');
    await until(()=>failedActivation,'Expected recovery to retry the activation');
    const firstPostId=getPosts()[0][0].split('/').at(-1);
    assert.ok((await gallery()).some(x=>x.id===firstPostId&&x.pendingSync));
    await owner.page.getByRole('button',{name:'Apri galleria (3)'}).waitFor();
    assert.equal(await owner.page.getByRole('button',{name:'Apri galleria (4)'}).count(),0,'Owner must not see pending and remote versions as two images');
    assert.equal(images.size,1,'Retried activation must reuse the uploaded binary for the same stable post');
    await guest.page.getByTestId('live-open-gallery-btn').click();
    const firstGuestImage=guest.page.getByRole('dialog',{name:'Foto a schermo intero'}).locator('img[fetchpriority=high]');
    await until(async()=>await firstGuestImage.count()===1 && await firstGuestImage.evaluate(img=>getComputedStyle(img).visibility==='hidden'),'Guest never saw the interrupted image transition');
    await owner.page.reload();
    await owner.page.getByTestId('live-tab-foto').click();
    assert.equal((await gallery()).filter(p=>p.pendingSync===true).length,3,'Drafts must survive reopening the app');
    permitActivation=true;
    await until(async()=>getPosts().length===3 && (await gallery()).every(x=>!x.pendingSync),'Queue did not finish on focus/connection recovery');
    assert.equal(new Set(slots).size,3);
    assert.equal(images.size,3);
    await until(async()=>await firstGuestImage.count()===1 && await firstGuestImage.evaluate(img=>img.naturalWidth>0&&getComputedStyle(img).visibility==='visible'),'The first opened photo remained blank');
    await guest.page.keyboard.press('Escape');
    await guest.page.getByRole('button',{name:'Apri galleria (3)'}).waitFor();
    await guest.page.waitForFunction(()=>{const img=document.querySelector('[data-testid="live-latest-photo-trigger"] img');return !!(img?.naturalWidth&&img.getBoundingClientRect().width);});
    const previewSource = await guest.page.locator('[data-testid="live-latest-photo-trigger"] img').getAttribute('src');
    // Recovery may append retry=1 while still requesting the same preview variant.
    assert.equal(new URL(previewSource).searchParams.get('preview'), '1');
    await guest.page.getByTestId('live-latest-photo-trigger').click();
    const displaySource = await guest.page.getByRole('dialog',{name:'Foto a schermo intero'}).locator('img[fetchpriority=high]').getAttribute('src');
    assert.doesNotMatch(displaySource, /[?&]preview=/);
    await guest.page.keyboard.press('Escape');
    console.log('PASS lost write acknowledgement and interrupted activation, one public image per photo');
    await cardButton.click();
    await cardDialog.getByText(/^1 \/ [1-9]\d*(?: · Scorri per cambiare foto)?$/).waitFor();
    await preview.waitFor();
    assert.equal(getPosts().length,3,'Exporting an existing LIVE photo must not publish again');
    await cardDialog.getByRole('button',{name:'Chiudi cartolina'}).click();

    // Already-published card: every file is queued before the first network request.
    addCard(cardId,'Card sintetica');
    addCard(removedCardId,'Card da rimuovere');
    publishCloud();
    const cardAttachments=id=>getPosts().filter(([,post])=>post.text==='Foto collegata alla card: '+id);
    const openDiary=page=>page.getByTestId('live-tab-diario').click();
    await openDiary(owner.page);
    await openDiary(guest.page);
    const cardFiles=owner.page.getByLabel('Aggiungi foto alla card LIVE').first();
    const filePayload=indices=>indices.map(i=>({name:files[i].name,mimeType:'image/png',buffer:Buffer.from(files[i].bytes)}));
    await owner.ctx.setOffline(true);
    await cardFiles.setInputFiles(filePayload([0,1,2]));
    await until(async()=>(await gallery()).filter(p=>p.pendingSync && p.sharedCardId).length===3,'Cards did not stage every attachment offline');
    assert.equal(getPosts().length,3,'Guests must not see pending child photos');
    const chosenParent=(await gallery()).find(p=>p.sharedCardId).sharedCardId;
    dropUpload=true;
    await owner.ctx.setOffline(false);
    await until(()=>!dropUpload,'No interrupted upload attempted');
    assert.equal((await gallery()).filter(p=>p.pendingSync && p.sharedCardId===chosenParent).length,3);
    await owner.page.reload();
    await openDiary(owner.page);
    await until(()=>cardAttachments(chosenParent).length===3,'Card attachments did not resume after reopening');
    await until(async()=>(await gallery()).filter(p=>p.pendingSync).length===0,'Resumed photo queue not cleared');
    assert.equal(new Set(cardAttachments(chosenParent).map(([id])=>id)).size,3);
    await until(()=>guest.page.getByRole('button',{name:'Apri foto della card'}).count().then(n=>n===3),'Guests did not receive all three photos at the original parent');
    console.log('PASS existing card batch, interrupted upload, restart and stable child IDs');
    await owner.ctx.setOffline(true);
    const otherParent=chosenParent===cardId?removedCardId:cardId;
    await owner.page.getByLabel('Aggiungi foto alla card LIVE').nth(1).setInputFiles(filePayload([4]));
    await until(async()=>(await gallery()).some(p=>p.pendingSync && p.sharedCardId===otherParent),'Missing offline attachment for the card about to be removed');
    docs.set(postPrefix+otherParent,{...docs.get(postPrefix+otherParent),deleted:true});
    publishCloud();
    await owner.ctx.setOffline(false);
    await until(async()=>await owner.page.getByLabel('Aggiungi foto alla card LIVE').count()===1,'The removed card is still visible');
    await until(async()=>(await gallery()).some(p=>p.sharedCardId===otherParent && p.syncBlockedReason==='card_unavailable'),'Removed card draft should stop retrying and keep its file');
    assert.equal(cardAttachments(otherParent).length,0,'A draft for a removed card must not upload');
    assert.ok((await gallery()).some(p=>p.pendingSync && p.sharedCardId===otherParent),'Removed parent draft must not be erased');
    await owner.page.getByTestId('live-tab-foto').click();
    console.log('PASS removed card never receives its queued photo');
    // The first file fits; storage rejects the second. Only the rejected preview should stay.
    await owner.ctx.setOffline(true);
    await owner.page.evaluate(()=>{
      const set=Storage.prototype.setItem;
      Storage.prototype.setItem=function(k,v){
        if(k==='hounigo_live_gallery' && JSON.parse(v).filter(p=>p.pendingSync && !p.sharedCardId).length>1)throw new Error('Simulated quota');
        return set.call(this,k,v);
      };
    });
    await add([3,4]);
    const dialog=owner.page.getByRole('dialog',{name:'Aggiungi fotografie'});
    await dialog.getByText('Foto non salvata sul dispositivo', {exact:false}).waitFor();
    await dialog.getByRole('img',{name:'foto-4.png'}).waitFor();
    assert.equal(await dialog.getByRole('img',{name:'foto-3.png'}).count(),0);
    assert.equal((await gallery()).filter(p=>p.pendingSync===true && !p.sharedCardId).length,1);
    assert.equal(getPosts().length,6);
    console.log('PASS storage failure retains unaccepted selection');
    await dialog.getByRole('button',{name:'Annulla'}).click();
    // Shorten only the quota timer in this local browser, never in the app.
    await owner.page.evaluate(()=>{
      const delay=window.setTimeout.bind(window);
      window.setTimeout=(fn,ms,...args)=>delay(fn,ms===61_000?1800:ms,...args);
    });
    limitUpload=true;
    await owner.ctx.setOffline(false);
    await owner.page.getByTestId('live-photo-queue-status').getByText('Limite di invio raggiunto.',{exact:false}).waitFor();
    assert.equal(getPosts().length,6);
    await until(async()=>getPosts().length===7 && (await gallery()).filter(p=>p.pendingSync && !p.sharedCardId).length===0,'Copilota queue did not auto-resume after burst limit');
    assert.equal(await owner.page.getByTestId('live-photo-queue-status').count(),0);
    console.log('PASS Copilota sees queued quota retry and upload resumes without touching the photo');
  } finally {if(browser)await browser.close();if(server)await server.close();fs.rmSync(fixtures,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
