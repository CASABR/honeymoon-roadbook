import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Star, X, Check, ChevronDown, ChevronRight, MapPinned, Route, Users, Clock3, ArrowRightLeft, BookOpen, NotebookPen, Compass, Stamp } from 'lucide-react';
import { getLocalIsoDate } from '../../utils/reliableTimeZone';
import { sharedTripMissions, type TripMissionStore } from '../../services/tripMissionStore';
import { earnedTripMilestones, isMissionWithinTrip, isRealMissionDay, tripMissionRank, tripMissionRanks, missionFor, missionPoints, tripChallenges, challengePoints, type MissionHistory, type TripChallengeHistory } from '../../utils/tripMissions';
import TripPassportStamp from './TripPassportStamp';
import { automaticTripMissions, applicableTripMissions, emptyAutoProgress, automaticAwardPoints, type AutoId, type AutoProgress, type AutoAwards } from '../../utils/tripMissionProgress';

type Props = {tripId: string; uid: string; start: string; end: string; onClose: () => void; store?: TripMissionStore};
type BoardProps = Omit<Props,'onClose'>;
type AutoMission = (typeof automaticTripMissions)[number];
const lastBoard = new WeakMap<TripMissionStore,{key:string;history:MissionHistory;challenges:TripChallengeHistory;awards:AutoAwards}>();
const lastAutomatic = new WeakMap<TripMissionStore,{key:string;progress:AutoProgress}>();
const boardKey = (tripId:string,uid:string,start:string,end:string) => JSON.stringify([tripId,uid,start,end]);
const taskIcons = {note:NotebookPen,journal:BookOpen,chronicle:NotebookPen,planner:Route,pins:MapPinned,copilot:Users,timedDay:Clock3,transfer:ArrowRightLeft};

export function TripMissionsButton({ onClick }: {onClick:()=>void}) {
  return <button type="button" onClick={onClick} aria-label="Missioni del viaggio" title="Missioni" aria-haspopup="dialog"
    className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-amber-700 hover:bg-amber-50 focus-visible:outline-2 focus-visible:outline-amber-600 dark:text-amber-300 dark:hover:bg-amber-900/30">
    <Star size={21} aria-hidden="true"/>
  </button>;
}

function useLocalTripDay() {
  const [day,setDay] = useState(getLocalIsoDate);
  const [online,setOnline] = useState(()=>navigator.onLine);
  useEffect(() => {
    const refresh = () => {setDay(getLocalIsoDate());setOnline(navigator.onLine);};
    for (const event of ['focus','online','offline']) window.addEventListener(event,refresh);
    const timer=window.setInterval(refresh,30_000);
    return () => { window.clearInterval(timer); for (const event of ['focus','online','offline']) window.removeEventListener(event,refresh); };
  },[]);
  return {day,online};
}

function useTripMissionBoard({tripId,uid,start,end,store=sharedTripMissions}:BoardProps) {
  const {day,online}=useLocalTripDay();
  const key = boardKey(tripId,uid,start,end);
  const known = lastBoard.get(store);
  const cached = known?.key===key ? known : null;
  const [history,setHistory] = useState<MissionHistory>(()=>cached?.history ?? {});
  const [challenges,setChallenges] = useState<TripChallengeHistory>(()=>cached?.challenges ?? {});
  const [awards,setAwards]=useState<AutoAwards>(()=>cached?.awards??{});
  const awardsRef=useRef<AutoAwards>(awards);
  const [hasConfirmed,setHasConfirmed] = useState(Boolean(cached));
  const [ready,setReady] = useState(false);
  const [retry,setRetry] = useState(0);
  const [error,setError] = useState('');
  const milestones = earnedTripMilestones(day,start,end);
  // Retain every existing legacy receipt and the existing rank calculation. No
  // historical score is converted into verified XP, including malformed dates.
  const manualPoints = missionPoints(history) + challengePoints(challenges);
  const calendarPoints = milestones.reduce((sum,item)=>sum+item.points,0);
  const autoPoints=automaticAwardPoints(awards);
  const total = manualPoints + calendarPoints + autoPoints;
  const pastDays = Object.entries(history).sort(([a],[b])=>b.localeCompare(a));

  useEffect(() => {
    let active=true;
    setReady(false); setError('');
    const stop=store.subscribe(tripId,uid,(next,confirmed,tripChallengesDone,nextAwards={}) => {
      if (!active) return;
      if (confirmed) {
        lastBoard.set(store,{key,history:next,challenges:tripChallengesDone,awards:nextAwards});
        awardsRef.current=nextAwards;setAwards(nextAwards);
        setHasConfirmed(true); setHistory(next); setChallenges(tripChallengesDone); setError('');
      }
      setReady(confirmed);
    },() => {if(active){setReady(false);setError('Non riesco ad aggiornare i punti precedenti.');}});
    return ()=>{active=false;stop();};
  },[tripId,uid,store,retry,key]);
  return {day,pastDays,milestones,total,manualPoints,calendarPoints,autoPoints,awards,awardsRef,error,online,ready,hasConfirmed,challenges,retry:()=>setRetry(n=>n+1)};
}

