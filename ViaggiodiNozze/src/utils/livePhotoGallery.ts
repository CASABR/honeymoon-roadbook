import type { LiveGalleryPhotoItem } from '../views/altro/LiveEditorialExperience';

export const LIVE_PHOTO_GALLERY_KEY = 'hounigo_live_gallery';
export const LIVE_PHOTO_STAGED_EVENT = 'hounigo_live_photo_staged';

export function readLivePhotoGallery(): LiveGalleryPhotoItem[] {
  const photos = JSON.parse(localStorage.getItem(LIVE_PHOTO_GALLERY_KEY) || '[]');
  if (!Array.isArray(photos)) throw new Error('Galleria locale non leggibile. Nessuna foto esistente è stata modificata.');
  return photos;
}

export function sameLocalLivePhoto(photo: LiveGalleryPhotoItem, other: LiveGalleryPhotoItem): boolean {
  return photo.id === other.id && photo.tripId === other.tripId && photo.userId === other.userId;
}

export function stageLiveGalleryPhoto(photo: LiveGalleryPhotoItem): LiveGalleryPhotoItem[] {
  const next = [photo, ...readLivePhotoGallery().filter(item => !sameLocalLivePhoto(photo, item))];
  const pending = next.filter(item => item.pendingSync === true);
  // Never make room for a new upload by evicting an unpublished photo.
  if (pending.length > 12 || JSON.stringify(pending).length > 1_800_000) {
    throw new Error('Foto non salvata sul dispositivo: coda piena. Le foto già in attesa sono al sicuro.');
  }
  try {
    localStorage.setItem(LIVE_PHOTO_GALLERY_KEY, JSON.stringify(next));
  } catch {
    throw new Error('Foto non salvata sul dispositivo: spazio esaurito. La selezione resta aperta.');
  }
  return next;
}

export function confirmLiveGalleryPhoto(photo: LiveGalleryPhotoItem, result: { postId: string; downloadUrl: string }): LiveGalleryPhotoItem[] {
  const photos = readLivePhotoGallery();
  const next = photos.map(item => sameLocalLivePhoto(photo, item) && item.pendingSync === true
    ? { ...item, url: result.downloadUrl, liveUpdateId: result.postId, isCustom: false, pendingSync: false } : item);
  localStorage.setItem(LIVE_PHOTO_GALLERY_KEY, JSON.stringify(next));
  return next;
}

/** Keep the original bytes available privately, while stopping retries to a removed card. */
export function blockQueuedLiveGalleryPhoto(photo: LiveGalleryPhotoItem, reason: 'card_unavailable'): LiveGalleryPhotoItem[] {
  const next = readLivePhotoGallery().map(item => sameLocalLivePhoto(photo, item) && item.pendingSync === true
    ? { ...item, syncBlockedReason: reason } : item);
  localStorage.setItem(LIVE_PHOTO_GALLERY_KEY, JSON.stringify(next));
  return next;
}
