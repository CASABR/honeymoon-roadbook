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
import Mission, {TripMissionsButton} from '../src/components/common/TripMissionsDialog';
import SettingsMenu from '../src/components/common/SettingsMenu';
import {storageService} from '../src/storage/storageService';
import '../src/index.css';
const params=new URLSearchParams(location.search);
storageService.getCurrentTripId=()=>params.get('trip')||'fixture';
storageService.getTimelineForDate=async()=>[{type:'trasporto'}];
function Fixture(){
  const [open,setOpen]=useState(false),[guide,setGuide]=useState(false);
  return <main><TripMissionsButton onClick={()=>setOpen(true)} />
    <SettingsMenu onOpenGuide={()=>setGuide(true)}/>
    {guide&&<p>Guida di prova</p>}
    {open&&<Mission tripId={params.get('trip')||'fixture'} uid={params.get('uid')||'a'} start="2026-12-19" end="2026-12-22" onClose={()=>setOpen(false)} />}</main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
`);
    server=await createServer({root,server:{host:'127.0.0.1',port:0,hmr:false}});
    await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,args:['--no-sandbox']});
    const ctx=await browser.newContext({...devices['iPhone SE'],viewport:{width:320,height:640},timezoneId:'Australia/Melbourne',serviceWorkers:'block'});
    await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin ? r.continue() : r.abort());
    const p=await ctx.newPage();
    const url=origin+'/'+path.basename(dir)+'/';
    const panel=p.getByRole('dialog',{name:'Missioni',exact:true});
    const open=()=>p.getByRole('button',{name:'Missioni del viaggio'}).click();
    const close=()=>panel.getByRole('button',{name:'Chiudi Missioni'}).click();

    await p.clock.setFixedTime(new Date('2026-12-19T13:20:00Z')); // 20 December in Melbourne
    await p.goto(url);
    await open();
    await panel.getByRole('heading',{name:'Dieci minuti fuori programma'}).waitFor();
    assert.equal(await panel.evaluate(el=>el.clientWidth===el.scrollWidth),true);
    await panel.getByRole('button',{name:'Fatta',exact:true}).click();
    await panel.getByText('10 punti',{exact:true}).waitFor();
    await close();
    await p.reload();
    await open();
    await panel.getByText('10 punti',{exact:true}).waitFor();
    assert.equal(await panel.getByRole('button',{name:'Fatta',exact:true}).count(),0);
    await close();

    await p.clock.setFixedTime(new Date('2026-12-20T13:05:00Z')); // 21 December
    await open();
    await panel.getByRole('button',{name:'Salta',exact:true}).click();
    await panel.getByText('Saltata. Nessuna penalità.',{exact:true}).waitFor();
    await panel.getByText('10 punti',{exact:true}).waitFor();
    await close();
    for(const search of ['?uid=b','?trip=other']) {
      await p.goto(url+search);
      await open();
      await panel.getByText('0 punti',{exact:true}).waitFor();
      await panel.getByRole('button',{name:'Fatta',exact:true}).waitFor();
    }

    await p.clock.setFixedTime(new Date('2026-12-23T00:00:00Z'));
    await p.goto(url);
    await open();
    await panel.getByText('Non ci sono missioni da fare oggi.',{exact:true}).waitFor();
    await panel.getByText('10 punti',{exact:true}).waitFor();
    await close();
    const settings=p.getByRole('button',{name:'Apri menu impostazioni'});
    await settings.click();
    await p.getByRole('button',{name:/Aspetto/}).click();
    assert.equal(await p.locator('html').evaluate(el=>el.classList.contains('dark')),true);
    await p.getByText('Aiuto e informazioni',{exact:true}).click();
    await p.getByRole('button',{name:'Guida',exact:true}).click();
    await p.getByText('Guida di prova',{exact:true}).waitFor();
    assert.equal(await p.getByText('Aiuto e informazioni',{exact:true}).count(),0);
    console.log('PASS missione pertinente, punti unici, salta, isolamento locale, giorni viaggio e menu compatto');
  } finally {await browser?.close();await server?.close();await fs.rm(dir,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
