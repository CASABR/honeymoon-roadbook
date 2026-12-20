import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Star, X, Check, ChevronDown, Flag, MapPinned, Route, Users, Clock3, ArrowRightLeft } from 'lucide-react';
import { getLocalIsoDate } from '../../utils/reliableTimeZone';
import { sharedTripMissions, type TripMissionStore } from '../../services/tripMissionStore';
import { earnedTripMilestones, tripMissionRank, tripMissionRanks, missionFor, missionPoints, pickMission, tripChallenges, challengePoints, type MissionHistory, type MissionReceipt, type TripChallengeHistory, type TripChallengeId } from '../../utils/tripMissions';

import TripPassportStamp, {type RankThreshold} from './TripPassportStamp';
import { automaticTripMissions, type AutoProgress } from '../../utils/tripMissionProgress';

type Props = {tripId: string; uid: string; start: string; end: string; onClose: () => void; store?: TripMissionStore};

export function TripMissionsButton({ onClick }: {onClick:()=>void}) {
  return <button type="button" onClick={onClick} aria-label="Missioni del viaggio" title="Missioni" aria-haspopup="dialog"
    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-amber-700 hover:bg-amber-50 focus-visible:outline-2 focus-visible:outline-amber-600 dark:text-amber-300 dark:hover:bg-amber-900/30">
    <Star size={20} aria-hidden="true"/>
  </button>;
}

type BoardProps = Omit<Props,'onClose'>;
// Only the last confirmed board for this store and trip/session, in memory.
const lastBoard = new WeakMap<TripMissionStore,{key:string;history:MissionHistory;challenges:TripChallengeHistory}>();
const lastAutomatic = new WeakMap<TripMissionStore,{key:string;progress:AutoProgress}>();
const boardKey = (tripId:string,uid:string,start:string,end:string) => JSON.stringify([tripId,uid,start,end]);

