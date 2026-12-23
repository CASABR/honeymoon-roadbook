import { auth } from '../firebase';
import { getActiveTripId } from '../storage/indexedDB';
import { getPendingMutations, getPendingConflictBackups } from '../storage/localMutationQueue';
import { getActiveSyncService, getLastSyncError, isTrip0000CloudWriteAllowed } from '../storage/syncService';
import { isCloudAuthorized } from './useAuthIdentity';
import { loadLiveOfflineQueue } from './liveOfflineQueue';
import { readLivePhotoGallery } from './livePhotoGallery';

export interface LogoutScope { tripId: string; uid: string }
export type LogoutSafety = { ok: true; scope: LogoutScope } | { ok: false; message: string };

type Dependencies = {
  identity: () => { tripId: string; uid: string | null; online: boolean; authorized: boolean };
  pending: (tripId: string) => Promise<number>;
  conflicts: (tripId: string) => Promise<number>;
  liveDrafts: (tripId: string) => number;
  livePhotos: (tripId: string) => number;
  syncUncertain: (tripId: string) => boolean;
};

const defaultDependencies: Dependencies = {
  identity: () => ({ tripId: getActiveTripId(), uid: auth?.currentUser?.uid || null,
    online: typeof navigator !== 'undefined' && navigator.onLine, authorized: isCloudAuthorized() }),
  pending: async tripId => {
    if (typeof indexedDB === 'undefined') throw new Error('Pending storage not available');
    // Count only this trip, or an unscoped record whose safety cannot be established.
    return (await getPendingMutations()).filter(item => !item?.tripId || item.tripId === tripId).length;
  },
  conflicts: async tripId => (await getPendingConflictBackups(tripId)).length,
  liveDrafts: tripId => loadLiveOfflineQueue(tripId, true).length,
  livePhotos: tripId => {
    const photos = readLivePhotoGallery();
    if (photos.some(photo => !photo || typeof photo.id !== 'string')) throw new Error('Uncertain gallery storage');
    return photos.filter(photo => photo.pendingSync === true && (!photo.tripId || photo.tripId === tripId)).length;
  },
  syncUncertain: tripId => {
    const sync = getActiveSyncService();
    return !sync || sync.getTripId() !== tripId || Boolean(sync.getPendingFullSync(tripId)) ||
      Boolean(getLastSyncError(tripId)) || (tripId === '0000' && !isTrip0000CloudWriteAllowed());
  }
};

const sameScope = (identity: ReturnType<Dependencies['identity']>, scope: LogoutScope) =>
  identity.tripId === scope.tripId && identity.uid === scope.uid && identity.online && identity.authorized;

/** A logout that clears local data is only offered after a successful read of
 * every pending queue and a stable, connected authorized trip session.
 * A storage error is not proof that the queues are empty. No data is changed. */
export async function checkTripLogoutSafety(expected?: LogoutScope, deps = defaultDependencies): Promise<LogoutSafety> {
  try {
    const identity = deps.identity();
    if (!identity.online || !identity.authorized || !identity.uid || !identity.tripId) {
      return {ok:false, message:'Prima di uscire, collegati e verifica la sincronizzazione in Account. I dati locali restano al sicuro.'};
    }
    const scope = {tripId: identity.tripId, uid: identity.uid};
    if (expected && !sameScope(identity, expected)) {
      return {ok:false, message:'Il viaggio o l’account è cambiato. Nessun dato locale eliminato.'};
    }
    const [pending, conflicts] = await Promise.all([deps.pending(scope.tripId), deps.conflicts(scope.tripId)]);
    const drafts = deps.liveDrafts(scope.tripId);
    const photos = deps.livePhotos(scope.tripId);
    if (!sameScope(deps.identity(), scope)) return {ok:false, message:'Il viaggio o l’account è cambiato. Nessun dato locale eliminato.'};
    if (pending || conflicts || drafts || photos) {
      return {ok:false, message:'Hai modifiche, foto o messaggi in attesa. Sincronizzali o risolvi i conflitti prima di uscire.'};
    }
    if (deps.syncUncertain(scope.tripId)) {
      return {ok:false, message:'Sincronizzazione non ancora confermata. Riprova quando è terminata: niente è stato cancellato.'};
    }
    return {ok:true, scope};
  } catch {
    return {ok:false, message:'Non riesco a controllare i dati offline. Per sicurezza non li cancello.'};
  }
}