// One small invitation inside Viaggio. It causes no Firestore query or mutation;
// the private evidence board loads only when the organiser opens the passport.
export function TripMissionQuick({onOpen,start,end}:BoardProps & {onOpen:()=>void}) {
  const {day}=useLocalTripDay();
  const inTrip=isMissionWithinTrip(day,start,end);
  const before=isRealMissionDay(start)&&isRealMissionDay(end)&&start<=end&&day<start;
  if (!inTrip&&!before) return null;
  const title='Timbri automatici';
  return <button type="button" onClick={onOpen} aria-label={`Apri Missioni: ${title}`}
    className="mb-2 flex min-h-11 w-full items-center gap-2 rounded-xl border border-amber-200 bg-[#fff4dd] px-2.5 py-1.5 text-left text-[#513516] dark:border-slate-700 dark:bg-slate-800 dark:text-amber-100">
    <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-amber-600/30 bg-white/70 dark:bg-slate-900"><Compass size={18} aria-hidden="true"/></span>
    <span className="min-w-0 flex-1"><span className="block text-[10px] font-bold uppercase tracking-wider">Passaporto del viaggio</span><span className="block truncate text-xs font-extrabold">{title}</span></span>
    <ChevronRight className="shrink-0" size={17} aria-hidden="true"/>
  </button>;
}

function MissionLevels({points}:{points:number|null}) {
  const rank = points===null ? null : tripMissionRank(points);
  return <section aria-label="Livelli del viaggio">
    <h3 className="text-base font-black">La strada verso il prossimo timbro</h3>
    <p className="mb-3 text-xs text-slate-600 dark:text-slate-300">I livelli crescono con i timbri automatici, i giorni da calendario e lo storico già acquisito.</p>
    <ol className="relative space-y-2 border-l-2 border-dashed border-[#d9c49f] pl-3 dark:border-slate-600">
      {tripMissionRanks.map(level=>{
        const current = rank?.current.points===level.points;
        const next = rank?.next?.points===level.points;
        const obtained=points!==null&&points>=level.points;
        return <li key={level.points} aria-current={current?'step':undefined}
          className={`relative flex min-h-14 items-center gap-2 rounded-xl border px-2 py-1.5 ${current?'border-teal-500 bg-teal-50 dark:bg-teal-950':'border-[#e8dfd1] bg-[#fffdf8] dark:border-slate-700 dark:bg-slate-800'}`}>
          <span aria-hidden="true" className={`absolute -left-[20px] top-1/2 size-3 -translate-y-1/2 rounded-full border-2 border-white ${obtained?'bg-teal-700':'bg-slate-400'} dark:border-slate-900`} />
          <TripPassportStamp threshold={level.points} className={`size-11 shrink-0 ${!obtained&&points!==null?'opacity-60':''}`} />
          <div className="min-w-0 flex-1"><p className="text-sm font-bold leading-tight">{level.title}</p>
            <p className="text-xs text-slate-600 dark:text-slate-300">{current?'Livello attuale':obtained?'Timbro ottenuto':next&&points!==null?`Ne mancano ${level.points-points}`:'Da raggiungere'}</p>
          </div>
          <strong className="shrink-0 text-xs tabular-nums">{level.points} pt</strong>
        </li>;
      })}
    </ol>
  </section>;
}

