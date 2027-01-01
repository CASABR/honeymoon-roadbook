import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, Film, MapPin, Pencil, Play, Plus, Trash2, Download } from 'lucide-react';
import InstagramIcon from '../../components/icons/InstagramIcon';
import { auth, db } from '../../firebase';
import { doc, getDocFromServer } from 'firebase/firestore';
import { getTripConfig } from '../../utils/tripConfig';
import { getActiveTripId, MASTER_TRIP_ID } from '../../storage/indexedDB';
import { storageService } from '../../storage/storageService';
import { onAuthStateChanged } from 'firebase/auth';
import { canMutateLocally, getVerifiedTripAuth } from '../../utils/useAuthIdentity';
import { deriveStudioStops, modes, orderStudioStops, readyStops, studioStoryStops, studioStoryTitles, studioStopIssue, validStudioCoordinate, type StudioMode, type StudioStop } from '../../features/studio/studioModel';
import { createStudioTimeline, drawStudioFrame, loadStudioMap, loadStudioBrand, loadStudioDetails, type StudioMap, type Timeline } from '../../features/studio/studioRenderer';
import { searchPhotonPlaces, type PlaceSuggestion } from '../../services/photonService';
import { studioRecoveryMatch, studioRecoveryQuery } from '../../features/studio/studioRecovery';
import { applyStudioStoredCoordinates, STUDIO_COORDINATE_SETTING, studioCoordinateImport } from '../../features/studio/studioCoordinateImport';
import { studioSafeLabel } from '../../features/studio/studioPlaces';
import { hounigoStoryLink } from '../../utils/storyPostcard';
import { exportStudio, supportedStudioMime } from '../../features/studio/studioExport';

