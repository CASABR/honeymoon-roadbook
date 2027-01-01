const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium, webkit, devices } = require('playwright');
const root = path.resolve(__dirname, '..');

(async () => {
  const {createServer} = await import('vite');
  const dir = await fs.mkdtemp(path.join(root,'qa-trip-missions-'));
  let browser,server;
  try {
    await fs.writeFile(path.join(dir,'index.html'), '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="entry.tsx"></script>');
    await fs.writeFile(path.join(dir,'entry.tsx'), `
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import Mission,{TripMissionQuick,TripMissionsButton} from '../src/components/common/TripMissionsDialog';
import SettingsMenu from '../src/components/common/SettingsMenu';
import {stopProgress,transferProgress,noteProgress,travelNoteDayProgress,eligibleAutoAwards} from '../src/utils/tripMissionProgress';
import '../src/index.css';
const params=new URLSearchParams(location.search);
const fakeStore={
  async loadAutomatic(tripId,uid,start,end,onProgress,options){
    const data=await fetch('/__mission-fixture/'+tripId).then(r=>r.json());
    const notePart=data.partial?{note:null,journal:null,chronicle:null}:{...noteProgress(data.notes||[]),chronicle:travelNoteDayProgress(data.notes||[],'2026-12-19','2026-12-22')};
    onProgress?.(notePart);
    if(params.has('progressive'))await new Promise(resolve=>window.releaseMissionReads=resolve);
    const progress={...stopProgress(data.stops||[],start,end),copilot:data.copilot?1:0,transfer:transferProgress(data.transports||[],start,end),...notePart};
    const eligible=options?.award?eligibleAutoAwards(progress,start,end,options.known):[];
    if(eligible.length)await fetch('/__mission-fixture/'+tripId+'/awards',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(eligible)});
    return progress;
  },
  subscribe(tripId,uid,onValue,onError){let active=true;const load=()=>fetch('/__mission-fixture/'+tripId).then(r=>r.json()).then(data=>{if(active)onValue(data.daily,true,data.challenges,data.awards||{});}).catch(()=>{if(active)onError();});void load();const timer=setInterval(load,100);return()=>{active=false;clearInterval(timer);};},
  completeChallenge(){return fetch('/__mission-fixture/forbidden',{method:'POST'});},
  record(){return fetch('/__mission-fixture/forbidden',{method:'POST'});}
};
function Fixture(){const [open,setOpen]=useState(false),[guide,setGuide]=useState(false);const board={tripId:params.get('trip')||'fixture',uid:params.get('uid')||'a',start:params.has('short')?'2026-12-20':'2026-12-19',end:params.has('short')?'2026-12-20':'2026-12-22',store:fakeStore};return <main><TripMissionsButton onClick={()=>setOpen(true)}/><SettingsMenu onOpenGuide={()=>setGuide(true)}/>{!open&&<TripMissionQuick {...board} onOpen={()=>setOpen(true)}/>} {guide&&<p>Guida di prova</p>}{open&&<Mission {...board} onClose={()=>setOpen(false)}/>}</main>}
createRoot(document.getElementById('root')!).render(<Fixture/>);
`);
    server=await createServer({root,cacheDir:path.join(dir,'.vite-cache'),server:{host:'127.0.0.1',port:0,hmr:false}});
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser=process.env.HOUNIGO_TEST_WEBKIT_PATH ? await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH}) : await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
    const ctx=await browser.newContext({...devices['iPhone SE'],viewport:{width:320,height:640},timezoneId:'Australia/Melbourne',serviceWorkers:'block'});
    const trips=new Map([['fixture',{daily:{'2026-12-19':{kind:'detail',status:'done'},'2026-12-20':{kind:'sound',status:'skipped'},'2026-02-31':{kind:'choice',status:'done'},'2099-12-31':{kind:'sound',status:'done'}},challenges:{improvise:true},notes:[]}]]);
    let holdReads=false,reads=0,writes=0,awardWrites=0;
    const installRoutes=context=>context.route('**/*',r=>{
      const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();
      if(!u.pathname.startsWith('/__mission-fixture/'))return r.continue();
      if(r.request().method()==='POST'&&u.pathname.endsWith('/awards')){
        const trip=u.pathname.split('/').at(-2),row=trips.get(trip)||{daily:{},challenges:{},awards:{}};
        row.awards??={};for(const id of r.request().postDataJSON()){if(!row.awards[id]){awardWrites++;row.awards[id]=true;}}
        trips.set(trip,row);return r.fulfill({json:{ok:true}});
      }
      if(r.request().method()==='POST'){writes++;return r.fulfill({status:403,json:{error:'No manual mission write'}});}
      reads++;const row=trips.get(u.pathname.split('/').pop())||{daily:{},challenges:{}};
      return holdReads?r.abort():r.fulfill({json:row});
    });
    await installRoutes(ctx);
    const p=await ctx.newPage(),url=origin+'/'+path.basename(dir)+'/';
    await p.addInitScript(()=>{
      window.premiumRankImprints=0;
      const base=Element.prototype.animate;
      Element.prototype.animate=function(...args){
        if(this.dataset?.testid==='hounigo-level-stamp') window.premiumRankImprints++;
        return base.apply(this,args);
      };
    });

    const panel=p.getByRole('dialog',{name:'Missioni',exact:true});
    const open=()=>p.getByRole('button',{name:'Missioni del viaggio'}).click();
    const close=()=>panel.getByRole('button',{name:'Chiudi Missioni'}).click();
    const tab=name=>panel.getByRole('button',{name,exact:true}).click();
    const date=new Date('2026-12-19T13:20:00Z'); // Dec 20 Melbourne
    await p.clock.setFixedTime(date);await p.goto(url);
    const quick=p.getByRole('button',{name:/Apri Missioni:/});await quick.waitFor();
    assert.equal(reads,0,'Viaggio quick strip does not fetch private mission data');
    assert.equal(await p.getByRole('button',{name:/Segna fatta|Completa:/}).count(),0);
    await quick.click();
    await panel.getByText('45 punti del viaggio',{exact:true}).waitFor();
    assert.equal(await p.evaluate(()=>window.premiumRankImprints),0,'Opening the passport does not celebrate old levels');
    await panel.getByText('Timbri +0 · calendario 5 · storico 40',{exact:true}).waitFor();
    const auto=panel.getByRole('region',{name:'Timbri rilevati dai dati'});
    assert.equal(await panel.getByRole('region',{name:'Spunto di oggi'}).count(),0);
    assert.equal(await panel.getByText("Altre idee per l'avventura",{exact:true}).count(),0);
    assert.equal(await panel.getByText('Il piano B che vince',{exact:true}).count(),0);
    await panel.getByRole('heading',{name:'Timbri automatici'}).waitFor();

    await auto.getByRole('article').filter({hasText:'Souvenir da zero euro'}).getByText('0/1',{exact:true}).waitFor();
    assert.equal(await panel.getByRole('button',{name:/Segna fatta|Completa:/}).count(),0);
    assert.equal(await panel.evaluate(el=>el.clientWidth===el.scrollWidth),true);
    const fixture=trips.get('fixture');
    fixture.notes=[{id:'a',recordKind:'nota',content:'Un dettaglio',createdAt:Date.parse('2026-12-19T12:00:00Z')},{id:'dup',recordKind:'nota',content:'  UN   DETTAGLIO '},
      {id:'deposit',recordKind:'deposit_tracker',content:'No'},{id:'copilota_2026-12-20',recordKind:'nota',content:'Piano'}];
    await p.evaluate(()=>window.dispatchEvent(new Event('roadbook_cloud_synced')));
    await auto.getByText('Nuovi punti!',{exact:true}).waitFor();
    assert.equal(await auto.locator('.hounigo-stamp-notice-icon').evaluate(el=>getComputedStyle(el).animationName),'hounigoStampImprint');
    await auto.getByRole('article').filter({hasText:'Taccuino di bordo'}).getByText('1/3',{exact:true}).waitFor();
    await auto.getByRole('button',{name:'Chiudi avviso timbro'}).click();
    fixture.notes.push({id:'b',recordKind:'nota',content:'Una scoperta',createdAt:Date.parse('2026-12-20T12:00:00Z')},{id:'c',recordKind:'nota',content:'Un ricordo',createdAt:Date.parse('2026-12-21T12:00:00Z')});
    fixture.stops=[{title:'A',data:'2026-12-19',coordinate:{lat:1,lng:2},orario:'09:00'},
      {title:'B',data:'2026-12-20',coordinate:{lat:1,lng:3},orario:'09:00'},
      {title:'C',data:'2026-12-20',coordinate:{lat:1,lng:4},orario:'10:00'},
      {title:'Fuori',data:'2026-12-24',coordinate:{lat:1,lng:5}}];
    fixture.copilot=true;
    fixture.transports=[{data:'2026-12-20',departureLocation:'A',arrivalLocation:'B',departureTime:'08:15',arrivalTime:'09:45'}];
    await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await auto.getByText('8/8 ottenuti',{exact:true}).waitFor();
    await auto.getByRole('article').filter({hasText:'Cronista a puntate'}).getByText('Ottenuto',{exact:true}).waitFor();
    await panel.getByText(/Il viaggio prende forma/).click();
    await panel.getByText('145 punti del viaggio',{exact:true}).waitFor();
    await p.waitForFunction(()=>window.premiumRankImprints===1);
    await panel.getByText('Timbri +100 · calendario 5 · storico 40',{exact:true}).waitFor();
    assert.equal(awardWrites,8);
    assert.equal(await panel.getByRole('button',{name:/Segna fatta|Completa:/}).count(),0);
    assert.equal(writes,0,'No manual claim writes');
    await tab('Livelli');const ranks=panel.getByRole('region',{name:'Livelli del viaggio'});
    assert.deepEqual(await ranks.getByTestId('hounigo-level-stamp').evaluateAll(nodes=>nodes.map(el=>el.getAttribute('data-level'))),['0','15','40','80','150']);
    assert.equal(await ranks.locator('[aria-current="step"]').count(),1);
    assert.equal(await ranks.locator('[aria-current="step"]').getByText('Capitani del fuori programma',{exact:true}).count(),1);
    assert.equal(await ranks.evaluate(el=>el.clientWidth===el.scrollWidth),true);
    await tab('Passate');const history=panel.getByRole('region',{name:'Missioni passate'});
    await history.getByText('Diario dei timbri',{exact:true}).waitFor();
    await history.getByText('Archivio precedente',{exact:true}).click();
    await history.getByText('2026-02-31',{exact:true}).waitFor();
    await history.getByText('31/12/2099',{exact:true}).waitFor();
    await history.getByText('Saltata',{exact:true}).waitFor();
    await history.getByText('Il piano B che vince · +15 pt storici',{exact:true}).waitFor();
    await history.getByText('Giorno 2 dall’inizio del viaggio · +5 pt',{exact:true}).waitFor();
    await close();
    // Last good state is not replaced by zero on a partial/unavailable read.
    fixture.partial=true;await open();await auto.getByText('8/8 ottenuti',{exact:true}).waitFor();
    assert.equal(await p.evaluate(()=>window.premiumRankImprints),1,'No replay on closing and reopening the passport');
    await auto.getByText('Alcuni riscontri da aggiornare.',{exact:true}).waitFor();
    await close();
    holdReads=true;await open();await panel.getByText('Ultimi punti salvati · in aggiornamento',{exact:true}).waitFor();
    await tab('Livelli');assert.equal(await ranks.locator('[aria-current="step"]').count(),1);await close();holdReads=false;fixture.partial=false;
    // Tasks can be dated or even carry imported coordinates, but they are
    // never destinations; a cancelled transport is not new planning evidence.
    trips.set('tasks-only',{daily:{},challenges:{},notes:[],stops:[
      {title:'Check-in',sottocategoria:'Task',data:'2026-12-19',orario:'08:00',coordinate:{lat:1,lng:1}},
      {title:'Voucher',sottocategoria:'Task',data:'2026-12-19',orario:'09:00',coordinate:{lat:1,lng:2}},
      {title:'Promemoria',sottocategoria:'Task',data:'2026-12-20',orario:'10:00',coordinate:{lat:1,lng:3}}
    ],transports:[{date:'2026-12-20',departureLocation:'A',arrivalLocation:'B',departureTime:'08:00',arrivalTime:'09:00',status:'prenotato',cancellation:{reason:'viaggiatore',refundStatus:'nessun_addebito'}}]});
    await p.goto(url+'?trip=tasks-only');await open();
    await auto.getByText('0/8 ottenuti',{exact:true}).waitFor();
    await panel.getByText(/Il viaggio prende forma/).click();
    await auto.getByRole('article').filter({hasText:'Il piano batte la chat'}).getByText('0/2',{exact:true}).waitFor();
    await auto.getByRole('article').filter({hasText:'Dove hai detto che andiamo?'}).getByText('0/3',{exact:true}).waitFor();
    await auto.getByRole('article').filter({hasText:'Non era alle otto?'}).getByText('0/2',{exact:true}).waitFor();
    await auto.getByRole('article').filter({hasText:'Partiti. E poi?'}).getByText('0/1',{exact:true}).waitFor();
    assert.equal(awardWrites,8,'No new points for task-only trip');
    await close();
    // Another trip cannot inherit the first trip's evidence or historic score.
    await p.goto(url+'?trip=other');await open();await panel.getByText('5 punti del viaggio',{exact:true}).waitFor();
    await auto.getByText('0/8 ottenuti',{exact:true}).waitFor();await close();
    const second=await browser.newContext({...devices['iPhone SE'],viewport:{width:390,height:844},timezoneId:'Australia/Melbourne',serviceWorkers:'block'});
    await installRoutes(second);const copilot=await second.newPage();await copilot.clock.setFixedTime(date);await copilot.goto(url+'?uid=b');
    await copilot.getByRole('button',{name:'Missioni del viaggio'}).click();const their=copilot.getByRole('dialog',{name:'Missioni'});
    await their.getByText('145 punti del viaggio',{exact:true}).waitFor();await their.getByText('8/8 ottenuti',{exact:true}).waitFor();
    assert.equal(await their.evaluate(el=>el.clientWidth===el.scrollWidth),true);await second.close();
    const savedNotes=fixture.notes;fixture.notes=[];await p.goto(url);await open();
    await panel.getByText('145 punti del viaggio',{exact:true}).waitFor();await auto.getByText('8/8 ottenuti',{exact:true}).waitFor();await close();fixture.notes=savedNotes;assert.equal(awardWrites,8);
    // Cold offline board shows all rank thresholds but no fabricated current rank.
    holdReads=true;await p.goto(url+'?trip=cold');await open();await tab('Livelli');
    await ranks.getByText('150 pt',{exact:true}).waitFor();assert.equal(await ranks.locator('[aria-current="step"]').count(),0);await close();holdReads=false;
    // Independent fast note evidence must render before deliberately held stop/member/transport results.
    trips.set('progressive',{daily:{},challenges:{},notes:fixture.notes,stops:fixture.stops,transports:fixture.transports,copilot:true});
    await p.emulateMedia({reducedMotion:'reduce'});
    await p.goto(url+'?trip=progressive&progressive=1');await open();
    await auto.getByRole('article').filter({hasText:'Cronista a puntate'}).getByText('In attesa punti',{exact:true}).waitFor();
    await auto.getByText('Aggiornamento in corso…',{exact:true}).waitFor();
    await p.evaluate(()=>window.releaseMissionReads());
    await auto.getByText('8/8 ottenuti',{exact:true}).waitFor();
    assert.equal(await p.evaluate(()=>window.premiumRankImprints),0,'No rank animation with reduced motion');
    await close();await p.emulateMedia({reducedMotion:'no-preference'});
    await p.goto(url+'?short=1&trip=short');
    await p.getByRole('button',{name:'Apri Missioni: Timbri automatici'}).waitFor();
    await open();
    await panel.getByRole('heading',{name:'Timbri automatici'}).waitFor();
    assert.equal(await panel.getByRole('heading',{name:'Un giorno, un ricordo'}).count(),0);
    assert.equal(await auto.getByRole('article').filter({hasText:'Cronista a puntate'}).count(),0);
    await panel.getByText(/Il viaggio prende forma/).click();
    assert.equal(await auto.getByRole('article').filter({hasText:'Il piano batte la chat'}).count(),0);
    await close();
    await p.clock.setFixedTime(new Date('2026-12-23T00:00:00Z'));await p.goto(url);assert.equal(await p.getByRole('button',{name:/Apri Missioni:/}).count(),0);
    const settings=p.getByRole('button',{name:'Apri menu impostazioni'});await settings.click();
    await p.getByRole('button',{name:/Aspetto/}).click();assert.equal(await p.locator('html').evaluate(el=>el.classList.contains('dark')),true);
    await p.locator('summary').filter({hasText:'Aiuto e informazioni'}).click();await p.getByRole('button',{name:'Guida',exact:true}).click();
    await p.getByText('Guida di prova',{exact:true}).waitFor();assert.equal(await p.locator('summary').filter({hasText:'Aiuto e informazioni'}).count(),0);
    assert.equal(writes,0);console.log('PASS mobile passport, automatic award points, durable receipts after edit, no duplicate/manual writes, shared score, level and legacy history');
  } finally {await browser?.close();await server?.close();await fs.rm(dir,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
