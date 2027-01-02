const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { createServer } = require('vite');
const { runInNewContext } = require('node:vm');

const root = path.resolve(__dirname, '..');

async function checkServiceWorkerClick() {
  const scope='https://casabr.github.io/honeymoon-roadbook/';
  const href=scope+'?pushView=live&liveTab=foto&photoId=photo-target&commentId=comment-target';
  const {MessageChannel}=require('node:worker_threads');
  for(const scenario of ['cold','acknowledged','lost-message','navigation-null','navigation-failed','guest-window']){
    const handlers=new Map(), actions=[];
    const existing={
      url:scope+(scenario==='guest-window'?'?live=1&trip=other':'index.html'),
      focus:async()=>actions.push('focus'),
      navigate:async(url)=>{actions.push('navigate',url);if(scenario==='navigation-failed')throw new Error('in-place navigation unavailable');return scenario==='navigation-null'?null:existing;},
      postMessage:(msg,ports)=>{actions.push(msg.type,msg.url);if(scenario==='acknowledged')ports[0].postMessage('received');ports[0].close();},
    };
    runInNewContext(fs.readFileSync(path.join(root,'public/push-sw.js'),'utf8'),{
      URL,MessageChannel,setTimeout,clearTimeout,self:{registration:{scope},addEventListener:(name,fn)=>handlers.set(name,fn)},
      clients:{matchAll:async()=>scenario==='cold'?[]:[existing],openWindow:async url=>actions.push('open',url)},
    });
    let pending;
    handlers.get('notificationclick')({notification:{close:()=>{},data:{url:href}},waitUntil:promise=>pending=promise});
    await pending;
    const prefix=['focus','HOUNIGO_PUSH_NAVIGATE',href];
    assert.deepEqual(actions,scenario==='cold'||scenario==='guest-window'?['open',href]:
      scenario==='acknowledged'?prefix:
      [...prefix,'navigate',href,...(scenario==='lost-message'?['focus']:['open',href])],scenario);
  }
}

