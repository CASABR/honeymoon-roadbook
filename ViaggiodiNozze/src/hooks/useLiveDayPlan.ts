import { useEffect, useRef, useState } from 'react';
import { auth } from '../firebase';
import { storageService } from '../storage/storageService';
import { getActiveTripId } from '../storage/indexedDB';
import { LIVE_PHOTO_ORIGIN } from '../services/liveStorageService';
import { derivePublicDayPlan, type PublicPlanItem } from '../utils/liveDayPlan';
import { getLocalIsoDate } from '../utils/reliableTimeZone';
import { getTripConfig } from '../utils/tripConfig';

const TRIP = '0000'; // Explicit opt-in for the current honeymoon; no change for other trips.
const endpoint = () => LIVE_PHOTO_ORIGIN ? LIVE_PHOTO_ORIGIN + '/v1/live-photos/' + TRIP + '/next-plan' : '';
export function useLiveDayPlanPublisher(enabled: boolean, tripId: string | null, uid: string | null, role: string | null | undefined) {
  const last = useRef('');
  useEffect(() => {
    last.current = '';
    if (!enabled || tripId !== TRIP || role !== 'owner' || !uid || !endpoint()) return;
    let disposed = false, busy = false;
    const valid = () => !disposed && getTripConfig()?.id === tripId && getActiveTripId() === tripId && auth.currentUser?.uid === uid && !auth.currentUser?.isAnonymous;
    const refresh = async () => {
      if (busy || !valid() || !navigator.onLine || document.hidden) return;
      busy = true;
      try {
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const now = Date.now();
        const date = getLocalIsoDate(new Date(now),zone);
        const timeline = await storageService.getTimelineForDate(date);
        if (!valid()) return;
        const plan = derivePublicDayPlan(timeline,now,zone);
        if (!plan) return;
        const signature = JSON.stringify(plan);
        if (signature === last.current) return;
        const token = await auth.currentUser!.getIdToken();
        if (!valid()) return;
        const res = await fetch(endpoint(),{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:signature,signal:AbortSignal.timeout(15000)});
        if (res.ok && valid()) last.current = signature;
      } catch { /* Retry only at the next refresh. */ } finally { busy = false; }
    };
    void refresh();
    const timer = window.setInterval(refresh,120000);
    const settle = window.setTimeout(refresh,4000);
    for(const name of ['roadbook_data_mutated','roadbook_cloud_synced','online']) window.addEventListener(name,refresh);
    document.addEventListener('visibilitychange',refresh);
    return () => {disposed=true;window.clearInterval(timer);window.clearTimeout(settle);for(const name of ['roadbook_data_mutated','roadbook_cloud_synced','online']) window.removeEventListener(name,refresh);document.removeEventListener('visibilitychange',refresh);};
  },[enabled,tripId,uid,role]);
}
type PublicPlanResult = {date:string;expiresAt:number;next:PublicPlanItem|null};
export function usePublicDayPlan(tripId: string | null, external: boolean) {
  const [result,setResult] = useState<PublicPlanResult|null>(null);
  useEffect(()=>{
    setResult(null);
    if (!external || tripId !== TRIP || !endpoint()) return;
    let disposed=false,busy=false;
    const refresh=async()=>{
      if(disposed||busy||document.hidden||!navigator.onLine)return;
      busy=true;
      try {
        const res=await fetch(endpoint(),{cache:'no-store',signal:AbortSignal.timeout(15000)});
        const body=res.ok?await res.json():null;
        if(!disposed)setResult(body?.available===true&&typeof body.date==='string'&&Number.isFinite(body.expiresAt)?body:null);
      } catch {if(!disposed)setResult(null);} finally {busy=false;}
    };
    void refresh();const timer=window.setInterval(refresh,60000);
    window.addEventListener('online',refresh);document.addEventListener('visibilitychange',refresh);
    return()=>{disposed=true;window.clearInterval(timer);window.removeEventListener('online',refresh);document.removeEventListener('visibilitychange',refresh);};
  },[tripId,external]);
  return external&&tripId===TRIP?result:null;
}
