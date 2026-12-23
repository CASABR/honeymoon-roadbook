import { auth } from '../firebase';
import { LIVE_PHOTO_ORIGIN } from './liveStorageService';

const statsKey = (tripId: string) => `hounigo_live_visit_opt_in_v2:${tripId}`;
const visitKey = (tripId: string) => `hounigo_live_visit_v1:${tripId}`;

export interface LiveInsightDay { date: string; visitors: number; openings: number; names?: string[]; }
export interface LiveNameChoice { token: string; name: string; expiresAt: number; removing?: boolean; confirmedForStats?: boolean; }

const validToken = /^[a-f0-9]{32}$/;
const nameKey = (tripId: string) => `hounigo_live_name_choice_v1:${tripId}`;

export function liveStatsPrivacyRestricted() {
  if (typeof navigator === 'undefined') return true;
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  return Boolean(nav.globalPrivacyControl || nav.doNotTrack === '1');
}

export function isLiveStatsEnabled(tripId: string): boolean {
  if (liveStatsPrivacyRestricted() || isKnownLiveTeamBrowser(tripId)) return false;
  try { return localStorage.getItem(statsKey(tripId)) === '1'; } catch { return false; }
}

export function setLiveStatsEnabled(tripId: string, enabled: boolean) {
  if (enabled) {
    if (liveStatsPrivacyRestricted() || isKnownLiveTeamBrowser(tripId)) throw new Error('Scelta non disponibile');
    localStorage.setItem(statsKey(tripId), '1');
  } else {
    localStorage.removeItem(statsKey(tripId));
    localStorage.removeItem(visitKey(tripId));
    const previous = readLiveNameChoice(tripId);
    if (previous?.confirmedForStats) localStorage.setItem(nameKey(tripId), JSON.stringify({ ...previous, confirmedForStats: false }));
  }
}

export function readLiveNameChoice(tripId: string): LiveNameChoice | null {
  try {
    const choice = JSON.parse(localStorage.getItem(nameKey(tripId)) || 'null');
    if (!choice || !validToken.test(choice.token) || typeof choice.name !== 'string' ||
      !Number.isSafeInteger(choice.expiresAt) || (!choice.removing && choice.expiresAt <= Date.now())) return null;
    return choice;
  } catch { return null; }
}

export async function grantLiveNameChoice(tripId: string, name: string) {
  const url = endpoint(tripId,'name-consent');
  if (!url || !isLiveStatsEnabled(tripId)) throw new Error('Scelta non disponibile');
  const previous = readLiveNameChoice(tripId);
  if (previous) {
    if (previous.removing || previous.name !== name) throw new Error('Rimuovi prima il nome precedente');
    const choice = { ...previous, confirmedForStats: true };
    localStorage.setItem(nameKey(tripId), JSON.stringify(choice));
    return choice;
  }
  const token=crypto.randomUUID().replace(/-/g,'');
  const res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({nameToken:token,name,enabled:true}),credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(10000)});
  if (!res.ok) throw new Error('Scelta non salvata');
  const {expiresAt}=await res.json();
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) throw new Error('Scelta non salvata');
  const choice:LiveNameChoice={token,name,expiresAt,confirmedForStats:isLiveStatsEnabled(tripId)};
  localStorage.setItem(nameKey(tripId),JSON.stringify(choice));
  return choice;
}

export async function removeLiveNameChoice(tripId: string) {
  const choice=readLiveNameChoice(tripId);
  if (!choice) return;
  const url=endpoint(tripId,'name-consent');
  localStorage.setItem(nameKey(tripId),JSON.stringify({...choice,removing:true}));
  if (!url) throw new Error('Rimozione in attesa');
  const res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({nameToken:choice.token,enabled:false}),credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(10000)});
  if (!res.ok) throw new Error('Rimozione in attesa');
  const current=readLiveNameChoice(tripId);
  if (current?.token===choice.token && current.removing) localStorage.removeItem(nameKey(tripId));
}

function endpoint(tripId: string, action: 'visit' | 'summary' | 'name-consent') {
  if (!LIVE_PHOTO_ORIGIN || !/^[A-Za-z0-9_-]{1,128}$/.test(tripId)) return null;
  return `${LIVE_PHOTO_ORIGIN}/v1/live-insights/${encodeURIComponent(tripId)}/${action}`;
}

// This saved role is used to suppress counting only. It never grants access.
export function isKnownLiveTeamBrowser(tripId: string): boolean {
  try {
    const uid = auth?.currentUser?.uid;
    if (uid && tripId !== '0000') {
      const suffix = `${encodeURIComponent(tripId)}:${encodeURIComponent(uid)}`;
      if (localStorage.getItem(`houni_revoked_trip_v2:${suffix}`) === 'true') return false;
      const scoped = JSON.parse(localStorage.getItem(`houni_verified_trip_auth_v2:${suffix}`) || 'null');
      if (scoped?.tripId === tripId && scoped.uid === uid && (scoped.role === 'owner' || scoped.role === 'copilota')) return true;
    }
    const role = JSON.parse(localStorage.getItem('houni_verified_trip_auth') || 'null');
    return role?.tripId === tripId && (!uid || tripId === '0000' || role.uid === uid) &&
      (role.role === 'owner' || role.role === 'copilota');
  } catch {
    return false;
  }
}

export async function recordLiveOpening(tripId: string, includeName = true) {
  const url = endpoint(tripId, 'visit');
  if (!url || !isLiveStatsEnabled(tripId)) return;
  // Separate from the guest identity used for messages: no name, login or cross-trip link.
  const key = visitKey(tripId);
  let browser: string;
  try {
    const now = Date.now();
    const cache = JSON.parse(localStorage.getItem(key) || 'null');
    if (/^[a-f0-9]{32}$/.test(cache?.browser || '') && cache.expires > now && cache.expires <= now+7*86400000) {
      browser = cache.browser;
    } else {
      browser = crypto.randomUUID().replace(/-/g,'');
      localStorage.setItem(key,JSON.stringify({browser,expires:now+7*86400000}));
    }
  } catch { return; }
  // A separate token is sent only after the guest's explicit choice, never the name itself.
  const choice=includeName ? readLiveNameChoice(tripId) : null;
  const payload=choice?.confirmedForStats && !choice.removing ? {browser,nameToken:choice.token} : {browser};
  // Fire-and-forget only once per opening; failures never interrupt the LIVE.
  await fetch(url, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload),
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
    !Number.isSafeInteger(row.visitors) || row.visitors<0 || !Number.isSafeInteger(row.openings) || row.openings<row.visitors ||
    (row.names!==undefined && (!Array.isArray(row.names) || row.names.length>100 || row.names.some((name:unknown)=>typeof name!=='string' || name.length>40))))) throw new Error('Statistiche non disponibili');
  return days as LiveInsightDay[];
}
