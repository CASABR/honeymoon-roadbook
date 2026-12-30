const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {chromium,webkit,devices}=require('playwright');
const {jsPDF}=require('jspdf');
const root=path.resolve(__dirname,'..');
(async()=>{
  const {createServer}=await import('vite');
  const fixture=await fs.mkdtemp(path.join(root,'qa-ticket-scope-'));
  let server,browser;
  try {
    await fs.writeFile(path.join(fixture,'index.html'),'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="entry.tsx"></script>');
    await fs.writeFile(path.join(fixture,'entry.tsx'),`
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import Tickets from '../src/components/modals/TrasportoTicketsModal';
import ActivityTickets from '../src/components/modals/AttivitaTicketsModal';
import UniversalTickets from '../src/components/modals/UniversalAttachmentModal';
import {storageService} from '../src/storage/storageService';
import {idbPut,idbGetForTrip} from '../src/storage/indexedDB';
import {saveTripConfig} from '../src/utils/tripConfig';
import {auth} from '../src/firebase';
import '../src/index.css';
const A={id:'ticket-fixture-a',title:'A',startDate:'2027-01-01',endDate:'2027-01-02'};
const B={...A,id:'ticket-fixture-b',title:'B'};
const transport={id:'shared-flight',type:'volo',date:'2027-01-01',carrier:'Private A',departureLocation:'A',arrivalLocation:'C',cost:'100 EUR',status:'prenotato',createdAt:1700000000000,updatedAt:1700000000000};
const activity={id:'shared-activity',title:'Private A activity',dayId:'day_2027-01-01',date:'2027-01-01',cost:'30 EUR',status:'prenotato',createdAt:1700000000000,updatedAt:1700000000000};
const cards={
 alloggi:{id:'shared-hotel',name:'Private A hotel',checkIn:'2027-01-01',checkOut:'2027-01-02',cost:'70 EUR',createdAt:1700000000000,updatedAt:1700000000000},
 ristoranti:{id:'shared-food',nome:'Private A food',data:'2027-01-01',budget:'20 EUR',createdAt:1700000000000,updatedAt:1700000000000},
 shopping:{id:'shared-extra',nome:'Private A extra',data:'2027-01-01',budget:'10 EUR',createdAt:1700000000000,updatedAt:1700000000000}
};
window.allowWrites=true;
const nativeRead=FileReader.prototype.readAsDataURL;
FileReader.prototype.readAsDataURL=function(blob){if(window.holdFile){window.releaseFile=()=>nativeRead.call(this,blob);return;}nativeRead.call(this,blob)};
const events=[];window.addEventListener('roadbook_data_mutated',event=>events.push(event.detail));
function Screen(){
 const [shown,setShown]=useState(null);const [kind,setKind]=useState('trasporti');
 window.fixture={A,B,transport,activity,cards,events,auth,storageService,idbPut,idbGetForTrip,saveTripConfig,show:async(next)=>{setKind(next);setShown(await idbGetForTrip(A.id,next,next==='trasporti'?transport.id:next==='attivita'?activity.id:cards[next].id))}};
 return kind==='trasporti'?<Tickets isOpen={!!shown} showPrivateTicketUrl onClose={()=>setShown(null)} transport={shown} onUpdateTransport={setShown}/>:kind==='attivita'?<ActivityTickets isOpen={!!shown} onClose={()=>setShown(null)} activity={shown} onUpdateActivity={setShown}/>:<UniversalTickets entity={kind} isOpen={!!shown} onClose={()=>setShown(null)} title="Allegati prova" attachments={shown?.attachments||[]} canEdit onSave={async(attachments,edit)=>setShown(await storageService.updateTicketAttachments(kind,shown,attachments,edit))}/>;
}
(async()=>{saveTripConfig(A);await idbPut('trasporti',transport,A.id);await idbPut('trasporti',{...transport,carrier:'Public B',cost:'200 EUR'},B.id);
 await idbPut('attivita',activity,A.id);await idbPut('attivita',{...activity,title:'Public B activity',cost:'80 EUR'},B.id);
 for(const [kind,card] of Object.entries(cards)){await idbPut(kind,card,A.id);const field=kind==='alloggi'?'name':'nome';await idbPut(kind,{...card,[field]:'Public B '+kind},B.id);}
 createRoot(document.getElementById('root')).render(<Screen/>);})();
`);
    server=await createServer({root,server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{name:'ticket-fixture-auth',enforce:'pre',resolveId(id){
      if(id.endsWith('/firebase'))return '\0ticket-auth';if(id.endsWith('/useAuthIdentity'))return '\0ticket-identity';
    },load(id){
      if(id==='\0ticket-auth')return 'export const auth={currentUser:{uid:"owner-fixture",isAnonymous:false}};export const db={};export const storage={};';
      if(id==='\0ticket-identity')return 'export const assertCanMutate=()=>{if(!window.allowWrites)throw Error("Not authorized");};export const getAuthorizedLocalEditorRole=()=>window.allowWrites?"owner":null;export const useAuthIdentity=()=>({currentUid:"owner-fixture",cloudRole:window.allowWrites?"owner":"viewer"});';
    }}]});
    await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
    browser=process.env.HOUNIGO_TEST_WEBKIT_PATH?await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH}):await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
    const ctx=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});
    await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    const p=await ctx.newPage();p.setDefaultTimeout(10000);
    await p.goto(origin+'/'+path.basename(fixture)+'/');await p.waitForFunction(()=>!!window.fixture);
    const pdf=new jsPDF();pdf.text('Synthetic private attachment',20,20);const bytes=Buffer.from(pdf.output('arraybuffer'));
    const upload=async(name,kind)=>{
      await p.evaluate(async kind=>{const f=window.fixture;f.saveTripConfig(f.A);await f.show(kind);window.holdFile=true;window.releaseFile=null;},kind);
      await p.getByRole('dialog',{name:kind==='trasporti'||kind==='attivita'?'Biglietti, Pass & QR Code':'Allegati prova'}).waitFor();
      await p.locator('input[type=file]').first().setInputFiles({name,mimeType:'application/pdf',buffer:bytes});
      await p.waitForFunction(()=>typeof window.releaseFile==='function');
    };
    const release=()=>p.evaluate(()=>{window.holdFile=false;window.releaseFile();});
    await upload('private-a.pdf','trasporti');
    await p.evaluate(()=>window.fixture.saveTripConfig(window.fixture.B));await release();
    // Before 1.8.14 the stale A card was saved into active B here.
    await p.waitForFunction(async()=>{const f=window.fixture;const b=await f.idbGetForTrip(f.B.id,'trasporti',f.transport.id);return !!b.attachments?.length||!!document.body.innerText.match(/Sessione.*cambiata|autorizzazione cambiata/i);});
    const first=await p.evaluate(async()=>{const f=window.fixture;return {a:await f.idbGetForTrip(f.A.id,'trasporti',f.transport.id),b:await f.idbGetForTrip(f.B.id,'trasporti',f.transport.id)}});
    assert.equal(first.b.carrier,'Public B','Async ticket operation must never copy private transport A into B');
    assert.equal(first.b.attachments,undefined);assert.equal(first.a.attachments,undefined);
    // Switch away and back while the PDF is still being read.
    await upload('roundtrip.pdf','trasporti');
    await p.evaluate(()=>{const f=window.fixture;f.saveTripConfig(f.B);f.saveTripConfig(f.A);});await release();
    await p.getByText(/Sessione.*cambiata|autorizzazione cambiata/i).waitFor();
    assert.equal(await p.evaluate(async()=>{const f=window.fixture;return (await f.idbGetForTrip(f.A.id,'trasporti',f.transport.id)).attachments?.length||0}),0);
    // Concurrent non-attachment data belongs to the latest card, not the
    // snapshot the upload started from. Preserve cancellation/price too.
    await upload('valid-a.pdf','trasporti');
    await p.evaluate(async()=>{const f=window.fixture;const latest=await f.idbGetForTrip(f.A.id,'trasporti',f.transport.id);await f.idbPut('trasporti',{...latest,cost:'155 EUR',carrier:'A changed meanwhile',cancellation:{reason:'viaggiatore',refundStatus:'nessun_addebito'},updatedAt:latest.updatedAt+1},f.A.id);});await release();
    await p.getByText('valid-a.pdf',{exact:true}).waitFor();
    const saved=await p.evaluate(async()=>{const f=window.fixture;return f.idbGetForTrip(f.A.id,'trasporti',f.transport.id)});
    assert.equal(saved.cost,'155 EUR');assert.equal(saved.carrier,'A changed meanwhile');assert.equal(saved.cancellation.refundStatus,'nessun_addebito');assert.equal(saved.attachments.length,1);
    assert.deepEqual(Buffer.from(saved.attachments[0].dataUrl.split(',')[1],'base64'),bytes);
    // A concurrent attachment update is not overwritten by an older array.
    await upload('conflict.pdf','trasporti');
    await p.evaluate(async()=>{const f=window.fixture;const latest=await f.idbGetForTrip(f.A.id,'trasporti',f.transport.id);await f.idbPut('trasporti',{...latest,attachments:[...latest.attachments,{...latest.attachments[0],id:'concurrent',name:'Kept.pdf'}],updatedAt:latest.updatedAt+1},f.A.id);});await release();
    await p.getByText('Gli allegati sono cambiati. Chiudi e riapri la card.').waitFor();
    const kept=await p.evaluate(async()=>{const f=window.fixture;return (await f.idbGetForTrip(f.A.id,'trasporti',f.transport.id)).attachments.map(a=>a.name)});
    assert.deepEqual(kept,['valid-a.pdf','Kept.pdf']);
    // Exactly the same protection is required by non-draft activities.
    await upload('private-activity.pdf','attivita');
    await p.evaluate(()=>window.fixture.saveTripConfig(window.fixture.B));await release();
    await p.getByText(/Sessione.*cambiata|autorizzazione cambiata/i).waitFor();
    const activities=await p.evaluate(async()=>{const f=window.fixture;return {a:await f.idbGetForTrip(f.A.id,'attivita',f.activity.id),b:await f.idbGetForTrip(f.B.id,'attivita',f.activity.id)}});
    assert.equal(activities.b.title,'Public B activity');assert.equal(activities.b.attachments,undefined);assert.equal(activities.a.attachments,undefined);
    await upload('revoked.pdf','attivita');
    await p.evaluate(()=>{window.allowWrites=false;window.dispatchEvent(new Event('houni_cloud_role_changed'))});await release();
    await p.getByText(/Sessione.*cambiata|autorizzazione cambiata/i).waitFor();
    assert.equal(await p.evaluate(async()=>{const f=window.fixture;return (await f.idbGetForTrip(f.A.id,'attivita',f.activity.id)).attachments?.length||0}),0);
    await p.evaluate(()=>{window.allowWrites=true;window.dispatchEvent(new Event('houni_cloud_role_changed'))});
    await upload('activity-ok.pdf','attivita');
    await p.evaluate(async()=>{const f=window.fixture;const latest=await f.idbGetForTrip(f.A.id,'attivita',f.activity.id);await f.idbPut('attivita',{...latest,cost:'42 EUR',title:'A activity edited',updatedAt:latest.updatedAt+1},f.A.id);});
    await release();await p.getByText('activity-ok.pdf',{exact:true}).waitFor();
    const activitySaved=await p.evaluate(async()=>{const f=window.fixture;return f.idbGetForTrip(f.A.id,'attivita',f.activity.id)});
    assert.equal(activitySaved.cost,'42 EUR');assert.equal(activitySaved.title,'A activity edited');assert.equal(activitySaved.attachments.length,1);
    for(const kind of ['alloggi','ristoranti','shopping']){
      await upload('private-'+kind+'.pdf',kind);
      await p.evaluate(()=>window.fixture.saveTripConfig(window.fixture.B));await release();
      await p.getByText(/Sessione.*cambiata|autorizzazione cambiata/i).waitFor();
      const rows=await p.evaluate(async kind=>{const f=window.fixture;return {a:await f.idbGetForTrip(f.A.id,kind,f.cards[kind].id),b:await f.idbGetForTrip(f.B.id,kind,f.cards[kind].id)}},kind);
      assert.equal(rows.b[kind==='alloggi'?'name':'nome'],'Public B '+kind);
      assert.equal(rows.a.attachments,undefined);assert.equal(rows.b.attachments,undefined);
      await upload(kind+'-ok.pdf',kind);await release();
      await p.getByText(kind+'-ok.pdf',{exact:true}).waitFor();
      assert.equal(await p.evaluate(async kind=>{const f=window.fixture;return (await f.idbGetForTrip(f.A.id,kind,f.cards[kind].id)).attachments.length},kind),1);
    }
    const emitted=await p.evaluate(()=>window.fixture.events.filter(e=>['trasporti','attivita','alloggi','ristoranti','shopping'].includes(e.entityType)).map(e=>[e.entityType,e.action,e.data.attachments?.length]));
    assert.deepEqual(emitted,[['trasporti','save',1],['attivita','save',1],['alloggi','save',1],['ristoranti','save',1],['shopping','save',1]],'Only legitimate patches notify sync, once each');
    // The same atomic path supports an explicit removal, without touching any
    // other field or the corresponding ID in the other trip.
    p.once('dialog',d=>d.accept());
    await p.getByRole('button',{name:'Elimina shopping-ok.pdf'}).click();
    await p.waitForFunction(async()=>{const f=window.fixture;return (await f.idbGetForTrip(f.A.id,'shopping',f.cards.shopping.id)).attachments.length===0});
    const removed=await p.evaluate(async()=>{const f=window.fixture;return {a:await f.idbGetForTrip(f.A.id,'shopping',f.cards.shopping.id),b:await f.idbGetForTrip(f.B.id,'shopping',f.cards.shopping.id)}});
    assert.equal(removed.a.budget,'10 EUR');assert.equal(removed.b.nome,'Public B shopping');assert.equal(removed.b.attachments,undefined);
    console.log('PASS delayed ticket upload, A→B→A, revoked permission, concurrent price/attachment changes, atomic transport, activity, lodging, restaurant and shopping patches');

  }finally{if(browser)await browser.close();if(server)await server.close();await fs.rm(fixture,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1});
