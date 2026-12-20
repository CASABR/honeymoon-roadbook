const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium, devices } = require('playwright');
const root = path.resolve(__dirname, '..');

(async () => {
  const {createServer} = await import('vite');
  const dir = await fs.mkdtemp(path.join(root,'qa-trip-missions-'));
  let browser, server;
  try {
    await fs.writeFile(path.join(dir,'index.html'), '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="entry.tsx"></script>');
    await fs.writeFile(path.join(dir,'entry.tsx'), `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import Mission, {TripMissionQuick, TripMissionsButton} from '../src/components/common/TripMissionsDialog';
import SettingsMenu from '../src/components/common/SettingsMenu';
import {pickMission} from '../src/utils/tripMissions';
import {stopProgress,transferProgress} from '../src/utils/tripMissionProgress';
import '../src/index.css';
const params=new URLSearchParams(location.search);
const fakeStore={
  loadAutomatic(tripId){
    return fetch('/__mission-fixture/'+tripId).then(r=>r.json()).then(data=>({
      ...stopProgress(data.stops||[],'2026-12-19','2026-12-22'),copilot:data.copilot?1:0,
      transfer:transferProgress(data.transports||[],'2026-12-19','2026-12-22')
    }));
  },
  subscribe(tripId,uid,onValue,onError){
    let active=true;
    const load=()=>fetch('/__mission-fixture/'+tripId).then(r=>r.json()).then(data=>{if(active)onValue(data.daily,true,data.challenges);}).catch(()=>{if(active)onError();});
    void load();
    const timer=setInterval(load,100);
    return ()=>{active=false;clearInterval(timer);};
  },
  completeChallenge(tripId,uid,id){
    return fetch('/__mission-fixture/'+tripId,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({challenge:id})}).then(r=>r.json());
  },
  record(tripId,uid,day,status){
    return fetch('/__mission-fixture/'+tripId,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({day,kind:pickMission(day),status})}).then(r=>r.json());
  }
};
function Fixture(){
  const [open,setOpen]=useState(false),[guide,setGuide]=useState(false);
  return <main><TripMissionsButton onClick={()=>setOpen(true)} />
    <SettingsMenu onOpenGuide={()=>setGuide(true)}/>
    {!open&&<TripMissionQuick tripId={params.get('trip')||'fixture'} uid={params.get('uid')||'a'} start="2026-12-19" end="2026-12-22" store={fakeStore} onOpen={()=>setOpen(true)} />}
    {guide&&<p>Guida di prova</p>}
    {open&&<Mission tripId={params.get('trip')||'fixture'} uid={params.get('uid')||'a'} start="2026-12-19" end="2026-12-22" store={fakeStore} onClose={()=>setOpen(false)} />}</main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
`);
    server=await createServer({root,server:{host:'127.0.0.1',port:0,hmr:false}});
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,args:['--no-sandbox']});
    const ctx=await browser.newContext({...devices['iPhone SE'],viewport:{width:320,height:640},timezoneId:'Australia/Melbourne',serviceWorkers:'block'});
    const trips=new Map();
    let holdReads=false;
    const installRoutes=context=>context.route('**/*',r=>{
      const u=new URL(r.request().url());
      if(u.origin!==origin)return r.abort();
      if(!u.pathname.startsWith('/__mission-fixture/'))return r.continue();
      const trip=u.pathname.split('/').pop();
      const rows=trips.get(trip)||{daily:{},challenges:{}};
      if(r.request().method()==='POST'){
        const {day,kind,status,challenge}=r.request().postDataJSON();
        trips.set(trip,rows);
        if(challenge){
          const created=!rows.challenges[challenge];
          rows.challenges[challenge]=true;
          return r.fulfill({json:{created}});
        }
        const created=!rows.daily[day];
        rows.daily[day]??={kind,status};
        return r.fulfill({json:{receipt:rows.daily[day],created}});
      }
      return holdReads ? r.abort() : r.fulfill({json:rows});
    });
    await installRoutes(ctx);
    const p=await ctx.newPage();
    const url=origin+'/'+path.basename(dir)+'/';
    const panel=p.getByRole('dialog',{name:'Missioni',exact:true});
    const open=()=>p.getByRole('button',{name:'Missioni del viaggio'}).click();
    const close=()=>panel.getByRole('button',{name:'Chiudi Missioni'}).click();
    // First open without any stored board or network result: all goal thresholds stay visible.
    holdReads=true;
    const cold=await ctx.newPage();
    await cold.goto(url+'?trip=cold');
    await cold.getByRole('button',{name:'Missioni del viaggio'}).click();
    await cold.getByRole('button',{name:'Livelli',exact:true}).click();
    const coldRanks=cold.getByRole('region',{name:'Livelli del viaggio'});
    await coldRanks.getByText('150 pt',{exact:true}).waitFor();
    assert.equal(await coldRanks.locator('[aria-current="step"]').count(),0);
    await cold.close();
    holdReads=false;


    await p.clock.setFixedTime(new Date('2026-12-19T13:20:00Z')); // 20 December in Melbourne
    await p.goto(url);
    const quick=p.getByRole('button',{name:'Segna fatta la missione di oggi'});
    await quick.waitFor();
    assert.match(await quick.textContent(),/\+5/);
    await quick.click();
    await quick.waitFor({state:'hidden'});
    const celebrate=p.getByRole('dialog',{name:'Missione completata!'});
    await celebrate.getByText('+5 punti al viaggio',{exact:true}).waitFor();
    await celebrate.getByRole('button',{name:'Fatto',exact:true}).click();
    await open();
    const auto=panel.getByRole('region',{name:'Sfide automatiche'});
    await auto.getByText('0/2',{exact:true}).first().waitFor();
    await auto.getByText('Non era alle otto?',{exact:true}).waitFor();
    await auto.getByText('Partiti. E poi?',{exact:true}).waitFor();
    assert.equal(await auto.getByRole('button').count(),0);
    const fixture=trips.get('fixture');
    fixture.stops=[
      {titolo:'Uno',data:'2026-12-19',coordinate:{lat:1,lng:2}},
      {titolo:'Duplicata',data:'2026-12-19',coordinate:{lat:1,lng:2}},
      {titolo:'Due',data:'2026-12-20',coordinate:{lat:1,lng:3}},
      {titolo:'Cancellata',data:'2026-12-21',coordinate:{lat:1,lng:4},deleted:true},
      {titolo:'Fuori viaggio',data:'2026-12-24',coordinate:{lat:1,lng:5}},
    ];
    fixture.copilot=true;
    await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await auto.getByText('+25 punti sfide',{exact:true}).waitFor();
    await auto.getByText('2/3',{exact:true}).waitFor();
    assert.equal(await auto.getByText('Fatta',{exact:true}).count(),2);
    await panel.getByRole('button',{name:'Livelli',exact:true}).click();
    const ranks=panel.getByRole('region',{name:'Livelli del viaggio'});
    assert.deepEqual(await ranks.getByTestId('hounigo-level-stamp').evaluateAll(nodes=>nodes.map(el=>el.getAttribute('data-level'))),['0','15','40','80','150']);
    assert.equal(await ranks.locator('[aria-current="step"]').count(),1);
    assert.equal(await ranks.evaluate(el=>el.clientWidth===el.scrollWidth),true);
    await close();
    holdReads=true;
    await open();
    await panel.getByText('Ultimi punti salvati · in aggiornamento',{exact:true}).waitFor();
    await panel.getByRole('button',{name:'Livelli',exact:true}).click();
    assert.equal(await ranks.locator('[aria-current="step"]').count(),1);
    holdReads=false;

    await panel.getByRole('button',{name:'Sfide',exact:true}).click();
    fixture.stops.push({titolo:'Tre',data:'2026-12-20',coordinate:{lat:1,lng:4}});
    await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await auto.getByText('+45 punti sfide',{exact:true}).waitFor();
    await panel.getByText('Spunti facoltativi',{exact:true}).click();
    await panel.getByRole('region',{name:'Missione di oggi'}).waitFor();
    assert.equal(await panel.evaluate(el=>el.clientWidth===el.scrollWidth),true);
    await panel.getByText('Oggi · Osserva · 5 punti',{exact:true}).waitFor();
    await panel.getByText('10 punti del viaggio',{exact:true}).waitFor();
    assert.equal(await panel.getByTestId('hounigo-level-stamp').getAttribute('data-level'),'0');
    await panel.getByRole('button',{name:'Passate',exact:true}).click();
    await panel.getByText('Giorno 2 dall’inizio del viaggio · +5 pt',{exact:true}).waitFor();
    await panel.getByText('Automatiche completate',{exact:true}).waitFor();
    await close();
    await p.reload();
    await open();
    await panel.getByText('10 punti del viaggio',{exact:true}).waitFor();
    assert.equal(await panel.getByRole('button',{name:'Fatta',exact:true}).count(),0);
    await close();

    await p.clock.setFixedTime(new Date('2026-12-20T13:05:00Z')); // 21 December
    await open();
    await panel.getByText('Spunti facoltativi',{exact:true}).click();
    await panel.getByText('Oggi · Scegli · 15 punti',{exact:true}).waitFor();
    await panel.getByRole('button',{name:'Salta',exact:true}).click();
    await panel.getByText('Saltata. Nessuna penalità.',{exact:true}).waitFor();
    await panel.getByRole('button',{name:'Passate',exact:true}).click();
    const history=panel.getByRole('region',{name:'Missioni passate'});
    await history.getByText('Turista in incognito',{exact:false}).waitFor();
    assert.equal(await history.locator('time[datetime="2026-12-20"]').count(),1);
    assert.equal(await history.locator('time[datetime="2026-12-21"]').count(),0);
    fixture.stops[2].orario='09:15';
    fixture.stops[4].orario='10:15'; // outside trip does not count
    fixture.stops[5].orario='12:30';
    fixture.transports=[{data:'2026-12-21',departureLocation:'A',arrivalLocation:'B',departureTime:'08:15',arrivalTime:'09:45'}];
    await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await history.getByText('Non era alle otto?',{exact:true}).waitFor();
    await history.getByText('Partiti. E poi?',{exact:true}).waitFor();
    await panel.getByRole('button',{name:'Sfide',exact:true}).click();
    await panel.getByText('+80 punti sfide',{exact:true}).waitFor();
    await panel.getByText('10 punti del viaggio',{exact:true}).waitFor();
    await close();
    const second=await browser.newContext({...devices['iPhone SE'],timezoneId:'Australia/Melbourne',serviceWorkers:'block'});
    await installRoutes(second);
    const copilot=await second.newPage();
    await copilot.clock.setFixedTime(new Date('2026-12-20T13:05:00Z'));
    await copilot.goto(url+'?uid=b');
    await copilot.getByRole('button',{name:'Missioni del viaggio'}).click();
    const theirPanel=copilot.getByRole('dialog',{name:'Missioni',exact:true});
    await theirPanel.getByText('10 punti del viaggio',{exact:true}).waitFor();
    await theirPanel.getByText('Spunti facoltativi',{exact:true}).click();
    await theirPanel.getByText('Saltata. Nessuna penalità.',{exact:true}).waitFor();
    assert.equal(await copilot.getByRole('dialog',{name:'Missione completata!'}).count(),0);
    assert.equal(await theirPanel.getByRole('button',{name:'Fatta',exact:true}).count(),0);
    await copilot.goto(url+'?uid=b&trip=other');
    await copilot.getByRole('button',{name:'Missioni del viaggio'}).click();
    await theirPanel.getByText('5 punti del viaggio',{exact:true}).waitFor();
    await theirPanel.getByText('Spunti facoltativi',{exact:true}).click();
    await theirPanel.getByRole('button',{name:'Fatta',exact:true}).waitFor();
    await second.close();

    await p.clock.setFixedTime(new Date('2026-12-21T13:05:00Z')); // 22 December
    await open();
    await panel.getByText('Spunti facoltativi',{exact:true}).click();
    await panel.getByText('Oggi · Fai · 10 punti',{exact:true}).waitFor();
    await panel.getByRole('button',{name:'Fatta',exact:true}).click();
    await celebrate.getByText('Nuovo titolo: Curiosi di strada',{exact:true}).waitFor();
    assert.equal(await celebrate.getByTestId('hounigo-level-stamp').getAttribute('data-level'),'15');
    await celebrate.getByRole('button',{name:'Fatto',exact:true}).click();
    await panel.getByText('20 punti del viaggio',{exact:true}).waitFor();
    await panel.getByText('Curiosi di strada',{exact:true}).waitFor();
    assert.equal(await panel.getByTestId('hounigo-level-stamp').getAttribute('data-level'),'15');
    assert.equal(await panel.getByTestId('hounigo-level-stamp').count(),1);
    const board=panel.getByRole('region',{name:'Sfide del viaggio'});
    assert.equal(await board.locator('summary').count(),5);
    assert.equal(await panel.getByRole('progressbar').count(),1);
    const card=board.locator('details').filter({hasText:'Il piano B che vince'});
    await card.locator('summary').click();
    await card.getByRole('button',{name:'Completa: Il piano B che vince'}).click();
    await celebrate.getByText('+15 punti al viaggio',{exact:true}).waitFor();
    await celebrate.getByRole('button',{name:'Fatto',exact:true}).click();
    await panel.getByText('35 punti del viaggio',{exact:true}).waitFor();
    await board.getByText('1/5 fatte',{exact:true}).waitFor();
    assert.equal(await card.getByRole('button',{name:'Completa: Il piano B che vince'}).count(),0);
    await close();

    await p.clock.setFixedTime(new Date('2026-12-23T00:00:00Z'));
    await p.goto(url);
    await open();
    await panel.getByText('Spunti facoltativi',{exact:true}).click();
    await panel.getByText('Non ci sono missioni da fare oggi.',{exact:true}).waitFor();
    await panel.getByText('35 punti del viaggio',{exact:true}).waitFor();
    await panel.getByRole('region',{name:'Sfide del viaggio'}).getByText('1/5 fatte',{exact:true}).waitFor();
    await panel.getByRole('button',{name:'Passate',exact:true}).click();
    await panel.getByRole('region',{name:'Missioni passate'}).getByText('Saltata',{exact:true}).waitFor();
    await panel.getByText('Spunti del viaggio fatti',{exact:true}).waitFor();
    await close();
    const settings=p.getByRole('button',{name:'Apri menu impostazioni'});
    await settings.click();
    await p.getByRole('button',{name:/Aspetto/}).click();
    assert.equal(await p.locator('html').evaluate(el=>el.classList.contains('dark')),true);
    await p.locator('summary').filter({hasText:'Aiuto e informazioni'}).click();
    await p.getByRole('button',{name:'Guida',exact:true}).click();
    await p.getByText('Guida di prova',{exact:true}).waitFor();
    assert.equal(await p.locator('summary').filter({hasText:'Aiuto e informazioni'}).count(),0);
    console.log('PASS missione giornaliera, punti condivisi con il copilota, isolamento viaggi e menu compatto');
  } finally {await browser?.close();await server?.close();await fs.rm(dir,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});

