const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');
const fixturePath=path.resolve('src/__routeSmoke.tsx');
(async()=>{
 const {createServer}=await import(pathToFileURL(path.resolve('node_modules/vite/dist/node/index.js')));
 const server=await createServer({server:{port:5194,strictPort:true}, plugins:[{
  name:'route-smoke', enforce:'pre',
  resolveId(id){if(id==='/src/__routeSmoke.tsx') return fixturePath; if(id==='../../services/routingService')return '\0mock-routing';},
  load(id){if (id===fixturePath) return `import React from 'react'; import Dom from 'react-dom/client'; import Badge from './components/common/RouteBadge'; const root=Dom.createRoot(document.getElementById('route-host')); export const draw=(canEdit)=>root.render(<Badge from="Start" to="End" canEdit={canEdit}/>);`;
   if(id==='\0mock-routing')return "export async function getRoute(){return {distanceKm:98.1,formattedDistance:'~98.1 km',formattedDuration:'~1h 24m'}};export async function saveManualRoute(){}";}
 }]});
 await server.listen();
 const browser=await chromium.launch({...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {}),args:['--no-sandbox']});
 try{
 const page=await browser.newPage({isMobile:true,hasTouch:true,viewport:{width:320,height:640}});
 await page.route('**/*',r=>r.request().url().startsWith('http://localhost:5194') ? r.continue():r.abort());
 await page.route('**/route-smoke.html',async r=>r.fulfill({contentType:'text/html',body:await server.transformIndexHtml('/route-smoke.html','<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="route-host" style="margin: 0 18px"></div><script type="module" src="/src/index.css"></script></body></html>')}));
 await page.goto('http://localhost:5194/route-smoke.html');
 await page.evaluate(async()=>{
  window.draw=(await import('/src/__routeSmoke.tsx')).draw;
  window.draw(true);
 });
 const map=page.getByRole('button',{name:'Apri rotta in Google Maps'});
 const edit=page.getByRole('button',{name:'Modifica km o tempo manualmente'});
 for(const width of [320,393]){
   await page.setViewportSize({width,height:650});
   await map.waitFor(); await edit.waitFor();
   const q=await map.evaluate(el=>{
     const row=el.parentElement.parentElement, b=row.getBoundingClientRect();
     const fit=[...row.querySelectorAll('button')].every(x=>{const r=x.getBoundingClientRect();return r.right<=b.right && r.left>=b.left && r.top>=b.top && r.bottom<=b.bottom});
     const stat=row.children[1];return {width:b.width,height:b.height,visible:getComputedStyle(el.querySelector('span')).display!=='none',fitting:fit,statFit:stat.scrollWidth<=stat.clientWidth, sameRow:stat.firstElementChild.getBoundingClientRect().top===stat.lastElementChild.getBoundingClientRect().top || Math.abs(stat.firstElementChild.getBoundingClientRect().top-stat.lastElementChild.getBoundingClientRect().top)<=2, durationFirst:stat.firstElementChild.textContent.trim()==='~1h 24m', emphasis:Number(getComputedStyle(stat.firstElementChild).fontWeight)>Number(getComputedStyle(stat.lastElementChild).fontWeight), icons:row.querySelectorAll('svg').length};
   });
   assert.ok(q.fitting && q.statFit && q.height===34,JSON.stringify(q));
   assert.ok(q.visible && q.sameRow && q.durationFirst && q.emphasis && q.icons===5,JSON.stringify(q));
   console.log('PASS route bar',width,q);
 }
 const walking=page.getByRole('button',{name:'Calcola percorso a piedi',exact:true});
 await walking.tap();
 await walking.waitFor();
 assert.equal(await walking.getAttribute('aria-pressed'),'true');
 await map.waitFor();
 await edit.tap();
 assert.ok(await page.getByRole('button',{name:'Salva'}).isVisible());
 await page.getByRole('button',{name:'Annulla'}).tap();
 await page.evaluate(()=>window.draw(false));
 await edit.waitFor({state:'hidden'});
 await map.waitFor();
 }finally{await browser.close();await server.close();}
})().catch(e=>{console.error(e);process.exit(1)});
