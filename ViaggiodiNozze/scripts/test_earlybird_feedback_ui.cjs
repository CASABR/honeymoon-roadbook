// Real feedback modal with network stub, complementing the real SDK emulator test.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const { chromium, devices }=require('playwright');
const root=path.resolve(__dirname,'..');
const fixture=fs.mkdtempSync(path.join(root,'qa-earlybird-'));
(async()=>{
 const {createServer}=await import('vite');
 let server,browser;
 try {
  fs.writeFileSync(path.join(fixture,'index.html'),'<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="./entry.tsx"></script>');
  fs.writeFileSync(path.join(fixture,'entry.tsx'),`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import EarlyBird from '../src/components/modals/EarlyBirdFeedback';function App(){const[open,setOpen]=useState(false);return <><button onClick={()=>setOpen(true)}>Apri segnalazione</button>{open&&<EarlyBird onClose={()=>setOpen(false)}/>}</>};window.calls=[];window.shouldFail=true;createRoot(document.getElementById('root')).render(<App/>);`);
  const stubs={
   '../../firebase':'export const auth={currentUser:{uid:"qa-verified-user",isAnonymous:false,emailVerified:true,providerData:[{providerId:"google.com"}]}};',
   '../../services/earlyBirdFeedbackService':`export function canSendEarlyBird(user){return !!user?.emailVerified} export async function submitEarlyBirdFeedback(uid,id,text,version){window.calls.push({uid,id,text,version});if(window.shouldFail)throw Error('simulated unavailable')}`,
  };
  server=await createServer({root,cacheDir:path.join(fixture,'.vite-cache'),plugins:[{name:'earlybird-ui-fixture',enforce:'pre',resolveId(id,from){if(from?.endsWith('/EarlyBirdFeedback.tsx')&&Object.hasOwn(stubs,id))return '\0earlybird-stub-'+Object.keys(stubs).indexOf(id);},load(id){if(id.startsWith('\0earlybird-stub-'))return Object.values(stubs)[Number(id.slice(16))];}}],server:{host:'127.0.0.1',port:0,hmr:false}});
  await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
  const context=await browser.newContext({...devices['iPhone 15'],viewport:{width:320,height:568},serviceWorkers:'block'});
  await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const page=await context.newPage();await page.goto(origin+'/'+path.basename(fixture)+'/');
  const open=page.getByRole('button',{name:'Apri segnalazione'});await open.click();
  const dialog=page.getByRole('dialog',{name:'Qualcosa non torna?'});await dialog.waitFor();
  assert.equal(await dialog.getByRole('link',{name:'Privacy'}).count(),1);
  const submit=dialog.getByRole('button',{name:'Invia segnalazione'});assert.equal(await submit.isDisabled(),true);
  const input=dialog.getByRole('textbox');await input.fill('Test contenuto privato');
  await submit.click();await dialog.getByRole('alert').waitFor();
  assert.equal(await input.inputValue(),'Test contenuto privato');
  assert.equal(await page.evaluate(()=>window.calls.length),1);
  const pending=await page.evaluate(()=>Object.entries(sessionStorage).filter(([k])=>k.startsWith('hounigo_earlybird_pending_')));
  assert.equal(pending.length,1);assert.ok(!JSON.stringify(pending).includes('Test contenuto privato'));
  const first=await page.evaluate(()=>window.calls[0]);
  await dialog.getByRole('button',{name:'Chiudi segnalazione'}).click();await open.click();
  await dialog.getByRole('textbox').fill('Test contenuto privato');
  await page.evaluate(()=>window.shouldFail=false);
  await dialog.getByRole('button',{name:'Invia segnalazione'}).click();
  const confirmed=page.getByRole('dialog',{name:'Grazie, esploratore!'});await confirmed.waitFor();
  assert.deepEqual(await page.evaluate(()=>window.calls[1]),first,'Retry after reopening preserves ID, UID, text, version');
  assert.equal(await page.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('hounigo_earlybird_pending_')).length),0);
  await confirmed.getByRole('button',{name:'Torna al viaggio'}).click();
  await context.close();
  console.log('PASS mobile Early bird: validation, failed send preserves text, no raw session content, retry reuses ID, confirmation shown only on success.');
 }finally{await browser?.close();await server?.close();fs.rmSync(fixture,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