async function run() {
  await checkServiceWorkerClick();
  const fixtures = fs.mkdtempSync(path.join(root, 'test-live-push-fixture-'));
  let browser, server;
  try {
    fs.writeFileSync(path.join(fixtures,'entry.tsx'), `
import React, {useEffect,useState} from 'react';
import LiveEditorialExperience from '../src/views/altro/LiveEditorialExperience';
import {liveService} from '../src/services/liveService';
liveService.fetchLiveDiaryChunk = async (_trip, _order, cursor) => {
  const num = Number(cursor || 0) + 1;
  if (num === 1) return {updates:[], cursor:1, boundary:99, hasMore:true};
  return {updates:[{id:'archived-photo', title:'Scatto', text:'Scatto lontano', photoUrl:'/favicon.svg', timestamp:90}],
    cursor:2, boundary:90, hasMore:false};
};
const noop=()=>{};
export default function Fixture({onBack}: {onBack?:()=>void}) {
  const [data,setData] = useState<any>(null);
  const [messagePage,setMessagePage] = useState(1);
  const [messageStatus,setMessageStatus] = useState<'ready'|'loading'|'error'>('ready');
  const [photoComments,setPhotoComments] = useState<any>({});
  const [headRetried,setHeadRetried] = useState(false);
  useEffect(()=>{
    const update=(e:Event)=>setData((e as CustomEvent).detail);
    window.addEventListener('test-push-fixtures',update);
    return ()=>window.removeEventListener('test-push-fixtures',update);
  },[]);
  return <><button type="button" onClick={onBack}>Esci dal LIVE fittizio</button>
    <LiveEditorialExperience isExternal={false} activeTripId="test-push-nav" location={null} realLocation={null} mapSearchUrl="" tileGrid={[]} tileLoadFailed={false} onTileError={noop} gpsError={null} isDetectingGps={false} canControlGps={false} deviceLabel="Owner" statusMessage="" statusUpdatedAt="" canPublish={false} isEditingStatus={false} tempStatus="" onTempStatusChange={noop} onToggleStatusEdit={noop} onSaveStatus={noop} liveTextMessage="" onLiveTextChange={noop} onSendMessage={noop} isSendingMessage={false} messageError={null} messageSuccess={null} updates={[]} reactions={{}} onReaction={noop} onShare={noop} copiedLink={false} online
      onAddPhotoComment={async()=>{}} galleryPhotos={data?.photos || []} photoComments={data?.archived ? photoComments : (data?.comments || {})}
      enableDiaryHistory={Boolean(data?.archived)} diaryHead={data?.archived ? {cursor:null,boundary:100,
        hasMore:headRetried || !data?.cachedHead, fromCache:Boolean(data?.cachedHead && !headRetried)} : undefined}
      diaryHeadFailed={Boolean(data?.failedHead && !headRetried)} onRetryDiaryHead={()=>setHeadRetried(true)}
      guestMessages={[...(data?.messages || []), ...(data?.archived && messagePage >= 2 ? [{id:'archived-message',message:'Un vecchio messaggio',authorName:'Ospite',createdAt:42}] : [])]}
      guestHistoryStatus={data?.archived ? messageStatus : undefined} guestHistoryHasMore={Boolean(data?.archived && messagePage < 2)}
      onLoadOlderGuestMessages={()=>{
        const w=window as any;
        w.messageAttempts=(w.messageAttempts || 0)+1;
        setMessageStatus('loading');
        setTimeout(()=>{
          if(w.messageAttempts===1) setMessageStatus('error');
          else { setMessagePage(2); setMessageStatus('ready'); }
        },30);
      }}
      onSubscribePhotoComments={data?.archived ? (photoId, pages, onHistory)=>{
        const id=setTimeout(()=>{
          setPhotoComments((previous:any)=>({...previous,[photoId]:pages<2 ? [] : [{id:'archived-comment',authorName:'Ospite',text:'Un vecchio commento',createdAt:40}]}));
          onHistory({hasMore:pages<2});
        },30);
        return ()=>clearTimeout(id);
      } : undefined} />
  </>;
}`);
    server=await createServer({root,define:{'import.meta.env.VITE_FIREBASE_PROJECT_ID':JSON.stringify('demo-notifications'),'import.meta.env.VITE_FIREBASE_API_KEY':JSON.stringify('demo-key')},server:{host:'127.0.0.1',port:0}});
    await server.listen();
    browser=await chromium.launch({...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{}),args:['--no-sandbox']});
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    const fixturePath='/' + path.basename(fixtures) + '/entry.tsx';
    const page=await browser.newPage({viewport:{width:393,height:852}});
    page.setDefaultTimeout(9000);
    await page.route('**/*', r=>{
      const url=new URL(r.request().url());
      if(url.origin!==origin) return r.abort();
      if(url.pathname==='/src/views/altro/LiveView.tsx')return r.fulfill({contentType:'application/javascript',body:'export { default } from '+JSON.stringify(fixturePath)+';'});
      return r.continue();
    });
    await page.addInitScript(()=>{
      sessionStorage.setItem('hounigo_motion_splash_seen_v1','1');
      sessionStorage.setItem('houni_dev_simulated_role','owner');
      localStorage.setItem('houni_authenticated','true');
      localStorage.setItem('houni_trip_id','test-push-nav');
      localStorage.setItem('houni_device_role','guida');
      localStorage.setItem('houni_onboarding_completed_v1','true');
      localStorage.setItem('walkthrough_seen','true');
      localStorage.setItem('ios_install_prompt_dismissed_v1','true');
      localStorage.setItem('hounigo_predeparture_dismissed_v1','true');
      localStorage.setItem('roadbook_trip_config',JSON.stringify({id:'test-push-nav',title:'Collaudo',startDate:'2026-12-01',endDate:'2026-12-08'}));
      localStorage.setItem('houni_verified_trip_auth',JSON.stringify({tripId:'test-push-nav',role:'owner',verifiedAt:Date.now()}));
    });
    const data={photos:[
      {id:'photo-other',url:'/favicon.svg',caption:'Foto diversa',timestamp:200},
      {id:'photo-target',url:'/favicon.svg',caption:'Foto corretta',timestamp:100},
    ],comments:{'photo-target':[{id:'comment-target',authorName:'Ospite',text:'Commento richiesto',createdAt:100}]},
    messages:[{id:'message-parent',authorName:'Ospite',message:'Conversazione giusta',createdAt:100},{id:'message-target',authorName:'Owner',message:'Risposta richiesta',createdAt:200,replyToId:'message-parent'}]};
    const sendData=(fixture)=>page.evaluate(detail=>window.dispatchEvent(new CustomEvent('test-push-fixtures',{detail})),fixture);
    const warmPush=(url)=>page.evaluate(url=>navigator.serviceWorker.dispatchEvent(new MessageEvent('message',{data:{type:'HOUNIGO_PUSH_NAVIGATE',url}})),url);
    await page.goto(origin+'/?pushView=live&liveTab=foto&photoId=photo-target&commentId=comment-target');
    const exitLive=page.getByRole('button',{name:'Esci dal LIVE fittizio'});
    await exitLive.waitFor();
    await page.locator('[data-testid="live-tab-foto"][aria-selected="true"]').waitFor();
    await sendData({...data,comments:{}});
    await page.getByRole('img',{name:'Foto corretta',exact:true}).filter({visible:true}).last().waitFor();
    const modalImage=page.locator('img[fetchpriority="high"][alt="Foto corretta"]');
    await modalImage.waitFor();
    await sendData({...data,photos:[{id:'photo-new',url:'/favicon.svg',caption:'Foto appena arrivata',timestamp:300},...data.photos]});
    await page.locator('#live-comment-comment-target.ring-2').waitFor();
    assert.equal(await modalImage.isVisible(),true,'a newer photo must not steal the open comment');
    await page.keyboard.press('Escape');
    await exitLive.click();
    await exitLive.waitFor({state:'hidden'});
    await warmPush(origin+'/?pushView=live&liveTab=messaggi&messageId=message-target');
    await exitLive.waitFor();
    await page.locator('[data-testid="live-tab-messaggi"][aria-selected="true"]').waitFor();
    await sendData(data);
    await page.locator('#live-msg-message-target.ring-2').waitFor();
    assert.equal(await page.locator('#live-msg-message-parent').isVisible(),true);
    await warmPush(origin+'/?pushView=live&liveTab=foto&photoId=photo-target&commentId=comment-target');
    await page.locator('#live-comment-comment-target.ring-2').waitFor();
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('hounigo_live_deeplink')),null,'a consumed warm link is not replayed');
    await page.keyboard.press('Escape');
    await sendData({...data, archived:true});
    await warmPush(origin+'/?pushView=live&liveTab=messaggi&messageId=archived-message');
    await page.getByRole('button',{name:'Riprova',exact:true}).click();
    await page.locator('#live-msg-archived-message.ring-2').waitFor();
    assert.equal(await page.evaluate(()=>window.messageAttempts),2);
    await sendData({...data, archived:true, cachedHead:true});
    await warmPush(origin+'/?pushView=live&liveTab=foto&photoId=archived-photo&commentId=archived-comment');
    await page.getByText('Cerco il contenuto della notifica…',{exact:true}).waitFor();
    assert.equal(await page.getByText('Foto non disponibile nel LIVE.',{exact:true}).count(),0,'sparse cache cannot prove a photo is missing');
    await sendData({...data, archived:true, cachedHead:true, failedHead:true});
    await page.getByRole('button',{name:'Riprova',exact:true}).click();
    await page.locator('#live-comment-archived-comment.ring-2').waitFor();
    await page.keyboard.press('Escape');
    await warmPush(origin+'/?pushView=live&liveTab=messaggi&messageId=actually-missing');
    await page.getByText('Messaggio non disponibile nel LIVE.',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>window.messageAttempts),2,'exhausted history is not fetched repeatedly');
    assert.equal(await page.locator('#live-msg-archived-message.ring-2').count(),0,'no fallback to an unrelated message');
    await exitLive.click();
    await exitLive.waitFor({state:'hidden'});
    // Capture a notification while the organizer module is still downloading.
    let releaseOrganizer, organizerStarted;
    const delayedOrganizer = new Promise(resolve=>{organizerStarted=resolve;});
    const unblock = new Promise(resolve=>{releaseOrganizer=resolve;});
    await page.route('**/src/OrganizerAppEntry.tsx',async route=>{
      organizerStarted(); await unblock; await route.continue();
    });
    await page.goto(origin+'/', {waitUntil:'domcontentloaded'});
    await delayedOrganizer;
    const received = await page.evaluate(async url=>{
      const channel=new MessageChannel();
      return new Promise(resolve=>{
        channel.port1.onmessage=e=>{channel.port1.close();resolve(e.data);};
        navigator.serviceWorker.dispatchEvent(new MessageEvent('message',{data:{type:'HOUNIGO_PUSH_NAVIGATE',url},ports:[channel.port2]}));
        setTimeout(()=>resolve('missing'),1500);
      });
    },origin+'/?pushView=live&liveTab=foto&photoId=photo-target');
    assert.equal(received,'received','the entry point acknowledges before the app is mounted');
    releaseOrganizer();
    await exitLive.waitFor();
    await sendData(data);
    await modalImage.waitFor();
    assert.equal(await modalImage.isVisible(),true,'notification captured before organizer startup opens the exact photo');
    console.log('PASS cold/warm/early links, historical photos and comments, retry and missing target');
  } finally {
    if(browser) await browser.close();
    if(server) await server.close();
    fs.rmSync(fixtures,{recursive:true,force:true});
  }
}
run().catch(e=>{console.error(e);process.exit(1)});
