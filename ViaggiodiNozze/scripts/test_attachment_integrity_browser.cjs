const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {chromium,webkit,devices}=require('playwright');
const {jsPDF}=require('jspdf');
const root=path.resolve(__dirname,'..');
(async()=>{
 const {createServer}=await import('vite');
 const fixture=await fs.mkdtemp(path.join(root,'qa-attachment-integrity-'));
 let server,browser;
 try{
 await fs.writeFile(path.join(fixture,'index.html'),'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="entry.tsx"></script>');
 await fs.writeFile(path.join(fixture,'entry.tsx'),`
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import DocumentValidityModal from '../src/components/modals/DocumentValidityModal';import AttachmentListRow from '../src/components/common/AttachmentListRow';import LightboxCarousel from '../src/components/common/LightboxCarousel';
import {attachmentAvailability,processFileForAttachment,verifyOfflineImage,openAttachmentInNewTab} from '../src/utils/fileAttachment';import '../src/index.css';
Object.assign(window,{attachmentAvailability,processFileForAttachment,verifyOfflineImage,openAttachmentInNewTab,saves:[],openCalls:[]});
const nativeRead=FileReader.prototype.readAsDataURL;FileReader.prototype.readAsDataURL=function(blob){if(window.holdRead){window.releaseRead=()=>nativeRead.call(this,blob);return;}nativeRead.call(this,blob)};
window.open=(...args)=>{window.openCalls.push(args);return {closed:false}};
const row={id:'broken-file',name:'Troncato.png',type:'image',dataUrl:'data:image/png;base64,AAAA',size:3,createdAt:'2026-12-30'};
const doc={id:'test',category:'altro',title:'Documento sintetico',attachments:[],status:'Valido',updatedAt:1};
function App(){const [opened,setOpened]=useState(false),[lightbox,setLightbox]=useState(null),[activeDoc,setActiveDoc]=useState(doc);window.switchDoc=()=>setActiveDoc({...doc,id:'another-doc',title:'Secondo documento'});window.showLightbox=data=>setLightbox({...row,dataUrl:data});return <><AttachmentListRow attachment={row} onView={()=>setLightbox(row)}/><button onClick={()=>setOpened(true)}>Modifica documento</button><DocumentValidityModal isOpen={opened} document={activeDoc} onClose={()=>setOpened(false)} onSave={updated=>{window.saves.push(updated)}}/>{lightbox&&<LightboxCarousel isOpen items={[lightbox]} onClose={()=>setLightbox(null)}/>}</>}
createRoot(document.getElementById('root')).render(<App/>);
`);
 server=await createServer({root,server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{name:'attachment-integrity-fixture',enforce:'pre',resolveId(id){if(id.endsWith('/storageService'))return '\0fixture-doc-scope'},load(id){if(id==='\0fixture-doc-scope')return 'export const storageService={captureTicketAttachmentScope:()=>{let active=true;return {isCurrent:()=>active,dispose:()=>{active=false}}}};'}}]});
 await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
 browser=process.env.HOUNIGO_TEST_WEBKIT_PATH?await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH}):await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
 const ctx=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});const external=[];await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():(external.push(r.request().url()),r.abort()));
 const p=await ctx.newPage();p.setDefaultTimeout(10000);await p.goto(origin+'/'+path.basename(fixture)+'/');
 await p.getByText('Non salvato qui',{exact:true}).waitFor();assert.equal(await p.getByRole('button',{name:'Visualizza Troncato.png'}).isDisabled(),true);
 const results=await p.evaluate(async()=>{const c=document.createElement('canvas');c.width=16;c.height=16;c.getContext('2d').fillRect(0,0,16,16);const result={};for(const type of ['image/png','image/jpeg','image/webp']){const data=c.toDataURL(type);result[type]={data,state:window.attachmentAvailability(data)};await window.verifyOfflineImage(data);}return result});
 for(const v of Object.values(results))assert.equal(v.state,'offline');
 const jump=await p.evaluate(()=>{return [window.openAttachmentInNewTab('javascript:alert(1)'),window.openAttachmentInNewTab('data:text/html;base64,PGgxPng8L2gxPg=='),window.openCalls.length]});assert.deepEqual(jump,[false,false,0]);
 const png=Buffer.from(results['image/png'].data.split(',')[1],'base64');
 const pdf=new jsPDF();pdf.text('Test document',20,20);const pdfBytes=Buffer.from(pdf.output('arraybuffer'));
 const invalidPng=Buffer.concat([png.subarray(0,33),png.subarray(png.length-12)]); // IHDR + IEND, no actual picture
 const badData='data:image/png;base64,'+invalidPng.toString('base64');
 const decoder=await p.evaluate(async data=>{try{await window.verifyOfflineImage(data);return 'accepted'}catch{return 'rejected'}},badData);assert.equal(decoder,'rejected');
 await p.evaluate(data=>window.showLightbox(data),badData);await p.getByText(/questo dispositivo non riesce a visualizzarlo/).waitFor();
 await p.getByRole('button',{name:'Chiudi',exact:true}).click();
 // Invalid body and damaged EXIF-stripping fallback are never stored as a new file.
 const rejected=await p.evaluate(async data=>{const file=new File([Uint8Array.from(atob(data.split(',')[1]),c=>c.charCodeAt(0))],'broken.png',{type:'image/png'});for(const option of [undefined,{stripExif:true}]){try{await window.processFileForAttachment(file,option);return false}catch{}}return true},badData);assert.equal(rejected,true);
 await p.getByRole('button',{name:'Modifica documento'}).click();
 await p.evaluate(()=>{window.holdRead=true;window.releaseRead=null});
 await p.locator('input[type=file]').setInputFiles({name:'buono.png',mimeType:'image/png',buffer:png});await p.waitForFunction(()=>typeof window.releaseRead==='function');
 assert.equal(await p.getByRole('button',{name:'Lettura file…'}).isDisabled(),true);
 assert.equal(await p.evaluate(()=>window.saves.length),0);
 await p.evaluate(()=>{window.holdRead=false;window.releaseRead()});
 await p.getByText('buono.png',{exact:true}).waitFor();
 await p.locator('input[type=file]').setInputFiles([{name:'rotto.pdf',mimeType:'application/pdf',buffer:pdfBytes.subarray(0,256)},{name:'integro.pdf',mimeType:'application/pdf',buffer:pdfBytes}]);
 await p.getByRole('alert').filter({hasText:'rotto.pdf'}).waitFor();await p.getByText('integro.pdf',{exact:true}).waitFor();
 await p.getByRole('button',{name:'Salva Validità'}).click();
 await p.waitForFunction(()=>window.saves.length===1);
 assert.deepEqual(await p.evaluate(()=>window.saves[0].attachments.map(a=>a.name)),['buono.png','integro.pdf']);
 await p.getByRole('button',{name:'Modifica documento'}).click();
 await p.evaluate(()=>{window.holdRead=true;window.releaseRead=null});
 await p.locator('input[type=file]').setInputFiles({name:'from-old-document.png',mimeType:'image/png',buffer:png});
 await p.waitForFunction(()=>typeof window.releaseRead==='function');
 await p.evaluate(()=>window.switchDoc());await p.getByText('Secondo documento',{exact:true}).waitFor();
 await p.evaluate(()=>{window.holdRead=false;window.releaseRead()});await p.waitForTimeout(200);
 assert.equal(await p.getByText('from-old-document.png',{exact:true}).count(),0);
 await p.getByRole('button',{name:'Salva Validità'}).click();
 await p.waitForFunction(()=>window.saves.length===2);assert.deepEqual(await p.evaluate(()=>window.saves[1].attachments),[]);
 assert.deepEqual(external,[]);
 console.log('PASS real mobile browser: valid PNG/JPEG/WebP, corrupt image state, actual decode, blocked unsafe links, upload waits for bytes and saves only valid files');
 }finally{if(browser)await browser.close();if(server)await server.close();await fs.rm(fixture,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1});
