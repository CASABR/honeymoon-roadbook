import type { LiveUpdate } from '../services/liveService';

const SHARE_MARKER = "Card condivisa dall'itinerario";
const SHARE_PATTERN = /^Card condivisa dall'itinerario(?:\nData prevista: (\d{4}-\d{2}-\d{2}))?(?:\n\nDidascalia: ([\s\S]+))?$/;
export const MAX_SHARED_CARD_CAPTION = 900;

export function sharedCardText(date?: string, caption?: string): string {
  const cleanCaption = (caption || '').trim().slice(0, MAX_SHARED_CARD_CAPTION);
  return SHARE_MARKER + (date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? '\nData prevista: ' + date : '')
    + (cleanCaption ? '\n\nDidascalia: ' + cleanCaption : '');
}
export function isExplicitSharedCard(update: Pick<LiveUpdate,'text'>): boolean {
  return SHARE_PATTERN.test(update.text?.trim() || '');
}
export function sharedCardCaption(update: Pick<LiveUpdate,'text'>): string {
  return (update.text?.trim() || '').match(SHARE_PATTERN)?.[2] || '';
}
export function isSharedItineraryCard(update: Pick<LiveUpdate,'title'|'text'|'photoUrl'>): boolean {
  const text = update.text?.trim() || '';
  return isExplicitSharedCard(update) ||
    (!update.photoUrl?.trim() && text === 'Aggiornamento dal diario di viaggio' && /^(Iniziata attività:|In viaggio verso |Arrivati a |Shopping time:|Check-in:|A tavola:)/i.test(update.title));
}
export function sharedCardDate(update: Pick<LiveUpdate,'text'>): string | null {
  return (update.text?.trim() || '').match(SHARE_PATTERN)?.[1] || null;
}
export function upcomingSharedCards(updates: LiveUpdate[], localDate?: string): LiveUpdate[] {
  if (!localDate) return [];
  return updates.filter(u => isSharedItineraryCard(u) && (sharedCardDate(u) || '') >= localDate)
    .sort((a,b) => (sharedCardDate(a) || '').localeCompare(sharedCardDate(b) || ''));
}

/** Diary follows the journey, oldest date first; standalone photos remain in Foto. */
export function unifiedDiaryUpdates(updates: LiveUpdate[], timeZone = 'UTC'): LiveUpdate[] {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-CA', {timeZone, year:'numeric', month:'2-digit', day:'2-digit'});
  } catch {
    formatter = new Intl.DateTimeFormat('en-CA', {timeZone:'UTC', year:'numeric', month:'2-digit', day:'2-digit'});
  }
  const dateOf = (u: LiveUpdate) => {
    const planned = sharedCardDate(u);
    if (planned) return planned;
    const timestamp = Number.isFinite(u.timestamp) ? u.timestamp : 0;
    const parts = formatter.formatToParts(new Date(timestamp));
    return ['year','month','day'].map(type => parts.find(part => part.type === type)?.value || '').join('-');
  };
  return updates.filter(u => !u.photoUrl?.trim() || isSharedItineraryCard(u))
    .map(update => ({update, date:dateOf(update)}))
    .sort((a,b) => a.date.localeCompare(b.date) || (a.update.timestamp || 0) - (b.update.timestamp || 0) || a.update.id.localeCompare(b.update.id))
    .map(entry => entry.update);
}


/** A stable opaque public ID, independent of title, date, photo or device. */
export async function sharedItineraryPostId(tripId: string, type: string, sourceId: string): Promise<string> {
  if (!tripId || !type || !sourceId) throw new Error('Card non identificabile.');
  const bytes = new TextEncoder().encode(JSON.stringify([tripId,type,sourceId]));
  const digest = await crypto.subtle.digest('SHA-256',bytes);
  return 'card_' + Array.from(new Uint8Array(digest), b=>b.toString(16).padStart(2,'0')).join('');
}
export function isStableSharedCardId(id: string): boolean { return /^card_[a-f0-9]{64}$/.test(id); }
/** Older manually shared cards have no source ID: only exact title/date matches count. */
export function matchesLegacySharedCard(update: Pick<LiveUpdate,'id'|'title'|'text'> & {deleted?:boolean}, title: string, date?: string): boolean {
  return !isStableSharedCardId(update.id) && !update.deleted && update.title === title && isExplicitSharedCard(update)
    && sharedCardDate(update) === (date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null);
}

/** Public attachment reference; only an already-public LIVE post ID, never a private source ID. */
export function sharedCardPhotoText(parentId: string): string {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(parentId)) throw new Error('Card LIVE non valida.');
  return 'Foto collegata alla card: ' + parentId;
}
export function sharedCardPhotoParent(text?: string): string | null {
  return (text || '').match(/^Foto collegata alla card: ([A-Za-z0-9_-]{1,128})$/)?.[1] || null;
}
export function sharedCardPhotos(updates: LiveUpdate[], parentId: string): LiveUpdate[] {
  return updates.filter(u => Boolean(u.photoUrl?.trim()) && sharedCardPhotoParent(u.text) === parentId);
}