function MissionLevels({points}:{points:number|null}) {
  const rank = points===null ? null : tripMissionRank(points);
  return <section aria-label="Livelli del viaggio">
    <h3 className="text-base font-black">A cosa puntare</h3>
    <p className="mb-2 text-xs text-slate-600 dark:text-slate-300">Un nuovo timbro a ogni livello. I punti sono di tutto il viaggio.</p>
    <ol className="space-y-1">
      {tripMissionRanks.map(level=>{
        const current = rank?.current.points===level.points;
        const next = rank?.next?.points===level.points;
        return <li key={level.points} aria-current={current?'step':undefined}
          className={`flex min-h-11 items-center gap-2 rounded-xl border px-2 py-1 ${current?'border-teal-500 bg-teal-50 dark:bg-teal-950':'border-transparent bg-slate-100 dark:bg-slate-800'}`}>
          <TripPassportStamp threshold={level.points} className="size-9 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold leading-tight">{level.title}</p>
            {current && <p className="text-xs text-teal-800 dark:text-teal-200">Livello attuale</p>}
            {next && points!==null && <p className="text-xs text-slate-600 dark:text-slate-300">Ne mancano {level.points-points}</p>}
          </div>
          <strong className="shrink-0 text-xs tabular-nums">{level.points} pt</strong>
        </li>;
      })}
    </ol>
  </section>;
}
function useTripMissionBoard({tripId,uid,start,end,store=sharedTripMissions}:BoardProps) {
  const [day,setDay] = useState(getLocalIsoDate);
  const key = boardKey(tripId,uid,start,end);
  const known = lastBoard.get(store);
  const cached = known?.key===key ? known : null;
  const [history,setHistory] = useState<MissionHistory>(()=>cached?.history ?? {});
  const [challenges,setChallenges] = useState<TripChallengeHistory>(()=>cached?.challenges ?? {});
  const [hasConfirmed,setHasConfirmed] = useState(Boolean(cached));
  const [ready,setReady] = useState(false);
  const [online,setOnline] = useState(()=>navigator.onLine);
  const [retry,setRetry] = useState(0);
  const [busy,setBusy] = useState(false);
  const [celebration,setCelebration] = useState<{points:number;title?:string;threshold?:RankThreshold} | null>(null);
  const saving = useRef(false);
  const [error,setError] = useState('');
  const inTrip = /^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end) && day >= start && day <= end;
  const receipt = history[day];
  const current = missionFor(receipt?.kind ?? pickMission(day));
  const milestones = earnedTripMilestones(day,start,end);
  const total = missionPoints(history) + challengePoints(challenges) + milestones.reduce((sum,item)=>sum+item.points,0);
  const pastDays = Object.entries(history).filter(([date])=>date<day && date>=start && date<=end).sort(([a],[b])=>b.localeCompare(a));

  useEffect(() => {
    const refresh = () => {setDay(getLocalIsoDate());setOnline(navigator.onLine);};
    for (const event of ['focus','online','offline']) window.addEventListener(event,refresh);
    const timer=window.setInterval(refresh,30_000);
    return () => {
      window.clearInterval(timer);
      for (const event of ['focus','online','offline']) window.removeEventListener(event,refresh);
    };
  },[]);

  useEffect(() => {
    setReady(false);
    setError('');
    return store.subscribe(tripId,uid,(next,confirmed,tripChallengesDone) => {
      if (confirmed) {
        lastBoard.set(store,{key,history:next,challenges:tripChallengesDone});
        setHasConfirmed(true);
        setHistory(next);
        setChallenges(tripChallengesDone);
      }
      setReady(confirmed);
    },() => {setReady(false);setError('Non riesco ad aggiornare le missioni.');});
  },[tripId,uid,store,retry,key]);

  async function mark(status: MissionReceipt['status']) {
    if (!inTrip || receipt || !ready || !online || saving.current || day !== getLocalIsoDate()) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await store.record(tripId,uid,day,status);
      setHistory(previous=>({...previous,[day]:result.receipt}));
      if (result.created && result.receipt.status === 'done') {
        const points = missionFor(result.receipt.kind).points;
        const before = tripMissionRank(total).current;
        const after = tripMissionRank(total+points).current;
        setCelebration({points,title:before.title===after.title ? undefined : after.title,threshold:before.points===after.points ? undefined : after.points});
      }
    } catch { setError('Non riesco a salvare la missione. Riprova.'); }
    finally { saving.current=false;setBusy(false); }
  }

  async function completeTripChallenge(id:TripChallengeId) {
    const challenge = tripChallenges.find(item=>item.id===id);
    if (!challenge || !inTrip || !ready || !online || saving.current || challenges[id] || day!==getLocalIsoDate()) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await store.completeChallenge(tripId,uid,id);
      setChallenges(previous=>({...previous,[id]:true}));
      if (result.created) {
        const before = tripMissionRank(total).current;
        const after = tripMissionRank(total+challenge.points).current;
        setCelebration({points:challenge.points,title:before.title===after.title ? undefined : after.title,threshold:before.points===after.points ? undefined : after.points});
      }
    } catch { setError('Non riesco a salvare la sfida. Riprova.'); }
    finally { saving.current = false; setBusy(false); }
  }
  return {day,inTrip,receipt,current,pastDays,milestones,total,error,online,busy,ready,hasConfirmed,mark,challenges,completeTripChallenge,celebration,dismissCelebration:()=>setCelebration(null),retry:()=>setRetry(n=>n+1)};
}

function MissionCelebration({points,title,threshold,onClose}:{points:number;title?:string;threshold?:RankThreshold;onClose:()=>void}) {
  const panel = useRef<HTMLDialogElement>(null);
  useEffect(() => {panel.current?.showModal();},[]);
  return createPortal(<dialog ref={panel} onCancel={event=>{event.preventDefault();onClose();}} aria-labelledby="mission-complete-title"
    className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-xs rounded-3xl bg-white p-5 text-center text-slate-900 shadow-xl backdrop:bg-black/50 dark:bg-slate-900 dark:text-slate-100">
    {threshold!==undefined
      ? <TripPassportStamp threshold={threshold} reveal className="mx-auto mb-2 size-[72px]" />
      : <Star size={30} aria-hidden="true" className="mx-auto mb-2 fill-amber-300 text-amber-600"/>}
    <h2 id="mission-complete-title" className="text-xl font-black">Missione completata!</h2>
    <p className="mt-1 text-sm font-bold">+{points} punti al viaggio</p>
    {title && <p className="mt-2 text-sm">Nuovo titolo: <strong>{title}</strong></p>}
    <button type="button" onClick={onClose} className="mt-4 min-h-11 w-full rounded-xl bg-slate-900 px-4 text-sm font-bold text-white dark:bg-white dark:text-slate-900">Fatto</button>
  </dialog>,document.body);
}