const field='w-full min-w-0 rounded-xl border border-slate-200 dark:border-slate-600 dark:bg-slate-800 bg-white px-3 py-2 text-sm text-slate-900 dark:text-slate-100';
const button='min-h-11 rounded-xl px-3 text-sm font-bold focus-visible:ring-2 focus-visible:ring-[#FF6B5F]';
const primary=button+' bg-[#172033] text-white disabled:opacity-40';
const secondary=button+' border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 disabled:opacity-40';
const card='rounded-2xl bg-white dark:bg-[#172033] border border-slate-200 dark:border-slate-700 p-3';
export default function StudioView({onBack}:{onBack:()=>void}){
  const [trip]=useState(()=>getTripConfig());
  // Bind the editor to the account that opened it. The historic master trip can
  // open locally before Firebase restores the *same* verified account.
  const [uid]=useState(()=>auth?.currentUser?.uid || (trip?.id===MASTER_TRIP_ID ? getVerifiedTripAuth(trip.id)?.uid : null) || null);
  const restoring=useRef(!auth?.currentUser);
  const stale=useRef(false);
  const [,refreshScope]=useState(0);
  const scope=()=>{
    const currentUid=auth?.currentUser?.uid||null;
    if(stale.current||!trip||getActiveTripId()!==trip.id||!canMutateLocally(trip.id))return false;
    // Legacy master recovery only: the existing local authorization guard must
    // still approve, and the saved grant must belong to the frozen identity.
    return currentUid===uid || (!currentUid&&restoring.current&&trip.id===MASTER_TRIP_ID&&getVerifiedTripAuth(trip.id)?.uid===uid);
  };
  const permitted=scope();
  const [start,setStart]=useState(trip?.startDate||'');
  const [end,setEnd]=useState(trip?.endDate||'');
  const [rows,setRows]=useState<StudioStop[]>([]);
  const [loaded,setLoaded]=useState(false);
  const [includeWaypoints,setIncludeWaypoints]=useState(false);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [editing,setEditing]=useState<string|null>(null);
  const [showAll,setShowAll]=useState(false);
  const [query,setQuery]=useState('');
  const [recovering,setRecovering]=useState(false);
  const [recoveryStatus,setRecoveryStatus]=useState('');
  const [confirmRecovery,setConfirmRecovery]=useState(false);
  const [showMissingList,setShowMissingList]=useState(false);
  const [copiedMissing,setCopiedMissing]=useState(false);
  const [showImport,setShowImport]=useState(false);
  const [importText,setImportText]=useState('');
  const [importStatus,setImportStatus]=useState('');
  const [storedCount,setStoredCount]=useState(0);
  const [confirmSkip,setConfirmSkip]=useState(false);
  const recoveryAbort=useRef<AbortController|null>(null);
  const [suggestions,setSuggestions]=useState<PlaceSuggestion[]>([]);
  const [searching,setSearching]=useState(false);
  const [searched,setSearched]=useState(false);
  const searchAbort=useRef<AbortController|null>(null);
  function cancelSearch(){searchAbort.current?.abort();searchAbort.current=null;setSearching(false);setSuggestions([]);setSearched(false)}
  function editRow(r:StudioStop|null){cancelSearch();setEditing(r?.id||null);setQuery(r?(r.place||(r.label==='Pernottamento'?'':r.label)):'')}
  const [short,setShort]=useState(true);
  const canChooseBrand=trip?.id===MASTER_TRIP_ID;
  const [brandChoice,setBrandChoice]=useState(true);
  const branded=!canChooseBrand||brandChoice;
  const [shareHint,setShareHint]=useState('');
  const [showStoryLink,setShowStoryLink]=useState(false);
  const storyLink=hounigoStoryLink();
  const [scene,setScene]=useState<{map:StudioMap;timeline:Timeline;omitted:number}|null>(null);
  const [isPlaying,setPlaying]=useState(false);
  const [playbackRevision,setPlaybackRevision]=useState(0);
  const previewTime=useRef(0);
  const previewSlider=useRef<HTMLInputElement>(null);
  const previewClock=useRef<HTMLSpanElement>(null);
  const [progress,setProgress]=useState(0);
  const [quality,setQuality]=useState<720|1080|null>(null);
  const [result,setResult]=useState<{blob:Blob;url:string;width:number}|null>(null);
  const canvas=useRef<HTMLCanvasElement>(null);
  const previewRegion=useRef<HTMLDivElement>(null);
  const abort=useRef<AbortController|null>(null);
  const active=useRef(true);
  const mapCache=useRef<StudioMap|null>(null);
  const resultRef=useRef<string|null>(null);
  const source=useRef(0);
  const [mime]=useState(supportedStudioMime);
  function cancelWork(){abort.current?.abort();abort.current=null}
  function clearResult(){if(resultRef.current)URL.revokeObjectURL(resultRef.current);resultRef.current=null;setResult(null);setShareHint('');setShowStoryLink(false)}
  function resetPreview(){cancelWork();clearResult();setScene(null);setPlaying(false);setQuality(null);previewTime.current=0;setProgress(0)}
  function cancelRecovery(){recoveryAbort.current?.abort();recoveryAbort.current=null;setRecovering(false);setConfirmRecovery(false)}
  function resetRows(){setStoredCount(0);setShowImport(false);setImportText('');setImportStatus('');setConfirmSkip(false);cancelRecovery();setShowMissingList(false);setCopiedMissing(false);setRecoveryStatus('');cancelSearch();setEditing(null);setShowAll(false);source.current++;setLoaded(false);setLoading(false);setRows([]);resetPreview();setError('')}
  useEffect(()=>{
    active.current=true;
    const check=()=>{
      const currentUid=auth?.currentUser?.uid||null;
      if(!trip||getActiveTripId()!==trip.id||(currentUid!==null&&currentUid!==uid))stale.current=true;
      if(currentUid!==null)restoring.current=false;
      if(!scope())resetRows();
      // A temporary authorization check must not navigate away. Keep a safe
      // empty screen, then resume only if the original scope is authorized.
      refreshScope(n=>n+1);
    };
    const unsubscribe=auth?onAuthStateChanged(auth,check):()=>{};
    const events=['trip_config_changed','houni_cloud_role_changed','device_role_changed','houni_simulated_role_changed','storage','online','offline'];
    events.forEach(event=>window.addEventListener(event,check));
    check();
    return ()=>{recoveryAbort.current?.abort();searchAbort.current?.abort();unsubscribe();active.current=false;source.current++;cancelWork();if(resultRef.current)URL.revokeObjectURL(resultRef.current);events.forEach(event=>window.removeEventListener(event,check))};
  // The trip and identity are frozen for the lifetime of this view.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  useEffect(()=>{if(scene)previewRegion.current?.scrollIntoView({block:'start',behavior:'instant'})},[scene]);
  function paintPreview(t:number){
    if(!scene||!canvas.current)return;
    previewTime.current=Math.max(0,Math.min(scene.timeline.duration,t));
    drawStudioFrame(canvas.current,scene.map,scene.timeline,previewTime.current);
    if(previewSlider.current)previewSlider.current.value=String(Math.round(previewTime.current));
    if(previewClock.current){const clock=Math.floor(previewTime.current/1000)+' / '+Math.ceil(scene.timeline.duration/1000)+' s';if(previewClock.current.textContent!==clock)previewClock.current.textContent=clock;}
  }
  useEffect(()=>{
    if(!scene||!canvas.current)return;
    paintPreview(previewTime.current);
    if(!isPlaying)return;
    let raf=0,lastFrame=-1;const begin=performance.now(),offset=previewTime.current;
    const frame=(now:number)=>{const t=Math.min(scene.timeline.duration,offset+now-begin),index=Math.floor((t-offset)*30/1000);if(index>lastFrame||t===scene.timeline.duration){paintPreview(t===scene.timeline.duration?t:offset+index*1000/30);lastFrame=index;}if(t<scene.timeline.duration)raf=requestAnimationFrame(frame);else setPlaying(false)};
    raf=requestAnimationFrame(frame);return ()=>cancelAnimationFrame(raf);
  // paintPreview reads the exact scene bound to this playback.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[scene,isPlaying,playbackRevision]);
  const mayApply=()=>active.current&&!stale.current&&scope();
  async function readStoredCoordinates():Promise<string|null>{
    // Normal private settings sync provides offline data. If it has not arrived
    // yet, make a single exact document read using the current authorized UID.
    const local=await storageService.getSetting<unknown>(STUDIO_COORDINATE_SETTING).catch(()=>null);
    if(!mayApply())return null;
    if(typeof local==='string')return local;
    if(!trip||!db||!uid||auth?.currentUser?.uid!==uid||navigator.onLine===false)return null;
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      const remote=await Promise.race([
        getDocFromServer(doc(db,'trips',trip.id,'settings',STUDIO_COORDINATE_SETTING)).then(s=>s.exists()?s.data().value:null).catch(()=>null),
        new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),2000)})
      ]);
      return mayApply()&&auth?.currentUser?.uid===uid&&typeof remote==='string'?remote:null;
    }finally{if(timer!==undefined)clearTimeout(timer)}
  }
  async function loadRows(){
    if(!permitted||!start||!end||start>end)return;
    cancelRecovery();setRecoveryStatus('');setImportStatus('');setStoredCount(0);setConfirmSkip(false);resetPreview();setError('');setLoading(true);
    const request=++source.current;
    try{
      const [alloggi,transports,tappe,activities,restaurants,storedCoordinates]=await Promise.all([storageService.getAlloggi(),storageService.getTransports(),storageService.getTappe(),storageService.getActivities().catch(()=>[]),storageService.getRistoranti().catch(()=>[]),readStoredCoordinates()]);
      if(!mayApply()||request!==source.current)return;
      cancelSearch();setEditing(null);setShowAll(false);
      const derived=deriveStudioStops(alloggi,transports,start,end,includeWaypoints?tappe:[],tappe,[...activities.filter(a=>!a.cancellation).map(a=>({coordinate:a.coordinate,names:[a.address,a.location,a.title]})),...restaurants.filter(r=>!r.cancellation).map(r=>({coordinate:r.coordinate,names:[r.indirizzo,r.nome]}))]);
      // Rereading during this video must not discard already verified coordinates.
      const auto=applyStudioStoredCoordinates(storedCoordinates,derived);
      const route=studioStoryTitles(includeWaypoints?auto.rows:studioStoryStops(auto.rows));
      const originallyMissing=new Set(derived.filter(r=>!validStudioCoordinate(r.coordinate)).map(r=>r.id));
      setStoredCount(route.filter(r=>originallyMissing.has(r.id)&&validStudioCoordinate(r.coordinate)).length);
      setRows(old=>route.map(r=>{const saved=old.find(p=>p.id===r.id&&p.place===r.place&&p.date===r.date&&p.coordinateSource==='ricerca'&&validStudioCoordinate(p.coordinate));return saved&&(!validStudioCoordinate(r.coordinate)||r.coordinateSource==='zona'||r.coordinateSource==='ricerca')?{...r,coordinate:saved.coordinate,coordinateSource:'ricerca'}:r}));setLoaded(true);
    }catch{if(mayApply()&&request===source.current)setError('Itinerario non disponibile. Riprova.')}
    finally{if(mayApply()&&request===source.current)setLoading(false)}
  }
  function changeRow(id:string,patch:Partial<StudioStop>){resetPreview();setRows(old=>old.map(r=>r.id===id?{...r,...patch,...(patch.time!==undefined||patch.date!==undefined?{storyNightEnd:false}:{}),...(patch.coordinate&& !patch.coordinateSource?{coordinateSource:undefined}:{})}:r));setError('')}
  function addRow(){
    if(rows.length>=180)return;
    resetPreview();
    const id='manual:'+crypto.randomUUID();
    setRows(old=>[...old,{id,date:end,time:'20:00',label:'',named:true,coordinate:null,mode:'altro'}]);
    setShowAll(false);cancelSearch();setQuery('');setEditing(id);
  }
  async function searchLocation(){
    if(!editing||query.trim().length<3||!mayApply()||navigator.onLine===false)return;
    cancelSearch();const controller=new AbortController();searchAbort.current=controller;setSearching(true);
    try{const found=await searchPhotonPlaces(query.trim(),5,controller.signal);if(mayApply()&&!controller.signal.aborted){setSuggestions(found.filter(x=>validStudioCoordinate(x.coordinate)));setSearched(true)}}
    finally{if(mayApply()&&!controller.signal.aborted)setSearching(false)}
  }
  async function recoverLocations(){
    if(!mayApply()||recovering)return;
    if(navigator.onLine===false){setConfirmRecovery(false);setRecoveryStatus('Sei offline. Riprova quando torna la connessione.');return;}
    const targets=recoveryTargets.flatMap(r=>{const query=studioRecoveryQuery(r);return query?[{row:r,query}]:[]});
    if(!targets.length)return;
    const request=source.current;
    const controller=new AbortController();
    recoveryAbort.current=controller;setRecovering(true);setConfirmRecovery(false);setRecoveryStatus('');
    resetPreview();cancelSearch();setEditing(null);
    const cache=new Map<string,PlaceSuggestion[]>();let completed=0,found=0;
    try{
      for(const {row,query} of targets){
        if(controller.signal.aborted||!mayApply()||source.current!==request)break;
        setRecoveryStatus('Ricerca '+(completed+1)+'/'+targets.length+' · '+found+' recuperate');
        const key=query.toLocaleLowerCase();
        let suggestions=cache.get(key);
        if(!suggestions){suggestions=await searchPhotonPlaces(query,5,controller.signal);cache.set(key,suggestions);}
        if(controller.signal.aborted||!mayApply()||source.current!==request)break;
        const match=studioRecoveryMatch(row,query,suggestions);
        if(match&&validStudioCoordinate(match.coordinate)){
          const coordinate=match.coordinate;found++;
          setRows(old=>old.map(r=>r.id===row.id?{...r,coordinate,coordinateSource:'ricerca',...(r.id.startsWith('night:')&&r.label==='Pernottamento'?{label:studioSafeLabel(match.city,coordinate)||r.label,named:!!studioSafeLabel(match.city,coordinate)}:{})}:r));
        }
        completed++;
      }
    }finally{
      if(mayApply()&&source.current===request&&recoveryAbort.current===controller){
        recoveryAbort.current=null;setRecovering(false);setRecoveryStatus(missing?found+' coordinate recuperate. Le altre restano da verificare.':found?found+' posizioni rese più precise. Puoi creare il video.':'Nessuna posizione più precisa trovata. Quelle indicative sono già utilizzabili.');
      }
    }
  }
  async function preview(skipMissing=false){
    const selected=skipMissing?rows.filter(r=>validStudioCoordinate(r.coordinate)):rows;
    if(!mayApply()||!readyStops(selected))return;
    setConfirmSkip(false);
    setError('');resetPreview();setLoading(true);
    const controller=new AbortController();abort.current=controller;
    try{
      const [baseMap,logo]=await Promise.all([mapCache.current||loadStudioMap(controller.signal),branded?loadStudioBrand(controller.signal):Promise.resolve(null)]);
      if(!mayApply()||controller.signal.aborted)return;
      const ordered=orderStudioStops(selected);
      const map=await loadStudioDetails(baseMap,ordered,controller.signal);
      if(!mayApply()||controller.signal.aborted)return;
      mapCache.current=map;
      const timeline=createStudioTimeline(ordered,map,short,{enabled:branded,logo});
      setScene({map,timeline,omitted:rows.length-selected.length});setPlaying(true);
    }catch(e){if(mayApply()&&!controller.signal.aborted)setError(e instanceof Error?e.message:'Impossibile creare l’anteprima.')}
    finally{if(mayApply()&&!controller.signal.aborted)setLoading(false)}
  }
  async function render(width:720|1080){
    if(!scene||!mime||quality||!permitted)return;
    setPlaying(false);clearResult();setError('');setQuality(width);setProgress(0);
    const controller=new AbortController();abort.current=controller;
    try{
      const blob=await exportStudio(scene.map,scene.timeline,width,setProgress,controller.signal);
      if(!mayApply()||controller.signal.aborted)return;
      const url=URL.createObjectURL(blob);resultRef.current=url;setResult({blob,url,width});
    }catch(e){if(mayApply()&&!controller.signal.aborted)setError(e instanceof Error?e.message:'Esportazione non riuscita.')}
    finally{if(mayApply()&&!controller.signal.aborted)setQuality(null)}
  }
  function cancelExport(){cancelWork();setQuality(null);setProgress(0)}
  function videoName(){
    if(!result)return 'video-viaggio.mp4';
    return (scene?.timeline.branding.enabled?'hounigo-viaggio-':'video-viaggio-')+result.width+'p.'+(result.blob.type.includes('mp4')?'mp4':'webm');
  }
  async function copyStoryLink(){
    if(!mayApply())return;
    try{await navigator.clipboard.writeText(storyLink);if(mayApply()){setShowStoryLink(false);setShareHint('Link copiato. In Instagram aggiungi lo sticker Link e incollalo.');}}
    catch{if(mayApply()){setShowStoryLink(true);setShareHint('Seleziona e copia il link per lo sticker Link di Instagram.');}}
  }
  async function share(){
    if(!result||!mayApply())return;
    const file=new File([result.blob],videoName(),{type:result.blob.type});
    // A website cannot force Instagram or publish a Story. Let the user choose
    // a destination, without mixing a URL into the file payload (often rejected).
    try{
      if(navigator.share&&navigator.canShare?.({files:[file]})){
        await navigator.share({files:[file]});
        if(mayApply())setShareHint(branded?'Se hai scelto Instagram, aggiungi lo sticker Link con il link HouniGo.':'Scegli la Storia in Instagram e pubblica quando vuoi.');
      }else setShareHint('Condivisione file non supportata qui. Scarica il video e aprilo da Instagram.');
    }catch(e){if(mayApply()&&(e as Error).name!=='AbortError')setShareHint('Instagram non compare? Scarica il video e selezionalo nella nuova Storia.')}
  }
  const busy=quality!==null||loading||recovering;
  const online=navigator.onLine!==false;
  const missingRows=rows.filter(r=>!validStudioCoordinate(r.coordinate));
  const missing=missingRows.length;
  const issueRows=rows.filter(r=>studioStopIssue(r)!==null);
  const otherIssues=issueRows.length-missing;
  const recoveryTargets=(missing?missingRows:rows).filter(r=>studioRecoveryQuery(r));
  const usable=rows.length-issueRows.length;
  const indicative=rows.filter(r=>validStudioCoordinate(r.coordinate)&&r.coordinateSource==='zona').length;
  const previewReady=readyStops(rows);
  const missingText=missingRows.map(r=>r.date+' · '+(r.place||r.label)).join('\n');
  useEffect(()=>setCopiedMissing(false),[missingText]);
  async function copyMissing(){
    setCopiedMissing(false);
    try{await navigator.clipboard.writeText(missingText);if(mayApply())setCopiedMissing(true)}
    catch{if(mayApply())setShowMissingList(true)}
  }
  const importPreview=showImport?studioCoordinateImport(importText,rows):null;
  function applyImportedCoordinates(){
    if(!mayApply()||busy||!importPreview?.patches.size)return;
    const {patches}=importPreview;
    resetPreview();cancelSearch();setEditing(null);setConfirmSkip(false);
    setRows(old=>old.map(r=>{const coordinate=patches.get(r.id);return coordinate&&!validStudioCoordinate(r.coordinate)?{...r,coordinate,coordinateSource:importPreview.indicative.has(r.id)?'zona':'ricerca'}:r}));
    setImportStatus(patches.size+' coordinate applicate a questo video. Itinerario invariato.');setShowImport(false);setImportText('');
  }
  const visibleRows=showAll?rows:rows.filter(r=>studioStopIssue(r)!==null||r.id===editing);
  if(!permitted)return <section className="max-w-lg mx-auto p-4 space-y-3" data-studio-access-blocked>
    <h1 className="font-brand-title font-extrabold text-xl">Video di viaggio</h1>
    <p role="status" className="text-sm">{stale.current?'Il viaggio o l’account è cambiato. Riapri Video di viaggio dal menu.':'Accesso al viaggio in verifica. Attendi il ripristino o riprova.'}</p>
    {!stale.current&&<button type="button" className={primary+' w-full'} onClick={()=>refreshScope(n=>n+1)}>Riprova</button>}
    <button type="button" className={secondary+' w-full'} onClick={onBack}>Torna ad Altro</button>
  </section>;
  return <section className="max-w-lg mx-auto pb-28 space-y-3">
    <header className="flex items-center gap-2"><button type="button" className={secondary} onClick={onBack} aria-label="Torna ad Altro"><ArrowLeft size={20}/></button><div><h1 className="font-brand-title font-extrabold text-xl">Video di viaggio</h1><p className="text-xs text-slate-500">Crea un video per le Storie Instagram</p></div></header>
    <div className="rounded-2xl p-3 bg-[#172033] text-white overflow-hidden relative">
      <div className="flex gap-2.5 items-center"><span className="rounded-xl p-2 bg-[#ffbc64] text-[#172033]"><Film size={19}/></span><div><h2 className="font-extrabold text-base">Il viaggio diventa un film.</h2><p className="text-[11px] text-slate-300">Satellitare · verticale 9:16 · sul dispositivo</p></div></div>
      <p className="text-xs text-slate-300 mt-2">Dopo il download dell’app aggiornata, crea video offline dalle tappe salvate. Percorso indicativo, nessun invio automatico.</p>
      {!online&&<p role="status" className="text-xs font-semibold text-amber-200 mt-1">Offline · le tappe locali sono utilizzabili. Ricerca online sospesa.</p>}
    </div>
    <div className={card}>
      <h2 className="font-bold text-sm mb-2">1 · Periodo del viaggio</h2>
      <div className="grid grid-cols-2 gap-2"><label className="text-xs">Dal<input aria-label="Dal" className={field} type="date" min={trip?.startDate} max={trip?.endDate} value={start} disabled={busy} onChange={e=>{setStart(e.target.value);resetRows()}}/></label><label className="text-xs">Al<input aria-label="Al" className={field} type="date" min={start} max={trip?.endDate} value={end} disabled={busy} onChange={e=>{setEnd(e.target.value);resetRows()}}/></label></div>
      <label className="flex items-center gap-2 text-xs mt-2 min-h-9"><input type="checkbox" checked={includeWaypoints} disabled={busy} onChange={e=>{setIncludeWaypoints(e.target.checked);resetRows()}}/>Percorso dettagliato: includi tutte le tappe e i trasporti intermedi</label>
      <p className="text-xs text-slate-500 mt-1">Di base il video collega i pernottamenti a fine giornata e i trasporti principali. La traccia è indicativa, non la cronologia GPS. Nessuna modifica all’itinerario.</p>
      <button type="button" disabled={busy||!start||!end||start>end} onClick={()=>void loadRows()} className={primary+' w-full mt-2 flex items-center justify-center gap-2'}>{loading&&!scene?'Caricamento…':loaded?'Rileggi itinerario':'Prepara tappe'} <ChevronRight size={16}/></button>
    </div>
    {loaded&&<div className={card}>
      <h2 className="font-bold text-sm">2 · Tappe e mezzi</h2>
      <p className="text-xs text-slate-500 mt-1">Nomi e mezzi automatici da trasporti e noleggi. Puoi cambiare ogni tratto.</p>
      <div className="mt-2 flex items-center justify-between gap-2"><p role="status" className={'text-xs font-semibold '+(issueRows.length?'text-amber-700 dark:text-amber-300':'text-teal-700 dark:text-teal-300')}>{missing?missing+' '+(missing===1?'tappa senza coordinate':'tappe senza coordinate'):otherIssues?otherIssues+' '+(otherIssues===1?'tappa da correggere':'tappe da correggere'):rows.length+' tappe pronte'} · {usable}/{rows.length}</p><button type="button" disabled={busy} className={secondary+' shrink-0'} aria-pressed={showAll} onClick={()=>{setShowAll(!showAll);editRow(null)}}>{showAll?'Solo da correggere':'Mostra tutte'}</button></div>
      <div className="flex gap-2 mt-3">{[true,false].map(flag=><button type="button" key={String(flag)} aria-pressed={short===flag} disabled={busy} className={(short===flag?primary:secondary)+' flex-1'} onClick={()=>{setShort(flag);resetPreview()}}>{flag?'Rapido':'Normale'}</button>)}</div>
      {!missing&&<button type="button" className={primary+' w-full mt-2 flex justify-center items-center gap-2'} disabled={busy||!previewReady} onClick={()=>void preview()}><Play size={16}/> Anteprima 360p</button>}
      {!previewReady&&<p className="text-xs text-slate-500 mt-1">{rows.length>180?'Il massimo è 180 tappe: riduci il periodo o scegli il percorso non dettagliato.':otherIssues?'Correggi le tappe segnalate per creare l’anteprima.':usable<2?'Servono almeno 2 tappe utilizzabili.':'Completa le coordinate mancanti o crea un video parziale.'}</p>}
      {!!missing&&readyStops(rows.filter(r=>validStudioCoordinate(r.coordinate)))&&<button type="button" disabled={busy} className={primary+' w-full mt-2'} onClick={()=>{setConfirmRecovery(false);setShowImport(false);setConfirmSkip(v=>!v)}}>Anteprima senza {missing} {missing===1?'tappa non localizzata':'tappe non localizzate'}</button>}
      {confirmSkip&&!!missing&&<div className="rounded-xl border border-amber-200 p-2 mt-2 text-xs space-y-2"><p>Il video escluderà {missing} {missing===1?"tappa":"tappe"} senza posizione e collegherà solo i punti conosciuti. Non verrà cancellato nulla dall’itinerario.</p><button type="button" disabled={busy} className={primary+' w-full'} onClick={()=>void preview(true)}>Crea anteprima parziale</button><button type="button" className={secondary+' w-full'} onClick={()=>setConfirmSkip(false)}>Torna alle tappe</button></div>}
      {online&&recoveryTargets.length>0&&!recovering&&<button type="button" className={(missing?primary:secondary)+' w-full mt-2'} disabled={busy} onClick={()=>{setConfirmSkip(false);setShowImport(false);setConfirmRecovery(v=>!v)}}>{missing?'Completa coordinate online':'Affina posizioni indicative (facoltativo)'} · {recoveryTargets.length}</button>}
      {online&&confirmRecovery&&<div className="rounded-xl border border-slate-200 p-2 mt-2 space-y-2 text-xs"><p>HouniGo invia a Photon / OpenStreetMap un indirizzo o nome di località alla volta, per cercare le coordinate. Non invia GPS, date, prenotazioni o dati del profilo. I risultati ambigui restano da verificare. Modifica solo il video.</p><details><summary>Indirizzi da cercare ({recoveryTargets.length})</summary><ul className="max-h-36 overflow-auto">{recoveryTargets.map(r=><li className="break-words py-1" key={r.id}>{studioRecoveryQuery(r)}</li>)}</ul></details><button className={primary+' w-full'} type="button" disabled={busy} onClick={()=>void recoverLocations()}>Avvia ricerca</button><button className={secondary+' w-full'} type="button" onClick={()=>setConfirmRecovery(false)}>Non ora</button></div>}
      {indicative>0&&<p className="text-xs text-slate-500 mt-1">{indicative} posizioni indicative già utilizzabili nel video.</p>}
      {otherIssues>0&&<p className="text-xs text-amber-700 mt-1">Controlla data, orario o nome delle tappe segnalate sotto.</p>}
      {recoveryStatus&&<p role="status" className="text-xs mt-2 text-slate-600">{recoveryStatus}</p>}
      {recovering&&<button type="button" className={secondary+' w-full mt-2'} onClick={()=>{cancelRecovery();setRecoveryStatus('Ricerca interrotta. Coordinate già recuperate conservate.')}}>Interrompi ricerca</button>}
      {storedCount>0&&<p role="status" className="text-xs font-semibold text-teal-700 dark:text-teal-300 mt-1">{storedCount} {storedCount===1?"posizione recuperata":"posizioni recuperate"} dal viaggio, automaticamente.</p>}
      {!!missing&&<div className="flex flex-wrap items-center gap-x-2 mt-1"><p className="text-xs text-slate-500 flex-1">{online?'Cerca in automatico o tocca «Localizza» su una singola tappa.':'Inserisci le coordinate a mano o crea un video parziale.'}</p><button type="button" className="text-xs font-semibold py-2 text-teal-700 dark:text-teal-300" disabled={busy} onClick={()=>void copyMissing()}>{copiedMissing?'Elenco copiato':'Copia elenco'}</button></div>}
      {showMissingList&&!!missing&&<textarea aria-label="Elenco tappe senza coordinate" className={field+' h-28'} readOnly value={missingText}/>}
      {!!missing&&<button type="button" className={secondary+' w-full mt-2'} disabled={busy} onClick={()=>{setConfirmRecovery(false);setConfirmSkip(false);setShowImport(v=>!v);setImportStatus('')}}>Incolla coordinate in blocco</button>}
      {showImport&&!!missing&&<div className="rounded-xl border border-slate-200 p-2 mt-2 space-y-2 text-xs">
        <label className="block font-semibold">Una riga per luogo<textarea aria-label="Coordinate da importare" className={field+' h-32 mt-1'} maxLength={48000} value={importText} onChange={e=>setImportText(e.target.value)} placeholder="2027-01-01 · Nome tappa · 41.90, 12.49" disabled={busy}/></label>
        <p>Data e nome devono corrispondere all’elenco copiato. Doppioni uguali vengono completati insieme. Nessun invio online e nessuna modifica ai dati del viaggio.</p>
        {importPreview&&importText.trim()&&<p role="status">{importPreview.patches.size} tappe da completare · {importPreview.already} già valide · {importPreview.unmatched} non corrispondenti · {importPreview.invalid} righe non valide · {importPreview.conflicts} conflitti esclusi</p>}
        <button type="button" className={primary+' w-full'} disabled={busy||!importPreview?.patches.size} onClick={applyImportedCoordinates}>Applica coordinate</button>
        <button type="button" className={secondary+' w-full'} onClick={()=>{setShowImport(false);setImportText('')}}>Annulla importazione</button>
      </div>}
      {importStatus&&<p role="status" className="text-xs mt-2 text-teal-700 dark:text-teal-300">{importStatus}</p>}



      {previewReady&&!showAll&&<p className="text-xs text-slate-500 mt-2">Puoi già vedere l’anteprima o aprire tutte le tappe per cambiare nomi e mezzi.</p>}
      {rows.length===0&&<p className="text-sm my-3">Nessun pernottamento o trasporto nel periodo. Aggiungi manualmente le tappe.</p>}
      <ul className="divide-y divide-slate-100 dark:divide-slate-700 max-h-[45vh] overflow-y-auto mt-2">
        {visibleRows.map(r=><li key={r.id} className="py-2">
          <div className="flex items-center gap-2"><MapPin size={16} className={studioStopIssue(r)?'text-amber-600':'text-teal-600'}/><button type="button" disabled={busy} className="min-w-0 flex-1 text-left py-2" onClick={()=>editRow(editing===r.id?null:r)}><span className="block font-bold text-xs truncate">{r.label==='Pernottamento'&&r.place?r.place:r.label||'Nuova tappa'}</span><span className="block text-[11px] text-slate-500">{r.date.split('-').reverse().slice(0,2).join('/')} · {r.named?'Nome visibile':'Passaggio'} · {modes[r.mode]}{studioStopIssue(r)?' · '+studioStopIssue(r):r.coordinateSource==='zona'?' · Zona indicativa':''}</span></button><button type="button" disabled={busy} aria-label={'Modifica '+r.label} className={validStudioCoordinate(r.coordinate)?"p-2":"min-h-11 rounded-lg px-2 text-xs font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 shrink-0"} onClick={()=>editRow(editing===r.id?null:r)}>{validStudioCoordinate(r.coordinate)?<Pencil size={15}/>:editing===r.id?"Chiudi":"Localizza"}</button><button type="button" disabled={busy} className="p-2 text-rose-600" aria-label={'Rimuovi '+r.label} onClick={()=>{if(editing===r.id)editRow(null);resetPreview();setRows(old=>old.filter(x=>x.id!==r.id))}}><Trash2 size={15}/></button></div>
          {editing===r.id&&<div className="space-y-2 bg-slate-50 dark:bg-slate-900 rounded-xl p-2">
            {r.place&&r.place!==r.label&&<p className="text-[11px] text-slate-500 break-words">Dall’itinerario: {r.place}</p>}
            {!validStudioCoordinate(r.coordinate)&&<div className="rounded-xl border border-amber-200 p-2 space-y-2"><label className="text-xs font-semibold">Cerca una località<input className={field} value={query} placeholder="Es. città, aeroporto e Paese" onChange={e=>{cancelSearch();setQuery(e.target.value)}} disabled={busy}/></label><button type="button" className={secondary+' w-full'} disabled={!online||busy||searching||query.trim().length<3} onClick={()=>void searchLocation()}>{!online?'Ricerca offline non disponibile':searching?'Ricerca…':'Cerca coordinate'}</button><p className="text-[10px] text-slate-500">Invia solo il testo che scegli a Photon / OpenStreetMap. Non inviamo itinerario o GPS.</p>{searched&&!suggestions.length&&<p className="text-xs">Nessun risultato. Aggiungi il Paese o inserisci le coordinate.</p>}{suggestions.map(s=><button type="button" disabled={busy} className={secondary+' w-full text-left'} key={s.id} onClick={()=>{if(validStudioCoordinate(s.coordinate)){changeRow(r.id,{coordinate:s.coordinate,coordinateSource:'ricerca',...(r.id.startsWith('night:')?{label:studioSafeLabel(s.city)||studioSafeLabel(s.title)||r.label,named:true}:{})});editRow(null)}}}><span className="block text-xs font-bold">{s.title}</span><span className="block text-[11px] text-slate-500">{s.subtitle}</span></button>)}</div>}<div className="rounded-xl border border-slate-200 dark:border-slate-600 p-2 space-y-2"><p className="text-xs font-bold">Oppure inserisci la posizione a mano</p>
            <div className="grid grid-cols-2 gap-2"><label className="text-xs">Latitudine<input type="number" step="any" min="-85" max="85" className={field} disabled={busy} value={Number.isFinite(r.coordinate?.lat)?r.coordinate?.lat:''} onChange={e=>changeRow(r.id,{coordinate:{lat:e.target.value===''?NaN:Number(e.target.value),lng:r.coordinate?.lng??NaN}})}/></label><label className="text-xs">Longitudine<input type="number" step="any" min="-180" max="180" className={field} disabled={busy} value={Number.isFinite(r.coordinate?.lng)?r.coordinate?.lng:''} onChange={e=>changeRow(r.id,{coordinate:{lat:r.coordinate?.lat??NaN,lng:e.target.value===''?NaN:Number(e.target.value)}})}/></label></div>
            <label className="text-xs">Incolla coordinate (latitudine, longitudine)<input className={field} inputMode="text" placeholder="Es. 41.90, 12.49" disabled={busy} onChange={e=>{const match=e.target.value.match(/^\s*([+-]?\d+(?:\.\d+)?)\s*[,;]\s*([+-]?\d+(?:\.\d+)?)\s*$/);if(match){const coordinate={lat:Number(match[1]),lng:Number(match[2])};if(validStudioCoordinate(coordinate))changeRow(r.id,{coordinate,coordinateSource:'ricerca'})}}}/></label>
            </div><label className="text-xs">Nome della zona<input className={field} value={r.label} maxLength={55} disabled={busy} onChange={e=>changeRow(r.id,{label:e.target.value})}/></label>
            <label className="flex gap-2 items-center text-xs min-h-9"><input type="checkbox" checked={r.named} disabled={busy} onChange={e=>changeRow(r.id,{named:e.target.checked})}/>Mostra il nome all'arrivo</label>
            <div className="grid grid-cols-2 gap-2"><label className="text-xs">Data<input type="date" className={field} value={r.date} disabled={busy} onChange={e=>changeRow(r.id,{date:e.target.value})}/></label><label className="text-xs">Ora<input type="time" className={field} value={r.time} disabled={busy} onChange={e=>changeRow(r.id,{time:e.target.value})}/></label></div>
            <label className="text-xs">Mezzo all'arrivo<select className={field} value={r.mode} disabled={busy} onChange={e=>changeRow(r.id,{mode:e.target.value as StudioMode,modeSource:'manuale'})}>{Object.entries(modes).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label><p className="text-[11px] text-slate-500">{r.modeSource==='trasporto'?'Dal trasporto registrato.':r.modeSource==='noleggio'?'Dal noleggio attivo in quel momento.':r.modeSource==='manuale'?'Scelto da te per il video.':'Mezzo non noto: sarà mostrato un indicatore neutro.'} I modelli 3D sono rappresentativi.</p>

            <button type="button" className={secondary+' w-full'} onClick={()=>editRow(null)}>Chiudi modifica</button>
          </div>}
        </li>)}
      </ul>
      <button type="button" disabled={busy||rows.length>=180} className={secondary+' w-full mt-2 flex gap-2 justify-center items-center'} onClick={addRow}><Plus size={16}/> Aggiungi tappa</button>

      {canChooseBrand&&<label className="mt-2 min-h-11 flex items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 text-xs font-semibold"><span>Mostra brand HouniGo nel video</span><input type="checkbox" checked={branded} disabled={busy} onChange={e=>{if(!canChooseBrand||!mayApply())return;setBrandChoice(e.target.checked);resetPreview()}}/></label>}


    </div>}
    {scene&&<div ref={previewRegion} className={card+' scroll-mt-24'} data-studio-preview><h2 className="font-bold text-sm mb-2">3 · Anteprima e download</h2>
      {scene.omitted>0&&<p role="status" className="rounded-xl bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 p-2 mb-2 text-xs font-semibold">Video parziale: {scene.omitted} {scene.omitted===1?"tappa esclusa":"tappe escluse"} perché senza posizione.</p>}
      <div className="rounded-2xl bg-[#142737] p-2">
        <canvas ref={canvas} width="360" height="640" className="block w-auto max-w-full max-h-[44dvh] mx-auto rounded-xl bg-[#172033]" aria-label="Anteprima video verticale del percorso indicativo"/>
        <div className="mt-2 flex items-center gap-2 text-white">
          <button type="button" className="min-h-11 rounded-lg bg-white/10 px-2.5 text-xs font-bold" disabled={busy} onClick={()=>{if(isPlaying)setPlaying(false);else{if(previewTime.current>=scene.timeline.duration)paintPreview(0);setPlaying(true);}}}>{isPlaying?'Pausa':'Riprendi'}</button>
          <input ref={previewSlider} aria-label="Avanzamento anteprima" className="min-w-0 flex-1 accent-[#ffbc64] min-h-11" type="range" min={0} max={Math.round(scene.timeline.duration)} defaultValue={0} step={100} disabled={busy} onChange={e=>{setPlaying(false);paintPreview(Number(e.target.value));}}/>
          <span ref={previewClock} className="text-[11px] font-semibold tabular-nums shrink-0">0 / {Math.ceil(scene.timeline.duration/1000)} s</span>
        </div>
      </div>
      {!scene.map.earth&&<p role="status" className="mt-1 text-xs text-amber-700">Cartografia satellitare non disponibile: anteprima con la mappa base.</p>}
      <button type="button" className={secondary+' w-full mt-2'} disabled={busy} onClick={()=>{paintPreview(0);setPlaying(true);setPlaybackRevision(n=>n+1)}}>Rivedi anteprima · {Math.ceil(scene.timeline.duration/1000)} s</button>
      {mime?<><p className="text-xs text-slate-500 mt-3">Formato {mime.includes('mp4')?'MP4':'WebM (MP4 non supportato qui)'}. Il video viene creato sul dispositivo e resta temporaneo finché non lo salvi o condividi.</p><div className="grid grid-cols-2 gap-2 mt-2">{([720,1080] as const).map(w=><button type="button" disabled={busy} className={primary} key={w} onClick={()=>void render(w)}>{w===720?'720p · Leggero':'1080p · HD'}</button>)}</div></>:<p className="text-xs text-slate-500 mt-2">Il browser non supporta l’esportazione video locale. Puoi comunque vedere l’anteprima.</p>}
      {quality&&<div className="mt-3" role="status"><p className="text-sm font-bold">Creazione {quality}p · {Math.round(progress*100)}%</p><progress value={progress} max={1} className="w-full"/><button className={secondary+' w-full'} type="button" onClick={cancelExport}>Annulla</button></div>}
      {result&&<div className="mt-3 space-y-2">
        <video controls playsInline src={result.url} className="w-full max-w-[270px] mx-auto rounded-xl"/>
        <p className="text-xs text-slate-500">{result.width}p · {(result.blob.size/1024/1024).toFixed(1)} MB · {result.blob.type.includes('mp4')?'MP4':'WebM'}</p>
        <div className="rounded-xl border border-slate-200 dark:border-slate-600 p-2 space-y-2">
          <h3 className="text-sm font-bold flex items-center gap-2"><InstagramIcon size={16}/> Video per Instagram</h3>
          {branded&&<button type="button" className={secondary+' w-full'} onClick={()=>void copyStoryLink()}>Copia link HouniGo</button>}
          {showStoryLink&&<input className={field} aria-label="Link HouniGo per Instagram" readOnly value={storyLink} onFocus={e=>e.currentTarget.select()}/>}
          <button type="button" className={primary+' w-full flex items-center justify-center gap-2'} onClick={()=>void share()}><InstagramIcon size={17}/> Condividi video per Instagram</button>
          <p className="text-xs text-slate-500">Scegli Instagram se compare nel menu di condivisione; altrimenti scarica il video e selezionalo in una nuova Storia.{branded?' Per il link cliccabile, aggiungi lo sticker Link e incolla il collegamento copiato.':''}</p>
          {!result.blob.type.includes('mp4')&&<p className="text-xs text-amber-700 dark:text-amber-300">Instagram potrebbe non accettare WebM. Usa un dispositivo che esporta MP4.</p>}
        </div>
        <a className={secondary+' flex items-center justify-center gap-2'} href={result.url} download={videoName()}><Download size={16}/> Scarica video</a>
        {shareHint&&<p role="status" className="text-xs text-slate-600 dark:text-slate-300">{shareHint}</p>}
        <button type="button" className="text-xs font-semibold text-slate-500 min-h-11 w-full" onClick={clearResult}>Libera memoria del video temporaneo</button>
      </div>}
    </div>}
    {!!error&&<p role="alert" className="rounded-xl p-3 text-sm text-rose-700 bg-rose-50">{error}</p>}
    <p className="text-[11px] text-slate-500 text-center">Cartografia NASA Earth Observatory / Natural Earth · Località GeoNames / OurAirports / © OpenStreetMap · Percorso stimato, non traccia GPS.</p>
  </section>;
}
