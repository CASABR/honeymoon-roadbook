import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Star, X } from 'lucide-react';
import { getLocalIsoDate } from '../../utils/reliableTimeZone';
import { sharedTripMissions, type TripMissionStore } from '../../services/tripMissionStore';
import { earnedTripMilestones, tripMissionRank, missionFor, missionPoints, pickMission, type MissionHistory, type MissionReceipt } from '../../utils/tripMissions';

type Props = {tripId: string; uid: string; start: string; end: string; onClose: () => void; store?: TripMissionStore};

export function TripMissionsButton({ onClick }: {onClick:()=>void}) {
  return <button type="button" onClick={onClick} aria-label="Missioni del viaggio" title="Missioni" aria-haspopup="dialog"
    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-amber-700 hover:bg-amber-50 focus-visible:outline-2 focus-visible:outline-amber-600 dark:text-amber-300 dark:hover:bg-amber-900/30">
    <Star size={20} aria-hidden="true"/>
  </button>;
}

type BoardProps = Omit<Props,'onClose'>;
function useTripMissionBoard({tripId,uid,start,end,store=sharedTripMissions}:BoardProps) {
  const [day,setDay] = useState(getLocalIsoDate);
  const [history,setHistory] = useState<MissionHistory>({});
  const [ready,setReady] = useState(false);
  const [online,setOnline] = useState(()=>navigator.onLine);
  const [retry,setRetry] = useState(0);
  const [busy,setBusy] = useState(false);
  const [celebration,setCelebration] = useState<{points:number;title?:string} | null>(null);
  const saving = useRef(false);
  const [error,setError] = useState('');
  const inTrip = /^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end) && day >= start && day <= end;
  const receipt = history[day];
  const current = missionFor(receipt?.kind ?? pickMission(day));
  const milestones = earnedTripMilestones(day,start,end);
  const total = missionPoints(history) + milestones.reduce((sum,item)=>sum+item.points,0);
  const completed = Object.entries(history).filter(([,item])=>item.status==='done').sort(([a],[b])=>b.localeCompare(a));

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
    return store.subscribe(tripId,uid,(next,confirmed) => {
      setHistory(next);
      setReady(confirmed);
    },() => {setReady(false);setError('Non riesco ad aggiornare le missioni.');});
  },[tripId,uid,store,retry]);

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
        setCelebration({points,title:before.title===after.title ? undefined : after.title});
      }
    } catch { setError('Non riesco a salvare la missione. Riprova.'); }
    finally { saving.current=false;setBusy(false); }
  }

  return {day,inTrip,receipt,current,completed,milestones,total,error,online,busy,ready,mark,celebration,dismissCelebration:()=>setCelebration(null),retry:()=>setRetry(n=>n+1)};
}

function MissionCelebration({points,title,onClose}:{points:number;title?:string;onClose:()=>void}) {
  const panel = useRef<HTMLDialogElement>(null);
  useEffect(() => {panel.current?.showModal();},[]);
  return createPortal(<dialog ref={panel} onCancel={event=>{event.preventDefault();onClose();}} aria-labelledby="mission-complete-title"
    className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-xs rounded-3xl bg-white p-5 text-center text-slate-900 shadow-xl backdrop:bg-black/50 dark:bg-slate-900 dark:text-slate-100">
    <Star size={30} aria-hidden="true" className="mx-auto mb-2 fill-amber-300 text-amber-600"/>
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
        <span className="mr-1 text-amber-700 dark:text-amber-300" aria-hidden="true">★</span> {board.current.quick}
      </button>
      <button type="button" disabled={board.busy} onClick={()=>void board.mark('done')} aria-label="Segna fatta la missione di oggi"
        className="min-h-11 shrink-0 rounded-lg px-2 text-xs font-bold text-emerald-800 underline disabled:opacity-50 dark:text-emerald-300">Fatta · +{board.current.points}</button>
    </div>
    {board.error && <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">{board.error}</p>}
  </section>;
}

export default function TripMissionsDialog({onClose,start,...props}:Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const {day,inTrip,receipt,current,completed,milestones,total,error,online,busy,ready,mark,retry,celebration,dismissCelebration} = useTripMissionBoard({start,...props});
  const rank = tripMissionRank(total);
  useEffect(() => { dialog.current?.showModal(); },[]);
  return <>{createPortal(<dialog ref={dialog} onCancel={event=>{event.preventDefault();onClose();}} aria-labelledby="trip-missions-title"
    className="fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%-1.25rem)] max-w-sm overflow-y-auto rounded-3xl bg-white p-4 text-slate-900 shadow-xl backdrop:bg-black/55 dark:bg-slate-900 dark:text-slate-100">
    <header className="flex items-center justify-between gap-2">
      <h2 id="trip-missions-title" className="text-xl font-black">Missioni</h2>
      <button type="button" aria-label="Chiudi Missioni" onClick={onClose} className="flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"><X size={20} aria-hidden="true"/></button>
    </header>
    <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Una piccola sfida al giorno, se ti va.</p>
    <div className="my-3 rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800" aria-live="polite">
      {ready && <p className="text-sm font-black">{rank.current.title}</p>}
      <p className="text-sm font-bold text-amber-800 dark:text-amber-300">{ready ? `${total} punti del viaggio` : online ? 'Aggiorno i punti…' : 'Punti da aggiornare'}</p>
      {ready && rank.next && <p className="text-xs text-slate-600 dark:text-slate-300">A {rank.next.points} punti: {rank.next.title}</p>}
    </div>
    {inTrip ? <section className="rounded-2xl bg-amber-50 p-3 dark:bg-slate-800" aria-label="Missione di oggi">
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
    {!online && <p className="mt-2 text-xs" role="status">Puoi leggere la missione offline. Segnala quando torni online.</p>}
    {error && <div className="mt-2 text-sm text-rose-700 dark:text-rose-300"><p role="alert">{error}</p>
      {!ready && online && <button type="button" className="min-h-11 font-bold underline" onClick={retry}>Riprova</button>}</div>}
    {milestones.length>0 && <details className="mt-2"><summary className="cursor-pointer py-2 text-sm font-bold">Traguardi automatici ({milestones.length})</summary>
      <ul className="space-y-1 text-sm">{milestones.map(item=><li key={item.days}>Giorno {item.days} dall’inizio del viaggio · +{item.points} pt</li>)}</ul>
    </details>}
    {completed.length>0 && <details className="mt-3"><summary className="cursor-pointer py-2 text-sm font-bold">Missioni fatte ({completed.length})</summary>
      <ul className="space-y-2 pb-2 text-sm">{completed.map(([date,item])=><li key={date}><time dateTime={date}>{date.slice(8,10)}/{date.slice(5,7)}</time> · {missionFor(item.kind).title} · +{missionFor(item.kind).points} pt</li>)}</ul>
    </details>}
    <p className="mt-3 text-xs text-slate-600 dark:text-slate-300">Una missione, un punteggio per tutto il viaggio. Non si vede nel LIVE.</p>
  </dialog>,document.body)}
  {celebration && <MissionCelebration {...celebration} onClose={dismissCelebration} />}
  </>;
}