export function TripMissionQuick({onOpen,...props}:BoardProps & {onOpen:()=>void}) {
  const board = useTripMissionBoard(props);
  if (board.celebration) return <MissionCelebration {...board.celebration} onClose={board.dismissCelebration} />;
  if (!board.inTrip || !board.ready || !board.online || board.receipt) return null;
  return <section aria-label="Missione di oggi nella schermata Viaggio" className="mb-2 rounded-xl bg-amber-50 px-2.5 text-slate-800 dark:bg-slate-800 dark:text-white">
    <div className="flex items-center justify-between gap-2">
      <button type="button" onClick={onOpen} className="min-w-0 min-h-11 flex-1 truncate text-left text-xs font-bold" title={board.current.title}>
        <span className="mr-1 text-amber-700 dark:text-amber-300" aria-hidden="true">★</span> Spunto di oggi: {board.current.quick}
      </button>
      <button type="button" disabled={board.busy} onClick={()=>void board.mark('done')} aria-label="Segna fatta la missione di oggi"
        className="min-h-11 shrink-0 rounded-lg px-2 text-xs font-bold text-emerald-800 underline disabled:opacity-50 dark:text-emerald-300">Fatta · +{board.current.points}</button>
    </div>
    {board.error && <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">{board.error}</p>}
  </section>;
}

const taskIcons = {planner:Route,pins:MapPinned,copilot:Users,timedDay:Clock3,transfer:ArrowRightLeft};

export default function TripMissionsDialog({onClose,start,...props}:Props) {
  const {tripId,uid,end,store=sharedTripMissions} = props;
  const key = boardKey(tripId,uid,start,end);
  const [automatic,setAutomatic] = useState<AutoProgress | null>(()=>{
    const known = lastAutomatic.get(store);
    return known?.key===key ? known.progress : null;
  });
  const [view,setView] = useState<'challenges'|'history'|'levels'>('challenges');
  const [autoLoading,setAutoLoading] = useState(false);
  useEffect(()=>{
    let active=true;
    let inFlight=false;
    const update=async ()=>{
      if (!store.loadAutomatic || !navigator.onLine || inFlight) return;
      inFlight=true;
      setAutoLoading(true);
      try {
        const next=await store.loadAutomatic(tripId,uid,start,end);
        if (active) setAutomatic(previous=>{
          const progress = {
          planner:next.planner ?? previous?.planner ?? null,
          pins:next.pins ?? previous?.pins ?? null,
          copilot:next.copilot ?? previous?.copilot ?? null,
          timedDay:next.timedDay ?? previous?.timedDay ?? null,
          transfer:next.transfer ?? previous?.transfer ?? null,
          };
          return progress;
        });
      } catch { /* No progress is inferred if confirmation is unavailable. */ }
      finally {if (active) setAutoLoading(false);inFlight=false;}
    };
    void update();
    window.addEventListener('focus',update);
    window.addEventListener('online',update);
    return ()=>{active=false;window.removeEventListener('focus',update);window.removeEventListener('online',update);};
  },[tripId,uid,start,end,store,key]);
  useEffect(()=>{ if (automatic) lastAutomatic.set(store,{key,progress:automatic}); },[automatic,key,store]);
  const dialog = useRef<HTMLDialogElement>(null);
  const {day,inTrip,receipt,current,pastDays,milestones,total,error,online,busy,ready,hasConfirmed,mark,retry,challenges,completeTripChallenge,celebration,dismissCelebration} = useTripMissionBoard({start,...props});
  const autoDone = automaticTripMissions.filter(item=>(automatic?.[item.id] ?? -1)>=item.target);
  const autoPoints = autoDone.reduce((points,item)=>points+item.points,0);
  const rank = tripMissionRank(total);
  const progress = rank.next ? Math.min(100, Math.max(0, Math.round(100*(total-rank.current.points)/(rank.next.points-rank.current.points)))) : 100;
  const finishedChallenges = Object.keys(challenges).length;
  useEffect(() => { dialog.current?.showModal(); },[]);
  return <>{createPortal(<dialog ref={dialog} onCancel={event=>{event.preventDefault();onClose();}} aria-labelledby="trip-missions-title"
    className="fixed inset-0 m-auto max-h-[88dvh] w-[calc(100%-1rem)] max-w-lg overflow-y-auto rounded-3xl bg-[#fffdf8] p-4 text-slate-900 shadow-xl backdrop:bg-black/55 dark:bg-slate-900 dark:text-slate-100">
    <header className="flex items-center justify-between gap-2">
      <div><p className="text-[10px] font-bold uppercase tracking-widest text-slate-500 dark:text-slate-300">Il vostro viaggio</p><h2 id="trip-missions-title" className="text-xl font-black">Missioni</h2></div>
      <button type="button" aria-label="Chiudi Missioni" onClick={onClose} className="flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"><X size={20} aria-hidden="true"/></button>
    </header>
    <div className="relative my-2 overflow-hidden rounded-2xl bg-linear-to-br from-[#182743] to-[#153b43] p-3 text-white" aria-live="polite">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          {hasConfirmed && <p className="text-base font-black leading-snug">{rank.current.title}</p>}
          <p className="text-sm font-bold text-amber-300">{hasConfirmed ? `${total} punti del viaggio` : online ? 'Aggiorno i punti…' : 'Punti da aggiornare'}</p>
        </div>
        {hasConfirmed && <TripPassportStamp threshold={rank.current.points} className="size-12 shrink-0" />}
      </div>
      {hasConfirmed && <div role="progressbar" aria-label="Progresso verso il prossimo titolo" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}
        className="my-1.5 h-1.5 overflow-hidden rounded-full bg-white/20"><div className="h-full rounded-full bg-amber-300 transition-[width] motion-reduce:transition-none" style={{width:`${progress}%`}} /></div>}
      {hasConfirmed && rank.next && <p className="text-xs text-slate-200">{rank.next.points-total} punti al prossimo livello: {rank.next.title}</p>}
    </div>
    {!ready && hasConfirmed && <p role="status" className="px-1 text-xs text-slate-600 dark:text-slate-300">{online ? 'Ultimi punti salvati · in aggiornamento' : 'Ultimi punti salvati · offline'}</p>}
    <div role="group" aria-label="Vista missioni" className="my-2 grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
      <button type="button" aria-pressed={view==='challenges'} onClick={()=>setView('challenges')} className="min-h-11 rounded-lg text-sm font-bold aria-pressed:bg-white aria-pressed:shadow-sm dark:aria-pressed:bg-slate-700">Sfide</button>
      <button type="button" aria-pressed={view==='history'} onClick={()=>setView('history')} className="min-h-11 rounded-lg text-sm font-bold aria-pressed:bg-white aria-pressed:shadow-sm dark:aria-pressed:bg-slate-700">Passate</button>
      <button type="button" aria-pressed={view==='levels'} onClick={()=>setView('levels')} className="min-h-11 rounded-lg text-sm font-bold aria-pressed:bg-white aria-pressed:shadow-sm dark:aria-pressed:bg-slate-700">Livelli</button>
    </div>
    {view==='levels' ? <MissionLevels points={hasConfirmed ? total : null} /> : view==='challenges' ? <>
    <section className="mt-4" aria-labelledby="auto-missions-title">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 id="auto-missions-title" className="text-base font-black">Sfide automatiche</h3>
        <span className="whitespace-nowrap rounded-full bg-teal-100 px-2 py-1 text-[11px] font-bold text-teal-950 dark:bg-teal-900 dark:text-teal-100">
          {automatic ? `+${autoPoints} punti sfide` : 'Progressi del viaggio'}
        </span>
      </div>
      <div className="space-y-2">
        {automaticTripMissions.map(item=>{
          const count=automatic?.[item.id] ?? null;
          const done=count!==null && count>=item.target;
          const Icon=taskIcons[item.id];
          return <div key={item.id} className="flex items-start gap-2.5 rounded-2xl border border-slate-200 bg-white px-2.5 py-2 dark:border-slate-700 dark:bg-slate-800">
            <span className={`mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl ${done?'bg-emerald-100 text-emerald-900':'bg-[#e9effc] text-[#243e7a]'}`}>
              {done?<Check size={18} aria-hidden="true"/>:<Icon size={18} aria-hidden="true"/>}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-extrabold leading-tight">{item.title}</p>
              <p className="mt-0.5 text-xs leading-snug text-slate-600 dark:text-slate-300">{item.text}</p>
              {count!==null && <div className="mt-1.5 flex gap-1" aria-hidden="true">
                {Array.from({length:item.target},(_,i)=><span key={i} className={`h-1 w-5 rounded-full ${i<count?'bg-teal-600 dark:bg-teal-300':'bg-slate-200 dark:bg-slate-600'}`} />)}
              </div>}
            </div>
            <span className="shrink-0 text-right">
              <span className="block text-xs font-extrabold text-teal-800 dark:text-teal-200">+{item.points} pt</span>
              <span className="mt-0.5 block text-[11px] text-slate-600 dark:text-slate-300">{done?'Fatta':count!==null?`${count}/${item.target}`:autoLoading?'…':'Da aggiornare'}</span>
            </span>
          </div>;
        })}
      </div>
      <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300">Si aggiornano da sole quando le modifiche sono sincronizzate.</p>
    </section>
    <details className="mt-3 rounded-xl border border-slate-200 px-2.5 dark:border-slate-700">
      <summary className="cursor-pointer py-2 text-sm font-bold">Spunti facoltativi</summary>
      <div className="pb-2">
    {inTrip ? <section className="rounded-2xl border border-[#f1d8ae] bg-[#fff1da] p-3 dark:border-slate-700 dark:bg-slate-800" aria-label="Missione di oggi">
      <p className="mb-1 text-xs font-bold uppercase text-amber-800 dark:text-amber-300">Oggi · {current.mode} · {current.points} punti</p>
      <h3 className="text-base font-black">{current.title}</h3>
      <p className="mt-1 text-sm">{current.text}</p>
      {receipt ? <p className="mt-2 text-sm font-bold" role="status">{receipt.status==='done' ? 'Missione fatta!' : 'Saltata. Nessuna penalità.'}</p> :
        <div className="mt-2 flex gap-2">
          <button type="button" disabled={!ready || !online || busy} onClick={()=>void mark('done')} className="min-h-11 rounded-xl bg-slate-900 px-4 text-sm font-bold text-white disabled:opacity-50 dark:bg-white dark:text-slate-900">Fatta</button>
          <button type="button" disabled={!ready || !online || busy} onClick={()=>void mark('skipped')} className="min-h-11 px-3 text-sm font-bold underline disabled:opacity-50">Salta</button>
        </div>}
    </section> :
      <p className="text-sm">{day < start ? 'La prima missione arriva il giorno della partenza.' : 'Non ci sono missioni da fare oggi.'}</p>}
    <section className="mt-4" aria-labelledby="trip-challenges-title">
      <div className="flex items-center justify-between gap-2">
        <h3 id="trip-challenges-title" className="flex items-center gap-1.5 text-base font-black"><Flag size={16} aria-hidden="true" /> Sfide del viaggio</h3>
        <span className="text-xs font-bold text-slate-600 dark:text-slate-300">{finishedChallenges}/{tripChallenges.length} fatte</span>
      </div>
      <p className="mb-2 mt-0.5 text-xs text-slate-600 dark:text-slate-300">Sceglile quando vuoi, una volta per viaggio.</p>
      <div className="grid items-start gap-2 min-[365px]:grid-cols-2">
        {tripChallenges.map((challenge,index)=>{
          const done = Boolean(challenges[challenge.id]);
          return <details key={challenge.id} className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
            <summary className="relative block min-h-[72px] cursor-pointer list-none p-2.5 pr-7 [&::-webkit-details-marker]:hidden">
              <div className="mb-1 flex items-center gap-1.5">
                <span aria-hidden="true" className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-sm font-bold ${index%2===0 ? 'bg-[#f3e7fb] text-violet-900' : 'bg-[#dff2e7] text-emerald-900'}`}>{done ? <Check size={14} /> : challenge.icon}</span>
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">{done ? 'Fatta' : `+${challenge.points} pt`}</span>
              </div>
              <span className="block text-xs font-extrabold leading-snug">{challenge.title}</span>
              <ChevronDown size={14} aria-hidden="true" className="absolute right-2 top-3 text-slate-500" />
            </summary>
            <div className="px-2.5 pb-2.5">
              <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-200">{challenge.text}</p>
              {!done && <button type="button" aria-label={`Completa: ${challenge.title}`} disabled={!inTrip || !ready || !online || busy}
                className="mt-1 min-h-11 rounded-lg px-2 text-xs font-bold text-emerald-900 underline disabled:opacity-40 dark:text-emerald-300"
                onClick={()=>void completeTripChallenge(challenge.id)}>Segna fatta</button>}
            </div>
          </details>;
        })}
      </div>
    </section>
      </div>
    </details>
    {!online && <p className="mt-2 text-xs" role="status">Puoi leggere la missione offline. Segnala quando torni online.</p>}
    {error && <div className="mt-2 text-sm text-rose-700 dark:text-rose-300"><p role="alert">{error}</p>
      {!ready && online && <button type="button" className="min-h-11 font-bold underline" onClick={retry}>Riprova</button>}</div>}
    </> : <section aria-label="Missioni passate" className="space-y-3">
      {autoDone.length>0 && <div>
        <h3 className="mb-1 text-sm font-black">Automatiche completate</h3>
        <ul className="space-y-1 text-sm">{autoDone.map(item=><li key={item.id} className="flex items-center justify-between gap-2 rounded-lg bg-emerald-50 p-2 dark:bg-slate-800"><span>{item.title}</span><strong className="shrink-0">+{item.points} pt</strong></li>)}</ul>
      </div>}
      <div>
        <h3 className="mb-1 text-sm font-black">Missioni dei giorni scorsi</h3>
        {!ready && <p className="text-xs text-slate-600 dark:text-slate-300">{online ? 'Aggiorno lo storico…' : 'Storico non sincronizzato.'}</p>}
        {pastDays.length===0 && ready && <p className="text-sm">Non ci sono ancora missioni giornaliere registrate.</p>}
        <ul className="space-y-1 text-sm">{pastDays.map(([date,item])=><li key={date} className="flex flex-wrap items-center justify-between gap-1 rounded-lg bg-white p-2 dark:bg-slate-800"><span><time dateTime={date} className="mr-2 font-bold">{date.slice(8,10)}/{date.slice(5,7)}{date.slice(0,4)!==day.slice(0,4)?'/'+date.slice(0,4):''}</time>{missionFor(item.kind).title}</span><strong>{item.status==='done'?`+${missionFor(item.kind).points} pt`:'Saltata'}</strong></li>)}</ul>
      </div>
      {finishedChallenges>0 && <div>
        <h3 className="mb-1 text-sm font-black">Spunti del viaggio fatti</h3>
        <ul className="space-y-1 text-sm">{tripChallenges.filter(item=>challenges[item.id]).map(item=><li key={item.id}>{item.title} · +{item.points} pt</li>)}</ul>
      </div>}
      {milestones.length>0 && <div><h3 className="mb-1 text-sm font-black">Giorni di viaggio</h3>
        <ul className="space-y-1 text-sm">{milestones.map(item=><li key={item.days}>Giorno {item.days} dall’inizio del viaggio · +{item.points} pt</li>)}</ul>
      </div>}
    </section>}
    <p className="mt-3 text-xs text-slate-600 dark:text-slate-300">Punteggio condiviso con i copiloti. Le sfide non si vedono nel LIVE.</p>
  </dialog>,document.body)}
  {celebration && <MissionCelebration {...celebration} onClose={dismissCelebration} />}
  </>;
}

