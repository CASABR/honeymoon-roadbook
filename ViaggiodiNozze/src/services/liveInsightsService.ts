import { auth } from '../firebase';
import { LIVE_PHOTO_ORIGIN } from './liveStorageService';

export const LIVE_INSIGHTS_OPT_OUT = 'hounigo_live_visit_opt_out_v1';

export interface LiveInsightDay { date: string; visitors: number; openings: number; }

function endpoint(tripId: string, action: 'visit' | 'summary') {
  if (!LIVE_PHOTO_ORIGIN || !/^[A-Za-z0-9_-]{1,128}$/.test(tripId)) return null;
  return `${LIVE_PHOTO_ORIGIN}/v1/live-insights/${encodeURIComponent(tripId)}/${action}`;
}

// This saved role is used to suppress counting only. It never grants access.
export function isKnownLiveTeamBrowser(tripId: string): boolean {
  try {
    const role = JSON.parse(localStorage.getItem('houni_verified_trip_auth') || 'null');
    return role?.tripId === tripId && (role.role === 'owner' || role.role === 'copilota');
  } catch {
    return false;
  }
}

export async function recordLiveOpening(tripId: string) {
  const url = endpoint(tripId, 'visit');
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  if (!url || nav.globalPrivacyControl || nav.doNotTrack === '1') return;
  // Separate from the guest identity used for messages: no name, login or cross-trip link.
  const key = `hounigo_live_visit_v1:${tripId}`;
  let browser: string;
  try {
    if (localStorage.getItem(LIVE_INSIGHTS_OPT_OUT) === '1') return;
    const now = Date.now();
    const cache = JSON.parse(localStorage.getItem(key) || 'null');
    if (/^[a-f0-9]{32}$/.test(cache?.browser || '') && cache.expires > now && cache.expires <= now+7*86400000) {
      browser = cache.browser;
    } else {
      browser = crypto.randomUUID().replace(/-/g,'');
      localStorage.setItem(key,JSON.stringify({browser,expires:now+7*86400000}));
    }
  } catch { return; }
  // Fire-and-forget only once per opening; failures never interrupt the LIVE.
  await fetch(url, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({browser}),
    cache:'no-store', credentials:'omit', referrerPolicy:'no-referrer', keepalive:true });
}

export async function loadLiveInsights(tripId: string, ownerUid: string, signal: AbortSignal): Promise<LiveInsightDay[]> {
  const url=endpoint(tripId,'summary');
  const user=auth.currentUser;
  if (!url || !user || user.isAnonymous || user.uid!==ownerUid) throw new Error('Canale non disponibile');
  const token=await user.getIdToken();
  if (signal.aborted || auth.currentUser?.uid!==ownerUid) throw new Error('Sessione cambiata');
  const timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const resp=await fetch(url,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
    body:JSON.stringify({timeZone}),cache:'no-store',credentials:'omit',signal});
  if (!resp.ok) throw new Error('Statistiche non disponibili');
  const {days}=await resp.json();
  if (!Array.isArray(days) || days.length!==7 || days.some(row=>!row ||
    !/^\d{4}-\d{2}-\d{2}$/.test(row.date) ||
    !Number.isSafeInteger(row.visitors) || row.visitors<0 || !Number.isSafeInteger(row.openings) || row.openings<row.visitors)) throw new Error('Statistiche non disponibili');
  return days as LiveInsightDay[];
}
