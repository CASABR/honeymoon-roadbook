import { auth } from '../firebase';
import { liveService, getStableLivePhoto, ensureStablePhotoVisible, verifyPrivilegedLivePublisher } from './liveService';
import { uploadLivePhoto, deleteLivePhoto } from './liveStorageService';
import { TRIP_PHOTO_TITLE } from '../utils/livePhotoOrigin';
import { getTripConfig } from '../utils/tripConfig';
import { sharedCardPhotoParent, explicitLivePhotoCaption, sharedCardPhotoText, editablePhotoCaption, sharedCardText, sharedItineraryPostId } from '../utils/liveSharedCards';

type Result = { postId: string; downloadUrl: string };
type PhotoInfo = { title: string; text?: string; locationName?: string };
export type ItineraryPhotoSource = { type: string; id: string; title: string; date?: string };

/** A photo selected on an itinerary card belongs to its public Diary entry.
 * Do not refresh the chronology or overwrite the card caption just to add a photo. */
export async function publishItineraryPhotoInDiary(tripId: string, normalizedDataUrl: string, source: ItineraryPhotoSource,
  caption: string, expectedUid: string, mayContinue: () => boolean): Promise<Result> {
  const title = source.title.trim().slice(0,120);
  if (!title || !source.id) throw new Error('Tappa non identificabile.');
  const id = await sharedItineraryPostId(tripId, source.type, source.id);
  if (!mayContinue() || auth.currentUser?.uid !== expectedUid || auth.currentUser?.isAnonymous || getTripConfig()?.id !== tripId) {
    throw new Error('Sessione o viaggio cambiato. La foto resta nella tappa.');
  }
  const { isMember } = await verifyPrivilegedLivePublisher(tripId, expectedUid);
  if (!isMember || !mayContinue()) throw new Error('Solo Owner e Copilota possono pubblicare nel LIVE.');
  const { publication } = await liveService.publishSharedCardOnce(tripId,id,{title,text:sharedCardText(source.date),photoUrl:''},
    expectedUid,getTripConfig()?.title,mayContinue);
  if (publication.deleted) throw new Error('Il ricordo è stato rimosso. Usa «Ripubblica nel LIVE» dalla tappa se vuoi ripristinarlo.');
  return publishLivePhotoOnce(tripId,normalizedDataUrl,{title:TRIP_PHOTO_TITLE,text:sharedCardPhotoText(publication.id,caption)},expectedUid,mayContinue,false,true);
}
const inFlight = new Map<string, Promise<Result>>();

export async function stableLivePhotoId(normalizedDataUrl: string): Promise<string> {
  const bytes = new TextEncoder().encode(normalizedDataUrl);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return 'photo_' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

/** Explicit publication only; same normalized image shares one post per trip, including retries. */
export async function publishLivePhotoOnce(tripId: string, normalizedDataUrl: string, info: PhotoInfo,
  expectedUid: string, mayContinue: () => boolean = () => true, allowCaptionReplace = false, reuseItineraryPhoto = false): Promise<Result> {
  await auth.authStateReady?.();
  const validSession = () => Boolean(auth.currentUser && !auth.currentUser.isAnonymous
    && auth.currentUser.uid === expectedUid && getTripConfig()?.id === tripId && mayContinue());
  if (!validSession()) throw new Error('Sessione o viaggio cambiato. La foto resta sul dispositivo.');
  const { isMember } = await verifyPrivilegedLivePublisher(tripId, expectedUid);
  if (!isMember || !validSession()) throw new Error('Solo Owner e Copilota possono pubblicare nel LIVE.');
  const parentId = sharedCardPhotoParent(info.text);
  const postId = await stableLivePhotoId(parentId ? JSON.stringify([parentId, normalizedDataUrl]) : normalizedDataUrl);
  const key = JSON.stringify([tripId, expectedUid, postId]);
  const pending = inFlight.get(key);
  if (pending) return pending;
  const work = (async () => {
    const existing = await getStableLivePhoto(tripId, postId);
    if (!validSession()) throw new Error('Pubblicazione annullata.');
    if (existing) {
      if (existing.deleted || !existing.photoUrl) throw new Error('Foto già rimossa dal LIVE.');
      await ensureStablePhotoVisible(tripId, existing.photoUrl, postId);
      if (!validSession()) throw new Error('Pubblicazione annullata.');
      if (!parentId && explicitLivePhotoCaption(info.text)) await liveService.updateStandalonePhotoCaption(tripId, postId, info.text!, allowCaptionReplace);
      if (parentId && reuseItineraryPhoto && editablePhotoCaption(info.text)) {
        await liveService.attachExistingLivePhoto(tripId,parentId,postId,existing.photoUrl,editablePhotoCaption(info.text),validSession);
      }
      return { postId, downloadUrl: existing.photoUrl };
    }
    if (parentId && reuseItineraryPhoto) {
      // Only a byte-identical, previously published itinerary photo can be adopted.
      // Never pick a photo by title, timestamp or proximity to a stop.
      const standaloneId = await stableLivePhotoId(normalizedDataUrl);
      const standalone = await getStableLivePhoto(tripId,standaloneId);
      if (!validSession()) throw new Error('Pubblicazione annullata.');
      if (standalone?.deleted) throw new Error('Questa foto è stata rimossa dal LIVE; non viene ripubblicata automaticamente.');
      if (standalone?.photoUrl && (standalone.title === TRIP_PHOTO_TITLE || sharedCardPhotoParent(standalone.text) === parentId)) {
        await ensureStablePhotoVisible(tripId,standalone.photoUrl,standaloneId);
        if (!validSession()) throw new Error('Pubblicazione annullata.');
        await liveService.attachExistingLivePhoto(tripId,parentId,standaloneId,standalone.photoUrl,editablePhotoCaption(info.text),validSession);
        return {postId:standaloneId,downloadUrl:standalone.photoUrl};
      }
      if (standalone?.photoUrl) throw new Error('Questa foto è già nel LIVE. Per non duplicarla, collegala da Diario → Azioni → Scegli una foto già nel LIVE.');
    }
    const uploaded = await uploadLivePhoto(tripId, normalizedDataUrl, postId, expectedUid);
    if (!validSession()) {
      if (auth.currentUser?.uid === expectedUid) await deleteLivePhoto(tripId, uploaded.downloadUrl).catch(() => {});
      throw new Error('Pubblicazione annullata o sessione cambiata.');
    }
    await liveService.publishToLive(tripId, { ...info, photoUrl: uploaded.downloadUrl }, {}, postId);
    const published = await getStableLivePhoto(tripId, postId);
    if (!published || published.deleted || !published.photoUrl) throw new Error('Pubblicazione non confermata.');
    if (!validSession()) throw new Error('Pubblicazione annullata.');
    if (!parentId && explicitLivePhotoCaption(info.text) && published.text !== info.text) await liveService.updateStandalonePhotoCaption(tripId, postId, info.text!, allowCaptionReplace);
    return { postId, downloadUrl: published.photoUrl };
  })();
  inFlight.set(key, work);
  try { return await work; } finally { if (inFlight.get(key) === work) inFlight.delete(key); }
}