function EvidenceCard({item,count,loading,awarded}:{item:AutoMission;count:number|null;loading:boolean;awarded:boolean}) {
  const done=awarded;
  const shownCount=awarded?item.target:count;
  const pending=!awarded&&count!==null&&count>=item.target;
  const Icon=taskIcons[item.id];
  return <article className={`flex items-start gap-2.5 rounded-2xl border px-2.5 py-2.5 ${done?'border-teal-200 bg-[#f0f8ef] dark:border-teal-900 dark:bg-teal-950/30':'border-[#e9ded0] bg-white dark:border-slate-700 dark:bg-slate-800'}`}>
    <span className={`mt-0.5 flex size-11 shrink-0 rotate-[-4deg] items-center justify-center rounded-[42%] border-2 p-0.5 ${done?'border-teal-600 text-teal-800 dark:border-teal-400 dark:text-teal-200':'border-[#d2aa70] text-[#7b4d25] dark:border-slate-500 dark:text-amber-200'}`}>
      <span className="flex size-full items-center justify-center rounded-[40%] border border-dashed border-current/50">{done?<Check size={19} aria-hidden="true"/>:<Icon size={19} aria-hidden="true"/>}</span>
    </span>
    <div className="min-w-0 flex-1">
      <p className="text-sm font-extrabold leading-tight">{item.title}</p>
      <p className="mt-0.5 text-xs leading-snug text-slate-600 dark:text-slate-300">{item.text}</p>
      <p className="mt-1 text-[11px] font-semibold leading-snug text-teal-800 dark:text-teal-200">{item.evidence}</p>
      {shownCount!==null && <div role="progressbar" aria-label={`Progresso ${item.title}`} aria-valuenow={Math.min(shownCount,item.target)} aria-valuemin={0} aria-valuemax={item.target} className="mt-1.5 flex gap-1">
        {Array.from({length:item.target},(_,i)=><span key={i} className={`h-1 w-5 rounded-full ${i<shownCount?'bg-teal-600 dark:bg-teal-300':'bg-slate-200 dark:bg-slate-600'}`} />)}
      </div>}
    </div>
    <span className="max-w-[70px] shrink-0 text-right text-[11px] font-extrabold leading-tight text-teal-800 dark:text-teal-200"><span className="block text-amber-700 dark:text-amber-300">+{item.points} pt</span><span className="block mt-0.5">{done?'Ottenuto':pending?'In attesa punti':count!==null?`${count}/${item.target}`:loading?'…':'Da aggiornare'}</span></span>
  </article>;
}

function evidenceCount(progress:AutoProgress|null,id:AutoId) {return progress?.[id] ?? null;}

