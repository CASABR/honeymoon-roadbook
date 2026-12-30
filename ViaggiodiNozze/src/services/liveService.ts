import { readLiveReactionNames } from '../utils/liveReactionDetails';
import { and, or, collection, doc, getDoc, getDocsFromServer, writeBatch, runTransaction, getDocFromServer, onSnapshot, query, orderBy, where, setDoc, limit, updateDoc, deleteDoc, deleteField, startAfter, type QueryDocumentSnapshot } from 'firebase/firestore';
import { db, auth } from '../firebase';
import { isSharedItineraryCard, isExplicitSharedCard, sharedCardDate, sharedCardText, sharedCardCaption, isStableSharedCardId, matchesLegacySharedCard, resolveSharedCardChain, sharedCardPhotoParent, explicitLivePhotoCaption, diaryPhotoCaption, canAttachExistingLivePhoto, sharedCardPhotoText, canEditLivePhotoCaption, editablePhotoCaption, photoCaptionLimit, livePhotoCaptionText } from '../utils/liveSharedCards';
import { getTripConfig } from '../utils/tripConfig';
import { readGuestName, cleanGuestName } from '../utils/liveGuestIdentity';
import {
  toPublicUpcomingTransportsFeedProjection,
  toPublicUpcomingTransportTokens,
  serializePublicUpcomingTransportsProjection,
  type PublicNextTransportInfo,
  type PublicNextTransportFeedProjection,
} from '../utils/liveNextTransport';

/**
 * Feed pubblico: /live_feeds/{tripId} (testata) e /live_feeds/{tripId}/updates/{updateId}.
 * Qui NON devono mai transitare costi, PNR, documenti, note private o identità.
 */

export type LiveFeedStatus = 'in_corso' | 'completato';

export type LiveDiaryCursor = QueryDocumentSnapshot;
export interface LiveDiaryWindow {
  fromCache?: boolean;
  cursor: LiveDiaryCursor | null;
  hasMore: boolean;
  boundary: number | null;
  removedIds?: readonly string[];
}
export interface LiveDiaryChunk extends LiveDiaryWindow {
  updates: LiveUpdate[];
}
const LIVE_HEAD_SIZE = 50;
const LIVE_DIARY_CHUNK_SIZE = 25;

export interface LiveFeedHeader {
  title?: string;
  coverPhotoUrl?: string;
  status?: LiveFeedStatus;
  currentCity?: string;
  statusMessage?: string;
  statusUpdatedAt?: number;
  lastUpdateAt?: number;
  nextTransport?: PublicNextTransportFeedProjection | null;
  upcomingTransports?: Array<PublicNextTransportFeedProjection | string> | null;
}

export interface LiveUpdate {
  id: string;
  publicSchemaVersion?: number;
  title: string;
  text?: string;
  photoUrl?: string;
  locationName?: string;
  timestamp: number;
  reactionCounts?: Record<string, number>;
}

/** Unici campi accettati in input per un aggiornamento pubblico. */
export interface LiveUpdateInput {
  title: string;
  text?: string;
  photoUrl?: string;
  locationName?: string;
}

/** Campi opzionali della testata pubblica aggiornabili insieme al post. */
export interface LiveFeedHeaderInput {
  title?: string;
  coverPhotoUrl?: string;
  status?: LiveFeedStatus;
  currentCity?: string;
  statusMessage?: string;
}

export const LIVE_REACTIONS = ['❤️', '😍', '😂', '👋'] as const;

export interface LiveGuestMessage {
  id: string;
  visitorId: string;
  reactionCounts?: Record<string, number>;
  authorName: string;
  message: string;
  createdAt: number;
  hidden?: boolean;
  deleted?: boolean;
  replyToId?: string;
  replyToAuthor?: string;
  replyToPreview?: string;
}

export interface LiveInteractionHistory {
  hasMore: boolean;
  error?: boolean;
  loading?: boolean;
}
const LIVE_INTERACTION_PAGE_SIZE = 50;
type InteractionRow = { id: string; createdAt: number };
function newestInteractionFirst(a: InteractionRow, b: InteractionRow) {
  return b.createdAt - a.createdAt || (a.id === b.id ? 0 : a.id > b.id ? -1 : 1);
}
async function readInteractionPages(urlString: string, key: 'messages' | 'comments', pages: number,
  token = '', current = () => true) {
  const url = new URL(urlString);
  const items = new Map<string, any>();
  let hasMore = false;
  let metadata: Record<string, any> = {};
  for (let page = 0; page < pages && current(); page++) {
    const response = await fetch(url.toString(), { cache: 'no-store', headers: token ? { Authorization: `Bearer ${token}` } : undefined });
    if (response.status === 404) return { items: [], hasMore: false, metadata: {} };
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (page === 0) metadata = data;
    const rows = Array.isArray(data[key]) ? data[key] : [];
    for (const row of rows) if (typeof row?.id === 'string') items.set(row.id, row);
    hasMore = data.hasMore === true;
    if (!hasMore) break;
    const last = rows.at(-1);
    if (!last || !Number.isSafeInteger(last.createdAt) || !last.id ||
      url.searchParams.get('beforeId') === last.id) throw new Error('Pagina LIVE non valida.');
    url.searchParams.set('before', String(last.createdAt));
    url.searchParams.set('beforeId', last.id);
  }
  return { items: [...items.values()], hasMore, metadata };
}

export interface LiveReplyTarget {
  id: string;
  authorName: string;
  preview: string;
}

const MAX_TITLE = 120;
const MAX_TEXT = 1000;
const MAX_LOCATION = 120;
const MAX_URL = 2048;
export const MAX_GUEST_AUTHOR = 40;
export const MAX_GUEST_MESSAGE = 280;
export const GUEST_MESSAGE_COOLDOWN_MS = 30_000;
let volatileVisitorId = '';

const cleanString = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

const stripControlAndHtml = (value: unknown, max: number): string => {
  if (typeof value !== 'string') return '';
  return value
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, max);
};

export const sanitizeGuestMessageInput = (authorName: unknown, message: unknown) => ({
  authorName: stripControlAndHtml(authorName, MAX_GUEST_AUTHOR),
  message: stripControlAndHtml(message, MAX_GUEST_MESSAGE),
});

/** Accetta solo URL http(s) (niente data: URL con allegati/biglietti). */
const cleanUrl = (value: unknown): string => {
  const s = cleanString(value, MAX_URL);
  return /^https:\/\/|^http:\/\//i.test(s) ? s : '';
};

export type LiveLegacyClassification = 'v2_verified' | 'legacy_publishable' | 'requires_classification';

const LIVE_UPDATE_PUBLIC_KEYS = new Set([
  'title', 'text', 'photoUrl', 'timestamp', 'locationName',
  'reactionCounts', 'deleted', 'deletedAt', 'deletedBy', 'publicSchemaVersion',
]);

const LIVE_GUEST_MSG_PUBLIC_KEYS = new Set([
  'visitorId', 'authorName', 'message', 'createdAt', 'hidden',
  'deleted', 'deletedAt', 'deletedBy', 'moderatedAt', 'publicSchemaVersion',
]);

