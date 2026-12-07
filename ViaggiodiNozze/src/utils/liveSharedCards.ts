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

export const MAX_LIVE_PHOTO_CAPTION = 900;
const PHOTO_CAPTION_PREFIX = 'Didascalia foto: ';
const DEFAULT_PHOTO_TITLES = new Set(['Foto dal viaggio', 'Nuovo scatto', 'Nuovo scatto dal vivo 📸', 'Foto scattata dagli sposi ❤️', 'Foto dalla tappa', 'Foto ricordo pre-partenza', 'Ricordo fotografico']);
export function livePhotoCaptionText(caption?: string): string {
  const clean = (caption || '').trim().slice(0, MAX_LIVE_PHOTO_CAPTION);
  return clean ? PHOTO_CAPTION_PREFIX + clean : '';
}
export function explicitLivePhotoCaption(text?: string): string {
  return text?.startsWith(PHOTO_CAPTION_PREFIX) ? text.slice(PHOTO_CAPTION_PREFIX.length).trim() : '';
}
/** Older standalone uploads stored their caption in title, not text. */
export function legacyLivePhotoCaption(title?: string): string {
  const clean = (title || '').trim();
  return clean && !DEFAULT_PHOTO_TITLES.has(clean) ? clean : '';
}
type EditableLivePhoto = Pick<LiveUpdate,'id'|'title'|'text'|'photoUrl'|'publicSchemaVersion'> & {deleted?: boolean};

/** Public photo records only; never change a shared card or a local draft. */
export function canEditLivePhotoCaption(update: EditableLivePhoto): boolean {
  return update.publicSchemaVersion === 2 && update.deleted !== true &&
    /^[A-Za-z0-9_-]{1,128}$/.test(update.id) && Boolean(update.photoUrl?.startsWith('https://')) &&
    !isSharedItineraryCard(update) && Boolean(
      sharedCardPhotoParent(update.text) || explicitLivePhotoCaption(update.text) ||
      (!update.text?.trim() && DEFAULT_PHOTO_TITLES.has(update.title))
    );
}

export function canAttachExistingLivePhoto(update: EditableLivePhoto): boolean {
  return canEditLivePhotoCaption(update) && !sharedCardPhotoParent(update.text);
}
export function diaryPhotoCaption(update: Pick<LiveUpdate,'id'|'title'|'text'|'photoUrl'>): string {
  if (!update.photoUrl?.trim() || isSharedItineraryCard(update) || sharedCardPhotoParent(update.text)) return '';
  return explicitLivePhotoCaption(update.text) || (/^photo_[a-f0-9]{64}$/.test(update.id) && !update.text?.trim() ? legacyLivePhotoCaption(update.title) : '');
}
export function isDiaryUpdate(update: LiveUpdate): boolean {
  return !update.photoUrl?.trim() || isSharedItineraryCard(update) || Boolean(diaryPhotoCaption(update));
}
/** All diary post types use actual publication time; uncaptioned photos stay in Foto. */
export type DiaryOrder = 'newest' | 'oldest';
const compareDiaryId = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export function unifiedDiaryUpdates(updates: LiveUpdate[], order: DiaryOrder = 'newest'): LiveUpdate[] {
  const timestamp = (u: LiveUpdate) => Number.isFinite(u.timestamp) ? u.timestamp : 0;
  const direction = order === 'oldest' ? 1 : -1;
  return updates.filter(isDiaryUpdate)
    .sort((a,b) => direction * (timestamp(a) - timestamp(b)) || direction * compareDiaryId(a.id, b.id));
}

export type DiaryEntry = {kind:'update'; timestamp:number; key:string; update:LiveUpdate} | {kind:'status'; timestamp:number; key:string};
export function unifiedDiaryEntries(updates: LiveUpdate[], order: DiaryOrder, status?: {message:string; timestamp?:number}): DiaryEntry[] {
  const entries: DiaryEntry[] = unifiedDiaryUpdates(updates, order).map(update => ({
    kind:'update', update, timestamp:Number.isFinite(update.timestamp) ? update.timestamp : 0, key:'update:'+update.id
  }));
  if (status?.message.trim()) entries.push({kind:'status',key:'status',timestamp:Number.isFinite(status.timestamp) ? status.timestamp! : 0});
  const direction = order === 'oldest' ? 1 : -1;
  return entries.sort((a,b) => direction * (a.timestamp - b.timestamp) || direction * compareDiaryId(a.key, b.key));
}

