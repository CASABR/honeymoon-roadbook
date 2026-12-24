const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, devices } = require('playwright');
const root = path.resolve(__dirname, '..');
const fixture = fs.mkdtempSync(path.join(root, 'qa-admin-access-layout-'));
(async()=>{
  let server,browser;
  try {
    fs.writeFileSync(path.join(fixture,'index.html'), '<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="./entry.tsx"></script>');
    fs.writeFileSync(path.join(fixture,'entry.tsx'), `
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import '../src/index.css';import {AdminUserAccessTable} from '../src/views/altro/AdminUserAccessTable';
const people=[{uid:'fixture-user-11111111111111111111111111111111111111111',displayName:'Persona sintetica dal nome molto lungo',isAnonymous:false,lastAccessAt:1,lastSeenAt:2},{uid:'fixture-user-2',displayName:null,isAnonymous:true,lastAccessAt:null,lastSeenAt:null}];
function Fixture(){const [copied,setCopied]=useState(null);return <div className="p-3"><AdminUserAccessTable usersList={people} loadingUsers={false} trips={[{id:'fixture-trip',title:'Un titolo di viaggio sintetico particolarmente lungo ma leggibile',ownerUid:people[0].uid}]} copiedUid={copied} onCopyUid={uid=>{window.copied=uid;setCopied(uid)}} formatTimestamp={n=>n===1?'24/12/2026 10:00':'24/12/2026 10:15'}/></div>};
createRoot(document.querySelector('#root')).render(<Fixture/>);`);
    const {createServer}=await import('vite');
    server=await createServer({root,cacheDir:path.join(fixture,'.vite'),server:{host:'127.0.0.1',port:0,watch:null,hmr:false}});await server.listen();
    const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,args:['--no-sandbox']});
    const url=origin+'/'+path.basename(fixture)+'/';
    for (const width of [320,393,820,1280]) {
      const context=await browser.newContext({...devices['iPhone 13 mini'],viewport:{width,height:800},serviceWorkers:'block'});
      await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
      const page=await context.newPage();await page.goto(url);
      const table=page.getByTestId('admin-user-access-list');await table.waitFor();
      const rows=table.getByTestId('admin-user-access-row');assert.equal(await rows.count(),2);
      const geometry=await table.evaluate(el=>({width:el.clientWidth,scrollWidth:el.scrollWidth,pageWidth:document.documentElement.clientWidth,pageScroll:document.documentElement.scrollWidth,
        heights:[...el.querySelectorAll('[data-testid="admin-user-access-row"]')].map(r=>r.getBoundingClientRect().height),display:getComputedStyle(el.querySelector('[data-testid="admin-user-access-row"]')).display}));
      assert.ok(geometry.pageScroll<=geometry.pageWidth+2,JSON.stringify(geometry));
      if(width<1024){assert.equal(geometry.display,'grid');assert.ok(geometry.scrollWidth<=geometry.width+2,JSON.stringify(geometry));assert.ok(geometry.heights.every(h=>h<240),JSON.stringify(geometry));}
      else {assert.equal(geometry.display,'table-row');assert.ok(geometry.heights.every(h=>h<110),JSON.stringify(geometry));}
      await rows.first().getByRole('button',{name:/Copia UID/}).click();
      assert.match(await page.evaluate(()=>window.copied),/^fixture-user-111/);
      await rows.first().getByText('✓ Copiato',{exact:true}).waitFor();
      assert.match(await rows.first().innerText(),/24\/12\/2026 10:15/);assert.match(await rows.last().innerText(),/Non disponibile/);
      await context.close();
    }
    console.log('PASS Admin user access: responsive stacked rows (320/393/820), desktop table, full labels and UID copy.');
  }finally{await browser?.close();await server?.close();fs.rmSync(fixture,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
