import { useState, useRef, useLayoutEffect } from 'react';
import { auth } from '../../firebase';
import { getActiveTripId } from '../../storage/indexedDB';
import { storageService, type TripWriteScope } from '../../storage/storageService';
import { getAuthorizedLocalEditorRole } from '../../utils/useAuthIdentity';
import { parseDayPlan, dayPlanCategory, type DayPlan } from '../../utils/dayPlanImport';
import type { TypedDayPreview } from '../../utils/typedDayPlan';

type Preview = { raw: string; plan: DayPlan; tripId: string; uid: string; result: TypedDayPreview };
export default function DayPlanImportPanel({text,onText,scope}:{text:string;onText:(text:string)=>void;scope:TripWriteScope}) {
  const [preview,setPreview]=useState<Preview|null>(null);
  const [selected,setSelected]=useState<number[]>([]);
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const locked=useRef(false);
  const mounted=useRef(false);
  const latestText=useRef(text);
  latestText.current=text;
  useLayoutEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const current=()=>mounted.current&&scope.isCurrent()&&scope.tripId===getActiveTripId();
  const ensureCurrent=()=>{if(!current())throw new Error('Viaggio o sessione cambiati. Riapri HouniAI.');};
  const begin=()=>{
    if(locked.current||!current())return false;
    locked.current=true;setBusy(true);setMessage('');return true;
  };
  const finish=()=>{locked.current=false;if(current())setBusy(false);};
  const previewRaw=async(raw:string)=>{
    ensureCurrent();
    const plan=parseDayPlan(raw);
    const tripId=scope.tripId,uid=auth.currentUser?.uid;
    if(!uid||!getAuthorizedLocalEditorRole(tripId,uid))throw new Error('Apri il viaggio come Owner o Copilota verificato.');
    const result=await storageService.previewTypedDayPlan(tripId,uid,plan,current);
    ensureCurrent();
    if(latestText.current!==raw){setMessage('Il testo è cambiato: ricalcola l’anteprima.');return;}
    setPreview({raw,plan,tripId,uid,result});
    setSelected(result.choices.flatMap((c,i)=>c.enabled&&c.action!=='skip'?[i]:[]));
  };
  const review=async(raw:string)=>{
    if(!begin())return;
    setPreview(null);setSelected([]);
    try {await previewRaw(raw);}
    catch(e){if(current())setMessage(e instanceof Error?e.message:'Impossibile leggere la proposta.');}
    finally{finish();}
  };
  const pasteAndReview=async()=>{
    if(!begin())return;
    const originalText=latestText.current;
    try{
      let raw:string;
      try{raw=await navigator.clipboard.readText();}
      catch{if(current())setMessage('Incolla manualmente nel campo sopra e premi Anteprima.');return;}
      ensureCurrent();
      if(latestText.current!==originalText){setMessage('Il testo è cambiato: gli appunti non lo hanno sostituito.');return;}
      latestText.current=raw;onText(raw);setPreview(null);setSelected([]);
      await previewRaw(raw);
    }catch(e){if(current())setMessage(e instanceof Error?e.message:'Impossibile leggere la proposta.');}
    finally{finish();}
  };
  const apply=async()=>{
    if(!preview||preview.raw!==latestText.current||!selected.length||!begin())return;
    try{
      const count=await storageService.applyTypedDayPlan(preview.tripId,preview.uid,preview.plan,preview.result,selected,current);
      ensureCurrent();
      setPreview(null);setSelected([]);
      if(latestText.current===preview.raw){latestText.current='';onText('');}
      setMessage(count+' voci salvate sul dispositivo. La sincronizzazione segue il normale flusso.');
    }catch(e){if(current())setMessage(e instanceof Error?e.message:'Salvataggio non completato.');}
    finally{finish();}
  };
  const categoryLabel=(category:string)=>({ristorante:'Ristorante',metro:'Metro',tappa:'Tappa',trasporto:'Trasporto',alloggio:'Alloggio',attivita:'Attività',shopping:'Shopping'} as Record<string,string>)[category]||category;
  return <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2 text-slate-800" data-testid="day-plan-import">
    <p className="text-xs font-extrabold">Importa programma o modifiche da ChatGPT</p>
    <p className="text-[11px] text-slate-600">Copia il programma HOUNIGO-DAY/1 o /2, oppure le modifiche /3 per aggiornare card esistenti di tutte le categorie. Prenotazioni, pagamenti e documenti non vengono cancellati.</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={busy} className="rounded-lg bg-white border border-slate-300 px-3 py-2 text-xs font-bold" onClick={()=>void pasteAndReview()}>Incolla e anteprima</button>
      <button type="button" disabled={busy||!text.trim()} onClick={()=>void review(text)} className="rounded-lg bg-slate-800 text-white px-3 py-2 text-xs font-bold disabled:opacity-40">Anteprima</button>
    </div>
    {message&&<p role="status" className="text-xs font-semibold">{message}</p>}
    {preview&&<div className="space-y-2">
      <p className="text-xs font-bold">{preview.plan.date} · {selected.length} modifiche selezionate</p>
      {preview.raw!==text&&<p className="text-xs text-amber-800">Il testo è cambiato: ricalcola l’anteprima.</p>}
      {preview.result.choices.map((c,i)=><label key={i} className="flex gap-2 items-start rounded-lg bg-white border border-slate-200 p-2 text-xs">
        <input type="checkbox" checked={selected.includes(i)} disabled={busy||c.action==='skip'||preview.raw!==text} onChange={e=>setSelected(prev=>e.target.checked?[...prev,i]:prev.filter(v=>v!==i))}/>
        <span className="min-w-0 flex-1"><strong>{!preview.plan.patchMode&&c.beforeTime?c.beforeTime+' → ':''}{!preview.plan.patchMode?c.row.time+' · ':''}{c.row.title}</strong>
          <span className="block text-slate-500">{categoryLabel(dayPlanCategory(c.row))} · {c.reason||(c.action==='convert'?'Sostituisci tappa precedente':c.action==='update'?(preview.plan.patchMode?'Aggiorna card':'Aggiorna orario'):'Nuova card')}</span>
          {c.changes?.map((change,j)=><span key={j} className="block break-words">{change}</span>)}
          {c.row.from&&<span className="block">{c.row.from} → {c.row.to} · arrivo {c.row.endTime}</span>}
          {c.warning&&<span className="block font-semibold text-amber-800">{c.warning}</span>}
        </span>
      </label>)}
      {preview.result.retained.length>0&&<details className="text-xs" open><summary className="font-bold">Voci non abbinate: verifica se ancora previste</summary><ul className="list-disc pl-4">{preview.result.retained.map((v,i)=><li key={i}>{v}</li>)}</ul><p className="mt-1">Queste voci restano intatte. Rimuovi manualmente solo quelle non più previste, dopo aver verificato eventuali prenotazioni e spese.</p></details>}
      <div className="flex gap-2"><button type="button" disabled={busy} onClick={()=>{setPreview(null);setSelected([]);}} className="rounded-lg border px-3 py-2 text-xs font-bold">Annulla</button><button type="button" disabled={busy||!selected.length||preview.raw!==text} onClick={()=>void apply()} className="flex-1 rounded-lg bg-[#FF6B5F] text-white px-3 py-2 text-xs font-bold disabled:opacity-40">Applica modifiche</button></div>
    </div>}
  </div>;
}