/** A stable opaque public ID, independent of title, date, photo or device. */
export async function sharedItineraryPostId(tripId: string, type: string, sourceId: string): Promise<string> {
  if (!tripId || !type || !sourceId) throw new Error('Card non identificabile.');
  const bytes = new TextEncoder().encode(JSON.stringify([tripId,type,sourceId]));
  const digest = await crypto.subtle.digest('SHA-256',bytes);
  return 'card_' + Array.from(new Uint8Array(digest), b=>b.toString(16).padStart(2,'0')).join('');
}
export function isStableSharedCardId(id: string): boolean { return /^card_[a-f0-9]{64}$/.test(id); }
/** A deliberate republication after deletion uses a fresh ID. Old tombstones,
 * child photos and comments cannot be resurrected by an interrupted retry. */
export async function nextSharedCardPostId(previousId: string, deletedAt: number): Promise<string> {
  if (!isStableSharedCardId(previousId) || !Number.isFinite(deletedAt)) throw new Error('Riferimento LIVE non valido.');
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['republish',previousId,deletedAt])));
  return 'card_' + Array.from(new Uint8Array(digest), b=>b.toString(16).padStart(2,'0')).join('');
}
export type SharedCardChainRecord = {deleted?:boolean;deletedAt?:number;timestamp?:number};
export async function resolveSharedCardChain<T extends SharedCardChainRecord>(rootId:string, read:(id:string)=>Promise<T|null>):Promise<{id:string;data:T;nextId?:string}|null> {
  let id=rootId;
  for(let i=0;i<32;i++){
    const data=await read(id);
    if(!data) return null;
    if(data.deleted!==true) return {id,data};
    const nextId=await nextSharedCardPostId(id,Number.isFinite(data.deletedAt)?data.deletedAt!:Number.isFinite(data.timestamp)?data.timestamp!:0);
    const next=await read(nextId);
    if(!next) return {id,data,nextId};
    if(next.deleted!==true) return {id:nextId,data:next};
    id=nextId;
  }
  throw new Error('Troppe ripubblicazioni precedenti: verifica il Diario LIVE.');
}

/** Older manually shared cards have no source ID: only exact title/date matches count. */
export function matchesLegacySharedCard(update: Pick<LiveUpdate,'id'|'title'|'text'> & {deleted?:boolean}, title: string, date?: string): boolean {
  return !isStableSharedCardId(update.id) && !update.deleted && update.title === title && isExplicitSharedCard(update)
    && sharedCardDate(update) === (date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null);
}

/** Public attachment reference; only an already-public LIVE post ID, never a private source ID. */
const ATTACHED_PHOTO_PATTERN = /^Foto collegata alla card: ([A-Za-z0-9_-]{1,128})(?:\n\nDidascalia foto: ([\s\S]+))?$/;

export function sharedCardPhotoText(parentId: string, caption?: string): string {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(parentId)) throw new Error('Card LIVE non valida.');
  const prefix = 'Foto collegata alla card: ' + parentId;
  const suffix = caption?.trim() ? '\n\n' + livePhotoCaptionText(caption) : '';
  if (prefix.length + suffix.length > 1000) throw new Error('Didascalia troppo lunga per una foto collegata.');
  return prefix + suffix;
}
export function sharedCardPhotoParent(text?: string): string | null {
  return (text || '').match(ATTACHED_PHOTO_PATTERN)?.[1] || null;
}
export function editablePhotoCaption(text?: string): string {
  return (text || '').match(ATTACHED_PHOTO_PATTERN)?.[2] || explicitLivePhotoCaption(text);
}
export function photoCaptionLimit(text?: string): number {
  const parent = sharedCardPhotoParent(text);
  return parent ? Math.min(MAX_LIVE_PHOTO_CAPTION, 1000 - sharedCardPhotoText(parent).length - '\n\nDidascalia foto: '.length) : MAX_LIVE_PHOTO_CAPTION;
}
export function sharedCardPhotos(updates: LiveUpdate[], parentId: string): LiveUpdate[] {
  return updates.filter(u => Boolean(u.photoUrl?.trim()) && sharedCardPhotoParent(u.text) === parentId);
}
