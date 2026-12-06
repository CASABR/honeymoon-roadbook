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
  for(const warm of [false,true]){
    const handlers=new Map(), actions=[];
    const existing={url:scope,focus:async()=>actions.push('focus'),navigate:async()=>{throw new Error('in-place navigation unavailable');},postMessage:msg=>actions.push(msg.type,msg.url)};
    runInNewContext(fs.readFileSync(path.join(root,'public/push-sw.js'),'utf8'),{
      URL,self:{registration:{scope},addEventListener:(name,fn)=>handlers.set(name,fn)},
      clients:{matchAll:async()=>warm?[existing]:[],openWindow:async url=>actions.push('open',url)},
    });
    let pending;
    handlers.get('notificationclick')({notification:{close:()=>{},data:{url:href}},waitUntil:promise=>pending=promise});
    await pending;
    assert.deepEqual(actions,warm?['focus','HOUNIGO_PUSH_NAVIGATE',href]:['open',href]);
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
const noop=()=>{};
export default function Fixture({onBack}: {onBack?:()=>void}) {
  const [data,setData] = useState<any>(null);
  useEffect(()=>{
    const update=(e:Event)=>setData((e as CustomEvent).detail);
    window.addEventListener('test-push-fixtures',update);
    return ()=>window.removeEventListener('test-push-fixtures',update);
  },[]);
  return <><button type="button" onClick={onBack}>Esci dal LIVE fittizio</button>
    <LiveEditorialExperience isExternal={false} activeTripId="test-push-nav" location={null} realLocation={null} mapSearchUrl="" tileGrid={[]} tileLoadFailed={false} onTileError={noop} gpsError={null} isDetectingGps={false} canControlGps={false} deviceLabel="Owner" statusMessage="" statusUpdatedAt="" canPublish={false} isEditingStatus={false} tempStatus="" onTempStatusChange={noop} onToggleStatusEdit={noop} onSaveStatus={noop} liveTextMessage="" onLiveTextChange={noop} onSendMessage={noop} isSendingMessage={false} messageError={null} messageSuccess={null} updates={[]} reactions={{}} onReaction={noop} onShare={noop} copiedLink={false} online
      onAddPhotoComment={async()=>{}} galleryPhotos={data?.photos || []} photoComments={data?.comments || {}} guestMessages={data?.messages || []} />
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
    console.log('PASS cold comment, stable photo on new arrival, warm reopen and exact nested reply');
  } finally {
    if(browser) await browser.close();
    if(server) await server.close();
    fs.rmSync(fixtures,{recursive:true,force:true});
  }
}
run().catch(e=>{console.error(e);process.exit(1)});