export function classifyLegacyLiveUpdate(data: Record<string, any> | null | undefined): LiveLegacyClassification {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'requires_classification';
  if (data.publicSchemaVersion === 0) return 'requires_classification';
  if (data.deleted === true || data.title === '[Rimosso]' || data.title === '[Eliminato]') return 'requires_classification';
  if (typeof data.title !== 'string' || !data.title.trim() || data.title.length > MAX_TITLE) return 'requires_classification';
  if (data.timestamp !== undefined && typeof data.timestamp !== 'number') return 'requires_classification';
  if (data.text !== undefined && (typeof data.text !== 'string' || data.text.length > MAX_TEXT)) return 'requires_classification';
  if (data.locationName !== undefined && (typeof data.locationName !== 'string' || data.locationName.length > MAX_LOCATION)) return 'requires_classification';
  if (data.photoUrl !== undefined) {
    if (typeof data.photoUrl !== 'string' || data.photoUrl.length > MAX_URL) return 'requires_classification';
    if (data.photoUrl.trim() && !/^https:\/\/|^http:\/\//i.test(data.photoUrl.trim())) return 'requires_classification';
  }
  if (data.reactionCounts !== undefined) {
    if (!data.reactionCounts || typeof data.reactionCounts !== 'object' || Array.isArray(data.reactionCounts)) {
      return 'requires_classification';
    }
    for (const [k, v] of Object.entries(data.reactionCounts)) {
      if (!(LIVE_REACTIONS as readonly string[]).includes(k) || typeof v !== 'number') return 'requires_classification';
    }
  }
  for (const key of Object.keys(data)) {
    if (!LIVE_UPDATE_PUBLIC_KEYS.has(key)) return 'requires_classification';
  }
  return data.publicSchemaVersion === 2 ? 'v2_verified' : 'legacy_publishable';
}

export function classifyLegacyGuestMessage(data: Record<string, any> | null | undefined): LiveLegacyClassification {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'requires_classification';
  if (data.publicSchemaVersion === 0) return 'requires_classification';
  if (data.deleted === true) return 'requires_classification';
  if (typeof data.authorName !== 'string' || !data.authorName.trim() || data.authorName.length > MAX_GUEST_AUTHOR) return 'requires_classification';
  if (typeof data.message !== 'string' || !data.message.trim() || data.message.length > MAX_GUEST_MESSAGE) return 'requires_classification';
  if (data.visitorId !== undefined && typeof data.visitorId !== 'string') return 'requires_classification';
  if (data.createdAt !== undefined && typeof data.createdAt !== 'number') return 'requires_classification';
  for (const key of Object.keys(data)) {
    if (!LIVE_GUEST_MSG_PUBLIC_KEYS.has(key)) return 'requires_classification';
  }
  return data.publicSchemaVersion === 2 ? 'v2_verified' : 'legacy_publishable';
}

/** Whitelist rigorosa: qualsiasi altro campo passato viene scartato. */
export const sanitizeLiveUpdate = (input: LiveUpdateInput) => ({
  title: cleanString(input?.title, MAX_TITLE),
  text: cleanString(input?.text, MAX_TEXT),
  photoUrl: cleanUrl(input?.photoUrl),
  locationName: cleanString(input?.locationName, MAX_LOCATION),
});

const sanitizeHeader = (input: LiveFeedHeaderInput = {}) => {
  const out: Record<string, any> = {};
  const title = cleanString(input.title, MAX_TITLE);
  if (title) out.title = title;
  const cover = cleanUrl(input.coverPhotoUrl);
  if (cover) out.coverPhotoUrl = cover;
  if (input.status === 'in_corso' || input.status === 'completato') out.status = input.status;
  const city = cleanString(input.currentCity, MAX_LOCATION);
  if (city) out.currentCity = city;
  const msg = cleanString(input.statusMessage, MAX_TEXT);
  if (msg) out.statusMessage = msg;
  return out;
};

export async function verifyPrivilegedLivePublisher(
  tripId: string,
  uid: string
): Promise<{ isMember: boolean; tripTitle?: string }> {
  const tripSnap = await getDoc(doc(db, 'trips', tripId));
  const tripData = tripSnap.exists() ? tripSnap.data() : null;
  const isOwner = tripData?.ownerUid === uid || tripData?.ownerId === uid;
  let isMember = isOwner;
  if (!isMember) {
    const memberDoc = await getDoc(doc(db, 'trips', tripId, 'members', uid)).catch(() => null);
    if (memberDoc?.exists() && ['owner', 'copilota'].includes(memberDoc.data()?.role)) {
      isMember = true;
    }
  }
  return {
    isMember,
    tripTitle: typeof tripData?.title === 'string' ? tripData.title : undefined,
  };
}

/** Offline drafts must never use a cached membership snapshot to authorize a replay. */
export async function verifyLiveDraftPublisher(tripId: string, uid: string): Promise<boolean> {
  const snapshot = await getDocFromServer(doc(db, 'trips', tripId));
  if (snapshot.metadata.hasPendingWrites) return false;
  const trip = snapshot.data();
  if (!trip) return false;
  if (trip.ownerUid === uid || trip.ownerId === uid) return true;
  const memberSnapshot = await getDocFromServer(doc(db, 'trips', tripId, 'members', uid));
  if (memberSnapshot.metadata.hasPendingWrites) return false;
  const member = memberSnapshot.data();
  return member?.role === 'owner' || member?.role === 'copilota';
}

function assertLiveDraftActor(uid: string): void {
  if (auth?.currentUser?.uid !== uid || auth.currentUser.isAnonymous) {
    throw new Error('Sessione non disponibile: invio conservato in coda.');
  }
}

async function createLiveDraftOnce(ref: ReturnType<typeof doc>, payload: Record<string, unknown>, uid: string): Promise<boolean> {
  return runTransaction(db, async tx => {
    const existing = await tx.get(ref);
    assertLiveDraftActor(uid);
    if (existing.exists()) return false;
    tx.set(ref, payload);
    return true;
  });
}

// A stable image mutation never overwrites an existing public post or its reactions.
export async function getStableLivePhoto(tripId: string, mutationId: string): Promise<{ photoUrl: string; deleted: boolean; title?: string; text?: string } | null> {
  if (!/^photo_[a-f0-9]{64}$/.test(mutationId)) throw new Error('Identificativo foto non valido.');
  const snap = await getDocFromServer(doc(db, 'live_feeds', tripId, 'updates', mutationId));
  if (!snap.exists()) return null;
  const data = snap.data();
  return { photoUrl: typeof data.photoUrl === 'string' ? data.photoUrl : '', deleted: data.deleted === true, title: typeof data.title === 'string' ? data.title : undefined, text: typeof data.text === 'string' ? data.text : undefined };
}

export async function ensureStablePhotoVisible(tripId: string, url: string, postId: string): Promise<void> {
  const { isManagedLivePhoto, confirmLivePhotoPublication } = await import('./liveStorageService');
  if (!isManagedLivePhoto(url)) throw new Error('Foto LIVE non valida.');
  const visible = async () => {
    try {
      const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
      void response.body?.cancel().catch(() => {});
      return response.ok;
    } catch { return false; }
  };
  if (await visible()) return;
  try { await confirmLivePhotoPublication(tripId, url, postId); }
  catch (error) { if (!await visible()) throw error; return; }
  if (!await visible()) throw new Error('Foto in attesa di conferma. Riprova tra poco.');
}

export interface SharedCardPublication { id: string; deleted: boolean; photoUrl: string; legacy?: boolean; nextId?: string }
function sharedPublication(id: string, data: Record<string,any>, legacy = false): SharedCardPublication {
  return {id,deleted:data.deleted === true,photoUrl:typeof data.photoUrl === 'string' ? data.photoUrl : '',legacy};
}

export const liveService = {
  /** Resolve the active generation; a deleted generation is never overwritten. */
  async inspectSharedCard(tripId: string, postId: string, title: string, date?: string): Promise<SharedCardPublication | null> {
    await auth.authStateReady?.();
    const uid = auth.currentUser?.uid;
    if (!uid || auth.currentUser?.isAnonymous || !isStableSharedCardId(postId)) throw new Error('Sessione non autorizzata.');
    const base = collection(db,'live_feeds',tripId,'updates');
    const chain = await resolveSharedCardChain(postId,async id=>{
      const snap=await getDocFromServer(doc(base,id));
      return snap.exists()?snap.data():null;
    });
    if (auth.currentUser?.uid !== uid) throw new Error('Sessione cambiata.');
    if (chain) return {...sharedPublication(chain.id,chain.data),nextId:chain.nextId};
    const legacy = await getDocsFromServer(query(base,where('title','==',title)));
    if (auth.currentUser?.uid !== uid) throw new Error('Sessione cambiata.');
    const match = legacy.docs.find(s=>matchesLegacySharedCard({id:s.id,...s.data()} as LiveUpdate,title,date));
    return match ? sharedPublication(match.id,match.data(),true) : null;
  },

  /** Normal sharing is idempotent. Explicit republication either moves the existing
   * public card to the top, or creates one new generation after confirmed removal. */
  async publishSharedCardOnce(tripId: string, postId: string, info: LiveUpdateInput, expectedUid: string, tripTitle?: string, mayContinue: () => boolean = () => true, republish = false, lookup?: {title:string;date?:string}): Promise<{publication: SharedCardPublication; created: boolean}> {
    const valid = () => auth.currentUser?.uid === expectedUid && !auth.currentUser?.isAnonymous && mayContinue();
    if (!tripId || !expectedUid || !valid() || !isStableSharedCardId(postId)) throw new Error('Sessione non autorizzata.');
    const safe = sanitizeLiveUpdate(info);
    if (!safe.title || !isExplicitSharedCard(safe)) throw new Error('Card da condividere non valida.');
    const prior = await this.inspectSharedCard(tripId, postId, lookup?.title || safe.title, lookup ? lookup.date : sharedCardDate(safe) || undefined);
    if (!valid()) throw new Error('Sessione cambiata.');
    if (prior && !republish) return { publication: prior, created: false };
    if (prior?.deleted && !prior.nextId) throw new Error('Riferimento alla card rimossa non disponibile.');
    const targetId = prior ? (prior.deleted ? prior.nextId! : prior.id) : postId;
    const now = Date.now();
    const feedRef = doc(db,'live_feeds',tripId);
    const postRef = doc(feedRef,'updates',targetId);
    const result = await runTransaction(db,async tx=>{
      const [existing,feed,previous] = await Promise.all([tx.get(postRef),tx.get(feedRef),prior?.deleted?tx.get(doc(feedRef,'updates',prior.id)):Promise.resolve(null)]);
      if (!valid()) throw new Error('Sessione cambiata.');
      if (previous && (!previous.exists() || previous.data().deleted!==true)) throw new Error('La card è cambiata. Riapri e riprova.');
      if (existing.exists()) {
        const data = existing.data();
        if (data.deleted===true) return {publication:sharedPublication(targetId,data),created:false};
        // An automatic retry or a simultaneous restore never replaces another post.
        if (!republish || !prior || prior.deleted) return {publication:sharedPublication(targetId,data),created:false};
        if (!isExplicitSharedCard({text:data.text}) || classifyLegacyLiveUpdate(data)==='requires_classification') throw new Error('Card non verificata: controlla il Diario LIVE.');
        const text = sharedCardText(sharedCardDate(safe) || undefined,sharedCardCaption(safe) || sharedCardCaption({text:data.text}));
        tx.update(postRef,{timestamp:now,title:safe.title,text,publicSchemaVersion:2});
        tx.set(feedRef,feed.exists()?{lastUpdateAt:now}:{lastUpdateAt:now,title:cleanString(tripTitle,MAX_TITLE)||'Il nostro viaggio',status:'in_corso',coverPhotoUrl:''},{merge:true});
        return {publication:sharedPublication(targetId,data),created:false};
      }
      if (prior && !prior.deleted) throw new Error('La card non è più disponibile. Riapri e riprova.');
      tx.set(postRef,{...safe,publicSchemaVersion:2,timestamp:now,reactionCounts:{'❤️':0,'😍':0,'😂':0,'👋':0}});
      tx.set(feedRef,feed.exists()?{lastUpdateAt:now}:{lastUpdateAt:now,title:cleanString(tripTitle,MAX_TITLE)||'Il nostro viaggio',status:'in_corso',coverPhotoUrl:''},{merge:true});
      return {publication:sharedPublication(targetId,safe),created:true};
    });
    if (!valid()) throw new Error('Sessione cambiata.');
    // A server read, rather than a local write acknowledgement, confirms visibility.
    const confirmed=await getDocFromServer(postRef);
    if(!confirmed.exists()) throw new Error('Pubblicazione non confermata dal server. Riprova.');
    const data=confirmed.data();
    if(data.deleted!==true && (classifyLegacyLiveUpdate(data)==='requires_classification' || !isExplicitSharedCard({text:data.text}))) throw new Error('La card non è visibile nel Diario LIVE.');
    return {publication:sharedPublication(targetId,data),created:result.created};
  },
  async updateStandalonePhotoCaption(tripId: string, updateId: string, text: string, allowReplace: boolean): Promise<void> {
    const user = auth.currentUser;
    if (!user || user.isAnonymous || !/^photo_[a-f0-9]{64}$/.test(updateId) || !explicitLivePhotoCaption(text)) throw new Error('Didascalia non valida.');
    const { isMember } = await verifyPrivilegedLivePublisher(tripId, user.uid);
    if (!isMember || auth.currentUser?.uid !== user.uid) throw new Error('Sessione non autorizzata.');
    const ref = doc(db, 'live_feeds', tripId, 'updates', updateId);
    await runTransaction(db, async tx => {
      const data = (await tx.get(ref)).data();
      if (!data || data.deleted === true || !data.photoUrl || isExplicitSharedCard({text:data.text}) || sharedCardPhotoParent(data.text) || auth.currentUser?.uid !== user.uid) throw new Error('Foto LIVE non disponibile.');
      const currentCaption = diaryPhotoCaption({id:updateId,title:data.title,text:data.text,photoUrl:data.photoUrl});
      if (currentCaption && currentCaption !== explicitLivePhotoCaption(text) && !allowReplace) throw new Error('La foto ha già una didascalia diversa nel LIVE. Controllala prima di riprovare.');
      if (data.text !== text || data.title !== 'Ricordo fotografico') tx.update(ref, {title:'Ricordo fotografico',text});
    });
  },
  async attachExistingLivePhoto(tripId: string, parentId: string, photoId: string, expectedUrl: string, caption?: string, mayContinue: () => boolean = () => true): Promise<string> {
    const user = auth.currentUser;
    if (!user || user.isAnonymous || !tripId || parentId === photoId ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(photoId)) throw new Error('Foto LIVE non valida.');
    sharedCardPhotoText(parentId);
    const validSession = () => auth.currentUser?.uid === user.uid && getTripConfig()?.id === tripId && mayContinue();
    if (!navigator.onLine || !validSession()) throw new Error('Riapri il viaggio con una connessione.');
    const { isMember } = await verifyPrivilegedLivePublisher(tripId, user.uid);
    if (!isMember || !validSession()) throw new Error('Sessione non autorizzata.');
    const parentRef = doc(db, 'live_feeds', tripId, 'updates', parentId);
    const photoRef = doc(db, 'live_feeds', tripId, 'updates', photoId);
    const text = await runTransaction(db, async tx => {
      const parent = (await tx.get(parentRef)).data();
      const photo = (await tx.get(photoRef)).data();
      if (!validSession() || !parent || parent.deleted || !isExplicitSharedCard({text:parent.text}) ||
          !photo || photo.deleted || photo.photoUrl !== expectedUrl) throw new Error('La foto o il ricordo non sono più disponibili.');
      const sameParent = sharedCardPhotoParent(photo.text) === parentId;
      const candidate = {id:photoId,...photo} as LiveUpdate;
      if (sameParent ? !canEditLivePhotoCaption(candidate) : !canAttachExistingLivePhoto(candidate)) throw new Error('La foto è già collegata o non è disponibile per il Diario.');
      // Keep the post ID, URL, timestamp and all interaction records.
      const next = sharedCardPhotoText(parentId, caption?.trim() || editablePhotoCaption(photo.text));
      if (next !== photo.text) tx.update(photoRef, {text:next});
      return next;
    });
    const data = (await getDocFromServer(photoRef)).data();
    if (!validSession() || !data || data.deleted || data.text !== text || data.photoUrl !== expectedUrl) {
      throw new Error('Collegamento non confermato. Riapri il Diario per riprovare.');
    }
    return text;
  },
  async editLiveDiaryLocation(tripId: string, update: LiveUpdate, location: string): Promise<string> {
    const user = auth.currentUser;
    const validSession = () => Boolean(user && !user.isAnonymous && auth.currentUser?.uid === user.uid && getTripConfig()?.id === tripId);
    if (!user || !tripId || !update.id || !navigator.onLine || !validSession()) throw new Error('Serve una connessione nel viaggio attivo.');
    const { isMember } = await verifyPrivilegedLivePublisher(tripId,user.uid);
    if (!isMember || !validSession()) throw new Error('Sessione non autorizzata.');
    const locationName = cleanString(location,MAX_LOCATION);
    const ref = doc(db,'live_feeds',tripId,'updates',update.id);
    await runTransaction(db,async tx => {
      const current = (await tx.get(ref)).data();
      if (!validSession() || !current || classifyLegacyLiveUpdate(current) !== 'v2_verified' ||
          (current.locationName || '') !== (update.locationName || '')) {
        throw new Error('Questo ricordo è cambiato o non è modificabile. Riaprilo e riprova.');
      }
      tx.update(ref,{locationName});
    });
    const data=(await getDocFromServer(ref)).data();
    if (!validSession() || !data || data.deleted || (data.locationName || '')!==locationName) throw new Error('Salvataggio non confermato.');
    return locationName;
  },
  async editLivePhotoCaption(tripId: string, update: LiveUpdate, caption: string): Promise<string> {
    const user = auth.currentUser;
    if (!user || user.isAnonymous || !tripId || !canEditLivePhotoCaption(update)) throw new Error('Foto LIVE non disponibile.');
    const validSession = () => auth.currentUser?.uid === user.uid && getTripConfig()?.id === tripId;
    if (!navigator.onLine || !validSession()) throw new Error('Serve una connessione nel viaggio attivo.');
    const { isMember } = await verifyPrivilegedLivePublisher(tripId, user.uid);
    if (!isMember || !validSession()) throw new Error('Sessione non autorizzata.');
    const ref = doc(db, 'live_feeds', tripId, 'updates', update.id);
    const text = await runTransaction(db, async tx => {
      const current = (await tx.get(ref)).data();
      if (!validSession() || !current || !canEditLivePhotoCaption({id:update.id,...current} as LiveUpdate) ||
          current.photoUrl !== update.photoUrl || (current.text || '') !== (update.text || '')) {
        throw new Error('La foto è cambiata. Riaprila prima di riprovare.');
      }
      const clean = caption.trim();
      if (clean.length > photoCaptionLimit(current.text)) throw new Error('Didascalia troppo lunga.');
      const parent = sharedCardPhotoParent(current.text);
      const next = parent ? sharedCardPhotoText(parent, clean) : livePhotoCaptionText(clean);
      tx.update(ref, {text:next});
      return next;
    });
    const data = (await getDocFromServer(ref)).data();
    if (!validSession() || !data || data.deleted || data.photoUrl !== update.photoUrl || data.text !== text) {
      throw new Error('Salvataggio non confermato. Riapri la foto per riprovare.');
    }
    return text;
  },
  async editSharedCardCaption(tripId: string, updateId: string, expectedText: string, caption: string): Promise<string> {
    const user = auth.currentUser;
    if (!user || user.isAnonymous || !tripId || !updateId) throw new Error('Sessione non autorizzata.');
    if (!navigator.onLine) throw new Error('Serve una connessione per modificare la didascalia.');
    const { isMember } = await verifyPrivilegedLivePublisher(tripId, user.uid);
    if (!isMember || auth.currentUser?.uid !== user.uid) throw new Error('Sessione non autorizzata.');
    const ref = doc(db, 'live_feeds', tripId, 'updates', updateId);
    return runTransaction(db, async transaction => {
      const snap = await transaction.get(ref);
      const data = snap.data();
      const publishedItineraryCard = data?.publicSchemaVersion === 2 && classifyLegacyLiveUpdate(data) === 'v2_verified' &&
        isSharedItineraryCard({ title:data.title, text:data.text, photoUrl:data.photoUrl });
      if (!data || data.deleted === true || typeof data.text !== 'string' ||
          (!isExplicitSharedCard({ text: data.text }) && !publishedItineraryCard)) {
        throw new Error('Card condivisa non disponibile.');
      }
      if (auth.currentUser?.uid !== user.uid || data.text !== expectedText) {
        throw new Error('La card è cambiata. Chiudi e riapri la modifica.');
      }
      const text = sharedCardText(sharedCardDate({ text: data.text }) || undefined, caption);
      transaction.update(ref, { text });
      return text;
    });
  },
  /**
   * Pubblica un aggiornamento nel feed pubblico del viaggio.
   */
  async publishToLive(
    tripId: string,
    updateData: LiveUpdateInput,
    header: LiveFeedHeaderInput = {},
    clientMutationId?: string
  ): Promise<string> {
    const user = auth.currentUser;
    if (!user) throw new Error('Utente non autenticato: impossibile pubblicare nel Live.');
    if (!tripId) throw new Error('Viaggio non configurato.');

    // 1. Verifica membership (difesa client; l'enforcement reale è nelle Firestore rules)
    const { isMember, tripTitle } = await verifyPrivilegedLivePublisher(tripId, user.uid);
    if (!isMember) {
      throw new Error('Solo i membri del viaggio possono pubblicare nel Live.');
    }

    // 2. Filtro whitelist
    const safe = sanitizeLiveUpdate(updateData);
    if (!safe.title) throw new Error('Il titolo è obbligatorio.');

    const now = Date.now();
    const feedRef = doc(db, 'live_feeds', tripId);
    const updateRef = clientMutationId
      ? doc(db, 'live_feeds', tripId, 'updates', clientMutationId)
      : doc(collection(db, 'live_feeds', tripId, 'updates'));

    const feedSnap = await getDoc(feedRef);
    const headerPatch: Record<string, unknown> = { ...sanitizeHeader(header), lastUpdateAt: now };
    if (!feedSnap.exists()) {
      headerPatch.title = headerPatch.title || cleanString(tripTitle, MAX_TITLE) || 'Il nostro viaggio';
      headerPatch.status = headerPatch.status || 'in_corso';
      headerPatch.coverPhotoUrl = headerPatch.coverPhotoUrl || '';
    }
    if (safe.locationName && !headerPatch.currentCity) headerPatch.currentCity = safe.locationName;

    const payload = {
      ...safe,
      publicSchemaVersion: 2,
      timestamp: now,
      reactionCounts: { '❤️': 0, '😍': 0, '😂': 0, '👋': 0 },
    };
    const stablePhoto = Boolean(safe.photoUrl && clientMutationId && /^photo_[a-f0-9]{64}$/.test(clientMutationId));
    const parentId = sharedCardPhotoParent(safe.text);
    if (parentId && !stablePhoto) throw new Error('Allegato LIVE non valido.');
    if (stablePhoto) {
      const existing = await runTransaction(db, async transaction => {
        const snap = await transaction.get(updateRef);
        if (parentId) {
          const parent = (await transaction.get(doc(feedRef, 'updates', parentId))).data();
          if (!parent || parent.deleted === true || !isExplicitSharedCard({ text: parent.text })) throw new Error('Card LIVE non disponibile.');
        }
        if (snap.exists()) return snap.data();
        transaction.set(updateRef, payload);
        transaction.set(feedRef, headerPatch, { merge: true });
        return null;
      });
      if (existing) {
        if (existing.photoUrl !== safe.photoUrl) {
          const { deleteLivePhoto } = await import('./liveStorageService');
          await deleteLivePhoto(tripId, safe.photoUrl!).catch(() => {});
        }
        if (existing.deleted === true || typeof existing.photoUrl !== 'string' || !existing.photoUrl) {
          throw new Error('Questa foto è stata rimossa dal LIVE; non viene ripubblicata automaticamente.');
        }
        await ensureStablePhotoVisible(tripId, existing.photoUrl, updateRef.id);
        return updateRef.id;
      }
    } else if (clientMutationId && !safe.photoUrl) {
      // A retry must not move the entry, reset reactions, or undo a moderation tombstone.
      await runTransaction(db, async tx => {
        const existing = await tx.get(updateRef);
        assertLiveDraftActor(user.uid);
        if (existing.exists()) return;
        tx.set(updateRef, payload);
        tx.set(feedRef, headerPatch, { merge: true });
      });
    } else {
      const batch = writeBatch(db);
      batch.set(updateRef, payload);
      batch.set(feedRef, headerPatch, { merge: true });
      await batch.commit();
    }

    if (safe.photoUrl) {
      const { isManagedLivePhoto, confirmLivePhotoPublication, deleteLivePhoto } = await import('./liveStorageService');
      if (isManagedLivePhoto(safe.photoUrl)) {
        try {
          // The fresh post was just committed. The Worker verifies the exact
          // post and atomically marks the image public before acknowledging.
          // Reserve the public-image probe for recovery of an existing post.
          await confirmLivePhotoPublication(tripId, safe.photoUrl, updateRef.id);
        }
        catch (err) {
          if (stablePhoto) throw err; // Preserve the same post for an idempotent retry.
          // Also handle a lost publish acknowledgement: revoke any possibly
          // activated URL before hiding the failed postcard reference.
          await deleteLivePhoto(tripId, safe.photoUrl).catch(() => {});
          await updateDoc(updateRef, { deleted: true, photoUrl: '', title: '[Eliminato]', deletedAt: Date.now(), deletedBy: user.uid }).catch(() => {});
          throw err;
        }
      }
    }

    console.log('[LiveService] Pubblicato aggiornamento:', updateRef.id);
    return updateRef.id;
  },

  /**
   * Modifica il messaggio di stato ("Messaggio da noi").
   */
  async updateStatusMessage(tripId: string, message: string): Promise<void> {
    const user = auth.currentUser;
    if (!user) throw new Error('Non autenticato');
    const safeMsg = cleanString(message, MAX_TEXT);
    const feedRef = doc(db, 'live_feeds', tripId);
    
    // Assicuriamoci che il documento esista
    const feedSnap = await getDoc(feedRef);
    if (!feedSnap.exists()) {
       await setDoc(feedRef, { statusMessage: safeMsg, statusUpdatedAt: Date.now() }, { merge: true });
    } else {
       await updateDoc(feedRef, { statusMessage: safeMsg, statusUpdatedAt: Date.now() });
    }
  },

  /**
   * Proietta esclusivamente i campi pubblici sanificati dei prossimi spostamenti importanti
   * nella testata `/live_feeds/{tripId}` (nessun PNR, prenotazione o dato privato) così il LIVE
   * pubblico avanza automaticamente anche a PWA Owner chiusa senza mostrare voli già passati.
   */
  async syncNextTransportProjection(
    tripId: string,
    nextTransports: PublicNextTransportInfo[] | PublicNextTransportInfo | null,
    options: { title?: string } = {}
  ): Promise<boolean> {
    const user = auth?.currentUser;
    if (!user || !tripId) return false;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return false;

    const { isMember, tripTitle } = await verifyPrivilegedLivePublisher(tripId, user.uid);
    if (!isMember) return false;

    const projectedList = toPublicUpcomingTransportsFeedProjection(nextTransports);
    const projectedNext = projectedList[0] ?? null;
    const projectedTokens = toPublicUpcomingTransportTokens(nextTransports);
    const feedRef = doc(db, 'live_feeds', tripId);
    const feedSnap = await getDoc(feedRef);

    if (!feedSnap.exists() && projectedTokens.length === 0) {
      return false;
    }

    if (feedSnap.exists()) {
      const data = feedSnap.data() as LiveFeedHeader | undefined;
      const currentSingle = (data?.nextTransport ?? null) as PublicNextTransportFeedProjection | null;
      const currentList = (data?.upcomingTransports ?? null) as Array<PublicNextTransportFeedProjection | string> | null;
      if (
        serializePublicUpcomingTransportsProjection(currentList, currentSingle) ===
        serializePublicUpcomingTransportsProjection(projectedTokens, projectedNext)
      ) {
        return false;
      }
      await setDoc(feedRef, { nextTransport: projectedNext, upcomingTransports: projectedTokens }, { merge: true });
      return true;
    }

    await setDoc(
      feedRef,
      {
        title: cleanString(options.title || tripTitle, MAX_TITLE) || 'Il nostro viaggio',
        status: 'in_corso',
        coverPhotoUrl: '',
        lastUpdateAt: Date.now(),
        nextTransport: projectedNext,
        upcomingTransports: projectedTokens,
      },
      { merge: true }
    );
    return true;
  },

  getVisitorId(): string {
    if (typeof window === 'undefined') return 'server';
    // Some Safari/private-mode contexts block localStorage. This ID is not used
    // for authorization; server-side anti-spam is enforced independently by IP.
    let vid = '';
    try { vid = localStorage.getItem('hounigo_live_visitor_id') || ''; } catch {}
    if (!vid) {
      vid = volatileVisitorId || ('vis_' + Math.random().toString(36).substring(2, 15) + Date.now().toString(36));
      volatileVisitorId = vid;
      try { localStorage.setItem('hounigo_live_visitor_id', vid); } catch {}
    }
    return vid;
  },

  /**
   * Aggiunge o aggiorna una reaction a un aggiornamento tramite backend autoritativo con rate-limit D1
   * e aggiornamento persistente di reactionCounts su Firestore.
   */
  async addReaction(
    tripId: string,
    updateId: string,
    type: typeof LIVE_REACTIONS[number],
    authorName?: string,
    target?: 'message'
  ): Promise<{ reactionCounts?: Record<string, number>; selected: string }> {
    if (!LIVE_REACTIONS.includes(type)) throw new Error('Reazione non valida.');
    if (!tripId || !updateId) throw new Error('Aggiornamento non valido.');
    const name = cleanGuestName(authorName ?? readGuestName());
    if (!name) throw new Error('Inserisci il tuo nome per lasciare una reazione.');
    const visitorId = this.getVisitorId();
    const { LIVE_PHOTO_ORIGIN } = await import('./liveStorageService');
    if (!LIVE_PHOTO_ORIGIN) {
      throw new Error('Servizio reazioni non disponibile.');
    }
    // Legacy Firestore messages were never public reaction targets. Only an
    // organizer may react to them through the server-verified message path.
    const legacyMessage = target === 'message' && !/^d1_[a-f0-9]{32}$/.test(updateId);
    const user = legacyMessage ? auth.currentUser : null;
    if (legacyMessage && (!user || user.isAnonymous)) throw new Error('Accedi come organizzatore per reagire a questo messaggio.');
    const token = user ? await user.getIdToken() : '';
    if (user && auth.currentUser?.uid !== user.uid) throw new Error('Sessione cambiata.');
    const res = await fetch(`${LIVE_PHOTO_ORIGIN}/v1/live-photos/${encodeURIComponent(tripId)}/reactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? {Authorization: `Bearer ${token}`} : {}) },
      body: JSON.stringify({ updateId, type, visitorId, authorName: name, ...(target ? {target} : {}) }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body?.error || 'Impossibile salvare la reazione.');
    }
    return {
      reactionCounts: body?.reactionCounts && typeof body.reactionCounts === 'object' ? body.reactionCounts : undefined,
      selected: type,
    };
  },

  async getReactionNames(tripId: string, updateId: string, type: string, expectedCount = 0, target?: 'message', signal?: AbortSignal): Promise<{names: Array<{name: string; source: string}>; truncated: boolean}> {
    if (!tripId || !updateId || !LIVE_REACTIONS.includes(type as typeof LIVE_REACTIONS[number])) throw new Error('Reazione non valida.');
    let uid: string | undefined;
    const checkSession = () => {
      if (!uid || auth.currentUser?.uid !== uid || auth.currentUser?.isAnonymous) {
        throw new Error('Accesso riservato agli organizzatori.');
      }
    };
    const isMessage = target === 'message' || /^d1_[a-f0-9]{32}$/.test(updateId);
    return readLiveReactionNames({
      expectedCount, signal, checkSession,
      fetchAuthorized: async (requestSignal) => {
        await auth.authStateReady?.();
        if (requestSignal.aborted) throw new Error('Richiesta chiusa.');
        const user = auth.currentUser;
        if (!user || user.isAnonymous) throw new Error('Accesso riservato agli organizzatori.');
        uid = user.uid;
        const [{ LIVE_PHOTO_ORIGIN }, token] = await Promise.all([import('./liveStorageService'), user.getIdToken()]);
        checkSession();
        if (!LIVE_PHOTO_ORIGIN) throw new Error('Servizio reazioni non disponibile.');
        return fetch(`${LIVE_PHOTO_ORIGIN}/v1/live-photos/${encodeURIComponent(tripId)}/reaction-details`, {
          method:'POST', headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
          body:JSON.stringify({updateId,type,...(target ? {target} : {})}), cache:'no-store', signal:requestSignal
        });
      },
      // Older Diary/photo names may still be present under the existing organizer-only rules.
      readLegacy: isMessage ? undefined : async () => {
        checkSession();
        const snap = await getDocsFromServer(query(collection(db,'live_feeds',tripId,'updates',updateId,'reactions'),where('type','==',type),limit(401)));
        checkSession();
        const names = snap.docs.slice(0,400).map(d=>{const name=cleanGuestName(d.data().authorName);return {name,source:name?'declared':'anonymous'};});
        return {names,truncated:snap.size>400};
      },
    });
  },

  /**
   * Sottoscrizione al LiveFeedHeader.
   */
  subscribeToLiveHeader(tripId: string, callback: (header: LiveFeedHeader | null) => void) {
    const ref = doc(db, 'live_feeds', tripId);
    return onSnapshot(ref, (snap) => {
      if (snap.exists()) {
        callback(snap.data() as LiveFeedHeader);
      } else {
        callback(null);
      }
    }, (err) => {
      console.warn('[LiveService] Errore sottoscrizione header:', err);
      callback(null);
    });
  },

  /**
   * Registra un tombstone locale persistente per una cartolina eliminata.
   */
  recordLocalUpdateTombstone(tripId: string, updateId: string): void {
    if (typeof window === 'undefined') return;
    try {
      const key = `hounigo_tombstone_updates_${tripId}`;
      const raw = localStorage.getItem(key);
      const list: string[] = raw ? JSON.parse(raw) : [];
      if (!list.includes(updateId)) {
        list.push(updateId);
        localStorage.setItem(key, JSON.stringify(list.slice(-200)));
      }
    } catch {}
  },

  /**
   * Legge tutti i tombstone locali di cartoline per un viaggio.
   */
  getLocalUpdateTombstones(tripId: string): Set<string> {
    if (typeof window === 'undefined') return new Set();
    try {
      const key = `hounigo_tombstone_updates_${tripId}`;
      const raw = localStorage.getItem(key);
      if (!raw) return new Set();
      const list: string[] = JSON.parse(raw);
      return new Set(Array.isArray(list) ? list : []);
    } catch {
      return new Set();
    }
  },

  /**
   * Sottoscrizione agli updates con classificazione sicura dei record legacy,
   * esclusione automatica di cartoline eliminate/non classificate e fallback v2 su regole restrittive.
   */
  subscribeToLiveUpdates(tripId: string, callback: (updates: LiveUpdate[], window?: LiveDiaryWindow, listenerFailed?: boolean) => void, includeUnreviewed = false, guestRead = false) {
    const base = collection(db, 'live_feeds', tripId, 'updates');
    let unsubCurrent: (() => void) | null = null;
    let disposed = false;
    // Remember remote tombstones even after they move beyond the live head.
    const removedIds = new Set<string>();

    const attach = (useStrictV2Query: boolean) => {
      const q = (includeUnreviewed || !useStrictV2Query)
        ? query(base, orderBy('timestamp', 'desc'), limit(LIVE_HEAD_SIZE))
        : query(base, where('publicSchemaVersion', '==', 2), orderBy('timestamp', 'desc'), limit(LIVE_HEAD_SIZE));

      unsubCurrent = onSnapshot(q, { includeMetadataChanges: true }, (snap) => {
        if (disposed) return;
        const tombstones = this.getLocalUpdateTombstones(tripId);
        const results: LiveUpdate[] = [];
        let cursor: LiveDiaryCursor | null = null;
        let boundary: number | null = null;
        let rawCount = 0;
        snap.forEach(doc => {
          const data = doc.data();
          cursor = doc;
          boundary = typeof data.timestamp === 'number' ? data.timestamp : null;
          rawCount++;
          if (tombstones.has(doc.id)) return;
          if (data.deleted === true || data.title === '[Rimosso]' || data.title === '[Eliminato]') {
            removedIds.add(doc.id);
            return;
          }
          if (!includeUnreviewed && classifyLegacyLiveUpdate(data) === 'requires_classification') return;
          results.push({ ...data, id: doc.id } as LiveUpdate);
        });
        callback(results, { cursor, boundary, hasMore: rawCount === LIVE_HEAD_SIZE, fromCache: snap.metadata?.fromCache === true, removedIds: [...removedIds] });
      }, (err: any) => {
        if (disposed) return;
        if (!includeUnreviewed && !useStrictV2Query && err?.code === 'permission-denied') {
          attach(true);
          return;
        }
        console.warn('[LiveService] Errore sottoscrizione updates:', err);
        callback([], removedIds.size ? { cursor: null, boundary: null, hasMore: false, removedIds: [...removedIds] } : undefined, true);
      });
    };

    // Guests can only list approved v2 entries. Avoid a rejected query before
    // opening their first Diary page; keep the organizer's legacy read path.
    attach(guestRead && !includeUnreviewed);
    return () => {
      disposed = true;
      unsubCurrent?.();
    };
  },

  /** Bounded public PHOTO lookup for the currently visible Diary page only. */
  subscribeToDiaryCardPhotos(tripId: string, cardIds: readonly string[],
    callback: (updates: LiveUpdate[], complete: boolean) => void, onError: (error: unknown) => void) {
    const parents = [...new Set(cardIds.filter(id => /^[A-Za-z0-9_-]{1,128}$/.test(id)))].slice(0, 5);
    if (!parents.length) return () => {};
    const ranges = parents.map(id => {
      const marker = sharedCardPhotoText(id);
      // A bare marker or its newline-prefixed caption, never another card ID
      // with the same prefix (every legal ID character sorts above U+000B).
      return and(where('text', '>=', marker), where('text', '<', marker + '\u000b'));
    });
    const maxResults = 60;
    const q = query(collection(db, 'live_feeds', tripId, 'updates'),
      and(where('publicSchemaVersion', '==', 2), ranges.length === 1 ? ranges[0] : or(...ranges)),
      orderBy('text', 'asc'), limit(maxResults));
    return onSnapshot(q, { includeMetadataChanges:true }, snap => {
      if (snap.metadata.fromCache) return;
      const allowed = new Set(parents);
      const removed = this.getLocalUpdateTombstones(tripId);
      const photos = snap.docs.flatMap((doc): LiveUpdate[] => {
        const row = doc.data();
        const parent = sharedCardPhotoParent(row.text);
        if (removed.has(doc.id) || row.publicSchemaVersion !== 2
            || classifyLegacyLiveUpdate(row) !== 'v2_verified' || !parent || !allowed.has(parent) || !row.photoUrl?.trim()) return [];
        return [{ ...row, id: doc.id } as LiveUpdate];
      });
      callback(photos, snap.docs.length < maxResults);
    }, onError);
  },

  /** Load only the next raw slice. Advance past gallery-only and hidden posts too. */
  async fetchLiveDiaryChunk(tripId: string, order: 'newest' | 'oldest', cursor: LiveDiaryCursor | null,
    includeUnreviewed = false): Promise<LiveDiaryChunk> {
    const base = collection(db, 'live_feeds', tripId, 'updates');
    const page = await getDocsFromServer(query(base,
      ...(!includeUnreviewed ? [where('publicSchemaVersion', '==', 2)] : []),
      orderBy('timestamp', order === 'oldest' ? 'asc' : 'desc'),
      ...(cursor ? [startAfter(cursor)] : []), limit(LIVE_DIARY_CHUNK_SIZE)));
    const tombstones = this.getLocalUpdateTombstones(tripId);
    const removedIds: string[] = [];
    const updates = page.docs.flatMap((snap): LiveUpdate[] => {
      const data = snap.data();
      if (data.deleted === true || data.title === '[Rimosso]' || data.title === '[Eliminato]') {
        removedIds.push(snap.id);
        return [];
      }
      if (tombstones.has(snap.id) || (!includeUnreviewed && classifyLegacyLiveUpdate(data) === 'requires_classification')) return [];
      return [{ ...data, id: snap.id } as LiveUpdate];
    });
    const tail = page.docs.at(-1);
    const time = tail?.data()?.timestamp;
    return { updates, cursor: tail ?? cursor, boundary: typeof time === 'number' ? time : null,
      hasMore: page.docs.length === LIVE_DIARY_CHUNK_SIZE, removedIds };
  },

  /**
   * Elimina un aggiornamento dal feed pubblico. Consentito solo a membri del viaggio (Owner/Copilota).
   * Registra tombstone locale e garantisce che la cartolina non ricompaia dopo refresh o sincronizzazione.
   */
  async deleteLiveUpdate(tripId: string, updateId: string): Promise<void> {
    const user = auth?.currentUser;
    if (!user) throw new Error('Non autenticato: solo i membri autorizzati possono eliminare messaggi.');
    if (!tripId || !updateId) return;

    if (db) {
      // 1. Verifica autorizzazione con supporto a ownerUid, ownerId e subcollection members
      const { isMember } = await verifyPrivilegedLivePublisher(tripId, user.uid);
      if (!isMember) {
        throw new Error('Solo i membri autorizzati possono eliminare gli aggiornamenti.');
      }

      // Revoke the stored object BEFORE removing its reference. A failed revoke must
      // remain visible/retryable; a local tombstone must never hide an unsuccessful deletion.
      const updateRef = doc(db, 'live_feeds', tripId, 'updates', updateId);
      const existing = await getDocFromServer(updateRef);
      if (!existing.exists()) {
        this.recordLocalUpdateTombstone(tripId, updateId);
        return;
      }
      const data = existing.data();
      if (data.deleted === true) {
        this.recordLocalUpdateTombstone(tripId, updateId);
        return;
      }
      const photoUrl = data.photoUrl;
      if (photoUrl) {
        const { deleteLivePhoto, isManagedLivePhoto } = await import('./liveStorageService');
        // Legacy or inherited URLs may point to an original outside LIVE. Never destroy that original.
        if (isManagedLivePhoto(photoUrl)) await deleteLivePhoto(tripId, photoUrl);
      }
      if (auth.currentUser?.uid !== user.uid) throw new Error('Sessione cambiata. Riapri il LIVE.');
      // Replace legacy fields with a valid tombstone. Preserve a stable ID even on other trips
      // so an interrupted upload cannot resurrect the photo. No original travel record is touched.
      await setDoc(updateRef, {
        title: '[Eliminato]', text: '', photoUrl: '', deleted: true,
        publicSchemaVersion: 2, timestamp: typeof data.timestamp === 'number' ? data.timestamp : Date.now(),
        deletedAt: Date.now(), deletedBy: user.uid,
      });
      this.recordLocalUpdateTombstone(tripId, updateId);
    }
  },

  /**
   * Invia un messaggio pubblico dagli ospiti nel LIVE (Guestbook).
   * Protetto da validazione lunghezza, rimozione HTML e rate limit per visitatore.
   */
  async sendGuestMessage(
    tripId: string,
    authorName: string,
    message: string,
    replyTo?: LiveReplyTarget | null,
    clientMutationId?: string
  ): Promise<string> {
    if (!tripId) throw new Error('Viaggio non configurato.');
    const safe = sanitizeGuestMessageInput(authorName, message);
    if (!safe.authorName) {
      throw new Error('Inserisci il tuo nome (massimo 40 caratteri).');
    }
    if (!safe.message) {
      throw new Error('Inserisci un messaggio (massimo 280 caratteri).');
    }

    if (typeof window !== 'undefined') {
      try {
        const cooldownKey = `hounigo_guest_msg_last_ts_${tripId}`;
        const lastTs = Number(localStorage.getItem(cooldownKey) || '0');
        const elapsed = Date.now() - lastTs;
        if (lastTs > 0 && elapsed < GUEST_MESSAGE_COOLDOWN_MS) {
          const waitSec = Math.ceil((GUEST_MESSAGE_COOLDOWN_MS - elapsed) / 1000);
          throw new Error(`Attendi ${waitSec}s prima di inviare un altro messaggio.`);
        }
      } catch (err: any) {
        if (err?.message?.includes('Attendi')) throw err;
      }
    }

    const visitorId = this.getVisitorId();
    const now = Date.now();
    const user = auth?.currentUser;
    if (user && !user.isAnonymous && !replyTo?.id) {
      const isMember = clientMutationId ? await verifyLiveDraftPublisher(tripId, user.uid)
        : (await verifyPrivilegedLivePublisher(tripId, user.uid)).isMember;
      // Keep idempotent top-level drafts on one backend. Do not retry them as guest writes.
      if (clientMutationId && !isMember) throw new Error('Permessi LIVE non verificati: invio conservato in coda.');
      if (isMember) {
        const msgRef = clientMutationId
          ? doc(db, 'live_feeds', tripId, 'guest_messages', clientMutationId)
          : doc(collection(db, 'live_feeds', tripId, 'guest_messages'));
        const payload = {
          visitorId,
          authorName: safe.authorName,
          message: safe.message,
          createdAt: now,
          hidden: false,
          deleted: false,
          publicSchemaVersion: 2,
        };
        if (clientMutationId) {
          if (!await createLiveDraftOnce(msgRef, payload, user.uid)) return msgRef.id;
        } else {
          await setDoc(msgRef, payload);
        }
        if (typeof window !== 'undefined') {
          try {
            localStorage.setItem(`hounigo_guest_msg_last_ts_${tripId}`, String(now));
          } catch {}
        }
        void import('./pushNotificationService')
          .then(({ recordLivePushEvent }) => recordLivePushEvent({
            tripId,
            eventType: 'live_guest_msg',
            dedupeKey: msgRef.id,
            authorName: safe.authorName,
            isReply: false,
          }))
          .catch(() => {});
        return msgRef.id;
      }
    }

    const { LIVE_PHOTO_ORIGIN } = await import('./liveStorageService');
    if (!LIVE_PHOTO_ORIGIN) {
      throw new Error('Invio messaggi pubblici non disponibile.');
    }
    const actorToken = user && !user.isAnonymous ? await user.getIdToken().catch(() => '') : '';
    if (clientMutationId) {
      if (!actorToken || !user) throw new Error('Sessione non disponibile: invio conservato in coda.');
      assertLiveDraftActor(user.uid);
    }
    const res = await fetch(`${LIVE_PHOTO_ORIGIN}/v1/live-photos/${encodeURIComponent(tripId)}/guest-messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(actorToken ? { Authorization: `Bearer ${actorToken}` } : {}) },
      body: JSON.stringify({
        visitorId,
        authorName: safe.authorName,
        message: safe.message,
        ...(replyTo?.id ? { replyToId: replyTo.id } : {}),
        ...(clientMutationId ? { clientMutationId } : {}),
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body?.error || 'Impossibile inviare il messaggio.');
    }

    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(`hounigo_guest_msg_last_ts_${tripId}`, String(now));
      } catch {}
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('hounigo-guest-message-saved'));
    }
    return String(body?.id || '');
  },

  /**
   * Sottoscrizione ai messaggi pubblici degli ospiti nel LIVE, con classificazione sicura dei messaggi legacy.
   */
  subscribeToGuestMessages(
    tripId: string,
    includeHidden: boolean,
    callback: (messages: LiveGuestMessage[], history?: LiveInteractionHistory) => void, pages = 1,
    onHistoryError?: () => void
  ) {
    const base = collection(db, 'live_feeds', tripId, 'guest_messages');
    let unsubCurrent: (() => void) | null = null;
    let disposed = false;
    let firestoreMessages: LiveGuestMessage[] = [];
    let d1Messages: LiveGuestMessage[] = [];
    let d1Loading = false;
    const pageLimit = Math.max(1, pages) * LIVE_INTERACTION_PAGE_SIZE;
    let legacyMore = false, remoteMore = false;
    let legacyReady = false, remoteReady = false;
    let remoteFailed = false;
    let refreshAgain = false;
    let legacyReactionCounts: Record<string,Record<string,number>> = {};

    const publishCombined = () => {
      if (disposed || (pages > 1 && (!legacyReady || !remoteReady))) return;
      const combined = [...new Map([...firestoreMessages.map(item => legacyReactionCounts[item.id] ? {...item,reactionCounts:legacyReactionCounts[item.id]} : item), ...d1Messages].map(item => [item.id, item])).values()]
        .filter(item => !item.deleted && (includeHidden || !item.hidden))
        .sort(newestInteractionFirst);
      // A successful legacy snapshot does not mean the public registry has
      // loaded. Keep known rows visible, but never present a failed first
      // request as a definitive empty guestbook.
      callback(combined.slice(0, pageLimit), {
        hasMore: remoteFailed || legacyMore || remoteMore || combined.length > pageLimit,
        loading: !remoteReady && !remoteFailed,
        error: remoteFailed,
      });
    };

    // The historical Firestore feed remains readable and unchanged.
    const attach = (useStrictV2Query: boolean) => {
      const q = includeHidden
        ? query(base, orderBy('createdAt', 'desc'), limit(pageLimit + 1))
        : useStrictV2Query
          ? query(base, where('publicSchemaVersion', '==', 2), where('hidden', '==', false),
              where('deleted', '==', false), orderBy('createdAt', 'desc'), limit(pageLimit + 1))
          : query(base, where('hidden', '==', false), orderBy('createdAt', 'desc'), limit(pageLimit + 1));

      unsubCurrent = onSnapshot(q, (snap) => {
        legacyReady = true;
        legacyMore = snap.docs.length > pageLimit;
        firestoreMessages = [];
        snap.forEach((docSnap) => {
          const data = docSnap.data() as any;
          if (data.deleted === true || (!includeHidden && data.hidden === true)) return;
          if (!includeHidden && classifyLegacyGuestMessage(data) === 'requires_classification') return;
          firestoreMessages.push({
            id: docSnap.id,
            visitorId: String(data.visitorId || ''),
            authorName: String(data.authorName || 'Ospite'),
            message: String(data.message || ''),
            createdAt: typeof data.createdAt === 'number' ? data.createdAt : Date.now(),
            hidden: Boolean(data.hidden),
          });
        });
        publishCombined();
      }, (err: any) => {
        if (!disposed && !includeHidden && !useStrictV2Query && err?.code === 'permission-denied') {
          unsubCurrent?.();
          attach(true);
          return;
        }
        console.warn('[LiveService] Errore sottoscrizione guest_messages:', err);
        legacyReady = true;
        if (pages > 1 && err?.code !== 'permission-denied') { onHistoryError?.(); return; }
        firestoreMessages = [];
        publishCombined();
      });
    };

    const refreshD1 = async () => {
      if (disposed || (typeof document !== 'undefined' && document.hidden)) return;
      if (d1Loading) { refreshAgain = true; return; }
      d1Loading = true;
      try {
        const { LIVE_PHOTO_ORIGIN } = await import('./liveStorageService');
        if (!LIVE_PHOTO_ORIGIN) { remoteReady = true; remoteFailed = false; publishCombined(); return; }
        const user = auth?.currentUser;
        const privateView = includeHidden && user && !user.isAnonymous;
        const token = privateView ? await user.getIdToken() : '';
        const url = `${LIVE_PHOTO_ORIGIN}/v1/live-photos/${encodeURIComponent(tripId)}/guest-messages${token ? '?includeHidden=1' : ''}`;
        const page = await readInteractionPages(url, 'messages', pages, token, () => !disposed);
        if (disposed) return;
        remoteReady = true;
        remoteFailed = false;
        remoteMore = page.hasMore;
        const result = page.metadata;
        legacyReactionCounts = token && result.legacyReactionCounts && typeof result.legacyReactionCounts === 'object'
          ? result.legacyReactionCounts : {};
        d1Messages = page.items
          .filter((item: any) => /^d1_[a-f0-9]{32}$/.test(item?.id) && typeof item?.message === 'string')
          .map((item: any) => ({
            id: item.id,
            visitorId: '',
            authorName: String(item.authorName || 'Ospite'),
            message: String(item.message),
            createdAt: Number(item.createdAt) || 0,
            hidden: Boolean(item.hidden),
            deleted: Boolean(item.deleted),
            reactionCounts: item.reactionCounts && typeof item.reactionCounts === 'object' ? item.reactionCounts : undefined,
            ...(typeof item.replyToId === 'string' && item.replyToId
              ? {
                  replyToId: item.replyToId,
                  replyToAuthor: typeof item.replyToAuthor === 'string' ? item.replyToAuthor : '',
                  replyToPreview: typeof item.replyToPreview === 'string' ? item.replyToPreview : '',
                }
              : {}),
          }));
        publishCombined();
      } catch (err) {
        console.warn('[LiveService] Lettura guestbook D1 temporaneamente non disponibile:', err);
        if (!disposed) {
          remoteFailed = true;
          // A failed archive expansion keeps the previous complete page.
          // A head failure keeps any locally known legacy or D1 rows and
          // offers an immediate retry, rather than reporting zero messages.
          if (pages > 1 && (!legacyReady || !remoteReady)) onHistoryError?.();
          else publishCombined();
        }
      } finally {
        d1Loading = false;
        if (refreshAgain) { refreshAgain = false; void refreshD1(); }
      }
    };

    attach(false);
    void refreshD1();
    // Poll only while the tab is visible, plus an immediate refresh after a post.
    const timer = typeof window !== 'undefined' ? window.setInterval(() => { void refreshD1(); }, 20_000) : null;
    const handleRefresh = () => { void refreshD1(); };
    if (typeof window !== 'undefined') {
      window.addEventListener('hounigo-guest-message-saved', handleRefresh);
      window.addEventListener('online', handleRefresh);
      document.addEventListener('visibilitychange', handleRefresh);
    }
    return () => {
      disposed = true;
      unsubCurrent?.();
      if (timer !== null) window.clearInterval(timer);
      if (typeof window !== 'undefined') {
        window.removeEventListener('hounigo-guest-message-saved', handleRefresh);
        window.removeEventListener('online', handleRefresh);
        document.removeEventListener('visibilitychange', handleRefresh);
      }
    };
  },

  async moderateGuestMessage(
    tripId: string,
    messageId: string,
    action: 'hide' | 'unhide' | 'delete'
  ): Promise<void> {
    const user = auth?.currentUser;
    if (!user) throw new Error('Autenticazione richiesta per moderare i messaggi.');
    if (!tripId || !messageId) return;

    if (/^d1_[a-f0-9]{32}$/.test(messageId)) {
      const { isMember } = await verifyPrivilegedLivePublisher(tripId, user.uid);
      if (!isMember) throw new Error('Solo Owner e Copilota possono moderare.');
      const { LIVE_PHOTO_ORIGIN } = await import('./liveStorageService');
      const token = await user.getIdToken();
      const res = await fetch(`${LIVE_PHOTO_ORIGIN}/v1/live-photos/${encodeURIComponent(tripId)}/guest-messages/moderate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ messageId, action }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || 'Moderazione non riuscita.');
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hounigo-guest-message-saved'));
      return;
    }

    const msgRef = doc(db, 'live_feeds', tripId, 'guest_messages', messageId);
    const now = Date.now();

    if (action === 'hide') {
      await updateDoc(msgRef, {
        hidden: true,
        moderatedAt: now,
        moderatedBy: deleteField(),
      });
    } else if (action === 'unhide') {
      await updateDoc(msgRef, {
        hidden: false,
        moderatedAt: now,
        moderatedBy: deleteField(),
      });
    } else if (action === 'delete') {
      if (tripId !== '0000') {
        try {
          await deleteDoc(msgRef);
          return;
        } catch {}
      }
      await updateDoc(msgRef, {
        deleted: true,
        hidden: true,
        message: '[Eliminato]',
        deletedAt: now,
        deletedBy: user.uid,
      });
    }
  },

  subscribeToPhotoComments(
    tripId: string,
    photoId: string,
    callback: (comments: Array<{ id: string; photoId: string; authorName: string; text: string; createdAt: number }>, history?: LiveInteractionHistory) => void, pages = 1,
    onHistoryError?: () => void
  ) {
    if (!db || !tripId || !photoId) {
      callback([]);
      return () => {};
    }
    type Comment = {
      id: string;
      photoId: string;
      authorName: string;
      text: string;
      createdAt: number;
      replyToId?: string;
      replyToAuthor?: string;
      replyToPreview?: string;
    };
    let legacy: Comment[] = [];
    let remote: Comment[] = [];
    let disposed = false;
    let pending = false;
    let refreshAgain = false;
    const pageLimit = Math.max(1, pages) * LIVE_INTERACTION_PAGE_SIZE;
    let legacyReady = false, remoteReady = false;
    let legacyMore = false, remoteMore = false;
    const publish = () => {
      if (disposed || (pages > 1 && (!legacyReady || !remoteReady))) return;
      const combined = [...new Map([...legacy, ...remote].map(item => [item.id, item])).values()].sort(newestInteractionFirst);
      callback(combined.slice(0, pageLimit).reverse(), { hasMore: legacyMore || remoteMore || combined.length > pageLimit });
    };
    const refresh = async () => {
      if (disposed || (typeof document !== 'undefined' && document.hidden)) return;
      if (pending) { refreshAgain = true; return; }
      pending = true;
      try {
        const { LIVE_PHOTO_ORIGIN } = await import('./liveStorageService');
        if (!LIVE_PHOTO_ORIGIN) { remoteReady = true; publish(); return; }
        const page = await readInteractionPages(
          `${LIVE_PHOTO_ORIGIN}/v1/live-photos/${encodeURIComponent(tripId)}/comments?postId=${encodeURIComponent(photoId)}`,
          'comments', pages, '', () => !disposed);
        if (disposed) return;
        remoteReady = true;
        remoteMore = page.hasMore;
        remote = page.items
          .filter((item: any) => /^d1pc_[a-f0-9]{32}$/.test(item?.id) && typeof item.authorName === 'string' && typeof item.text === 'string')
          .map((item: any) => ({
            id: item.id,
            photoId,
            authorName: item.authorName,
            text: item.text,
            createdAt: Number(item.createdAt) || 0,
            ...(typeof item.replyToId === 'string' && item.replyToId
              ? {
                  replyToId: item.replyToId,
                  replyToAuthor: typeof item.replyToAuthor === 'string' ? item.replyToAuthor : '',
                  replyToPreview: typeof item.replyToPreview === 'string' ? item.replyToPreview : '',
                }
              : {}),
          }));
        publish();
      } catch (err) {
        console.warn('[LiveService] Commenti foto D1 temporaneamente non disponibili:', err);
        if (!disposed && pages > 1) onHistoryError?.();
      } finally {
        pending = false;
        if (refreshAgain) { refreshAgain = false; void refresh(); }
      }
    };
    const base = collection(db, 'live_feeds', tripId, 'updates', photoId, 'comments');
    const q = query(
      base,
      where('publicSchemaVersion', '==', 2),
      where('deleted', '==', false),
      orderBy('createdAt', 'asc'),
      limit(pageLimit + 1)
    );
    const unsubscribe = onSnapshot(
      q,
      (snap) => {
        legacyReady = true;
        legacyMore = snap.docs.length > pageLimit;
        const list: Array<{ id: string; photoId: string; authorName: string; text: string; createdAt: number }> = [];
        snap.forEach((docSnap) => {
          const data = docSnap.data() as any;
          if (data.deleted === true) return;
          if (typeof data.authorName !== 'string' || typeof data.text !== 'string') return;
          list.push({
            id: docSnap.id,
            photoId,
            authorName: data.authorName,
            text: data.text,
            createdAt: typeof data.createdAt === 'number' ? data.createdAt : Date.now(),
          });
        });
        legacy = list;
        publish();
      },
      (err) => {
        console.warn('[LiveService] Errore sottoscrizione commenti foto:', err);
        legacyReady = true;
        if (pages > 1 && err?.code !== 'permission-denied') { onHistoryError?.(); return; }
        legacy = [];
        publish();
      }
    );
    void refresh();
    const timer = typeof window !== 'undefined' ? window.setInterval(() => { void refresh(); }, 30_000) : null;
    const onRefresh = () => { void refresh(); };
    if (typeof window !== 'undefined') {
      window.addEventListener('hounigo-photo-comment-saved', onRefresh);
      window.addEventListener('online', onRefresh);
      document.addEventListener('visibilitychange', onRefresh);
    }
    return () => {
      disposed = true;
      unsubscribe();
      if (timer !== null) window.clearInterval(timer);
      if (typeof window !== 'undefined') {
        window.removeEventListener('hounigo-photo-comment-saved', onRefresh);
        window.removeEventListener('online', onRefresh);
        document.removeEventListener('visibilitychange', onRefresh);
      }
    };
  },

  async addPhotoComment(
    tripId: string,
    photoId: string,
    authorName: string,
    text: string,
    replyTo?: LiveReplyTarget | null,
    clientMutationId?: string
  ): Promise<void> {
    if (!tripId || !photoId) throw new Error('Foto non valida.');
    const cleanAuthor = cleanString(authorName, 40);
    const cleanText = cleanString(text, 280);
    if (!cleanAuthor || !cleanText) throw new Error('Inserisci nome e commento.');
    if (/[<>]|javascript:|data:text\/html/i.test(cleanAuthor) || /[<>]|javascript:|data:text\/html/i.test(cleanText)) {
      throw new Error('Caratteri non consentiti nel commento.');
    }
    if (typeof window !== 'undefined') {
      try {
        const lastTs = Number(localStorage.getItem(`hounigo_photo_comment_ts_${tripId}_${photoId}`) || '0');
        if (lastTs > 0 && Date.now() - lastTs < 10_000) {
          throw new Error('Attendi qualche secondo prima di inviare un altro commento.');
        }
      } catch (e: any) {
        if (e?.message?.includes('Attendi')) throw e;
      }
    }

    const user = auth?.currentUser;
    const now = Date.now();
    if (user && !user.isAnonymous && !replyTo?.id) {
      const isMember = clientMutationId ? await verifyLiveDraftPublisher(tripId, user.uid)
        : (await verifyPrivilegedLivePublisher(tripId, user.uid)).isMember;
      // Keep idempotent top-level drafts on one backend. Do not retry them as guest writes.
      if (clientMutationId && !isMember) throw new Error('Permessi LIVE non verificati: invio conservato in coda.');
      if (isMember) {
        const commentRef = clientMutationId
          ? doc(db, 'live_feeds', tripId, 'updates', photoId, 'comments', clientMutationId)
          : doc(collection(db, 'live_feeds', tripId, 'updates', photoId, 'comments'));
        const payload = {
          authorName: cleanAuthor,
          text: cleanText,
          createdAt: now,
          deleted: false,
          publicSchemaVersion: 2,
        };
        if (clientMutationId) {
          if (!await createLiveDraftOnce(commentRef, payload, user.uid)) return;
        } else {
          await setDoc(commentRef, payload);
        }
        if (typeof window !== 'undefined') {
          try { localStorage.setItem(`hounigo_photo_comment_ts_${tripId}_${photoId}`, String(now)); } catch {}
        }
        void import('./pushNotificationService')
          .then(({ recordLivePushEvent }) => recordLivePushEvent({
            tripId,
            eventType: 'live_comment',
            dedupeKey: commentRef.id,
            photoId,
            authorName: cleanAuthor,
            isReply: false,
          }))
          .catch(() => {});
        return;
      }
    }

    const { LIVE_PHOTO_ORIGIN } = await import('./liveStorageService');
    if (!LIVE_PHOTO_ORIGIN) throw new Error('Commenti pubblici non disponibili.');
    const actorToken = user && !user.isAnonymous ? await user.getIdToken().catch(() => '') : '';
    if (clientMutationId) {
      if (!actorToken || !user) throw new Error('Sessione non disponibile: invio conservato in coda.');
      assertLiveDraftActor(user.uid);
    }
    const res = await fetch(`${LIVE_PHOTO_ORIGIN}/v1/live-photos/${encodeURIComponent(tripId)}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(actorToken ? { Authorization: `Bearer ${actorToken}` } : {}) },
      body: JSON.stringify({
        postId: photoId,
        authorName: cleanAuthor,
        text: cleanText,
        ...(replyTo?.id ? { replyToId: replyTo.id } : {}),
        ...(clientMutationId ? { clientMutationId } : {}),
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error || 'Impossibile inviare il commento.');
    if (typeof window !== 'undefined') {
      try { localStorage.setItem(`hounigo_photo_comment_ts_${tripId}_${photoId}`, String(now)); } catch {}
      window.dispatchEvent(new Event('hounigo-photo-comment-saved'));
    }
  },

  async deletePhotoComment(tripId: string, photoId: string, commentId: string): Promise<void> {
    const user = auth?.currentUser;
    if (!user || user.isAnonymous) throw new Error('Autenticazione richiesta per eliminare i commenti.');
    if (!tripId || !photoId || !commentId) return;
    const { isMember } = await verifyPrivilegedLivePublisher(tripId, user.uid);
    if (!isMember) throw new Error('Solo Owner e Copilota possono eliminare i commenti.');
    if (/^d1pc_[a-f0-9]{32}$/.test(commentId)) {
      const { LIVE_PHOTO_ORIGIN } = await import('./liveStorageService');
      if (!LIVE_PHOTO_ORIGIN) throw new Error('Moderazione commenti non disponibile.');
      const token = await user.getIdToken();
      const response = await fetch(`${LIVE_PHOTO_ORIGIN}/v1/live-photos/${encodeURIComponent(tripId)}/comments/moderate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ postId: photoId, commentId })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body?.error || 'Eliminazione non riuscita.');
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('hounigo-photo-comment-saved'));
      return;
    }
    const commentRef = doc(db, 'live_feeds', tripId, 'updates', photoId, 'comments', commentId);
    await updateDoc(commentRef, {
      deleted: true,
      text: '[Rimosso]',
      deletedAt: Date.now(),
      deletedBy: user.uid,
    });
  }
};