export default function TripMissionsDialog({onClose,start,...props}:Props) {
  const {tripId,uid,end,store=sharedTripMissions} = props;
  const key = boardKey(tripId,uid,start,end);
  const [automatic,setAutomatic] = useState<AutoProgress | null>(()=>{const known=lastAutomatic.get(store);return known?.key===key?known.progress:null;});
  const previousAuto=useRef<AutoProgress|null>(automatic);
  const [view,setView] = useState<'challenges'|'history'|'levels'>('challenges');
  const [autoLoading,setAutoLoading] = useState(()=>navigator.onLine);
  const [autoStale,setAutoStale]=useState(true);
  const [noticed,setNoticed]=useState<string[]>([]);
  const notified=useRef(new Set<AutoId>());
  const [autoRetry,setAutoRetry]=useState(0);
  const {day,pastDays,milestones,total,manualPoints,calendarPoints,autoPoints,awards,awardsRef,error,online,ready,hasConfirmed,retry,challenges}=useTripMissionBoard({start,...props});
  const previousAwards=useRef<AutoAwards|null>(hasConfirmed?awards:null);
  useEffect(()=>{
    if(!hasConfirmed)return;
    const before=previousAwards.current;
    previousAwards.current=awards;
    if(!before)return;
    const newlyEarned=automaticTripMissions.filter(item=>awards[item.id]&&!before[item.id]&&!notified.current.has(item.id));
    if(newlyEarned.length){
      for(const item of newlyEarned)notified.current.add(item.id);
      setNoticed(old=>[...new Set([...old,...newlyEarned.map(item=>`${item.title} · +${item.points} pt`)])]);
    }
  },[awards,hasConfirmed]);

  useEffect(()=>{
    let active=true,inFlight=false,queued=false;
    let timer:number|undefined;
    const update=async ()=>{
      if (!active||!store.loadAutomatic||!navigator.onLine) {if(active)setAutoStale(true);return;}
      if(inFlight){queued=true;return;}
      inFlight=true;setAutoLoading(true);setAutoStale(true);
      try {
        const accept=(received:Partial<AutoProgress>)=>{
          if (!active||!navigator.onLine||!Object.values(received).some(value=>typeof value==='number')) return;
          const prior=previousAuto.current;
          const next={...emptyAutoProgress};
          for (const item of automaticTripMissions) next[item.id]=received[item.id]??prior?.[item.id]??null;
          if(prior&&automaticTripMissions.every(item=>prior[item.id]===next[item.id]))return;
          previousAuto.current=next;
          setAutomatic(next);
          lastAutomatic.set(store,{key,progress:next});
        };
        const received=await store.loadAutomatic(tripId,uid,start,end,accept,{award:true,known:awardsRef.current});
        if(!active)return;
        accept(received);
        setAutoStale(!navigator.onLine||applicableTripMissions(start,end).some(item=>received[item.id]==null));
      } catch {if(active)setAutoStale(true);}
      finally {if (active) setAutoLoading(false);inFlight=false;if(active&&queued){queued=false;timer=window.setTimeout(update,800);}}
    };
    const later=()=>{window.clearTimeout(timer);timer=window.setTimeout(update,800);};
    const offline=()=>setAutoStale(true);
    void update();
    window.addEventListener('focus',later);window.addEventListener('online',later);window.addEventListener('offline',offline);window.addEventListener('roadbook_cloud_synced',later);
    return ()=>{active=false;window.clearTimeout(timer);window.removeEventListener('focus',later);window.removeEventListener('online',later);window.removeEventListener('offline',offline);window.removeEventListener('roadbook_cloud_synced',later);};
  },[tripId,uid,start,end,store,key,autoRetry]);
  const dialog = useRef<HTMLDialogElement>(null);
  const applicableIds=new Set(applicableTripMissions(start,end).map(item=>item.id));
  const availableMissions=automaticTripMissions.filter(item=>applicableIds.has(item.id)||awards[item.id]);
  const autoDone = availableMissions.filter(item=>awards[item.id]);
  const pendingAwards=availableMissions.some(item=>!awards[item.id]&&(automatic?.[item.id]??-1)>=item.target);
  const rank=tripMissionRank(total);
  const lastRank=useRef<number|null>(null);
  const [rankReveal,setRankReveal]=useState<number|null>(null);
  useEffect(()=>{
    if(!hasConfirmed)return;
    const threshold=rank.current.points, prior=lastRank.current;
    lastRank.current=threshold;
    // The initial cached/server snapshot is not a new achievement. Animate
    // only a confirmed rank increase while this passport is open.
    if(prior!==null&&prior!==threshold)setRankReveal(threshold>prior?threshold:null);
  },[hasConfirmed,rank.current.points]);
  const progress=rank.next?Math.min(100,Math.max(0,Math.round(100*(total-rank.current.points)/(rank.next.points-rank.current.points)))):100;
  useEffect(()=>{dialog.current?.showModal();},[]);
  return createPortal(<dialog ref={dialog} onCancel={event=>{event.preventDefault();onClose();}} aria-labelledby="trip-missions-title"
    className="fixed inset-0 m-auto max-h-[88dvh] w-[calc(100%-1rem)] max-w-lg overflow-y-auto rounded-[28px] bg-[#f9f4e9] p-3.5 text-slate-900 shadow-xl backdrop:bg-black/55 dark:bg-slate-900 dark:text-slate-100">
    <header className="flex items-center justify-between gap-2"><div><p className="text-[10px] font-bold uppercase tracking-[.2em] text-[#81532c] dark:text-amber-200">HouniGo · il vostro passaporto</p><h2 id="trip-missions-title" className="text-xl font-black">Missioni</h2></div>
      <button type="button" aria-label="Chiudi Missioni" onClick={onClose} className="flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-slate-800"><X size={20} aria-hidden="true"/></button></header>
    <section className="relative my-2 overflow-hidden rounded-2xl bg-linear-to-br from-[#182743] to-[#153b43] p-3 text-white" aria-label="Passaporto del viaggio">
      <span aria-hidden="true" className="pointer-events-none absolute -right-7 -top-14 size-44 rounded-full border-[18px] border-white/5"/>
      <div className="relative flex items-center justify-between gap-2">
        <div className="min-w-0"><p className="text-[10px] font-bold uppercase tracking-wider text-amber-200">Livello del viaggio</p>
          {hasConfirmed&&<p className="mt-0.5 text-lg font-black leading-snug">{rank.current.title}</p>}
          <p className="text-sm font-bold text-amber-300">{hasConfirmed?`${total} punti del viaggio`:online?'Aggiorno i punti…':'Punti da aggiornare'}</p>
          {hasConfirmed&&<p className="text-[11px] leading-snug text-slate-200">Timbri +{autoPoints} · calendario {calendarPoints} · storico {manualPoints}</p>}
        </div>
        {hasConfirmed&&<TripPassportStamp threshold={rank.current.points} reveal={rankReveal===rank.current.points} className="size-[68px] shrink-0"/>}
      </div>
      {hasConfirmed&&<div role="progressbar" aria-label="Progresso verso il prossimo titolo" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} className="my-2 h-1.5 overflow-hidden rounded-full bg-white/20"><div className="h-full rounded-full bg-amber-300 transition-[width] motion-reduce:transition-none" style={{width:`${progress}%`}}/></div>}
      {hasConfirmed&&rank.next&&<p className="text-xs text-slate-200">{rank.next.points-total} punti al livello: {rank.next.title}</p>}
      {hasConfirmed&&<p className="mt-1 text-[10px] text-slate-200">Punti condivisi dal viaggio: un solo accredito per timbro.</p>}
    </section>
    {!ready&&hasConfirmed&&<p role="status" className="px-1 text-xs text-slate-600 dark:text-slate-300">{online?'Ultimi punti salvati · in aggiornamento':'Ultimi punti salvati · offline'}</p>}
    <nav aria-label="Vista missioni" className="my-2 grid grid-cols-3 gap-1 rounded-xl border border-[#e5d7c0] bg-[#eee5d5] p-1 dark:border-slate-700 dark:bg-slate-800">
      <button type="button" aria-pressed={view==='challenges'} onClick={()=>setView('challenges')} className="min-h-11 rounded-lg text-sm font-bold aria-pressed:bg-white aria-pressed:shadow-sm dark:aria-pressed:bg-slate-700">Sfide</button>
      <button type="button" aria-pressed={view==='history'} onClick={()=>setView('history')} className="min-h-11 rounded-lg text-sm font-bold aria-pressed:bg-white aria-pressed:shadow-sm dark:aria-pressed:bg-slate-700">Passate</button>
      <button type="button" aria-pressed={view==='levels'} onClick={()=>setView('levels')} className="min-h-11 rounded-lg text-sm font-bold aria-pressed:bg-white aria-pressed:shadow-sm dark:aria-pressed:bg-slate-700">Livelli</button>
    </nav>
    {view==='levels'?<MissionLevels points={hasConfirmed?total:null}/>:view==='challenges'?<>
      <section aria-label="Timbri rilevati dai dati" className="mt-3">
        <div className="mb-2 flex items-center justify-between gap-2"><h3 className="flex items-center gap-1.5 text-base font-black"><Stamp size={16} aria-hidden="true"/> Timbri automatici</h3><span className="rounded-full bg-teal-100 px-2 py-1 text-[11px] font-bold text-teal-950 dark:bg-teal-900 dark:text-teal-100">{hasConfirmed?`${autoDone.length}/${availableMissions.length} ottenuti`:'Da aggiornare'}</span></div>
        {noticed.length>0&&<div role="status" data-hounigo-stamp-notice key={noticed.join('|')} className="mb-2 flex items-start gap-2 rounded-xl border border-teal-300 bg-teal-100 px-2.5 py-2 text-xs text-teal-950 dark:bg-teal-950 dark:text-teal-100"><Stamp size={20} className="shrink-0 hounigo-stamp-notice-icon" aria-hidden="true"/><span className="flex-1"><strong>Nuovi punti!</strong><br/>{noticed.join(' · ')}</span><button type="button" className="min-h-11 min-w-11 rounded-lg" onClick={()=>setNoticed([])} aria-label="Chiudi avviso timbro"><X size={16}/></button></div>}
        <div className="space-y-2">{availableMissions.filter(item=>item.group==='travel').map(item=><EvidenceCard key={item.id} item={item} count={evidenceCount(automatic,item.id)} loading={autoLoading} awarded={awards[item.id]===true}/>)}</div>
        <details className="mt-2 rounded-xl border border-[#e5d7c0] bg-[#fffdf8] px-2.5 dark:border-slate-700 dark:bg-slate-800" open={day<start||undefined}>
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-sm font-bold [&::-webkit-details-marker]:hidden"><span>Il viaggio prende forma <span className="text-xs font-medium text-slate-500 dark:text-slate-300">· {autoDone.filter(item=>item.group==='planning').length}/{availableMissions.filter(item=>item.group==='planning').length}</span></span><ChevronDown size={16}/></summary>
          <div className="space-y-2 pb-2.5">{availableMissions.filter(item=>item.group==='planning').map(item=><EvidenceCard key={item.id} item={item} count={evidenceCount(automatic,item.id)} loading={autoLoading} awarded={awards[item.id]===true}/>)}</div>
        </details>
        <p className="mt-2 text-[11px] leading-snug text-slate-600 dark:text-slate-300">I timbri si sbloccano una volta sola dai dati sincronizzati e contano nel livello. Confermano appunti e organizzazione, non visite GPS.</p>
        {(autoStale||pendingAwards||!online)&&<div className="mt-2 flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300"><p role="status">{!online?'Offline: ultimi riscontri disponibili, se presenti.':autoLoading?'Aggiornamento in corso…':pendingAwards?'Punti in attesa di sincronizzazione.':'Alcuni riscontri da aggiornare.'}</p>{online&&!autoLoading&&<button type="button" className="min-h-11 shrink-0 font-bold underline" onClick={()=>setAutoRetry(n=>n+1)}>Riprova</button>}</div>}
      </section>
      <p className="mt-3 text-xs leading-relaxed text-slate-600 dark:text-slate-300">I riscontri si basano solo sui dati indicati. Condividere il LIVE resta facoltativo.</p>
    </>:<section aria-label="Missioni passate" className="space-y-3">
      <h3 className="text-base font-black">Diario dei timbri</h3>
      {autoDone.length>0&&<div><h4 className="mb-1 text-sm font-black">Timbri ottenuti</h4><ul className="space-y-1 text-sm">{autoDone.map(item=><li key={item.id} className="flex items-center gap-2 rounded-lg bg-emerald-50 p-2 dark:bg-slate-800"><Stamp size={15} aria-hidden="true"/><span className="flex-1">{item.title}</span><strong className="text-xs">+{item.points} pt</strong></li>)}</ul></div>}
      {(pastDays.length>0||Object.keys(challenges).length>0)&&<details className="rounded-xl border border-[#e5d7c0] bg-white px-2.5 dark:border-slate-700 dark:bg-slate-800">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-sm font-bold [&::-webkit-details-marker]:hidden">Archivio precedente<ChevronDown size={16}/></summary>
        <p className="mb-1 text-xs text-slate-600 dark:text-slate-300">Le vecchie dichiarazioni e i loro punti restano separati dai timbri automatici.</p>
        <ul className="space-y-1 pb-2 text-sm">{pastDays.map(([date,item])=><li key={date} className="flex flex-wrap items-center justify-between gap-1 rounded-lg bg-white p-2 dark:bg-slate-800"><span><time dateTime={isRealMissionDay(date)?date:undefined} className="mr-2 font-bold">{isRealMissionDay(date)?`${date.slice(8,10)}/${date.slice(5,7)}/${date.slice(0,4)}`:date}</time>{missionFor(item.kind).title}</span><strong className="text-xs">{item.status==='done'?`+${missionFor(item.kind).points} pt storici`:'Saltata'}</strong></li>)}</ul>
        {Object.keys(challenges).length>0&&<div className="pb-2"><h4 className="mb-1 text-sm font-black">Sfide storiche del viaggio</h4><ul className="space-y-1 text-sm">{tripChallenges.filter(item=>challenges[item.id]).map(item=><li key={item.id}>{item.title} · +{item.points} pt storici</li>)}</ul></div>}
      </details>}
      {!ready&&<p className="text-xs text-slate-600 dark:text-slate-300">{online?'Aggiorno lo storico…':'Storico non sincronizzato.'}</p>}
      {milestones.length>0&&<div><h4 className="mb-1 text-sm font-black">Giorni da calendario</h4><p className="mb-1 text-xs text-slate-600 dark:text-slate-300">Calcolati dalle date del viaggio, non dalla presenza GPS.</p><ul className="space-y-1 text-sm">{milestones.map(item=><li key={item.days}>Giorno {item.days} dall’inizio del viaggio · +{item.points} pt</li>)}</ul></div>}
    </section>}
    {error&&<div className="mt-2 flex items-center justify-between gap-2 text-sm text-rose-700 dark:text-rose-300"><p role="alert">{error}</p>{!ready&&online&&<button type="button" className="min-h-11 shrink-0 font-bold underline" onClick={retry}>Riprova</button>}</div>}
    <p className="mt-3 text-xs text-slate-600 dark:text-slate-300">Passaporto condiviso con i copiloti, mai visibile nel LIVE. Condivisioni e inviti non alterano il punteggio.</p>
  </dialog>,document.body);
}
