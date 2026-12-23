import { collection, doc, onSnapshot, setDoc, writeBatch, query, where, getDocFromServer, runTransaction, snapshotEqual, type DocumentSnapshot } from 'firebase/firestore';
import { auth, db } from '../firebase';
import type { PrivateCredentials } from '../types';
import { STORES, idbPut, idbPutExistingAtRevision, idbCommitRemoteTombstone, idbRestoreAfterDeleteConflict, idbClearTombstoneAtRevision, idbDelete, idbGetAll, idbGet, type StoreName } from './indexedDB';
import { notifyDataChanged } from './storageService';
import { normalizeTimestamp } from '../utils/tripDates';
import { isCloudAuthorized, isTripAuthRevoked, getAuthoritativeCloudRole } from '../utils/useAuthIdentity';
import { getTripConfig } from '../utils/tripConfig';
import { describeCollaborationFields, recordPushMutation, recordPushSyncDiagnostic, syncPushRemindersFromStorage } from '../services/pushNotificationService';
import {
  splitEntitySecurityData,
  mergeEntitySecurityData,
  getVaultDocId,
  normalizeEntityType,
  sanitizePublicDocument,
  stampPublicDocument,
  classifyLegacyRecord
} from '../utils/securityDataSplitter';
import {
  savePendingMutation,
  removePendingMutation,
  getPendingMutations,
  hasPendingMutation,
  normalizeQueueEntityType,
  saveConflictBackup,
  getConflictBackups,
  updateConflictStatus,
  getConflictBackupById,
  type PendingMutation
} from './localMutationQueue';

const isBlockingConflict = (c: { status?: string; conflictType?: string } | null | undefined): boolean =>
  Boolean(c && c.status === 'pending_review' && c.conflictType !== 'local_only_record' && c.conflictType !== 'private_cache_copy');

const AUTO_SYNC_COOLDOWN_MS = 10 * 60 * 1000;
const INITIAL_ROLE_DEFER_MS = 1500;
const QUOTA_BACKOFF_BASE_MS = 30_000;
const QUOTA_BACKOFF_MAX_MS = 15 * 60 * 1000;
const BUDGET_SYNC_STORES = new Set<StoreName>([STORES.SPESE, STORES.TRASPORTI, STORES.ALLOGGI, STORES.ATTIVITA, STORES.RISTORANTI, STORES.SHOPPING, STORES.NOTE]);
const OPERATIONAL_ENTITIES_WITH_VAULT = new Set([
  'alloggio', 'trasporto', 'attivita', 'tappa', 'ristorante', 'shopping', 'documento'
]);

/** Rileva errori di quota o rate-limit Firestore (429 / resource-exhausted). */
export function isFirestoreQuotaError(error: unknown): boolean {
  const candidate = error as { code?: unknown; status?: unknown; message?: unknown } | null;
  if (!candidate) return false;
  const code = typeof candidate.code === 'string' ? candidate.code.toLowerCase() : '';
  if (code === 'resource-exhausted' || Number(candidate.status) === 429) return true;
  const msg = typeof candidate.message === 'string' ? candidate.message : String(error || '');
  return /resource[-_ ]exhausted|quota exceeded|too many requests|\b429\b/i.test(msg);
}

export interface PreActivationSyncReportItem {
  id: string;
  entityType: string;
  action: 'save' | 'delete';
  timestamp: number;
  previewTitle?: string;
  hasPotentialConflict: boolean;
  conflictReason?: string;
  isAlreadySynchronized?: boolean;
  schemaSummary?: {
    fieldNames: string[];
    fieldTypes: Record<string, string>;
    publicKeys: string[];
    privateKeys: string[];
    publicSchemaVersion: number;
    hasPrivateCredentials: boolean;
  };
}

export interface ConflictReportItem {
  id: string;
  tripId: string;
  entityType: string;
  dataId: string;
  previewTitle?: string;
  conflictType: string;
  status: string;
  savedAt: number;
  serverUpdated?: number;
  localUpdated?: number;
  isEquivalent: boolean;
  differences: Array<{ field: string; localVal: any; remoteVal: any }>;
}

export type UserFriendlySyncStatus =
  | 'Sincronizzazione attiva'
  | 'Modifiche in attesa'
  | 'Nessuna connessione'
  | 'Conflitto da verificare'
  | 'Errore di sincronizzazione'
  | 'In attesa di attivazione';

const lastSyncErrorsByTrip = new Map<string, string>();
const lastSyncTimestampsByTrip = new Map<string, number>();

export function getLastSyncTimestamp(tripId: string): number | null {
  const mem = lastSyncTimestampsByTrip.get(tripId);
  if (mem) return mem;
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(`hounigo_last_sync_at_${tripId}`);
      const parsed = Number(raw);
      if (parsed > 0) return parsed;
    } catch {}
  }
  return null;
}

export interface LastSyncFailureDetails {
  entityType?: string;
  dataId?: string;
  phase: 'batch_credentials_public' | 'public_document' | 'tombstone_setting' | 'remote_check' | 'generic';
  errorMessage: string;
  isPermissionError: boolean;
  batchIndistinguishable?: boolean;
}

const lastSyncFailuresByTrip = new Map<string, LastSyncFailureDetails>();

export function setLastSyncFailure(tripId: string, failure: LastSyncFailureDetails | null): void {
  if (!failure) {
    lastSyncFailuresByTrip.delete(tripId);
  } else {
    lastSyncFailuresByTrip.set(tripId, failure);
  }
  invalidateSyncReportCache();
}

export function getLastSyncFailure(tripId: string): LastSyncFailureDetails | null {
  return lastSyncFailuresByTrip.get(tripId) || null;
}

export function setLastSyncTimestamp(tripId: string, ts: number = Date.now()): void {
  lastSyncTimestampsByTrip.set(tripId, ts);
  lastSyncErrorsByTrip.delete(tripId);
  lastSyncFailuresByTrip.delete(tripId);
  invalidateSyncReportCache();
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(`hounigo_last_sync_at_${tripId}`, String(ts));
    } catch {}
  }
}

export function getLastSyncError(tripId: string): string | null {
  return lastSyncErrorsByTrip.get(tripId) || null;
}

export function setLastSyncError(tripId: string, errMessage: string | null): void {
  if (!errMessage) {
    lastSyncErrorsByTrip.delete(tripId);
    lastSyncFailuresByTrip.delete(tripId);
  } else {
    lastSyncErrorsByTrip.set(tripId, errMessage);
  }
  invalidateSyncReportCache();
}

export interface PreActivationSyncReport {
  tripId: string;
  tripTitle?: string;
  isCloudWriteAllowed: boolean;
  isQueueFlushAuthorized: boolean;
  pendingCount: number;
  pendingByType: Record<string, number>;
  conflictsCount: number;
  conflictsByType: Record<string, number>;
  archivedLocalOnlyCount?: number;
  isOnline?: boolean;
  lastSyncAt?: number | null;
  lastSyncError?: string | null;
  lastSyncFailure?: LastSyncFailureDetails | null;
  userFriendlyStatus?: UserFriendlySyncStatus;
  hasActiveErrors?: boolean;
  items: PreActivationSyncReportItem[];
  conflictItems: ConflictReportItem[];
}

export function isTrip0000CloudWriteAllowed(): boolean {
  if (typeof localStorage === 'undefined') return false;
  return localStorage.getItem('hounigo_allow_cloud_write_0000') === 'true';
}

export function allowCloudWriteForTrip0000(allow: boolean = true): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem('hounigo_allow_cloud_write_0000', allow ? 'true' : 'false');
    localStorage.setItem('hounigo_allow_queue_flush_0000', allow ? 'true' : 'false');
  }
  invalidateSyncReportCache();
}

export function isQueueFlushAllowedForTrip0000(): boolean {
  return isTrip0000CloudWriteAllowed();
}

export function allowQueueFlushForTrip0000(allow: boolean = true): void {
  allowCloudWriteForTrip0000(allow);
}

export interface NormalizedCoordinates {
  lat: number;
  lng: number;
}

export function extractNormalizedCoordinates(val: any): NormalizedCoordinates | null {
  if (!val || typeof val !== 'object') return null;
  const rawLat = val.lat ?? val.latitude;
  const rawLng = val.lng ?? val.longitude ?? val.lon;

  if (rawLat === undefined || rawLat === null || rawLng === undefined || rawLng === null) {
    return null;
  }

  const lat = typeof rawLat === 'number' ? rawLat : parseFloat(String(rawLat));
  const lng = typeof rawLng === 'number' ? rawLng : parseFloat(String(rawLng));

  if (isNaN(lat) || isNaN(lng)) return null;

  return { lat, lng };
}

export function areCoordinatesEquivalent(coordA: any, coordB: any, epsilon = 0.00001): boolean {
  const normA = extractNormalizedCoordinates(coordA);
  const normB = extractNormalizedCoordinates(coordB);

  // Se entrambi non hanno coordinate valide, sono considerati equivalenti (nessuna discrepanza)
  if (!normA && !normB) return true;
  // Se uno ce l'ha e l'altro no, non sono equivalenti
  if (!normA || !normB) return false;

  return Math.abs(normA.lat - normB.lat) < epsilon && Math.abs(normA.lng - normB.lng) < epsilon;
}

export function formatCoordinateForDisplay(coord: any): string {
  const norm = extractNormalizedCoordinates(coord);
  if (!norm) return typeof coord === 'object' && coord !== null ? JSON.stringify(coord) : String(coord ?? '(non impostate)');
  return `Lat ${norm.lat.toFixed(5)}, Lng ${norm.lng.toFixed(5)}`;
}

export function deepEqualIgnoreKeyOrder(a: any, b: any): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;

  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqualIgnoreKeyOrder(a[i], b[i])) return false;
    }
    return true;
  }

  // Se l'oggetto rappresenta una coordinata geografica, confronta strutturalmente con tolleranza
  const normA = extractNormalizedCoordinates(a);
  const normB = extractNormalizedCoordinates(b);
  if (normA && normB) {
    return areCoordinatesEquivalent(a, b);
  }

  const keysA = Object.keys(a).filter(k => a[k] !== undefined);
  const keysB = Object.keys(b).filter(k => b[k] !== undefined);
  if (keysA.length !== keysB.length) return false;

  for (const k of keysA) {
    if (!deepEqualIgnoreKeyOrder(a[k], b[k])) return false;
  }
  return true;
}

export function compareCandidateWithRemote(
  normType: string,
  tripId: string,
  localData: any,
  remoteData: any
): { isEquivalent: boolean; differences: Array<{ field: string; localVal: any; remoteVal: any }> } {
  if (!localData || !remoteData) {
    return { isEquivalent: false, differences: [{ field: '_root', localVal: localData, remoteVal: remoteData }] };
  }

  const isOperationalWithCreds = OPERATIONAL_ENTITIES_WITH_VAULT.has(normType);
  const { publicDoc: candidatePublic } = isOperationalWithCreds
    ? splitEntitySecurityData(normType as any, tripId, localData)
    : { publicDoc: localData };

  const differences: Array<{ field: string; localVal: any; remoteVal: any }> = [];
  const ignoredKeys = new Set(['updatedAt', 'lastSanitizedAt', 'lastMigratedAt', 'createdAt', 'publicSchemaVersion', 'pending', 'baseUpdatedAt', 'updatedBy']);

  let localPayload: any = candidatePublic;
  let remotePayload: any = remoteData;
  if (normType === 'settings' || normType === 'setting') {
    if (localPayload && typeof localPayload === 'object' && localPayload.value && typeof localPayload.value === 'object') {
      localPayload = { id: localPayload.id, ...localPayload.value };
    }
    if (remotePayload && typeof remotePayload === 'object' && remotePayload.value && typeof remotePayload.value === 'object') {
      remotePayload = { id: remotePayload.id, ...remotePayload.value };
    }
    const isLocalTombstone = (typeof localPayload?.id === 'string' && localPayload.id.startsWith('tombstone_')) || Boolean(localPayload?.deletedId || localPayload?.deletedAt);
    const isRemoteTombstone = (typeof remotePayload?.id === 'string' && remotePayload.id.startsWith('tombstone_')) || Boolean(remotePayload?.deletedId || remotePayload?.deletedAt || remotePayload?.timestamp);
    if (isLocalTombstone && isRemoteTombstone) {
      if (!localPayload.id || !remotePayload.id || localPayload.id === remotePayload.id) {
        return { isEquivalent: true, differences: [] };
      }
    }
  }

  for (const [k, v] of Object.entries(localPayload)) {
    if (ignoredKeys.has(k)) continue;
    if (v === undefined) continue;

    const rv = remotePayload[k];
    if (rv === undefined) {
      if (v === '' || (Array.isArray(v) && v.length === 0) || v === false) continue;
      if (k === 'id' && (normType === 'settings' || normType === 'setting')) continue;
      differences.push({
        field: k,
        localVal: typeof v === 'object' && v !== null ? JSON.stringify(v) : v,
        remoteVal: '(non impostato)'
      });
      continue;
    }

    // Gestione specifica campi coordinate geografiche
    const isCoordKey = k === 'coordinate' || k === 'coordinates' || k === 'dropoffCoordinate' ||
      (typeof v === 'object' && v !== null && ('lat' in v || 'latitude' in v) && ('lng' in v || 'longitude' in v || 'lon' in v));

    if (isCoordKey) {
      if (areCoordinatesEquivalent(v, rv)) {
        continue;
      }
      differences.push({
        field: k,
        localVal: formatCoordinateForDisplay(v),
        remoteVal: formatCoordinateForDisplay(rv)
      });
      continue;
    }

    if (typeof v === 'object' && v !== null) {
      if (!deepEqualIgnoreKeyOrder(v, rv)) {
        differences.push({
          field: k,
          localVal: JSON.stringify(v),
          remoteVal: typeof rv === 'object' && rv !== null ? JSON.stringify(rv) : String(rv)
        });
      }
    } else if (v !== rv) {
      if ((k === 'orario' || k === 'time') && String(v).trim() === String(rv).trim()) continue;
      if (typeof v === 'number' && typeof rv === 'string' && String(v) === rv.trim()) continue;
      if (typeof v === 'string' && typeof rv === 'number' && v.trim() === String(rv)) continue;

      differences.push({ field: k, localVal: v, remoteVal: rv });
    }
  }

  return { isEquivalent: differences.length === 0, differences };
}

interface SyncReportCacheEntry {
  tripId: string;
  report: PreActivationSyncReport;
  timestamp: number;
}

let syncReportCache: SyncReportCacheEntry | null = null;
let inFlightSyncReportPromise: Promise<PreActivationSyncReport> | null = null;
let inFlightSyncReportTripId: string | null = null;

export function invalidateSyncReportCache(): void {
  syncReportCache = null;
  inFlightSyncReportPromise = null;
  inFlightSyncReportTripId = null;
}

export async function getPreActivationSyncReport(
  tripId: string,
  options: { forceFresh?: boolean } = {}
): Promise<PreActivationSyncReport> {
  const now = Date.now();
  if (!options.forceFresh && syncReportCache && syncReportCache.tripId === tripId && (now - syncReportCache.timestamp < 3500)) {
    return syncReportCache.report;
  }
  if (!options.forceFresh && inFlightSyncReportPromise && inFlightSyncReportTripId === tripId) {
    return inFlightSyncReportPromise;
  }

  const runCalculation = async (): Promise<PreActivationSyncReport> => {
    const isAllowed = tripId === '0000' ? isTrip0000CloudWriteAllowed() : true;
    const queue = await getPendingMutations(tripId);
    const allConflictBackups = await getConflictBackups(tripId);
    const pendingConflicts = allConflictBackups.filter(isBlockingConflict);

    const pendingByType: Record<string, number> = {};
    const conflictsByType: Record<string, number> = {};
    const conflictItems: ConflictReportItem[] = [];

    // Parallelizza la verifica dei conflitti pendenti (riduce drasticamente latenza su mobile)
    const processedConflicts = await Promise.all(
      pendingConflicts.map(async (c) => {
        const cNormType = normalizeQueueEntityType(c.entityType);
        if(c.conflictType==='local_delete_vs_remote_edit'){
          const remote=c.serverData?.record;
          return {conflictType:c.conflictType,item:{id:c.id,tripId:c.tripId,entityType:cNormType,dataId:c.dataId,
            previewTitle:String(remote?.title||remote?.titolo||remote?.name||remote?.nome||c.dataId).slice(0,45),
            conflictType:c.conflictType,status:c.status,savedAt:c.savedAt,localUpdated:c.localUpdated,serverUpdated:c.serverUpdated,
            isEquivalent:false,differences:[]}};
        }
        let isEquivalent = false;
        let differences: Array<{ field: string; localVal: any; remoteVal: any }> = [];
        let checkedRemote = false;

        if (typeof navigator !== 'undefined' && navigator.onLine && db) {
          try {
            const { doc, getDoc } = await import('firebase/firestore');
            const remoteDocRef = doc(db, 'trips', tripId, cNormType, c.dataId);
            const remoteSnap = await getDoc(remoteDocRef).catch(() => null);
            if (remoteSnap && remoteSnap.exists()) {
              const remoteData = remoteSnap.data();
              const comp = compareCandidateWithRemote(cNormType, tripId, c.localData, remoteData);
              isEquivalent = comp.isEquivalent;
              differences = comp.differences;
              checkedRemote = true;
            }
          } catch {}
        }
        if (!checkedRemote && c.serverData) {
          const comp = compareCandidateWithRemote(cNormType, tripId, c.localData, c.serverData);
          isEquivalent = comp.isEquivalent;
          differences = comp.differences;
        }

        if (isEquivalent && (cNormType === 'settings' || cNormType === 'setting') && typeof c.dataId === 'string' && c.dataId.startsWith('tombstone_')) {
          await updateConflictStatus(c.id, 'resolved_already_synced', 'Tombstone già allineato').catch(() => {});
          return null;
        }

        const rawTitle = c.localData?.titolo || c.localData?.title || c.localData?.nome || c.localData?.name || '';
        const previewTitle = typeof rawTitle === 'string' && rawTitle.trim().length > 0
          ? (rawTitle.length > 45 ? rawTitle.substring(0, 45) + '…' : rawTitle)
          : c.dataId;

        return {
          conflictType: c.conflictType,
          item: {
            id: c.id,
            tripId: c.tripId,
            entityType: cNormType,
            dataId: c.dataId,
            previewTitle,
            conflictType: c.conflictType,
            status: c.status,
            savedAt: c.savedAt,
            serverUpdated: c.serverUpdated,
            localUpdated: c.localUpdated,
            isEquivalent,
            differences
          }
        };
      })
    );

    for (const res of processedConflicts) {
      if (!res) continue;
      conflictsByType[res.conflictType] = (conflictsByType[res.conflictType] || 0) + 1;
      conflictItems.push(res.item);
    }

    // Parallelizza il controllo preliminare elementi in coda
    const processedQueue = await Promise.all(
      queue.map(async (q) => {
        const normType = normalizeQueueEntityType(q.entityType);
        let hasPotentialConflict = false;
        let conflictReason: string | undefined;
        let isAlreadySynchronized = false;

        const dataId = q.data?.id;
        if (dataId) {
          const tombstoneKey = `tombstone_${normType}_${dataId}`;
          const tombstoneSetting = await idbGet<any>(STORES.SETTINGS, tombstoneKey, tripId).catch(() => null);
          if (tombstoneSetting && tombstoneSetting.value) {
            hasPotentialConflict = true;
            conflictReason = 'remote_tombstone_present';
          }
        }

        const rawTitle = q.data?.titolo || q.data?.title || q.data?.nome || q.data?.name || q.data?.label || '';
        const previewTitle = typeof rawTitle === 'string' && rawTitle.trim().length > 0
          ? (rawTitle.length > 45 ? rawTitle.substring(0, 45) + '…' : rawTitle)
          : (dataId || q.id);

        // Controllo preventivo versioni remote sul cloud in sola lettura (se online)
        if (dataId && !hasPotentialConflict && typeof navigator !== 'undefined' && navigator.onLine && db) {
          try {
            const { doc, getDoc } = await import('firebase/firestore');
            const remoteDocRef = doc(db, 'trips', tripId, normType, dataId);
            const remoteSnap = await getDoc(remoteDocRef).catch(() => null);
            if (remoteSnap && remoteSnap.exists()) {
              const remoteData = remoteSnap.data();
              const remoteUpdated = normalizeTimestamp(
                remoteData?.updatedAt || remoteData?.deletedAt || remoteData?.timestamp ||
                remoteData?.value?.deletedAt || remoteData?.value?.timestamp || remoteData?.value?.updatedAt
              );
              const localUpdated = normalizeTimestamp(
                q.data?.updatedAt || q.data?.deletedAt || q.data?.timestamp ||
                q.data?.value?.deletedAt || q.data?.value?.timestamp || q.data?.value?.updatedAt || q.timestamp
              );

              const { isEquivalent } = compareCandidateWithRemote(normType, tripId, q.data, remoteData);
              if (isEquivalent) {
                isAlreadySynchronized = true;
                hasPotentialConflict = false;
                conflictReason = undefined;

                // REQUISITO 8: Rimuovi dalla coda un tombstone già sincronizzato soltanto dopo verifica affidabile dell'equivalenza remota
                if (normType === 'settings' || normType === 'setting' || (typeof dataId === 'string' && dataId.startsWith('tombstone_'))) {
                  await removePendingMutation(tripId, q.entityType, dataId).catch(() => {});
                  await removePendingMutation(tripId, normType, dataId).catch(() => {});
                  const activeConflicts = await getConflictBackups(tripId).catch(() => []);
                  for (const c of activeConflicts) {
                    if (c.dataId === dataId && isBlockingConflict(c)) {
                      await updateConflictStatus(c.id, 'resolved_already_synced', 'Tombstone già allineato').catch(() => {});
                    }
                  }
                  return null;
                }
              } else if (remoteUpdated <= 0 || localUpdated <= 0) {
                hasPotentialConflict = true;
                conflictReason = 'unreliable_timestamp_conflict';
              } else if (remoteUpdated > localUpdated) {
                hasPotentialConflict = true;
                conflictReason = 'server_newer';
              }
            } else if (q.action === 'delete') {
              const tsDocRef = doc(db, 'trips', tripId, 'settings', `tombstone_${normType}_${dataId}`);
              const tsSnap = await getDoc(tsDocRef).catch(() => null);
              if (tsSnap && tsSnap.exists()) {
                await removePendingMutation(tripId, q.entityType, dataId).catch(() => {});
                await removePendingMutation(tripId, normType, dataId).catch(() => {});
                return null;
              }
            }
          } catch {
            // Nessun blocco diagnostico in sola lettura se la connessione è instabile
          }
        }

        let schemaSummary: PreActivationSyncReportItem['schemaSummary'];
        if (q.data && typeof q.data === 'object') {
          const isOperationalWithCreds = OPERATIONAL_ENTITIES_WITH_VAULT.has(normType);
          const split = isOperationalWithCreds
            ? splitEntitySecurityData(normType as any, tripId, q.data)
            : { publicDoc: q.data, privateCredentialsDoc: null };

          const fieldTypes: Record<string, string> = {};
          for (const [k, v] of Object.entries(q.data)) {
            fieldTypes[k] = Array.isArray(v)
              ? `array[${v.length}]`
              : v === null
              ? 'null'
              : typeof v;
          }

          schemaSummary = {
            fieldNames: Object.keys(q.data).sort(),
            fieldTypes,
            publicKeys: Object.keys(split.publicDoc || {}).sort(),
            privateKeys: split.privateCredentialsDoc ? Object.keys(split.privateCredentialsDoc).sort() : [],
            publicSchemaVersion: typeof split.publicDoc?.publicSchemaVersion === 'number' ? split.publicDoc.publicSchemaVersion : 0,
            hasPrivateCredentials: Boolean(split.publicDoc?.hasPrivateCredentials)
          };
        }

        return {
          normType,
          item: {
            id: dataId || q.id,
            entityType: normType,
            action: q.action,
            timestamp: q.timestamp,
            previewTitle,
            hasPotentialConflict,
            conflictReason,
            isAlreadySynchronized,
            schemaSummary
          }
        };
      })
    );

    const items: PreActivationSyncReport['items'] = [];
    for (const res of processedQueue) {
      if (!res) continue;
      pendingByType[res.normType] = (pendingByType[res.normType] || 0) + 1;
      items.push(res.item);
    }

    const currentConfig = getTripConfig();
    const tripTitle = currentConfig?.id === tripId
      ? (currentConfig?.title || (tripId === '0000' ? 'Viaggio di Nozze (0000)' : `Viaggio ${tripId}`))
      : (tripId === '0000' ? 'Viaggio di Nozze (0000)' : `Viaggio ${tripId}`);
    const archivedLocalOnlyCount = allConflictBackups.filter(c => c.conflictType === 'local_only_record' || c.status === 'archived_local_only').length;
    const isOnline = typeof navigator === 'undefined' ? true : Boolean(navigator.onLine);
    const lastSyncAt = getLastSyncTimestamp(tripId);
    const lastSyncError = getLastSyncError(tripId);
    const lastSyncFailure = getLastSyncFailure(tripId);
    const hasUnresolvedConflict = conflictItems.length > 0 || items.some(i => i.hasPotentialConflict && !i.isAlreadySynchronized);

    let userFriendlyStatus: UserFriendlySyncStatus = 'Sincronizzazione attiva';
    if (!isOnline) {
      userFriendlyStatus = 'Nessuna connessione';
    } else if (hasUnresolvedConflict) {
      userFriendlyStatus = 'Conflitto da verificare';
    } else if (lastSyncError) {
      userFriendlyStatus = 'Errore di sincronizzazione';
    } else if (!isAllowed) {
      userFriendlyStatus = 'In attesa di attivazione';
    } else if (items.length > 0) {
      userFriendlyStatus = 'Modifiche in attesa';
    } else {
      userFriendlyStatus = 'Sincronizzazione attiva';
    }

    const hasActiveErrors = !isOnline || hasUnresolvedConflict || Boolean(lastSyncError);

    const finalReport: PreActivationSyncReport = {
      tripId,
      tripTitle,
      isCloudWriteAllowed: isAllowed,
      isQueueFlushAuthorized: isAllowed,
      pendingCount: items.length,
      pendingByType,
      conflictsCount: conflictItems.length,
      conflictsByType,
      archivedLocalOnlyCount,
      isOnline,
      lastSyncAt,
      lastSyncError,
      lastSyncFailure,
      userFriendlyStatus,
      hasActiveErrors,
      items,
      conflictItems
    };

    syncReportCache = { tripId, report: finalReport, timestamp: Date.now() };
    return finalReport;
  };

  inFlightSyncReportTripId = tripId;
  inFlightSyncReportPromise = runCalculation().finally(() => {
    inFlightSyncReportPromise = null;
    inFlightSyncReportTripId = null;
  });

  return inFlightSyncReportPromise;
}

let activeSyncService: SyncService | null = null;

export function getActiveSyncService(): SyncService | null {
  return activeSyncService;
}

export async function executeControlledReconciliation(tripId: string): Promise<{
  success: boolean;
  pushedCount: number;
  remainingCount: number;
  conflictsCount: number;
  errors: string[];
}> {
  // 1. Controllo revoca autorizzazioni
  if (isTripAuthRevoked(tripId)) {
    throw new Error('Operazione bloccata: autorizzazioni per il viaggio revocate.');
  }

  // 2. Controllo identità Owner verificata (nessun bypass o elevazione)
  const user = auth?.currentUser;
  const config = getTripConfig();
  if (config?.id && config.id !== tripId) throw new Error('Viaggio non attivo.');
  const authRole = getAuthoritativeCloudRole();
  const isOwnerUid = Boolean(user && !user.isAnonymous && config?.ownerUid && user.uid === config.ownerUid);
  const isOwnerRole = authRole === 'owner';

  if (!user || user.isAnonymous || (!isOwnerRole && !isOwnerUid)) {
    throw new Error('Operazione bloccata: riconciliazione consentita esclusivamente all\'Owner verificato del viaggio.');
  }

  // 3. Controllo connessione di rete
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Operazione bloccata: dispositivo offline, impossibile verificare le versioni remote.');
  }

  // 4. Controllo conflitti attivi pendenti nell'archivio
  const conflictBackups = await getConflictBackups(tripId);
  const activeConflicts = [];
  for (const c of conflictBackups.filter(isBlockingConflict)) {
    const cNormType = normalizeQueueEntityType(c.entityType);
    if ((cNormType === 'settings' || cNormType === 'setting') && typeof c.dataId === 'string' && c.dataId.startsWith('tombstone_') && c.serverData) {
      const comp = compareCandidateWithRemote(cNormType, tripId, c.localData, c.serverData);
      if (comp.isEquivalent) {
        await updateConflictStatus(c.id, 'resolved_already_synced', 'Tombstone già allineato').catch(() => {});
        continue;
      }
    }
    activeConflicts.push(c);
  }
  if (activeConflicts.length > 0) {
    throw new Error(`Operazione bloccata: presenti ${activeConflicts.length} conflitti da risolvere prima di attivare le scritture.`);
  }

  // 5. Controllo preliminare della coda locale
  const beforeQueue = await getPendingMutations(tripId);
  const beforeCount = beforeQueue.length;
  if (beforeCount === 0) {
    // Caso 0 modifiche pendenti: tutti i controlli di sicurezza (Owner verificato, online, zero conflitti attivi)
    // sono superati. L'Owner verificato abilita esplicitamente le scritture cloud per il viaggio!
    allowCloudWriteForTrip0000(true);
    if (activeSyncService && activeSyncService.getTripId() === tripId) {
      activeSyncService.triggerAutomaticSync('owner_activation_unlocked', { force: true });
    }
    return { success: true, pushedCount: 0, remainingCount: 0, conflictsCount: 0, errors: [] };
  }

  // 5. Controllo preventivo approfondito conflitti e affidabilità timestamp su TUTTI gli elementi in coda
  // Se anche un solo elemento presenta conflitti o timestamp inaffidabili, NON abilitare le scritture e NON inviare nulla!
  for (const q of beforeQueue) {
    const normType = normalizeQueueEntityType(q.entityType);
    const dataId = q.data?.id;
    if (!dataId) continue;

    // Controllo tombstone locale/remoto
    const tombstoneSetting = await idbGet<any>(STORES.SETTINGS, `tombstone_${normType}_${dataId}`, tripId).catch(() => null);
    if (tombstoneSetting && tombstoneSetting.value) {
      throw new Error(`Conflitto bloccante: rilevato tombstone per ${normType}/${dataId}. Scritture non abilitate.`);
    }

    // Controllo versione remota su Firestore
    if (db) {
      try {
        const { doc, getDoc } = await import('firebase/firestore');
        const remoteDocRef = doc(db, 'trips', tripId, normType, dataId);
        const remoteSnap = await getDoc(remoteDocRef).catch(() => null);
        if (remoteSnap && remoteSnap.exists()) {
          const remoteData = remoteSnap.data();
          const remoteUpdated = normalizeTimestamp(
            remoteData?.updatedAt || remoteData?.deletedAt || remoteData?.timestamp ||
            remoteData?.value?.deletedAt || remoteData?.value?.timestamp || remoteData?.value?.updatedAt
          );
          const localUpdated = normalizeTimestamp(
            q.data?.updatedAt || q.data?.deletedAt || q.data?.timestamp ||
            q.data?.value?.deletedAt || q.data?.value?.timestamp || q.data?.value?.updatedAt || q.timestamp
          );

          // VERIFICA DI EQUIVALENZA PREVENTIVA (P0):
          // Se la mutazione pendente è già presente in modo equivalente su Firestore,
          // è già sincronizzata. Rimuovila dalla coda e risolvi conflitti pendenti correlati.
          const { isEquivalent } = compareCandidateWithRemote(normType, tripId, q.data, remoteData);
          if (isEquivalent) {
            await removePendingMutation(tripId, normType, dataId);
            const activeConflicts = await getConflictBackups(tripId);
            for (const c of activeConflicts) {
              if (c.dataId === dataId && c.entityType === normType && isBlockingConflict(c)) {
                await updateConflictStatus(c.id, 'resolved_already_synced', 'Allineamento verificato durante riconciliazione');
              }
            }
            continue;
          }

          const isUncertain = (remoteUpdated <= 0 || localUpdated <= 0);
          const isServerNewer = (remoteUpdated > 0 && localUpdated > 0 && remoteUpdated > localUpdated);
          const isSameTimeDifferentContent = (remoteUpdated > 0 && localUpdated > 0 && remoteUpdated === localUpdated && !isEquivalent);

          if (isUncertain || isServerNewer || isSameTimeDifferentContent) {
            const reason = isUncertain
              ? `timestamp inaffidabile (server: ${remoteUpdated}, locale: ${localUpdated})`
              : isServerNewer
              ? `versione remota più recente (${remoteUpdated} > ${localUpdated})`
              : `stesso timestamp (${localUpdated}) con contenuti discordanti`;

            // Archiviazione preventiva di sicurezza
            await saveConflictBackup({
              tripId,
              entityType: normType,
              dataId,
              localData: q.data,
              serverData: remoteData,
              conflictType: isServerNewer ? 'server_newer' : 'unreliable_timestamp_conflict',
              serverUpdated: remoteUpdated,
              localUpdated,
              status: 'pending_review'
            });

            throw new Error(`Conflitto bloccante su ${normType}/${dataId}: ${reason}. Scrittura bloccata e versioni preservate.`);
          }
        }
      } catch (checkErr: any) {
        if (checkErr.message?.includes('Conflitto bloccante')) {
          throw checkErr;
        }
        throw new Error(`Impossibile verificare lo stato remoto di ${normType}/${dataId}: ${checkErr.message || checkErr}. Scritture non abilitate.`);
      }
    }
  }

  // Se tutte le mutazioni in coda erano già equivalenti e sono state rimosse:
  const remainingBeforeFlush = await getPendingMutations(tripId);
  if (remainingBeforeFlush.length === 0) {
    allowCloudWriteForTrip0000(true);
    if (activeSyncService && activeSyncService.getTripId() === tripId) {
      activeSyncService.triggerAutomaticSync('owner_activation_unlocked', { force: true });
    }
    return {
      success: true,
      pushedCount: beforeCount,
      remainingCount: 0,
      conflictsCount: 0,
      errors: []
    };
  }

  // 6. TUTTI i controlli preliminari sono superati: abilita temporaneamente le scritture ed esegui il flush
  allowCloudWriteForTrip0000(true);

  const errors: string[] = [];
  let service = activeSyncService;
  let tempCreated = false;
  if (!service || service.getTripId() !== tripId) {
    service = new SyncService(tripId);
    tempCreated = true;
  }

  try {
    await service.flushPendingQueue();
  } catch (err: any) {
    errors.push(err?.message || String(err));
  } finally {
    if (tempCreated && service) {
      service.destroy();
    }
  }

  const afterQueue = await getPendingMutations(tripId);
  const remainingCount = afterQueue.length;
  const pushedCount = Math.max(0, beforeCount - remainingCount);
  const remainingConflicts = (await getConflictBackups(tripId)).filter(isBlockingConflict);

  const isSuccess = errors.length === 0 && remainingCount === 0;

  // Punto 2: Non lasciare il flag cloud-write attivo dopo errori o riconciliazioni incomplete!
  if (!isSuccess) {
    allowCloudWriteForTrip0000(false);
    console.warn(`[SyncService] Riconciliazione incompleta o fallita (${remainingCount} pendenti, ${errors.length} errori): flag cloud-write reimpostato su BLOCCATO.`);
  } else if (activeSyncService && activeSyncService.getTripId() === tripId) {
    activeSyncService.triggerAutomaticSync('owner_activation_reconciled', { force: true });
  }

  return {
    success: isSuccess,
    pushedCount,
    remainingCount,
    conflictsCount: remainingConflicts.length,
    errors
  };
}

export async function resolveControlledConflict(
  tripId: string,
  conflictId: string,
  resolution: 'mark_synced' | 'keep_remote' | 'keep_local'
): Promise<{ success: boolean; message: string; isEquivalent?: boolean }> {
  // 1. Verifica autorizzazioni
  if (isTripAuthRevoked(tripId)) {
    throw new Error('Operazione bloccata: autorizzazioni per il viaggio revocate.');
  }
  const user = auth?.currentUser;
  const config = getTripConfig();
  if (config?.id && config.id !== tripId) throw new Error('Viaggio non attivo.');
  const authRole = getAuthoritativeCloudRole();
  const isOwnerUid = Boolean(user && !user.isAnonymous && config?.ownerUid && user.uid === config.ownerUid);
  const isOwnerRole = authRole === 'owner';

  if (!user || user.isAnonymous || (!isOwnerRole && !isOwnerUid)) {
    throw new Error('Operazione bloccata: risoluzione conflitti consentita esclusivamente all\'Owner verificato del viaggio.');
  }

  const conflict = await getConflictBackupById(conflictId);
  if (!conflict || conflict.tripId !== tripId) {
    throw new Error(`Conflitto ${conflictId} non trovato o non appartenente al viaggio.`);
  }

  const normType = normalizeQueueEntityType(conflict.entityType);
  const dataId = conflict.dataId;

  if (conflict.conflictType === 'local_delete_vs_remote_edit') {
    // A deletion intent is not a card. Never use the generic "apply iPhone"
    // path, which would upload that marker as if it were the original record.
    if (resolution !== 'keep_remote') throw new Error('Recupera prima la versione Cloud; potrai poi eliminare la card aggiornata.');
    const mayContinue = () => auth?.currentUser?.uid === user.uid && getTripConfig()?.id === tripId &&
      isCloudAuthorized(tripId) && getAuthoritativeCloudRole()==='owner' && !isTripAuthRevoked(tripId);
    if (!mayContinue() || !Object.values(STORES).includes(normType as StoreName) || ['settings','routes'].includes(normType)) throw new Error('Viaggio o autorizzazione cambiati.');
    const markerId = `tombstone_${normType}_${dataId}`;
    const marker = await idbGet<any>(STORES.SETTINGS,markerId,tripId);
    if (!marker?.value?.pendingReview || normalizeTimestamp(marker.value.deletedAt)!==normalizeTimestamp(conflict.tombstoneDeletedAt)) {
      throw new Error('Eliminazione cambiata. Riapri la verifica.');
    }
    const queue = await getPendingMutations(tripId);
    const related = queue.filter(row => (row.entityType===normType&&row.data?.id===dataId) || (row.entityType==='settings'&&row.data?.id===markerId));
    if (related.some(row => row.ownerUid && row.ownerUid!==user.uid || row.entityType===normType&&row.action!=='delete')) {
      throw new Error('Esiste una modifica più recente o appartenente a un altro account.');
    }
    const target = await getDocFromServer(doc(db,'trips',tripId,normType,dataId));
    const normEntity=normalizeEntityType(normType);
    const vault=OPERATIONAL_ENTITIES_WITH_VAULT.has(normEntity)?await getDocFromServer(doc(db,'trips',tripId,'private_credentials',getVaultDocId(normEntity,dataId))):null;
    const privateData=vault?.exists()?vault.data():null;
    if ([target,vault].some(snapshot=>snapshot?.metadata.fromCache||snapshot?.metadata.hasPendingWrites) ||
      (privateData && (!target.exists() || privateData.tripId!==tripId || privateData.entityId!==dataId || normalizeEntityType(privateData.entityType)!==normEntity)) ||
      (target.exists()&&target.data()?.hasPrivateCredentials&&!privateData)) throw new Error('Versione Cloud non completa. Nessun dato modificato.');
    const restored=target.exists()?mergeEntitySecurityData({...target.data(),id:dataId},privateData as PrivateCredentials | null):null;
    if (!await idbRestoreAfterDeleteConflict(tripId,normType as StoreName,dataId,marker,restored,mayContinue)) throw new Error('Card o sessione cambiata. Nessun dato recuperato.');
    if (!mayContinue()) throw new Error('Sessione cambiata.');
    if (tripId==='0000'||tripId==='default') { try { localStorage.removeItem(markerId); } catch {} }
    for (const row of related) await removePendingMutation(tripId,row.entityType,row.data.id,{action:row.action,data:row.data,mutationId:row.mutationId});
    await updateConflictStatus(conflictId,'resolved_keep_remote','Eliminazione annullata; versione Cloud riletta in modo esplicito.');
    notifyDataChanged(normType,'save',restored||{id:dataId},'cloud');
    return {success:true,message:'Eliminazione annullata. Versione Cloud mantenuta; puoi ora verificare la card.'};
  }

  if (resolution === 'mark_synced') {
    if (!db) throw new Error('Database Firestore non inizializzato.');
    const { doc, getDoc } = await import('firebase/firestore');
    const remoteDocRef = doc(db, 'trips', tripId, normType, dataId);
    const remoteSnap = await getDoc(remoteDocRef).catch(() => null);
    if (!remoteSnap || !remoteSnap.exists()) {
      throw new Error(`Il documento ${normType}/${dataId} non esiste su Firestore. Impossibile contrassegnare come già sincronizzato.`);
    }

    const remoteData = remoteSnap.data();
    const { isEquivalent, differences } = compareCandidateWithRemote(normType, tripId, conflict.localData, remoteData);
    if (!isEquivalent) {
      const diffFields = differences.map(d => d.field).join(', ');
      throw new Error(`I contenuti differiscono su: ${diffFields}. Scegli se mantenere la versione Cloud o Locale.`);
    }

    // Contenuto verificato equivalente al 100%:
    // 1. Archivia il conflitto come risolto
    await updateConflictStatus(conflictId, 'resolved_already_synced', 'Allineamento verificato con Firestore in sola lettura.');
    // 2. Rimuovi dalla coda locale
    await removePendingMutation(tripId, normType, dataId);
    // NOTA DI SICUREZZA: Nessuna scrittura verso Firestore, nessun tocco a private_credentials.

    return {
      success: true,
      message: '✓ Mutazione verificata e confermata come già sincronizzata su Firestore. Coda liberata senza riscritture.',
      isEquivalent: true
    };
  }

  if (resolution === 'keep_remote') {
    // 1. Archivia il conflitto come resolved_keep_remote
    await updateConflictStatus(conflictId, 'resolved_keep_remote', 'Scelta esplicita Owner: mantenuta versione remota.');
    // 2. Rimuovi dalla coda locale
    await removePendingMutation(tripId, normType, dataId);
    // 3. Se presente serverData, aggiorna lo store locale IndexedDB
    if (conflict.serverData) {
      const storeName = (STORES as any)[normType.toUpperCase()] || normType;
      try {
        const merged = mergeEntitySecurityData({ ...conflict.serverData, id: dataId }, conflict.localData);
        await idbPut(storeName, merged, tripId);
      } catch (idbErr) {
        console.warn(`[SyncService] Impossibile aggiornare store locale per ${normType}/${dataId}:`, idbErr);
      }
    }

    return {
      success: true,
      message: '✓ Versione Cloud mantenuta. Mutazione locale scartata e conflitto archiviato.'
    };
  }

  if (resolution === 'keep_local') {
    // Scelta esplicita Owner: forza la versione locale come vincente
    await updateConflictStatus(conflictId, 'resolved_keep_local', 'Scelta esplicita Owner: priorità a versione locale.');
    const now = Date.now();
    await savePendingMutation({
      tripId,
      entityType: normType,
      action: 'save',
      data: {
        ...conflict.localData,
        updatedAt: now
      },
      timestamp: now
    });

    return {
      success: true,
      message: '✓ Versione locale impostata come vincente con timestamp aggiornato. Pronta per la riconciliazione.'
    };
  }

  throw new Error(`Risoluzione '${resolution}' non supportata.`);
}

export async function enableCopilotBidirectionalSync(tripId: string): Promise<{
  success: boolean;
  error?: string;
  isCloudWriteAllowed: boolean;
}> {
  if (isTripAuthRevoked(tripId)) {
    throw new Error('Operazione bloccata: autorizzazioni per il viaggio revocate.');
  }

  const user = auth?.currentUser;
  const authRole = getAuthoritativeCloudRole();

  if (!user || user.isAnonymous) {
    throw new Error('Operazione bloccata: richiesta autenticazione Google.');
  }

  if (authRole !== 'copilota') {
    throw new Error(`Operazione consentita solo per ruolo Copilota verificato (ruolo attuale: ${authRole}). Nessuna elevazione privilegi.`);
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Operazione bloccata: dispositivo offline.');
  }

  // Verifica conflitti esistenti attivi (status: pending_review)
  const conflictBackups = await getConflictBackups(tripId);
  const pendingConflicts = conflictBackups.filter(isBlockingConflict);
  if (pendingConflicts.length > 0) {
    throw new Error(`Operazione bloccata: presenti ${pendingConflicts.length} conflitti in archivio da verificare prima di attivare le scritture.`);
  }

  // Verifica mutazioni locali pendenti (se presenti sul dispositivo del Copilota)
  const queue = await getPendingMutations(tripId);
  if (queue.length > 0 && db) {
    for (const q of queue) {
      const normType = normalizeQueueEntityType(q.entityType);
      const dataId = q.data?.id;
      if (!dataId) continue;
      const { doc, getDoc } = await import('firebase/firestore');
      const snap = await getDoc(doc(db, 'trips', tripId, normType, dataId)).catch(() => null);
      if (snap && snap.exists()) {
        const sData = snap.data();
        const sUp = normalizeTimestamp(sData?.updatedAt);
        const lUp = normalizeTimestamp(q.data?.updatedAt);
        const { isEquivalent } = compareCandidateWithRemote(normType, tripId, q.data, sData);
        if (isEquivalent) {
          await removePendingMutation(tripId, normType, dataId);
          continue;
        }
        if (sUp <= 0 || lUp <= 0 || sUp > lUp) {
          throw new Error(`Conflitto rilevato su ${normType}/${dataId}: sincronizzazione bidirezionale Copilota non abilitata.`);
        }
      }
    }
  }

  // Abilita la sincronizzazione cloud per 0000 sul client del Copilota (privilegi rigorosamente member / copilota)
  allowCloudWriteForTrip0000(true);

  if (activeSyncService && activeSyncService.getTripId() === tripId) {
    activeSyncService.triggerAutomaticSync('copilot_activation_unlocked', { force: true });
    if (queue.length > 0) {
      activeSyncService.flushPendingQueue().catch((err) => {
        console.warn('[SyncService] Flush iniziale Copilota differito:', err);
      });
    }
  }

  return {
    success: true,
    isCloudWriteAllowed: true
  };
}

if (typeof window !== 'undefined') {
  (window as any).__hounigoDiagnostics = {
    getPreActivationSyncReport,
    allowCloudWriteForTrip0000,
    isTrip0000CloudWriteAllowed,
    allowQueueFlushForTrip0000,
    isQueueFlushAllowedForTrip0000,
    executeControlledReconciliation,
    resolveControlledConflict,
    compareCandidateWithRemote,
    getConflictBackups,
    getPendingMutations,
    enableCopilotBidirectionalSync,
    getActiveSyncService,
    getLastSyncTimestamp,
    setLastSyncTimestamp,
    getLastSyncError,
    setLastSyncError,
    getLastSyncFailure,
    setLastSyncFailure,
    invalidateSyncReportCache
  };
}

export class SyncService {
  private unsubscribes: (() => void)[] = [];
  private listenerRevision = 0;
  private domListeners: { target: EventTarget; type: string; listener: EventListener }[] = [];
  private tripId: string;
  private inFlightSyncPromise: Promise<void> | null = null;
  private budgetSyncRevision = 0;
  private budgetRefreshIncomplete = false;
  private inFlightBudgetSync: Promise<void> | null = null;
  private inFlightFlushPromise: Promise<string[]> | null = null;
  private autoSyncDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private deferredListenerTimer: ReturnType<typeof setTimeout> | null = null;
  private isDestroyed = false;
  private initialSyncRequested = false;
  private hasAttachedCloudListeners = false;
  private currentListenerTier: 'privileged' | 'viewer' | null = null;
  private listenerUid = '';
  private lastSuccessfulFullSyncAt = 0;
  private quotaBackoffUntil = 0;
  private quotaBackoffAttempt = 0;

  constructor(tripId: string) {
    this.tripId = tripId;
    activeSyncService = this;
    this.cleanupLegacySettingsQueue().catch(() => {});
    this.cleanupLegacyConflictBackupsFromSettings().catch(() => {});
    this.setupLocalListeners();

    const initialRole = getAuthoritativeCloudRole();
    const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    if (initialRole !== 'checking' || isOffline) {
      this.syncCloudListenersForCurrentAuth();
    } else {
      // Attende brevemente la risoluzione del ruolo iniziale per evitare doppia sottoscrizione checking -> owner/copilota.
      this.deferredListenerTimer = setTimeout(() => {
        this.deferredListenerTimer = null;
        if (!this.isDestroyed && !this.hasAttachedCloudListeners) {
          this.syncCloudListenersForCurrentAuth();
        }
      }, INITIAL_ROLE_DEFER_MS);
    }

    // Avvia sincronizzazione iniziale solo se già autorizzati, altrimenti il listener houni_cloud_role_changed la avvierà non appena confermato
    if (isCloudAuthorized(this.tripId)) {
      this.requestInitialSync('constructor');
    } else {
      console.log('[SyncService] Avvio sync iniziale posticipato: in attesa di autorizzazione cloud.');
    }
  }

  private isInQuotaBackoff(): boolean {
    return Date.now() < (this.quotaBackoffUntil || 0);
  }

  private recordQuotaBackoff(error?: unknown): void {
    const attempt = Math.min(this.quotaBackoffAttempt || 0, 5);
    const delayMs = Math.min(QUOTA_BACKOFF_MAX_MS, QUOTA_BACKOFF_BASE_MS * (2 ** attempt));
    this.quotaBackoffAttempt = attempt + 1;
    this.quotaBackoffUntil = Date.now() + delayMs;
    console.warn(`[SyncService] Quota Firestore esaurita (429): sync automatica sospesa per ${Math.round(delayMs / 1000)}s.`, error);
    setLastSyncError(this.tripId, 'Quota Firestore temporaneamente esaurita: le modifiche locali restano protette in coda.');
    this.emitSyncStatus();
  }

  private resetQuotaBackoff(): void {
    this.quotaBackoffUntil = 0;
    this.quotaBackoffAttempt = 0;
  }

  private syncCloudListenersForCurrentAuth(forceReattach = false): void {
    if (this.isDestroyed) return;
    const nextTier: 'privileged' | 'viewer' = isCloudAuthorized(this.tripId) ? 'privileged' : 'viewer';
    const currentUid = auth?.currentUser?.uid || '';
    if (!forceReattach && this.hasAttachedCloudListeners && this.currentListenerTier === nextTier && this.listenerUid === currentUid) {
      return;
    }
    this.unsubscribes.forEach(unsub => unsub());
    this.unsubscribes = [];
    this.setupCloudListeners();
    this.hasAttachedCloudListeners = true;
    this.currentListenerTier = nextTier;
    this.listenerUid = currentUid;
  }

  public canWriteToCloud(): boolean {
    if (this.isDestroyed || (getTripConfig?.()?.id ?? this.tripId) !== this.tripId) return false;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return false;
    if (!isCloudAuthorized(this.tripId)) return false;
    if (this.tripId === '0000' && !isTrip0000CloudWriteAllowed()) {
      return false;
    }
    return true;
  }

  private requestInitialSync(reason: string): void {
    if (this.isDestroyed || this.initialSyncRequested || this.isInQuotaBackoff()) return;
    this.initialSyncRequested = true;
    this.syncBidirectional({ force: true, reason }).then(() => {
      if (this.canWriteToCloud()) return this.flushPendingPushes();
    }).catch(err => console.warn(`[SyncService] Errore sync iniziale (${reason}):`, err));
  }

  public triggerAutomaticSync(reason: string, options: { force?: boolean } = {}): void {
    if (this.isDestroyed || typeof window === 'undefined') return;
    if (this.autoSyncDebounceTimer) {
      clearTimeout(this.autoSyncDebounceTimer);
    }
    this.autoSyncDebounceTimer = setTimeout(() => {
      this.autoSyncDebounceTimer = null;
      if (this.isDestroyed) return;
      if (!isCloudAuthorized(this.tripId)) {
        console.log(`[SyncService] Sincronizzazione automatica sospesa (${reason}): sessione non autorizzata.`);
        return;
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        return;
      }
      const force = Boolean(options.force);
      if (!force) {
        if (this.isInQuotaBackoff()) {
          console.log(`[SyncService] Sincronizzazione automatica rimandata (${reason}): backoff quota 429 attivo.`);
          return;
        }
        if ((this.lastSuccessfulFullSyncAt || 0) > 0 && (Date.now() - (this.lastSuccessfulFullSyncAt || 0)) < AUTO_SYNC_COOLDOWN_MS) {
          console.log(`[SyncService] Sync completa saltata (${reason}): cooldown attivo (onSnapshot in ascolto).`);
          return;
        }
      }
      console.log(`[SyncService] Esecuzione sincronizzazione automatica (${reason})...`);
      this.syncBidirectional({ force, reason }).catch(err => console.warn(`[SyncService] Errore sync (${reason}):`, err));
    }, 300);
  }

  /** Budget waits for a coordinated pull, rather than reading midway through its store updates. */
  public getPendingFullSync(tripId: string): Promise<void> | null {
    return this.tripId === tripId ? this.inFlightSyncPromise : null;
  }

  /** Financial readers wait only while the full sync can still change financial stores. */
  public getPendingBudgetSync(tripId: string): Promise<void> | null {
    return !this.isDestroyed && this.tripId === tripId ? this.inFlightBudgetSync : null;
  }

  public getBudgetSyncRevision(tripId: string): number {
    return !this.isDestroyed && this.tripId === tripId ? this.budgetSyncRevision : 0;
  }

  public isBudgetRefreshIncomplete(tripId: string): boolean {
    return !this.isDestroyed && this.tripId === tripId && this.budgetRefreshIncomplete === true;
  }

  public async syncBidirectional(options: { force?: boolean; reason?: string } = {}): Promise<void> {
    if (this.isDestroyed) return;
    if (this.inFlightSyncPromise) {
      console.log('[SyncService] Sync già in corso: riuso richiesta single-flight attiva.');
      return this.inFlightSyncPromise;
    }
    const force = options.force !== false;
    if (!force && this.isInQuotaBackoff()) {
      console.log('[SyncService] Sync saltata: backoff quota 429 attivo.');
      return;
    }
    this.budgetSyncRevision += 1;
    let finishBudget!: () => void;
    this.inFlightBudgetSync = new Promise(resolve => { finishBudget = resolve; });
    let budgetCompleted = false;
    const releaseBudget = () => { this.inFlightBudgetSync = null; finishBudget(); };
    const runPromise = (async () => {
      try {
        await this.executeSyncBidirectional(() => {
          budgetCompleted = true;
          this.budgetRefreshIncomplete = false;
          releaseBudget();
        });
      } finally {
        this.inFlightSyncPromise = null;
        if (!budgetCompleted) {
          this.budgetRefreshIncomplete = true;
          releaseBudget();
        }
      }
    })();
    this.inFlightSyncPromise = runPromise;
    return runPromise;
  }

  private async executeSyncBidirectional(onBudgetReady: () => void): Promise<void> {
    if (this.isDestroyed) return;
    let pulledCount = 0;
    let pushedCount = 0;
    let deletedCount = 0;
    let failedCount = 0;
    let quotaErrorHit = false;

    // --- FASE 1: RICONCILIAZIONE PRELIMINARE SETTINGS E TOMBSTONES (FAIL-FAST) ---
    // I tombstone remoti devono essere acquisiti e applicati PRIMA di qualsiasi push.
    // Se la Fase 1 fallisce, la Fase 2 viene BLOCCATA per evitare di resuscitare entità cancellate.
    try {
      const phase1Result = await this.syncSettingsAndTombstones();
      pulledCount += phase1Result.pulledCount;
      pushedCount += phase1Result.pushedCount;
      deletedCount += phase1Result.deletedCount;
    } catch (phase1Err) {
      console.warn('[SyncService] FASE 1 FALLITA (impossibile riconciliare settings/tombstone): push entità operative bloccato per prevenire resurrezioni!', phase1Err);
      failedCount++;
      if (isFirestoreQuotaError(phase1Err)) {
        quotaErrorHit = true;
        this.recordQuotaBackoff(phase1Err);
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('roadbook_cloud_sync_error', {
          detail: { failedCount, reason: 'phase1_tombstones_failed', remainingPending: true, quotaExhausted: quotaErrorHit }
        }));
      }
      return; // BLOCCO FAIL-FAST: nessuna entità operativa viene sincronizzata!
    }

    // --- FASE 2: RICONCILIAZIONE ENTITÀ OPERATIVE ---
    try {
      const phase2Result = await this.syncOperationalEntities(onBudgetReady);
      pulledCount += phase2Result.pulledCount;
      pushedCount += phase2Result.pushedCount;
      deletedCount += phase2Result.deletedCount;
      failedCount += phase2Result.failedCount;
    } catch (phase2Err) {
      console.warn('[SyncService] Errore durante la sincronizzazione delle entità operative:', phase2Err);
      failedCount++;
      if (isFirestoreQuotaError(phase2Err)) {
        quotaErrorHit = true;
        this.recordQuotaBackoff(phase2Err);
      }
    }

    // --- FASE 3: EMISSIONE DEGLI EVENTI DI STATO ---
    if (failedCount > 0 || quotaErrorHit) {
      if (!quotaErrorHit) {
        setLastSyncError(this.tripId, `Rilevati ${failedCount} errori durante la sincronizzazione cloud.`);
      }
    } else {
      this.resetQuotaBackoff();
      this.lastSuccessfulFullSyncAt = Date.now();
      setLastSyncTimestamp(this.tripId, this.lastSuccessfulFullSyncAt);
    }
    this.emitSyncStatus();

    if (typeof window !== 'undefined') {
      if (failedCount > 0 || quotaErrorHit) {
        window.dispatchEvent(new CustomEvent('roadbook_cloud_sync_error', {
          detail: { failedCount, remainingPending: true, quotaExhausted: quotaErrorHit }
        }));
      } else if (pushedCount > 0 || pulledCount > 0 || deletedCount > 0) {
        window.dispatchEvent(new CustomEvent('roadbook_cloud_synced', {
          detail: { pushedCount, pulledCount, deletedCount, timestamp: Date.now() }
        }));
      } else {
        window.dispatchEvent(new CustomEvent('roadbook_cloud_sync_idle', {
          detail: { timestamp: Date.now() }
        }));
      }
    }

    console.log(`[SyncService] Sync bidirezionale completato (pull: ${pulledCount}, push: ${pushedCount}, del: ${deletedCount}, err: ${failedCount})`);
  }

  /** Tombstones were historically written flat, nested, and occasionally
   * wrapped twice by a pull. The document key is the only target authority. */
  private parseTombstone(docId: string, raw: any): { entityType: string; deletedId: string; deletedAt: number; explicitDeleteBy?: string } | null {
    const match = /^tombstone_([^_]+)_(.+)$/.exec(docId);
    if (!match) return null;
    const [, entityType, deletedId] = match;
    if (!this.getStoreForEntity(entityType)) return null;
    let value = raw, chosen: any = null, newest = 0;
    for (let depth=0; depth<4 && value && typeof value === 'object'; depth++, value=value.value) {
      if ((value.id && value.id !== docId) || (value.deletedId && value.deletedId !== deletedId) ||
          (value.dataId && value.dataId !== deletedId) ||
          (value.entityType && this.mapEntityToCollection(value.entityType) !== this.mapEntityToCollection(entityType))) return null;
      const timestamp = normalizeTimestamp(value.deletedAt || value.timestamp);
      if (Number.isFinite(timestamp) && timestamp > 0 && timestamp <= Date.now()+5*60_000 && timestamp >= newest) {
        chosen = value; newest = timestamp;
      }
    }
    if (!chosen) return null;
    const actor = chosen.explicitDeleteBy;
    return { entityType, deletedId, deletedAt: newest,
      ...(typeof actor === 'string' && actor.trim() && !['authorized_user','anonymous'].includes(actor) ? {explicitDeleteBy:actor} : {}) };
  }

  private isOlderThanTombstone(record:any, deletedAt:number): boolean {
    const created = normalizeTimestamp(record?.createdAt), updated = normalizeTimestamp(record?.updatedAt);
    const latest = Math.max(created, updated);
    return Number.isFinite(latest) && updated > 0 && deletedAt > latest;
  }

  /** Shared path for full pulls and realtime settings updates. Conflicts remain
   * visible locally; the durable review marker prevents accidental uploads. */
  private async reconcileRemoteTombstone(docId:string, raw:any, canApply:()=>boolean, attempt=0): Promise<{saved:boolean;deleted:boolean}> {
    const ignored = {saved:false,deleted:false};
    const parsed = this.parseTombstone(docId,raw);
    if (!parsed || !canApply()) return ignored;
    const {entityType,deletedId,deletedAt,explicitDeleteBy} = parsed;
    const store = this.getStoreForEntity(entityType)!;
    const previous = await idbGet<any>(STORES.SETTINGS,docId,this.tripId);
    const old = this.parseTombstone(docId,previous);
    // Never overwrite a newer local tombstone or a local deletion still queued.
    if (previous?.value?.pending === true || (old && old.deletedAt > deletedAt) ||
      (this.tripId==='0000' && old?.explicitDeleteBy && !explicitDeleteBy)) return ignored;
    const local = await idbGet<any>(store,deletedId,this.tripId);
    const pending = await hasPendingMutation(this.tripId,entityType,deletedId) ||
      await hasPendingMutation(this.tripId,this.mapEntityToCollection(entityType)||entityType,deletedId);
    if (!canApply()) return ignored;
    const authorized = Boolean(explicitDeleteBy);
    const remove = Boolean(local && !pending && authorized && this.isOlderThanTombstone(local,deletedAt));
    const pendingReview = !authorized || pending || Boolean(local && !remove);
    const marker = {id:docId,value:{...parsed,timestamp:deletedAt,pending:false,...(pendingReview?{pendingReview:true}:{})}};
    if (local && (pendingReview || remove)) {
      // Archive even the generic travel record before an automatic local removal.
      // Keep retries idempotent for a fixed pair of revisions.
      await saveConflictBackup({
        id: JSON.stringify([this.tripId,entityType,deletedId,deletedAt,normalizeTimestamp(local.createdAt),normalizeTimestamp(local.updatedAt)]),
        tripId:this.tripId,entityType,dataId:deletedId,localData:local,serverData:raw,
        conflictType:'remote_tombstone_vs_local_edit',localUpdated:normalizeTimestamp(local.updatedAt),
        tombstoneDeletedAt:deletedAt,status:pendingReview?'pending_review':'archived_remote_delete'
      });
    }
    if (!canApply()) return ignored;
    if (!remove && JSON.stringify(previous)===JSON.stringify(marker)) return ignored;
    if(remove && (await hasPendingMutation(this.tripId,entityType,deletedId) ||
      await hasPendingMutation(this.tripId,this.mapEntityToCollection(entityType)||entityType,deletedId))) return ignored;
    // A concurrent edit (or a new local tombstone) invalidates the whole atomic commit.
    if (!await idbCommitRemoteTombstone(this.tripId,store,deletedId,local,previous,marker,remove,canApply)) {
      return attempt===0&&canApply()?this.reconcileRemoteTombstone(docId,raw,canApply,attempt+1):ignored;
    }
    if ((this.tripId === '0000' || this.tripId === 'default') && typeof localStorage !== 'undefined') {
      try { if(pendingReview) localStorage.removeItem(docId); else localStorage.setItem(docId,'true'); } catch {}
    }
    if (pendingReview && local && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('roadbook_conflict_detected', {
      detail:{entityType,id:deletedId,conflictType:'remote_tombstone_vs_local_edit'}
    }));
    return {saved:true,deleted:remove};
  }

  /** Send a deletion only for the exact revision the traveller removed.
   * The original marker, target and typed vault are committed together.
   * Legacy untyped vaults/chunks are not deleted without proven ownership. */
  private async commitExplicitDeletion(collectionName: string, id: string, canApply: () => boolean): Promise<boolean> {
    const store = this.getStoreForEntity(collectionName);
    const markerId = `tombstone_${collectionName}_${id}`;
    const localMarker = await idbGet<any>(STORES.SETTINGS, markerId, this.tripId);
    const parsed = this.parseTombstone(markerId, localMarker);
    const uid = auth?.currentUser?.uid;
    const guard = () => Boolean(uid && auth?.currentUser?.uid === uid && canApply() && this.canWriteToCloud());
    if (!store || !guard()) throw new Error('Deletion authorization changed.');
    if (localMarker?.value?.pendingReview) return false;
    const before = await idbGet<any>(store,id,this.tripId);
    if (before) throw new Error('Local card exists again; deletion retained for review.');
    const targetRef = doc(db,'trips',this.tripId,collectionName,id);
    const markerRef = doc(db,'trips',this.tripId,'settings',markerId);
    const normType = normalizeEntityType(collectionName);
    const typedVault = OPERATIONAL_ENTITIES_WITH_VAULT.has(normType)
      ? doc(db,'trips',this.tripId,'private_credentials',getVaultDocId(normType,id)) : null;
    const baseUpdated = normalizeTimestamp(localMarker?.value?.baseUpdatedAt);
    const baseCreated = normalizeTimestamp(localMarker?.value?.baseCreatedAt);
    const outcome = await runTransaction(db,async tx => {
      if (!guard()) throw new Error('Deletion authorization changed.');
      const [target,marker,vault] = await Promise.all([tx.get(targetRef),tx.get(markerRef),typedVault ? tx.get(typedVault) : Promise.resolve(null)]);
      if (!guard()) throw new Error('Deletion authorization changed.');
      if ([target,marker,vault].some(snapshot=>snapshot?.metadata?.fromCache || snapshot?.metadata?.hasPendingWrites)) throw new Error('Deletion snapshot not confirmed.');
      const remoteMarker = marker.exists() ? this.parseTombstone(markerId,marker.data()) : null;
      const remote = target.exists() ? target.data() : null;
      const privateData = vault?.exists() ? vault.data() : null;
      const conflict = (message:string) => ({ kind:'conflict' as const, message, remote, privateData, remoteMarker });
      if (marker.exists() && !remoteMarker?.explicitDeleteBy) return conflict('Remote deletion marker uncertain.');
      // Retry after a committed transaction, or a concurrent deletion already
      // confirmed on the server: no further deletion is necessary.
      if (!remote && !privateData && remoteMarker?.explicitDeleteBy &&
        (!parsed || remoteMarker.deletedAt >= parsed.deletedAt)) return {kind:'ack' as const, marker:remoteMarker};
      if (!parsed || parsed.explicitDeleteBy !== uid || localMarker.value.pending !== true ||
        !(baseUpdated>0) || parsed.deletedAt<=baseUpdated || (baseCreated>0 && baseCreated>baseUpdated)) {
        return conflict('Original deletion revision not verified.');
      }
      if (remoteMarker && remoteMarker.deletedAt>parsed.deletedAt) return conflict('A more recent deletion exists.');
      if (remote && (normalizeTimestamp(remote.updatedAt)!==baseUpdated ||
        (baseCreated>0 && normalizeTimestamp(remote.createdAt)!==baseCreated))) return conflict('Remote card changed after local deletion.');
      if (privateData && (!remote || privateData.tripId!==this.tripId || privateData.entityId!==id ||
        normalizeEntityType(privateData.entityType)!==normType ||
        !(normalizeTimestamp(privateData.updatedAt)>0) || normalizeTimestamp(privateData.updatedAt)>baseUpdated)) {
        return conflict('Private record changed or identity uncertain.');
      }
      if (!guard()) throw new Error('Deletion authorization changed.');
      tx.set(markerRef,this.cleanUndefinedValues({id:markerId,value:{...parsed,timestamp:parsed.deletedAt,pending:false}}),{merge:true});
      if (target.exists()) tx.delete(targetRef);
      if (typedVault && vault?.exists()) tx.delete(typedVault);
      return {kind:'ack' as const, marker:parsed};
    });
    if (!guard()) throw new Error('Deletion authorization changed.');
    if (outcome.kind==='conflict') {
      await saveConflictBackup({id:JSON.stringify([this.tripId,collectionName,id,parsed?.deletedAt||0,baseUpdated,'delete']),
        tripId:this.tripId,entityType:collectionName,dataId:id,localData:localMarker||{id,action:'delete'},
        serverData:{record:outcome.remote,privateRecord:outcome.privateData,marker:outcome.remoteMarker},
        conflictType:'local_delete_vs_remote_edit',localUpdated:baseUpdated,
        serverUpdated:normalizeTimestamp(outcome.remote?.updatedAt),tombstoneDeletedAt:parsed?.deletedAt,status:'pending_review'});
      await idbCommitRemoteTombstone(this.tripId,store,id,before,localMarker,
        {id:markerId,value:{entityType:collectionName,deletedId:id,...(localMarker?.value||{}),pendingReview:true}},false,guard);
      if (typeof window!=='undefined') window.dispatchEvent(new CustomEvent('roadbook_conflict_detected',{detail:{entityType:collectionName,id,conflictType:'local_delete_vs_remote_edit'}}));
      throw new Error(outcome.message+' Deletion retained for review.');
    }
    if (localMarker && !await idbCommitRemoteTombstone(this.tripId,store,id,before,localMarker,
      {id:markerId,value:{...outcome.marker,timestamp:outcome.marker.deletedAt,pending:false}},false,guard)) {
      throw new Error('Local deletion changed during acknowledgment.');
    }
    return true;
  }

  /**
   * FASE 1: Sincronizzazione atomica preliminare di Settings e Tombstone.
   * Se fallisce, solleva eccezione per impedire l'esecuzione della Fase 2.
   */
  private async syncSettingsAndTombstones(): Promise<{ pulledCount: number; pushedCount: number; deletedCount: number }> {
    const { getDocs } = await import('firebase/firestore');
    const canApply = this.captureCloudReadFence(isCloudAuthorized(this.tripId));
    const requireScope = () => { if (!canApply()) throw new Error('Trip authorization changed during settings sync'); };
    requireScope();
    const colRef = collection(db, 'trips', this.tripId, 'settings');
    const snap = await getDocs(colRef);
    requireScope();
    if (snap.metadata?.fromCache) throw new Error('Settings snapshot not confirmed by server');

    let pulledCount = 0;
    let pushedCount = 0;
    let deletedCount = 0;
    const localSettings = await idbGetAll<any>(STORES.SETTINGS, this.tripId);
    const localSettingsMap = new Map<string, any>(
      localSettings.filter(s => s && s.id).map(s => [s.id, s])
    );

    for (const docSnap of snap.docs) {
      requireScope();
      const serverData = docSnap.data();
      const docId = docSnap.id;
      // getDocs can include an optimistic local mutation even when online.
      if (docSnap.metadata?.hasPendingWrites || docSnap.metadata?.fromCache) continue;

      if (docId.startsWith('tombstone_')) {
        const outcome = await this.reconcileRemoteTombstone(docId,serverData,canApply);
        if(outcome.saved) pulledCount++;
        if(outcome.deleted) deletedCount++;
      } else if (!docId.startsWith('device_role_backup') && !docId.startsWith('device_session_backup') && !docId.startsWith('trip_config_backup')) {
        // Setting ordinario (escludendo sempre chiavi strettamente per-dispositivo)
        const nextSetting = { ...serverData, id: docId };
        const prevSetting = localSettingsMap.get(docId);
        if (!prevSetting || JSON.stringify(prevSetting) !== JSON.stringify(nextSetting)) {
          await idbPut(STORES.SETTINGS, nextSetting, this.tripId);
          pulledCount++;
        }
        if (docId.startsWith('collision_decision_')) {
          try {
            const { syncIncomingCollisionDecision } = await import('../utils/overlapDetection');
            syncIncomingCollisionDecision(nextSetting);
          } catch {}
        }
      }
    }

    // Push dei tombstone locali non ancora presenti sul server o marcati come pending
    let pendingTombstonePushFailure: Error | null = null;

    for (const s of localSettings) {
      requireScope();
      if (s?.id?.startsWith('tombstone_') && s.value?.pending === true && !s.value?.pendingReview) {
        const parsed=this.parseTombstone(s.id,s);
        if (!parsed || !this.canWriteToCloud()) continue;
        try {
          if (await this.commitExplicitDeletion(parsed.entityType,parsed.deletedId,canApply)) pushedCount++;
        } catch(err:any) {
          console.warn(`[SyncService] Impossibile inviare tombstone locale ${s.id}:`,err);
          if(!pendingTombstonePushFailure) pendingTombstonePushFailure=err instanceof Error?err:new Error(String(err));
        }
      }
    }

    if (pendingTombstonePushFailure) {
      throw new Error(`Sincronizzazione tombstone fallita o incompleta: ${pendingTombstonePushFailure.message}`);
    }

    return { pulledCount, pushedCount, deletedCount };
  }

  /**
   * FASE 2: Sincronizzazione delle entità operative (giorni, attività, trasporti, ecc.).
   * Eseguita ESCLUSIVAMENTE se la Fase 1 ha avuto successo.
   */
  private async syncOperationalEntities(onBudgetReady: () => void = () => {}): Promise<{ pulledCount: number; pushedCount: number; deletedCount: number; failedCount: number }> {
    const { getDocs } = await import('firebase/firestore');
    // Documents and their potentially slow attachment downloads are not prerequisites
    // for the budget. Keep the relative order within each group.
    const allCollections = this.getOperationalCollections();
    const operationalCollections = [
      ...allCollections.filter(({ store }) => BUDGET_SYNC_STORES.has(store)),
      ...allCollections.filter(({ store }) => !BUDGET_SYNC_STORES.has(store)),
    ];
    const credentialsMap = new Map<string, any>();
    const privilegedSync = isCloudAuthorized(this.tripId);
    const canApply = this.captureCloudReadFence(privilegedSync);
    let privateBudgetReadFailed = false;
    if (privilegedSync) {
      try {
        const privSnap = await getDocs(collection(db, 'trips', this.tripId, 'private_credentials'));
        for (const pDoc of privSnap.docs) {
          const pData = pDoc.data();
          credentialsMap.set(pDoc.id, pData);
          if (pData.entityId) {
            credentialsMap.set(pData.entityId, pData);
          }
        }
      } catch (err) {
        if (isFirestoreQuotaError(err)) throw err;
        // Continue syncing the remaining collections, but do not certify new
        // financial totals without the private amounts for an authorized trip.
        privateBudgetReadFailed = true;
        console.warn('[SyncService] Lettura private_credentials non autorizzata o non disponibile:', err);
      }
    }
    let pulledCount = 0;
    let pushedCount = 0;
    let deletedCount = 0;
    let failedCount = 0;

    const viewerCollections = ['giorni', 'attivita', 'alloggi', 'trasporti', 'tappe', 'ristoranti', 'shopping', 'bagagli'];

    let budgetReady = false;
    for (const { fb, store } of operationalCollections) {
      if (!canApply()) return { pulledCount, pushedCount, deletedCount, failedCount: failedCount + 1 };
      if (!budgetReady && !BUDGET_SYNC_STORES.has(store)) {
        budgetReady = true;
        if (!privateBudgetReadFailed && failedCount === 0) onBudgetReady();
      }
      if (!privilegedSync && !viewerCollections.includes(fb)) continue;
      try {
        const colRef = collection(db, 'trips', this.tripId, fb);
        let snap;
        if (privilegedSync) {
          snap = await getDocs(colRef);
        } else {
          try {
            snap = await getDocs(colRef);
          } catch (readErr: any) {
            if (readErr?.code === 'permission-denied') {
              snap = await getDocs(query(colRef, where('publicSchemaVersion', '==', 2)));
            } else {
              throw readErr;
            }
          }
        }
        if(snap.metadata?.fromCache){ failedCount++; continue; }
        const serverDocIds = new Set<string>();

        for (const docSnap of snap.docs) {
          if (!canApply()) return { pulledCount, pushedCount, deletedCount, failedCount: failedCount + 1 };
          const serverData = docSnap.data();
          const docId = docSnap.id;
          serverDocIds.add(docId);

          if (fb === 'documenti' && docId.startsWith('att_chunk_')) {
            continue;
          }
          if (!privilegedSync && classifyLegacyRecord(fb, serverData) === 'requires_classification') {
            await idbDelete(store, docId, this.tripId).catch(() => {});
            continue;
          }

          // Only a positively dated recreation can supersede an active marker.
          // Reconciliation is never an implicit cloud deletion command.
          const markerId = `tombstone_${fb}_${docId}`;
          const tombstoneSetting = await idbGet<any>(STORES.SETTINGS,markerId,this.tripId);
          if (tombstoneSetting?.value) {
            const parsed=this.parseTombstone(markerId,tombstoneSetting);
            const serverCreated=normalizeTimestamp(serverData.createdAt);
            if (!parsed || tombstoneSetting.value.pendingReview || docSnap.metadata?.hasPendingWrites || docSnap.metadata?.fromCache || !(serverCreated > parsed.deletedAt)
              || await hasPendingMutation(this.tripId,fb,docId)) continue;
            if(!canApply()) return {pulledCount,pushedCount,deletedCount,failedCount:failedCount+1};
            if(!await idbClearTombstoneAtRevision(this.tripId,tombstoneSetting,canApply)) continue;
            if ((this.tripId==='0000'||this.tripId==='default') && typeof localStorage!=='undefined') {
              try {localStorage.removeItem(markerId);} catch {}
            }
          }

          const localData = await idbGet<any>(store, docId, this.tripId);
          const localUpdated = normalizeTimestamp(localData?.updatedAt);
          const serverUpdated = normalizeTimestamp(serverData?.updatedAt);

          // CRITICITÀ 3 RISOLTA: La verifica della mutazione pendente DEVE avvenire PRIMA di needsPrivateReconstruction
          // per impedire che il merge con la cassaforte remota sovrascriva modifiche locali/economiche non ancora sincronizzate!
          const hasPendingQueueItem = await hasPendingMutation(this.tripId, fb, docId) ||
                                      await hasPendingMutation(this.tripId, this.mapCollectionToEntity(fb) || fb, docId);
          if (hasPendingQueueItem) {
            console.log(`[SyncService] Conservo mutazione locale pendente in coda per ${fb}/${docId} - ignorato pull e ricostruzione cloud.`);
            continue;
          }

          const normType = normalizeEntityType(fb);
          const vaultId = getVaultDocId(normType, docId);
          const privData = credentialsMap.get(vaultId) || credentialsMap.get(docId);

          // VERIFICA RECUPERO PREZZI P0: Se l'utente è Owner/Copilota e la copia locale ha perso i prezzi
          // (cache precedentemente sanitizzata), ricostruisci automaticamente dalla cassaforte ANCHE a timestamp uguali!
          // Only reconstruct an equal, reliable revision. A newer local record must
          // reach the existing conflict/preservation logic, not be overwritten by an older vault.
          const equalRevision = Boolean(privData && localData && localUpdated > 0 && localUpdated === serverUpdated);
          const reconstructedCandidate = equalRevision ? mergeEntitySecurityData(localData, privData) : null;
          const missingFinancialMetadata = reconstructedCandidate && (
            ['amount', 'amountPaid', 'cauzione', 'costEstimated', 'cancellation', 'currencyUncertain',
              'originalCurrency', 'originalCost', 'originalDepositPaid', 'originalDepositCurrency',
              'conversionType', 'depositConversionType'].some(key =>
                reconstructedCandidate[key] !== undefined && localData[key] === undefined)
          );
          const needsPrivateReconstruction = Boolean(equalRevision && (
            missingFinancialMetadata ||
            (privData.cost !== undefined && localData.cost === undefined && localData.costo === undefined) ||
            (privData.costo !== undefined && localData.cost === undefined && localData.costo === undefined) ||
            (privData.acconto !== undefined && localData.acconto === undefined) ||
            (privData.depositPaid !== undefined && localData.depositPaid === undefined) ||
            (privData.deposit !== undefined && localData.deposit === undefined) ||
            (privData.budget !== undefined && localData.budget === undefined) ||
            (privData.paymentStatus !== undefined && localData.paymentStatus === undefined) ||
            (privData.bookingCode !== undefined && localData.bookingCode === undefined && localData.pnr === undefined && localData.codicePrenotazione === undefined) ||
            (privData.pnr !== undefined && localData.pnr === undefined && localData.bookingCode === undefined) ||
            (privData.pinCode !== undefined && localData.pinCode === undefined && localData.pin === undefined) ||
            (privData.noteCopilota !== undefined && localData.noteCopilota === undefined) ||
            (Array.isArray(privData.attachments) && (!Array.isArray(localData.attachments) || localData.attachments.length < privData.attachments.length))
          ));

          if (needsPrivateReconstruction) {
            console.log(`[SyncService] Recupero automatico prezzi da cassaforte per ${fb}/${docId} (timestamp uguale)`);
            let reconstructed = reconstructedCandidate!;
            if (Array.isArray(reconstructed.attachments) && reconstructed.attachments.length > 0) {
              const resolved = [];
              for (const att of reconstructed.attachments) {
                if (att.isChunked && !att.dataUrl) {
                  const localAtt = (localData as any)?.attachments?.find((la: any) => la.id === att.id);
                  if (localAtt && localAtt.dataUrl) {
                    resolved.push({ ...att, dataUrl: localAtt.dataUrl });
                  } else {
                    try {
                      const { downloadAttachmentFromChunks } = await import('./attachmentChunkService');
                      const rec = await downloadAttachmentFromChunks(this.tripId, att);
                      resolved.push(rec?.dataUrl ? rec : att);
                    } catch {
                      resolved.push(att);
                    }
                  }
                } else {
                  resolved.push(att);
                }
              }
              reconstructed.attachments = resolved;
            }
            if (!canApply()) return { pulledCount, pushedCount, deletedCount, failedCount: failedCount + 1 };
            // Commit against the same local revision in a trip-pinned transaction.
            // A user edit or deletion while downloading an attachment must win.
            await idbPutExistingAtRevision(this.tripId, store, localData, reconstructed, canApply);
            pulledCount++;
            continue;
          }

          if (localData && localUpdated > 0 && localUpdated > serverUpdated) {
            // Local is newer: push to cloud solo se autorizzati
            if (!this.canWriteToCloud()) {
              console.warn(`[SyncService] Sospeso push per ${fb}/${docId}: modifiche locali preservate in attesa di sblocco cloud/pre-attivazione.`);
              continue;
            }

            // Un documento Firestore privo di updatedAt (serverUpdated <= 0) NON deve essere considerato automaticamente vecchio!
            if (serverUpdated <= 0) {
              const normType = normalizeEntityType(fb);
              const { isEquivalent } = compareCandidateWithRemote(normType, this.tripId, localData, serverData);
              if (!isEquivalent) {
                console.warn(`[SyncService] Documento remoto ${fb}/${docId} privo di updatedAt e discordante dal dato locale: preservo entrambe le copie e isolo il record.`);
                await saveConflictBackup({
                  tripId: this.tripId,
                  entityType: normType,
                  dataId: docId,
                  localData,
                  serverData,
                  conflictType: 'unreliable_timestamp_conflict',
                  serverUpdated,
                  localUpdated,
                  status: 'pending_review'
                });
              }
              continue;
            }

            // SICUREZZA 0000: NESSUN push automatico non richiesto di dati storici locali!
            if (this.tripId === '0000') {
              const hasExplicitMutation = await hasPendingMutation(this.tripId, fb, docId) ||
                                          await hasPendingMutation(this.tripId, this.mapCollectionToEntity(fb) || fb, docId);
              if (!hasExplicitMutation) {
                // Il dato locale ha updatedAt > serverUpdated ma NON proviene da una mutazione esplicita in coda:
                // Confronta strutturalmente con la versione remota
                const normType = normalizeEntityType(fb);
                const { isEquivalent } = compareCandidateWithRemote(normType, this.tripId, localData, serverData);
                if (isEquivalent) {
                  // Contenuto già equivalente, nessun push necessario
                  continue;
                }
                // Contenuto discordante non autorizzato esplicitamente: NON sovrascrivere Firestore!
                // Preserva entrambe le versioni e archivia il conflitto per revisione esplicita dell'utente.
                console.warn(`[SyncService] Modifica locale storica discordante per ${fb}/${docId} su 0000: push automatico bloccato e versioni preservate.`);
                await saveConflictBackup({
                  tripId: this.tripId,
                  entityType: normType,
                  dataId: docId,
                  localData,
                  serverData,
                  conflictType: 'unreliable_timestamp_conflict',
                  serverUpdated,
                  localUpdated,
                  status: 'pending_review'
                });
                continue;
              }
            }

            const hasPendingPush = await hasPendingMutation(this.tripId, fb, docId) ||
                                   await hasPendingMutation(this.tripId, this.mapCollectionToEntity(fb) || fb, docId);
            if (this.tripId !== '0000' || hasPendingPush) {
              const entityType = this.mapCollectionToEntity(fb);
              if (entityType) {
                await this.pushToCloud(entityType, 'save', localData);
              } else {
                await setDoc(doc(db, 'trips', this.tripId, fb, docId), this.cleanUndefinedValues(localData), { merge: true });
              }
              pushedCount++;
              continue;
            }
          } else if (localData && localUpdated > 0 && localUpdated === serverUpdated) {
            // Se localUpdated === serverUpdated, verifichiamo equivalenza strutturale:
            const normType = normalizeEntityType(fb);
            const { isEquivalent } = compareCandidateWithRemote(normType, this.tripId, localData, serverData);
            if (isEquivalent) {
              continue;
            }
            const hasExplicit = await hasPendingMutation(this.tripId, fb, docId) ||
                                await hasPendingMutation(this.tripId, this.mapCollectionToEntity(fb) || fb, docId);
            if (hasExplicit) {
              continue;
            }
          } else {
            // Cloud is newer or local item missing: store locally, reconstructing chunks if needed
            let itemToStore: any = { ...serverData, id: docId };
            const normType = normalizeEntityType(fb);
            const vaultId = getVaultDocId(normType, docId);
            const privData = credentialsMap.get(vaultId) || credentialsMap.get(docId);
            if (privData) {
              itemToStore = mergeEntitySecurityData(itemToStore, privData);
            } else if (localData && isCloudAuthorized(this.tripId)) {
              // PRESERVAZIONE DATI PRIVATI: Se la cassaforte remota non è accessibile (lockdown o offline),
              // non azzerare mai i dati economici e sensibili già presenti nella copia locale!
              itemToStore = mergeEntitySecurityData(itemToStore, localData);
            }
            if (!isCloudAuthorized(this.tripId)) itemToStore = sanitizePublicDocument(itemToStore);
            if (Array.isArray(itemToStore.attachments) && itemToStore.attachments.length > 0) {
              const resolved = [];
              for (const att of itemToStore.attachments) {
                if (att.isChunked && !att.dataUrl) {
                  const localAtt = (localData as any)?.attachments?.find((la: any) => la.id === att.id);
                  if (localAtt && localAtt.dataUrl) {
                    resolved.push({ ...att, dataUrl: localAtt.dataUrl });
                  } else {
                    try {
                      const { downloadAttachmentFromChunks } = await import('./attachmentChunkService');
                      const reconstructed = await downloadAttachmentFromChunks(this.tripId, att);
                      resolved.push(reconstructed?.dataUrl ? reconstructed : att);
                    } catch {
                      resolved.push(att);
                    }
                  }
                } else {
                  resolved.push(att);
                }
              }
              itemToStore.attachments = resolved;
            }

            if (!canApply()) return { pulledCount, pushedCount, deletedCount, failedCount: failedCount + 1 };
            await idbPut(store, itemToStore, this.tripId);
            pulledCount++;
          }
        }

        // Secondo loop: elementi locali non presenti su Firestore
        const localItems = await idbGetAll<any>(store, this.tripId);
        for (const localItem of localItems) {
          if (localItem && localItem.id && !serverDocIds.has(localItem.id)) {
            // The marker is evidence for reconciliation, not permission to
            // erase or re-upload a local row that was absent from a snapshot.
            const tombstoneSetting = await idbGet<any>(STORES.SETTINGS, `tombstone_${fb}_${localItem.id}`, this.tripId);
            if (tombstoneSetting?.value) continue;
            if (!this.canWriteToCloud()) {
              continue;
            }

            // La coda conserva la revisione originale e l'identità della modifica.
            // Non re-inviare il record come nuova mutazione quando una scansione non lo vede sul server.
            const hasExplicitMutation = await hasPendingMutation(this.tripId, fb, localItem.id) ||
                                        await hasPendingMutation(this.tripId, this.mapCollectionToEntity(fb) || fb, localItem.id);
            if (hasExplicitMutation) continue;

            // SICUREZZA 0000: NESSUN push automatico di elementi locali non presenti su Firestore!
            if (this.tripId === '0000') {
              console.warn(`[SyncService] Record solo locale ${fb}/${localItem.id} su 0000: preservato localmente, NESSUN push automatico a Firestore.`);
              await saveConflictBackup({
                tripId: this.tripId,
                entityType: normalizeEntityType(fb),
                dataId: localItem.id,
                localData: localItem,
                serverData: null,
                conflictType: 'local_only_record',
                localUpdated: normalizeTimestamp(localItem.updatedAt || localItem.createdAt),
                status: 'archived_local_only'
              });
              continue;
            }

            try {
              const entityType = this.mapCollectionToEntity(fb);
              if (entityType) {
                await this.pushToCloud(entityType, 'save', localItem);
              } else {
                await setDoc(doc(db, 'trips', this.tripId, fb, localItem.id), this.cleanUndefinedValues(localItem), { merge: true });
              }
              pushedCount++;
              console.log(`[SyncService] Sincronizzato record locale verso Cloud: ${fb}/${localItem.id}`);
            } catch (pushErr) {
              console.warn(`[SyncService] Impossibile pushare record locale ${fb}/${localItem.id}:`, pushErr);
              failedCount++;
            }
          }
        }
      } catch (colErr) {
        if (isFirestoreQuotaError(colErr)) throw colErr;
        console.warn(`[SyncService] Errore sync collection ${fb}:`, colErr);
        failedCount++;
      }
    }

    if (!budgetReady && !privateBudgetReadFailed && failedCount === 0 && canApply()) onBudgetReady();
    return { pulledCount, pushedCount, deletedCount, failedCount };
  }


  public async syncAllLocalToCloud(): Promise<void> {
    if (this.tripId === '0000') {
      console.warn('[SyncService] syncAllLocalToCloud annullato: operazione massiva VIETATA categoricamente per il viaggio 0000.');
      return;
    }
    if (!this.canWriteToCloud()) {
      console.warn('[SyncService] syncAllLocalToCloud annullato: scrittura cloud non autorizzata (pre-attivazione attiva).');
      return;
    }
    const collectionsToSync = this.getCollectionsToSync();
    const pushedCounts: Record<string, number> = {};

    for (const { fb, store } of collectionsToSync) {
      const items = await idbGetAll<any>(store, this.tripId);
      pushedCounts[fb] = items.length;
      const entityType = this.mapCollectionToEntity(fb);
      if (!entityType) continue;

      for (const item of items) {
        await this.pushToCloud(entityType, 'save', item);
      }
    }

    console.log(`[SyncService] Push completo IndexedDB -> Firestore /trips/${this.tripId}`, pushedCounts);
    void syncPushRemindersFromStorage().catch(() => undefined);
  }

  private getOperationalCollections() {
    return [
      { fb: 'giorni', store: STORES.GIORNI },
      { fb: 'attivita', store: STORES.ATTIVITA },
      { fb: 'alloggi', store: STORES.ALLOGGI },
      { fb: 'trasporti', store: STORES.TRASPORTI },
      { fb: 'documenti', store: STORES.DOCUMENTI },
      { fb: 'tappe', store: STORES.TAPPE },
      { fb: 'ristoranti', store: STORES.RISTORANTI },
      { fb: 'shopping', store: STORES.SHOPPING },
      { fb: 'spese', store: STORES.SPESE },
      { fb: 'note', store: STORES.NOTE },
      { fb: 'bagagli', store: STORES.BAGAGLI }
    ] as const;
  }

  private getStoreForEntity(entity: string): StoreName | null {
    switch(entity) {
      case 'giorni': return STORES.GIORNI;
      case 'attivita':
      case 'activity': return STORES.ATTIVITA;
      case 'alloggi':
      case 'alloggio': return STORES.ALLOGGI;
      case 'trasporti':
      case 'trasporto': return STORES.TRASPORTI;
      case 'documenti': return STORES.DOCUMENTI;
      case 'tappe':
      case 'tappa': return STORES.TAPPE;
      case 'ristoranti':
      case 'ristorante': return STORES.RISTORANTI;
      case 'shopping': return STORES.SHOPPING;
      case 'spese':
      case 'spesa': return STORES.SPESE;
      case 'note':
      case 'nota':
      case 'notes':
      case 'scadenza':
      case 'scadenze': return STORES.NOTE;
      case 'bagagli':
      case 'bagaglio': return STORES.BAGAGLI;
      default: return null;
    }
  }

  private getCollectionsToSync() {
    return [
      { fb: 'giorni', store: STORES.GIORNI },
      { fb: 'attivita', store: STORES.ATTIVITA },
      { fb: 'alloggi', store: STORES.ALLOGGI },
      { fb: 'trasporti', store: STORES.TRASPORTI },
      { fb: 'documenti', store: STORES.DOCUMENTI },
      { fb: 'tappe', store: STORES.TAPPE },
      { fb: 'ristoranti', store: STORES.RISTORANTI },
      { fb: 'shopping', store: STORES.SHOPPING },
      { fb: 'spese', store: STORES.SPESE },
      { fb: 'note', store: STORES.NOTE },
      { fb: 'bagagli', store: STORES.BAGAGLI },
      { fb: 'settings', store: STORES.SETTINGS }
    ] as const;
  }

  private addDomListener(target: EventTarget, type: string, listener: EventListener) {
    if (target && typeof (target as any).addEventListener === 'function') {
      target.addEventListener(type, listener);
      this.domListeners.push({ target, type, listener });
    }
  }

  // --- 1. LOCAL TO CLOUD ---
  private setupLocalListeners() {
    this.addDomListener(window, 'roadbook_data_mutated', (async (e: Event) => {
      const custom = e as CustomEvent;
      const detail = custom?.detail || {};
      const { source } = detail;
      
      // Ignoriamo le mutazioni che arrivano gia dal cloud per evitare loop infiniti
      if (source === 'cloud' || this.isDestroyed || (getTripConfig?.()?.id ?? this.tripId) !== this.tripId) return;

      const rawEntity = detail.entityType || (typeof detail.action === 'string' && detail.action.includes('_') ? detail.action.split('_')[1] : '');
      const entityType = normalizeQueueEntityType(rawEntity) || rawEntity;
      const action = detail.action === 'delete' || (typeof detail.action === 'string' && detail.action.startsWith('delete_')) ? 'delete' : 'save';
      const data = detail.data || detail.item;
      if (!data || !data.id) return;
      
      try {
        const mutationId = typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function'
          ? globalThis.crypto.randomUUID()
          : `mutation_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        await this.pushToCloud(entityType, action, data, { notifyCollaborators: true, mutationId });
      } catch (err) {
        console.error('[SyncService] Errore Push to Cloud:', err);
      }
    }) as EventListener);

    this.addDomListener(window, 'houni_trip_auth_revoked', (async (e: Event) => {
      const revokedTripId = (e as CustomEvent)?.detail?.tripId;
      console.log(`[SyncService] Ricevuta revoca autorizzazioni per viaggio ${revokedTripId}: bonifica cache e conservazione della coda isolata.`);
      if (revokedTripId !== this.tripId) return;
      await this.purgeSensitiveLocalCache();
      // Retain pending edits; verified authorization is required before replay.
    }) as EventListener);

    this.addDomListener(window, 'force_cloud_sync_requested', (async () => {
      console.log('[SyncService] Avvio sincronizzazione forzata verso il cloud...');
      if (!this.canWriteToCloud()) {
        console.warn(`[SyncService] Sincronizzazione forzata verso il cloud sospesa per ${this.tripId}: modalità pre-attivazione protetta.`);
        return;
      }
      try {
        await this.syncAllLocalToCloud();
        console.log('[SyncService] Sincronizzazione forzata completata!');
      } catch (err) {
        console.error('[SyncService] Errore Sync Forzato:', err);
      }
    }) as EventListener);

    // Ripresa automatica al cambio di ruolo cloud verificato (owner / copilota)
    this.addDomListener(window, 'houni_cloud_role_changed', (async (e: Event) => {
      const role = (e as CustomEvent)?.detail?.cloudRole;
      if (this.deferredListenerTimer) {
        clearTimeout(this.deferredListenerTimer);
        this.deferredListenerTimer = null;
      }
      if (role === 'checking') {
        return;
      }
      if (role === 'offline') {
        if (!this.hasAttachedCloudListeners) {
          this.syncCloudListenersForCurrentAuth();
        }
        return;
      }
      const prevTier = this.currentListenerTier;
      if (role === 'viewer') await this.purgeSensitiveLocalCache();
      this.syncCloudListenersForCurrentAuth();
      if (role === 'owner' || role === 'copilota') {
        console.log(`[SyncService] Rilevato ruolo autorizzato (${role}): verifica sincronizzazione.`);
        if (this.canWriteToCloud() && !this.isInQuotaBackoff()) {
          this.flushPendingPushes().catch(() => {});
        } else if (!this.canWriteToCloud()) {
          console.log('[SyncService] Replay automatico coda sospeso per viaggio 0000 (modalità pre-attivazione protetta).');
        }
        if (!this.initialSyncRequested) {
          this.requestInitialSync('cloud_role_authorized');
        } else if (prevTier === 'viewer' && this.currentListenerTier === 'privileged') {
          this.triggerAutomaticSync('cloud_role_authorized', { force: true });
        }
      }
    }) as EventListener);

    // Ripresa automatica al ritorno della connessione online con flush immediato della coda persistente
    this.addDomListener(window, 'online', (() => {
      console.log('[SyncService] Connessione di rete ripristinata (online): verifico autorizzazioni per sync.');
      setTimeout(() => {
        if (this.canWriteToCloud()) {
          this.flushPendingPushes().catch(() => {});
          this.triggerAutomaticSync('network_online');
        }
      }, 300);
    }) as EventListener);

    // Ripresa automatica al resume PWA (quando la finestra torna in primo piano / schermo sbloccato su iPhone)
    if (typeof document !== 'undefined') {
      this.addDomListener(document, 'visibilitychange', (() => {
        if (document.visibilityState === 'visible') {
          console.log('[SyncService] PWA in primo piano (visible): verifico autorizzazioni e coda pendente.');
          if (this.canWriteToCloud()) {
            this.flushPendingPushes().catch(() => {});
            this.triggerAutomaticSync('pwa_visible');
          }
        }
      }) as EventListener);
    }

    this.addDomListener(window, 'focus', (() => {
      if (this.canWriteToCloud()) {
        this.flushPendingPushes().catch(() => {});
      }
    }) as EventListener);
  }

  // Rimuove ricorsivamente le chiavi con valore undefined
  private cleanUndefinedValues(obj: any): any {
    if (obj === null || obj === undefined) return obj;
    if (typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) {
      return obj.map(v => this.cleanUndefinedValues(v));
    }
    const result: any = {};
    for (const key of Object.keys(obj)) {
      if (obj[key] !== undefined) {
        result[key] = this.cleanUndefinedValues(obj[key]);
      }
    }
    return result;
  }


  private async getPendingPushesFromStore(): Promise<PendingMutation[]> {
    return getPendingMutations(this.tripId);
  }

  private async persistPendingPush(item: { entityType: string; action: 'save' | 'delete'; data: any; notifyCollaborators?: boolean; mutationId?: string }): Promise<void> {
    await savePendingMutation({
      ownerUid: auth.currentUser?.uid,
      tripId: this.tripId,
      entityType: item.entityType,
      action: item.action,
      data: item.data,
      notifyCollaborators: item.notifyCollaborators,
      mutationId: item.mutationId
    });
    this.emitSyncStatus();
  }

  private async removePendingPushFromStore(entityType: string, dataId: string, expected: Pick<PendingMutation, 'action' | 'data' | 'mutationId'>): Promise<void> {
    await removePendingMutation(this.tripId, entityType, dataId, expected);
    this.emitSyncStatus();
  }

  private async cleanupLegacySettingsQueue(): Promise<void> {
    try {
      const allSettings = await idbGetAll<any>(STORES.SETTINGS, this.tripId);
      for (const s of allSettings) {
        if (s && typeof s.id === 'string' && s.id.startsWith('pending_push_')) {
          if ((s.tripId && s.tripId !== this.tripId) || !s.data?.id || !['save', 'delete'].includes(s.action)) continue;
          // Se contiene dati validi, migra e verifica nella nuova coda isolata prima di eliminare da settings
          if (s.data && s.data.id && s.action) {
            const rawEntity = s.entityType || s.collectionName || 'notes';
            const collectionName = this.mapEntityToCollection(rawEntity) || rawEntity;
            const alreadyInQueue = await hasPendingMutation(this.tripId, collectionName, s.data.id);
            if (alreadyInQueue) {
              const queued = (await getPendingMutations(this.tripId)).find(item => item.data?.id === s.data.id && item.entityType === collectionName);
              // A conflicting legacy payload stays intact until it can be reconciled explicitly.
              if (!queued || queued.action !== s.action || JSON.stringify(queued.data) !== JSON.stringify(s.data)) continue;
            }
            if (!alreadyInQueue) {
              await savePendingMutation({
                tripId: this.tripId,
                entityType: collectionName,
                action: s.action,
                data: s.data,
                notifyCollaborators: Boolean(s.notifyCollaborators),
                mutationId: s.mutationId,
                timestamp: s.timestamp
              });
              const verified = await hasPendingMutation(this.tripId, collectionName, s.data.id);
              if (!verified) {
                console.warn(`[SyncService] Fallita verifica migrazione mutazione legacy ${s.id}, conservo in settings.`);
                continue;
              }
            }
          }
          await idbDelete(STORES.SETTINGS, s.id, this.tripId);
        }
      }
    } catch {}
  }

  private async cleanupLegacyConflictBackupsFromSettings(): Promise<void> {
    try {
      const allSettings = await idbGetAll<any>(STORES.SETTINGS, this.tripId);
      for (const s of allSettings) {
        if (s && typeof s.id === 'string' && s.id.startsWith('_conflict_backup_')) {
          try {
            const savedId = await saveConflictBackup({
              tripId: s.tripId || this.tripId,
              entityType: s.entityType || 'unknown',
              dataId: s.dataId || s.id,
              localData: s.localData || s,
              conflictType: 'server_newer',
              serverUpdated: s.serverUpdated,
              localUpdated: s.localUpdated,
              savedAt: s.savedAt || Date.now()
            });
            // Verifica effettiva persistenza e integrità prima di eliminare da settings
            const verified = await getConflictBackupById(savedId);
            if (!verified) {
              console.warn(`[SyncService] Fallita verifica migrazione conflict backup ${s.id}: conservo in settings.`);
              continue;
            }
            await idbDelete(STORES.SETTINGS, s.id, this.tripId);
            console.log(`[SyncService] Migrato e verificato con successo conflict backup da settings: ${s.id}`);
          } catch (migrateErr) {
            console.error(`[SyncService] Errore migrazione conflict backup ${s.id}, conservo in settings:`, migrateErr);
            continue;
          }
        }
      }
    } catch {}
  }

  private emitSyncStatus(): void {
    if (typeof window === 'undefined') return;
    Promise.all([
      this.getPendingPushesFromStore(),
      getConflictBackups(this.tripId).catch(() => [])
    ]).then(([queue, conflicts]) => {
      const activeConflicts = (conflicts || []).filter(isBlockingConflict);
      const isOnline = typeof navigator === 'undefined' ? true : Boolean(navigator.onLine);
      const lastError = getLastSyncError(this.tripId);
      const isAllowed = this.tripId === '0000' ? isTrip0000CloudWriteAllowed() : true;
      let friendlyStatus: UserFriendlySyncStatus = 'Sincronizzazione attiva';
      if (!isOnline) friendlyStatus = 'Nessuna connessione';
      else if (activeConflicts.length > 0) friendlyStatus = 'Conflitto da verificare';
      else if (lastError) friendlyStatus = 'Errore di sincronizzazione';
      else if (!isAllowed) friendlyStatus = 'In attesa di attivazione';
      else if (queue.length > 0) friendlyStatus = 'Modifiche in attesa';

      window.dispatchEvent(new CustomEvent('roadbook_sync_status_changed', {
        detail: {
          tripId: this.tripId,
          hasPending: queue.length > 0,
          pendingCount: queue.length,
          conflictsCount: activeConflicts.length,
          lastSyncError: lastError,
          lastSyncAt: getLastSyncTimestamp(this.tripId),
          userFriendlyStatus: friendlyStatus,
          status: !isOnline ? 'offline' : (lastError || activeConflicts.length > 0) ? 'error' : queue.length > 0 ? 'local_only' : 'synced'
        }
      }));
    }).catch(() => {});
  }

  public async flushPendingQueue(options: { force?: boolean } = {}): Promise<void> {
    const pushErrors = await this.flushPendingPushes({ force: options.force !== false });
    if (Array.isArray(pushErrors) && pushErrors.length > 0) {
      throw new Error(`Push non riuscito per: ${pushErrors.join(' | ')}`);
    }
  }

  private async flushPendingPushes(options: { force?: boolean } = {}): Promise<string[]> {
    if (!this.canWriteToCloud() || this.isDestroyed) return [];
    if (!options.force && this.isInQuotaBackoff()) return [];
    if (this.inFlightFlushPromise) return this.inFlightFlushPromise;

    const flushPromise = (async () => {
      const pushErrors: string[] = [];
      try {
        const queue = await this.getPendingPushesFromStore();
        if (queue.length === 0) return [];
        console.log(`[SyncService] Svuotamento coda push persistente (${queue.length} elementi in attesa)...`);
        for (const item of queue) {
          if (item.ownerUid && item.ownerUid !== auth.currentUser?.uid) continue;
          if (!options.force && this.isInQuotaBackoff()) break;
          try {
            await this.pushToCloud(item.entityType, item.action, item.data, {
              notifyCollaborators: item.notifyCollaborators,
              mutationId: item.mutationId,
              fromQueue: true,
              baseUpdatedAt: item.baseUpdatedAt,
            });
          } catch (err: any) {
            const errMsg = `${item.entityType}/${item.data?.id}: ${err?.message || String(err)}`;
            pushErrors.push(errMsg);
            console.warn(`[SyncService] Errore riprova push persistente per ${item.entityType}/${item.data?.id}:`, err);
            if (isFirestoreQuotaError(err)) {
              this.recordQuotaBackoff(err);
              break;
            }
          }
        }
      } finally {
        this.inFlightFlushPromise = null;
        this.emitSyncStatus();
      }
      if (pushErrors.length === 0) {
        void syncPushRemindersFromStorage().catch(() => undefined);
      }
      return pushErrors;
    })();

    this.inFlightFlushPromise = flushPromise;
    return flushPromise;
  }

  private async pushToCloud(
    entityType: string,
    action: 'save' | 'delete',
    data: any,
    options: { notifyCollaborators?: boolean; mutationId?: string; fromQueue?: boolean; baseUpdatedAt?: number } = {}
  ) {
    if (!data || !data.id || this.isDestroyed) return;
    if (action === 'save' && !data.updatedAt) {
      data.updatedAt = Date.now();
    }
    if (options.fromQueue) {
      const current = (await this.getPendingPushesFromStore()).find(item => item.data?.id === data.id && item.entityType === this.mapEntityToCollection(entityType));
      if (!current || current.action !== action || current.mutationId !== options.mutationId || JSON.stringify(current.data) !== JSON.stringify(data)) return;
    } else {
      await this.persistPendingPush({ entityType, action, data, notifyCollaborators: options.notifyCollaborators, mutationId: options.mutationId });
    }
    if (!this.canWriteToCloud()) {
      recordPushSyncDiagnostic({ stage: 'sync_deferred', entityType, error: 'cloud_write_not_authorized' });
      console.warn(`[SyncService] Push to cloud differito (in coda persistente IndexedDB): scrittura cloud non autorizzata per ${entityType}/${data.id}`);
      return;
    }
    
    const collectionName = this.mapEntityToCollection(entityType);
    if (!collectionName) return;

    const docRef = doc(db, 'trips', this.tripId, collectionName, data.id);

    const initiatingUid = auth?.currentUser?.uid;
    let changeKind: 'created' | 'updated' | undefined;
    let changedFields: string[] | undefined;
    const assertAuthorized = () => {
      if (this.isDestroyed || !initiatingUid || auth?.currentUser?.uid !== initiatingUid || !this.canWriteToCloud()) {
        throw new Error('Cloud authorization changed; pending edit retained');
      }
    };
    const guardedReplay = options.fromQueue && action === 'save' && collectionName !== 'settings';
    const originalLocalRevision = data.updatedAt;
    let verifiedRemote: DocumentSnapshot | undefined;
    const commitVerifiedReplay = (writes: { ref: typeof docRef; value: any }[]) =>
      runTransaction(db, async tx => {
        assertAuthorized();
        const latest = await tx.get(docRef);
        if (!verifiedRemote || !snapshotEqual(latest, verifiedRemote)) {
          throw new Error('Remote changed during replay; pending edit retained');
        }
        assertAuthorized();
        for (const { ref, value } of writes) tx.set(ref, value, { merge: true });
      });
    const alignLocalRevision = async (replacement: any) => {
      const store = this.getStoreForEntity(collectionName);
      if (!store) return false;
      const previous = await idbGet<any>(store, data.id, this.tripId);
      if (previous?.updatedAt !== originalLocalRevision || previous?.createdAt !== data.createdAt) return false;
      await idbPutExistingAtRevision(this.tripId, store, previous, replacement, () => {
        assertAuthorized();
        return true;
      });
      return true;
    };
    const safeSet: typeof setDoc = ((...args: Parameters<typeof setDoc>) => {
      assertAuthorized();
      if (guardedReplay && args[0] === docRef) return commitVerifiedReplay([{ ref: docRef, value: args[1] }]);
      return setDoc(...args);
    }) as typeof setDoc;
    try {

    if (collectionName === 'settings' && data.id.startsWith('tombstone_')) {
      const parsed = this.parseTombstone(data.id,data);
      if (action !== 'save' || !parsed) throw new Error('Protected deletion marker.');
      if (!await this.commitExplicitDeletion(parsed.entityType,parsed.deletedId,() => { assertAuthorized(); return true; })) return;
    } else if (action === 'delete') {
      if (collectionName === 'settings') {
        // Ordinary settings are independent of card/vault identifiers.
        await runTransaction(db,async tx => {
          assertAuthorized();
          const previous = await tx.get(docRef);
          assertAuthorized();
          if (!previous.exists()) return;
          if (!Object.prototype.hasOwnProperty.call(data,'previousValue') ||
            JSON.stringify(previous.data()?.value)!==JSON.stringify(data.previousValue)) throw new Error('Setting changed; deletion retained.');
          tx.delete(docRef);
        });
      } else if (!await this.commitExplicitDeletion(collectionName,data.id,() => { assertAuthorized(); return true; })) return;

    } else {
      // Protezione tombstone e gestione conflitti (P0): se l'elemento ha un tombstone attivo
      const tombstoneSetting = await idbGet<any>(STORES.SETTINGS, `tombstone_${collectionName}_${data.id}`, this.tripId);
      if (tombstoneSetting && tombstoneSetting.value) {
        if(tombstoneSetting.value.pendingReview) return;
        const itemCreated = normalizeTimestamp(data?.createdAt);
        const itemUpdated = normalizeTimestamp(data?.updatedAt);
        const tombstoneDeleted = normalizeTimestamp(tombstoneSetting.value.deletedAt || tombstoneSetting.value.timestamp);
        const isLocallyNewer = (itemCreated > 0 && tombstoneDeleted > 0 && itemCreated > tombstoneDeleted) ||
                               (itemUpdated > 0 && tombstoneDeleted > 0 && itemUpdated > tombstoneDeleted);
        if (isLocallyNewer) {
          // CONFLITTO P0: La modifica locale è posteriore al tombstone.
          // NON cancellare automaticamente il tombstone remoto e non resuscitare ciecamente sul cloud.
          // Conserva entrambe le versioni e archivia il conflitto nell'archivio isolato HounigoConflictArchiveDB!
          console.warn(`[SyncService] Conflitto tombstone vs modifica locale per ${collectionName}/${data.id}: conservo entrambe le versioni.`);
          await saveConflictBackup({
            tripId: this.tripId,
            entityType: collectionName,
            dataId: data.id,
            localData: data,
            serverData: tombstoneSetting.value,
            conflictType: 'remote_tombstone_vs_local_edit',
            localUpdated: itemUpdated,
            tombstoneDeletedAt: tombstoneDeleted,
            status: 'pending_review'
          });
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('roadbook_conflict_detected', {
              detail: { entityType: collectionName, id: data.id, conflictType: 'remote_tombstone_vs_local_edit' }
            }));
          }
          return;
        } else {
          console.warn(`[SyncService] pushToCloud bloccato per ${collectionName}/${data.id}: record con tombstone attivo e nessuna modifica posteriore.`);
          return;
        }
      }

      // Controllo preventivo tombstone già allineato (P0 - Requisito 8)
      if ((collectionName === 'settings' || (typeof data?.id === 'string' && data.id.startsWith('tombstone_'))) && this.canWriteToCloud()) {
        try {
          const { getDoc } = await import('firebase/firestore');
          const serverSnap = await getDoc(docRef);
          if (serverSnap && serverSnap.exists()) {
            const comp = compareCandidateWithRemote('settings', this.tripId, data, serverSnap.data());
            if (comp.isEquivalent) {
              console.log(`[SyncService] Tombstone ${data.id} già presente ed allineato su Firestore: rimozione sicura dalla coda.`);
              assertAuthorized();
              await this.removePendingPushFromStore(collectionName, data.id, { action, data, mutationId: options.mutationId });
              invalidateSyncReportCache();
              return;
            }
          }
        } catch (tsCheckErr) {
          console.warn(`[SyncService] Verifica preventiva tombstone ${data.id} fallita:`, tsCheckErr);
        }
      }

      // Rilevamento e risoluzione conflitti (P0): verifica se il server possiede una versione più recente
      if (this.canWriteToCloud()) {
        try {
          const { getDoc } = await import('firebase/firestore');
          const serverSnap = await (guardedReplay ? getDocFromServer(docRef) : getDoc(docRef));
          if (guardedReplay) {
            if (serverSnap.metadata.hasPendingWrites) throw new Error('Pending cloud write; local replay retained');
            verifiedRemote = serverSnap;
          }
          if (!serverSnap.metadata?.fromCache) {
            changeKind = serverSnap.exists() ? 'updated' : 'created';
            if (serverSnap.exists()) changedFields = describeCollaborationFields(serverSnap.data(), data);
          }
          if (serverSnap.exists()) {
            const serverData = serverSnap.data();
            const serverUpdated = normalizeTimestamp(
              serverData?.updatedAt || serverData?.deletedAt || serverData?.timestamp ||
              serverData?.value?.deletedAt || serverData?.value?.timestamp || serverData?.value?.updatedAt
            );
            const localUpdated = normalizeTimestamp(
              data?.updatedAt || data?.deletedAt || data?.timestamp ||
              data?.value?.deletedAt || data?.value?.timestamp || data?.value?.updatedAt
            );

            // --- REQUISITI P0 CHECKPOINT 5: Riconoscimento idempotente e conservazione cassaforte ---
            // 1. Una modifica esclusivamente pubblica NON deve mai cancellare private_credentials.
            // 2. Se il documento remoto contiene già esattamente la modifica pendente, riconoscila
            //    come sincronizzata e rimuovi soltanto la voce corrispondente dalla coda locale,
            //    senza riscrivere inutilmente né il documento né la cassaforte.
            // 3. Se i dati non coincidono o la verifica fallisce, preserva la mutazione in coda.
            const normType = normalizeEntityType(collectionName);
            const isOperationalWithCreds = OPERATIONAL_ENTITIES_WITH_VAULT.has(normType);
            const { privateCredentialsDoc: candidatePriv } = isOperationalWithCreds
              ? splitEntitySecurityData(normType as any, this.tripId, data)
              : { privateCredentialsDoc: null };

            const { isEquivalent } = compareCandidateWithRemote(normType, this.tripId, data, serverData);

            let isAlreadySynchronized = false;
            if (isEquivalent) {
              if (!candidatePriv) {
                // Nessuna presenza di dati privati modificati nel payload: il dato pubblico remoto è già perfettamente sincronizzato
                isAlreadySynchronized = true;
              } else if (isCloudAuthorized(this.tripId)) {
                // Se il payload locale include credenziali private, verifichiamo la corrispondenza con la cassaforte
                try {
                  const vaultId = getVaultDocId(normType, data.id);
                  const privDocRef = doc(db, 'trips', this.tripId, 'private_credentials', vaultId);
                  const privSnap = await (guardedReplay ? getDocFromServer(privDocRef) : getDoc(privDocRef));
                  if (privSnap.exists()) {
                    const privData = privSnap.data();
                    const cleanPriv = this.cleanUndefinedValues(candidatePriv);
                    let privMatches = true;
                    for (const [pk, pv] of Object.entries(cleanPriv)) {
                      if (pk === 'updatedAt' || pk === 'lastMigratedAt') continue;
                      if (pv === undefined) continue;
                      const spv = privData[pk];
                      if (typeof pv === 'object' && pv !== null) {
                        if (JSON.stringify(pv) !== JSON.stringify(spv)) { privMatches = false; break; }
                      } else if (pv !== spv) {
                        privMatches = false; break;
                      }
                    }
                    if (privMatches) isAlreadySynchronized = true;
                  }
                } catch {
                  isAlreadySynchronized = false;
                }
              }
            }

            if (isAlreadySynchronized) {
              console.log(`[SyncService] Documento remoto ${collectionName}/${data.id} contiene già esattamente la modifica pendente: rimuovo dalla coda senza riscritture.`);
              assertAuthorized();
              if (guardedReplay && serverUpdated > 0) {
                await alignLocalRevision({ ...data, updatedAt: serverUpdated, updatedBy: serverData.updatedBy }).catch(() => {});
              }
              await this.removePendingPushFromStore(collectionName, data.id, { action, data, mutationId: options.mutationId });
              const activeConflicts = await getConflictBackups(this.tripId).catch(() => []);
              for (const c of activeConflicts) {
                if (c.dataId === data.id && normalizeQueueEntityType(c.entityType) === normalizeQueueEntityType(collectionName) && isBlockingConflict(c)) {
                  await updateConflictStatus(c.id, 'resolved_already_synced', 'Allineamento verificato con documento remoto').catch(() => {});
                }
              }
              return;
            }

            // Solo se NON è già sincronizzato, valuta versioni o conflitti:
            // 1. Se serverUpdated <= 0, il documento remoto Firestore non ha un timestamp affidabile:
            //    NON deve essere automaticamente considerato più vecchio e sovrascritto!
            //    Preserva entrambe le copie nell'archivio conflitti e isola soltanto questo record.
            // 2. Se serverUpdated > localUpdated, il server è più recente (conflitto concorrente).
            // 3. Se serverUpdated === localUpdated e i dati divergono, timestamp identico ma contenuto divergente.
            // 4. Se localUpdated > serverUpdated ed entrambi > 0, la modifica locale è affidabilmente più recente.
            const isServerReliable = serverUpdated > 0;
            const isLocalReliable = localUpdated > 0;

            const baseUpdated = guardedReplay ? normalizeTimestamp(options.baseUpdatedAt ?? data.baseUpdatedAt) : 0;
            const isServerNewer = isServerReliable && isLocalReliable
              && (serverUpdated > localUpdated || (baseUpdated > 0 && serverUpdated > baseUpdated));
            const isSameTimeDifferent = (isServerReliable && isLocalReliable && serverUpdated === localUpdated && !isEquivalent);
            const isUnreliable = (!isServerReliable || !isLocalReliable) && !isEquivalent;

            if (isServerNewer || isSameTimeDifferent || isUnreliable) {
              const conflictType = isServerNewer ? 'server_newer' : 'unreliable_timestamp_conflict';
              console.warn(`[SyncService] Conflitto rilevato per ${collectionName}/${data.id}: ${conflictType} (server: ${serverUpdated}, local: ${localUpdated}). Preservo copia nell'archivio isolato.`);
              // Preserva copia di sicurezza nell'archivio isolato HounigoConflictArchiveDB (zero leak in settings)
              await saveConflictBackup({
                tripId: this.tripId,
                entityType: collectionName,
                dataId: data.id,
                localData: data,
                serverData,
                conflictType,
                serverUpdated,
                localUpdated,
                status: 'pending_review'
              });

              if (isServerNewer) {
                // Allinea IndexedDB locale con il server integrando eventuali dati privati locali
                const store = this.getStoreForEntity(collectionName);
                if (store) {
                  const merged = mergeEntitySecurityData({ ...serverData, id: data.id }, data);
                  const aligned = guardedReplay
                    ? await alignLocalRevision(merged).catch(() => false)
                    : await idbPut(store, merged, this.tripId).then(() => true);
                  if (aligned) notifyDataChanged(collectionName, 'save', merged, 'cloud');
                }
                // Rimuovi la mutazione pendente dalla coda poiché il dato locale è archiviato in sicurezza
                await this.removePendingPushFromStore(collectionName, data.id, { action, data, mutationId: options.mutationId });
              } else {
                // In caso di incertezza timestamp (serverUpdated <= 0 o timestamp non affidabile):
                // BLOCCA LA SCRITTURA SU FIRESTORE, CONSERVA ENTRAMBE LE VERSIONI!
                // Isola SOLO questo record lasciandolo in attesa di revisione esplicita,
                // senza lanciare eccezioni fatali che blocchino lo svuotamento degli altri elementi in coda!
                console.warn(`[SyncService] Scrittura bloccata per incertezza timestamp su ${collectionName}/${data.id}: entrambe le versioni conservate, record isolato.`);
              }

              if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('roadbook_conflict_detected', {
                  detail: { entityType: collectionName, id: data.id, conflictType }
                }));
              }
              return;
            }

            // GESTIONE TIMESTAMP MONOTONO ED IDENTITÀ AUTORE:
            // La modifica locale è legittimamente più recente: garantiamo un timestamp monotono crescente
            // e tracciamo l'autore per prevenire problemi di clock skew sui dispositivi destinatari.
            const resolvedUpdated = Math.max(localUpdated, serverUpdated + 1, Date.now());
            data.updatedAt = resolvedUpdated;
            if (initiatingUid) {
              data.updatedBy = initiatingUid;
            }
            const localStore = this.getStoreForEntity(collectionName);
            if (localStore && !guardedReplay) {
              await idbPut(localStore, data, this.tripId).catch(() => {});
            }
          }
        } catch (conflictCheckErr: any) {
          if (guardedReplay || conflictCheckErr?.message?.includes('Cloud authorization changed') || isFirestoreQuotaError(conflictCheckErr)) {
            if (isFirestoreQuotaError(conflictCheckErr)) {
              this.recordQuotaBackoff(conflictCheckErr);
            }
            throw conflictCheckErr;
          }
          console.warn(`[SyncService] Verifica remota non riuscita per ${collectionName}/${data.id}:`, conflictCheckErr?.message || conflictCheckErr);
        }
      }

      const payloadString = JSON.stringify(data);
      const sizeKB = payloadString.length / 1024;
      
      let payloadToSync = { ...data };

      // Se il documento ha allegati e supera ~700 KB, sincronizziamo gli allegati via chunk
      // nella sottocollezione protetta 'documenti', evitando il limite di 1 MB di Firestore
      // e garantendo che nessun allegato venga mai eliminato silenziosamente!
      if (Array.isArray(payloadToSync.attachments) && payloadToSync.attachments.length > 0) {
        if (sizeKB > 700) {
          try {
            const { uploadAttachmentChunks } = await import('./attachmentChunkService');
            const sanitizedAttachments = [];

            for (const att of payloadToSync.attachments) {
              // Se l'allegato ha già dataUrl di grandi dimensioni, salviamo i chunk
              let effectiveDataUrl = att.dataUrl;

              // Se l'allegato locale per qualche ragione non ha dataUrl nell'oggetto passato ma è chunked,
              // recuperalo da IndexedDB per assicurarsi che i dati non vadano persi
              if (!effectiveDataUrl && att.isChunked) {
                const store = this.getCollectionsToSync().find(c => c.fb === collectionName)?.store;
                if (store) {
                  const localRecord = await idbGet<any>(store, data.id, this.tripId);
                  const foundAtt = localRecord?.attachments?.find((a: any) => a.id === att.id);
                  if (foundAtt?.dataUrl) effectiveDataUrl = foundAtt.dataUrl;
                }
              }

              if (effectiveDataUrl && effectiveDataUrl.length > 300 * 1024) {
                const chunkMeta = await uploadAttachmentChunks(this.tripId, {
                  ...att,
                  dataUrl: effectiveDataUrl
                });
                sanitizedAttachments.push({
                  id: att.id,
                  name: att.name,
                  type: att.type,
                  size: att.size,
                  createdAt: att.createdAt,
                  isChunked: true,
                  totalChunks: chunkMeta.totalChunks
                });
              } else {
                sanitizedAttachments.push(att);
              }
            }

            payloadToSync.attachments = sanitizedAttachments;
          } catch (chunkErr) {
            console.error(`[SyncService] Errore chunking allegati per ${data.id}:`, chunkErr);
          }
        }
      }

      const normType = normalizeEntityType(collectionName);
      const isOperationalWithCreds = OPERATIONAL_ENTITIES_WITH_VAULT.has(normType);

      if (isOperationalWithCreds) {
        const { publicDoc, privateCredentialsDoc } = splitEntitySecurityData(
          normType as any,
          this.tripId,
          payloadToSync
        );

        // SCRITTURA ATOMICA E SICUREZZA CASSAFORTE (P0):
        // Se la modifica contiene sia dati pubblici sia private_credentials, usa scrittura atomica batch
        // per evitare salvataggi parziali. Se è solo pubblica, NON tocca la cassaforte.
        if (privateCredentialsDoc && isCloudAuthorized(this.tripId)) {
          const vaultId = getVaultDocId(normType, data.id);
          const privDocRef = doc(db, 'trips', this.tripId, 'private_credentials', vaultId);
          const cleanPrivate = this.cleanUndefinedValues(privateCredentialsDoc);
          const cleanPublic = this.cleanUndefinedValues(publicDoc);

          if (typeof writeBatch === 'function') {
            assertAuthorized();
            const batch = writeBatch(db);
            batch.set(privDocRef, cleanPrivate, { merge: true });
            batch.set(docRef, cleanPublic, { merge: true });
            try {
              if (guardedReplay) {
                await commitVerifiedReplay([{ ref: privDocRef, value: cleanPrivate }, { ref: docRef, value: cleanPublic }]);
              } else {
                await batch.commit();
              }
            } catch (batchErr: any) {
              const isPerm = batchErr?.code === 'permission-denied' || batchErr?.message?.includes('Missing or insufficient permissions');
              setLastSyncFailure(this.tripId, {
                entityType,
                dataId: data.id,
                phase: 'batch_credentials_public',
                errorMessage: batchErr?.message || String(batchErr),
                isPermissionError: isPerm,
                batchIndistinguishable: true
              });
              throw batchErr;
            }
          } else {
            // Fallback verificabile e sicuro per ambienti privi di writeBatch:
            // Scrivi cassaforte prima del documento pubblico; se il documento pubblico fallisce, rilancia per mantenere in coda
            assertAuthorized();
            try {
              await safeSet(privDocRef, cleanPrivate, { merge: true });
            } catch (privErr: any) {
              const isPerm = privErr?.code === 'permission-denied' || privErr?.message?.includes('Missing or insufficient permissions');
              setLastSyncFailure(this.tripId, {
                entityType: 'private_credentials',
                dataId: vaultId,
                phase: 'batch_credentials_public',
                errorMessage: privErr?.message || String(privErr),
                isPermissionError: isPerm,
                batchIndistinguishable: false
              });
              throw privErr;
            }
            try {
              assertAuthorized();
              await safeSet(docRef, cleanPublic, { merge: true });
            } catch (pubErr: any) {
              const isPerm = pubErr?.code === 'permission-denied' || pubErr?.message?.includes('Missing or insufficient permissions');
              setLastSyncFailure(this.tripId, {
                entityType,
                dataId: data.id,
                phase: 'public_document',
                errorMessage: pubErr?.message || String(pubErr),
                isPermissionError: isPerm,
                batchIndistinguishable: false
              });
              console.error(`[SyncService] Fallimento scrittura documento pubblico dopo cassaforte per ${collectionName}/${data.id}: rilancio per conservare in coda.`, pubErr);
              throw pubErr;
            }
          }
        } else {
          // Modifica SOLO pubblica: NON tocca la cassaforte private_credentials
          const cleanPublic = this.cleanUndefinedValues(publicDoc);
          try {
            await safeSet(docRef, cleanPublic, { merge: true });
          } catch (pubErr: any) {
            const isPerm = pubErr?.code === 'permission-denied' || pubErr?.message?.includes('Missing or insufficient permissions');
            setLastSyncFailure(this.tripId, {
              entityType,
              dataId: data.id,
              phase: 'public_document',
              errorMessage: pubErr?.message || String(pubErr),
              isPermissionError: isPerm,
              batchIndistinguishable: false
            });
            throw pubErr;
          }
        }
      } else {
        const cleanPayload = this.cleanUndefinedValues(stampPublicDocument(collectionName, payloadToSync));
        try {
          await safeSet(docRef, cleanPayload, { merge: true });
        } catch (settingsErr: any) {
          const isPerm = settingsErr?.code === 'permission-denied' || settingsErr?.message?.includes('Missing or insufficient permissions');
          setLastSyncFailure(this.tripId, {
            entityType: 'settings',
            dataId: data?.id,
            phase: 'tombstone_setting',
            errorMessage: settingsErr?.message || String(settingsErr),
            isPermissionError: isPerm,
            batchIndistinguishable: false
          });
          throw settingsErr;
        }
      }
      console.log(`[Cloud Sync] Salvato ${entityType} ${data.id}`);
    }
      assertAuthorized();
      if (guardedReplay && data.updatedAt !== originalLocalRevision) {
        await alignLocalRevision(data).catch(() => {});
      }
      await this.removePendingPushFromStore(collectionName, data.id, { action, data, mutationId: options.mutationId });
      setLastSyncTimestamp(this.tripId, Date.now());
      setLastSyncError(this.tripId, null);
      setLastSyncFailure(this.tripId, null);
      invalidateSyncReportCache();
      this.emitSyncStatus();
    } catch (pushErr: any) {
      const errMsg = pushErr?.message || String(pushErr);
      const isPerm = errMsg.includes('Missing or insufficient permissions') || pushErr?.code === 'permission-denied';
      setLastSyncError(this.tripId, errMsg);
      if (!getLastSyncFailure(this.tripId)) {
        setLastSyncFailure(this.tripId, {
          entityType,
          dataId: data?.id,
          phase: 'generic',
          errorMessage: errMsg,
          isPermissionError: isPerm
        });
      }
      this.emitSyncStatus();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('roadbook_cloud_sync_error', {
          detail: { tripId: this.tripId, entityType, id: data?.id, error: errMsg }
        }));
      }
      console.warn(`[SyncService] pushToCloud non riuscito per ${entityType}/${data.id} (lockdown o offline): memorizzo in coda persistente.`, errMsg);
      recordPushSyncDiagnostic({ stage: 'cloud_sync_error', entityType, error: errMsg });
      throw pushErr;
    }

    if (options.notifyCollaborators && options.mutationId) {
      void recordPushMutation({
        tripId: this.tripId,
        entityType,
        action,
        entityId: data.id,
        mutationId: options.mutationId,
        changeKind,
        changedFields,
        data: action === 'save' ? data : undefined,
      }).catch(() => undefined);
    }
  }

  private captureCloudReadFence(privileged: boolean): () => boolean {
    const uid = auth?.currentUser?.uid || '';
    return () => {
      if (this.isDestroyed || (auth?.currentUser?.uid || '') !== uid ||
        (getTripConfig?.()?.id ?? this.tripId) !== this.tripId) return false;
      const role = getAuthoritativeCloudRole?.();
      // A reconnect is not a revocation. Do not write a public-only snapshot
      // over the same editor's richer local copy while their role is uncertain.
      if (uid && !auth?.currentUser?.isAnonymous && (role === 'checking' || role === 'offline')) return false;
      return isCloudAuthorized(this.tripId) === privileged;
    };
  }

  // --- 2. CLOUD TO LOCAL ---
  private setupCloudListeners() {
    const collectionsToSync = this.getCollectionsToSync();
    const revision = ++this.listenerRevision;

    // Debounce globale: evita di inondare l'UI con notifiche su bulk sync iniziale
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = (entityType: string, action: 'save' | 'delete', data: any) => {
      notifyDataChanged(entityType, action, data, 'cloud');
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        // Evento globale per far ricaricare tutte le view
        window.dispatchEvent(new Event('roadbook_cloud_synced'));
        refreshTimer = null;
      }, 600);
    };

    collectionsToSync.forEach(({ fb, store }) => {
      const privileged = isCloudAuthorized(this.tripId);
      const isScopeCurrent = this.captureCloudReadFence(privileged);
      const canApply = () => revision === this.listenerRevision && isScopeCurrent();
      const viewerCollections = ['giorni', 'attivita', 'alloggi', 'trasporti', 'tappe', 'ristoranti', 'shopping', 'bagagli'];
      if (!privileged && !viewerCollections.includes(fb)) return;
      const colRef = collection(db, 'trips', this.tripId, fb);
      const unsubSlot = this.unsubscribes.length;
      this.unsubscribes.push(() => {});

      const attachListener = (useStrictV2Query: boolean) => {
        const readable = (privileged || !useStrictV2Query)
          ? colRef
          : query(colRef, where('publicSchemaVersion', '==', 2));

        const unsub = onSnapshot(readable, async (snapshot) => {
        if (!canApply()) return;
        // Ignoriamo i nostri stessi salvataggi locali non ancora confermati dal server
        const promises: Promise<void>[] = [];

        snapshot.docChanges().forEach((change) => {
          if (change.doc.metadata.hasPendingWrites) return;
          const data = change.doc.data();
          const docId = change.doc.id;

          // Ignoriamo i chunk degli allegati per non inquinare lo store dei documenti
          if (fb === 'documenti' && docId.startsWith('att_chunk_')) {
            return;
          }
          // Ignoriamo sempre chiavi strettamente per-dispositivo in settings
          if (fb === 'settings' && (docId.startsWith('device_role_backup') || docId.startsWith('device_session_backup') || docId.startsWith('trip_config_backup'))) {
            return;
          }

          if (change.type === 'added' || change.type === 'modified') {
            promises.push(
              (async () => {
                if (!canApply()) return;
                if (fb === 'settings' && docId.startsWith('tombstone_')) {
                  if (!privileged || snapshot.metadata?.fromCache || change.doc.metadata.fromCache) return;
                  const outcome=await this.reconcileRemoteTombstone(docId,data,canApply);
                  if (outcome.deleted && canApply()) {
                    const parsed=this.parseTombstone(docId,data)!;
                    scheduleRefresh(this.mapCollectionToEntity(parsed.entityType)||parsed.entityType,'delete',{id:parsed.deletedId});
                  }
                  if(outcome.saved && canApply()) scheduleRefresh('settings','save',{id:docId});
                  return;
                }
                if (!privileged && classifyLegacyRecord(fb, data) === 'requires_classification') {
                  await idbDelete(store, docId, this.tripId).catch(() => {});
                  return;
                }
                const markerId=`tombstone_${fb}_${docId}`;
                const tombstoneSetting=await idbGet<any>(STORES.SETTINGS,markerId,this.tripId);
                if (tombstoneSetting?.value) {
                  const parsed=this.parseTombstone(markerId,tombstoneSetting);
                  if (!parsed || tombstoneSetting.value.pendingReview || snapshot.metadata?.fromCache || change.doc.metadata.fromCache
                    || !(normalizeTimestamp(data?.createdAt)>parsed.deletedAt) || await hasPendingMutation(this.tripId,fb,docId)) return;
                  if(!canApply()) return;
                  if(!await idbClearTombstoneAtRevision(this.tripId,tombstoneSetting,canApply)) return;
                  if ((this.tripId==='0000'||this.tripId==='default') && typeof localStorage!=='undefined') {
                    try { localStorage.removeItem(markerId); } catch {}
                  }
                }

                let localData: any = null;
                try {
                  const isPendingInQueue = await hasPendingMutation(this.tripId, fb, docId);
                  if (isPendingInQueue) {
                    console.log(`[Cloud Sync] Conservo mutazione locale pendente in coda per ${fb}/${docId} - ignorato snapshot.`);
                    return;
                  }

                  localData = await idbGet<any>(store, docId, this.tripId);
                  const normType = normalizeEntityType(fb);

                  // 1. Se il dato locale esiste, controlla l'equivalenza strutturale:
                  // Se sono già identici, è un vero echo o dato già allineato.
                  if (localData) {
                    const { isEquivalent } = compareCandidateWithRemote(normType, this.tripId, localData, data);
                    if (isEquivalent) {
                      console.log(`[Cloud Sync] Ignorato Pull per ${fb}/${docId} - Dato locale gia' allineato (echo server)`);
                      return;
                    }
                  }

                  const localUpdated = normalizeTimestamp(localData?.updatedAt);
                  const serverUpdated = normalizeTimestamp(data?.updatedAt);

                  // 2. Protezione da documenti remoti privi di timestamp valido su 0000:
                  if (localData && localUpdated > 0 && serverUpdated <= 0 && this.tripId === '0000') {
                    console.warn(`[Cloud Sync] Rilevata divergenza su documento remoto privo di timestamp valido per ${fb}/${docId}: preservo entrambe le versioni.`);
                    await saveConflictBackup({
                      tripId: this.tripId,
                      entityType: normType,
                      dataId: docId,
                      localData,
                      serverData: data,
                      conflictType: 'unreliable_timestamp_conflict',
                      serverUpdated,
                      localUpdated,
                      status: 'pending_review'
                    });
                    return;
                  }

                  // 3. Il dato remoto differisce dal dato locale (!isEquivalent) e questo dispositivo NON ha mutazioni pendenti in coda.
                  // Anche se localUpdated >= serverUpdated a causa di clock skew tra dispositivi,
                  // la modifica remota proveniente da Firestore (da un collaboratore autorizzato) è legittima.
                  // Procedi con il pull.
                } catch (e) {}
                
                if (!canApply()) return;
                let itemToStore: any = { ...data, id: docId };
                let mergedPrivate = false;
                if (isCloudAuthorized(this.tripId)) {
                  const normType = normalizeEntityType(fb);
                  if (OPERATIONAL_ENTITIES_WITH_VAULT.has(normType)) {
                    const vaultId = getVaultDocId(normType, docId);
                    try {
                      const { getDoc } = await import('firebase/firestore');
                      const privDocSnap = await getDoc(doc(db, 'trips', this.tripId, 'private_credentials', vaultId)).catch(() => null);
                      if (privDocSnap && privDocSnap.exists()) {
                        itemToStore = mergeEntitySecurityData(itemToStore, privDocSnap.data() as any);
                        mergedPrivate = true;
                      }
                    } catch (e) {}
                  }
                }
                if (!mergedPrivate && localData && isCloudAuthorized(this.tripId)) {
                  // Preserva sempre i dati economici e sensibili locali già presenti in IndexedDB
                  itemToStore = mergeEntitySecurityData(itemToStore, localData);
                }

                if (!canApply()) return;
                if (!privileged) itemToStore = sanitizePublicDocument(itemToStore);
                // Se l'item dal cloud ha allegati salvati in chunk, ricomponiamo i dataUrl
                // preservando sempre i dataUrl locali se già presenti
                if (Array.isArray(itemToStore.attachments) && itemToStore.attachments.length > 0) {
                  const resolvedAttachments = [];
                  for (const att of itemToStore.attachments) {
                    if (att.isChunked && !att.dataUrl) {
                      // Prova a recuperare il dataUrl dal record locale
                      const localAtt = localData?.attachments?.find((la: any) => la.id === att.id);
                      if (localAtt && localAtt.dataUrl) {
                        resolvedAttachments.push({ ...att, dataUrl: localAtt.dataUrl });
                      } else {
                        try {
                          const { downloadAttachmentFromChunks } = await import('./attachmentChunkService');
                          const reconstructed = await downloadAttachmentFromChunks(this.tripId, att);
                          if (reconstructed && reconstructed.dataUrl) {
                            resolvedAttachments.push(reconstructed);
                          } else {
                            resolvedAttachments.push(att);
                          }
                        } catch (reconstructErr) {
                          console.warn(`[Cloud Sync] Errore ricomposizione chunk per ${att.id}:`, reconstructErr);
                          resolvedAttachments.push(att);
                        }
                      }
                    } else {
                      resolvedAttachments.push(att);
                    }
                  }
                  itemToStore.attachments = resolvedAttachments;
                }
                
                if (!canApply()) return;
                await idbPut(store, itemToStore, this.tripId);
                if (fb === 'settings' && docId.startsWith('collision_decision_')) {
                  try {
                    const { syncIncomingCollisionDecision } = await import('../utils/overlapDetection');
                    syncIncomingCollisionDecision(itemToStore);
                  } catch {}
                }
                setLastSyncTimestamp(this.tripId, Date.now());
                this.emitSyncStatus();
                const entityType = this.mapCollectionToEntity(fb) || fb;
                scheduleRefresh(entityType, 'save', itemToStore);
                console.log(`[Cloud Sync] Pull ${fb}/${docId}`);
              })().catch(err => console.error(`[Cloud Sync] Errore idbPut ${fb}:`, err))
            );
          } else if (change.type === 'removed') {
            promises.push(
              (async () => {
                if (!canApply() || !privileged || fb==='settings' || snapshot.metadata?.fromCache || change.doc.metadata.fromCache) return;
                // A query removal may simply be a rollback or changed visibility.
                // Require a fresh, server-confirmed tombstone, not cached flags.
                const markerId=`tombstone_${fb}_${docId}`;
                const tsSnap=await getDocFromServer(doc(db,'trips',this.tripId,'settings',markerId)).catch(()=>null);
                if (!canApply() || !tsSnap?.exists() || tsSnap.metadata?.fromCache || tsSnap.metadata?.hasPendingWrites) return;
                const outcome=await this.reconcileRemoteTombstone(markerId,tsSnap.data(),canApply);
                if (!outcome.deleted || !canApply()) return;
                setLastSyncTimestamp(this.tripId,Date.now());
                this.emitSyncStatus();
                scheduleRefresh(this.mapCollectionToEntity(fb)||fb,'delete',{id:docId});
              })().catch(err => console.error(`[Cloud Sync] Errore idbDelete ${fb}:`, err))
            );
          }
        });

        await Promise.all(promises);
      }, (error: any) => {
        if (!canApply()) return;
        if (isFirestoreQuotaError(error)) {
          this.recordQuotaBackoff(error);
        }
        if (!this.isDestroyed && !privileged && !useStrictV2Query && error?.code === 'permission-denied') {
          try { this.unsubscribes[unsubSlot]?.(); } catch {}
          attachListener(true);
          return;
        }
        console.error(`[Cloud Sync] Errore ascolto ${fb}:`, error);
      });

        this.unsubscribes[unsubSlot] = unsub;
      };

      attachListener(false);
    });
  }

  public getTripId(): string {
    return this.tripId;
  }

  public destroy() {
    this.isDestroyed = true;
    if (activeSyncService === this) {
      activeSyncService = null;
    }
    if (this.deferredListenerTimer) {
      clearTimeout(this.deferredListenerTimer);
      this.deferredListenerTimer = null;
    }
    if (this.autoSyncDebounceTimer) {
      clearTimeout(this.autoSyncDebounceTimer);
      this.autoSyncDebounceTimer = null;
    }
    this.unsubscribes.forEach(unsub => unsub());
    this.unsubscribes = [];
    this.domListeners.forEach(({ target, type, listener }) => {
      target.removeEventListener(type, listener);
    });
    this.domListeners = [];
  }

  public async purgeSensitiveLocalCache(): Promise<void> {
    const currentUid = auth?.currentUser?.uid || null;
    const isRevoked = isTripAuthRevoked(this.tripId);
    const storesToPurge = [
      STORES.ALLOGGI,
      STORES.TRASPORTI,
      STORES.ATTIVITA,
      STORES.TAPPE,
      STORES.RISTORANTI,
      STORES.SHOPPING,
      STORES.SPESE,
      STORES.DOCUMENTI,
      STORES.NOTE,
      STORES.SETTINGS
    ];

    for (const store of storesToPurge) {
      try {
        const records = await idbGetAll<any>(store, this.tripId);
        for (const rec of records) {
          if (!rec || !rec.id) continue;
          if (store === STORES.SETTINGS) {
            // Tombstones are operational state, not deleted content. Removing them
            // would allow a later snapshot to resurrect an explicitly deleted row.
            if (rec.id.startsWith('tombstone_')) {
              const value = rec.value || {};
              await idbPut(store, { id: rec.id, value: {
                deletedAt: value.deletedAt, timestamp: value.timestamp,
                entityType: value.entityType, dataId: value.dataId, pendingReview: value.pendingReview,
              } }, this.tripId);
              continue;
            }
            if (rec.id === 'device_session_backup') {
              if (!isRevoked && rec.value?.tripId === this.tripId
                  && (!rec.value.uid || !currentUid || rec.value.uid === currentUid)) {
                await idbPut(store, { id: rec.id, value: {
                  tripId: this.tripId, uid: currentUid || rec.value.uid || null,
                  role: 'viewer', authenticated: rec.value.authenticated === true,
                  updatedAt: Date.now(),
                } }, this.tripId);
              } else {
                await idbDelete(store, rec.id, this.tripId);
              }
              continue;
            }
            if (rec.id === 'trip_config_backup') {
              if (!isRevoked && rec.value?.id === this.tripId) {
                await idbPut(store, {
                  id: rec.id,
                  value: {
                    id: rec.value.id,
                    title: rec.value.title,
                    startDate: rec.value.startDate,
                    endDate: rec.value.endDate,
                    totalDays: rec.value.totalDays,
                    ownerName: rec.value.ownerName,
                    headerImageUrl: rec.value.headerImageUrl,
                  }
                }, this.tripId);
              } else {
                await idbDelete(store, rec.id, this.tripId);
              }
              continue;
            }
            if (rec.id === 'device_role_backup') {
              await idbDelete(store, rec.id, this.tripId);
              continue;
            }
            if (rec.id === 'theme' && typeof rec.value === 'string') continue;
          }
          const fullyPrivate = [STORES.SPESE, STORES.DOCUMENTI, STORES.NOTE, STORES.SETTINGS].includes(store as any);
          const sanitized = sanitizePublicDocument(rec);
          const sameUserWork = !isRevoked && (!rec.ownerUid || !currentUid || rec.ownerUid === currentUid);
          if (sameUserWork && (fullyPrivate || JSON.stringify(sanitized) !== JSON.stringify(rec))) {
            // Preserve offline work in the existing isolated archive before hiding it
            // from the Viewer-facing cache. Never enqueue these copies for cloud sync.
            await saveConflictBackup({
              tripId: this.tripId, entityType: store, dataId: rec.id,
              ownerUid: currentUid || undefined,
              localData: rec, serverData: null, conflictType: 'private_cache_copy', status: 'archived_private_cache'
            });
          }
          if (fullyPrivate) {
            await idbDelete(store, rec.id, this.tripId);
          } else {
            await idbPut(store, sanitized, this.tripId);
          }
        }
      } catch (err) {
        console.warn(`[SyncService] Errore bonifica cache locale per store ${store}:`, err);
      }
    }
    console.log('[SyncService] Bonifica cache locale completata: rimosse credenziali sensibili da IndexedDB.');
  }

  private mapEntityToCollection(entity: string): string | null {
    switch(entity) {
      case 'giorni': return 'giorni';
      case 'attivita':
      case 'activity': return 'attivita';
      case 'alloggi':
      case 'alloggio': return 'alloggi';
      case 'trasporti':
      case 'trasporto': return 'trasporti';
      case 'documenti': return 'documenti';
      case 'tappe':
      case 'tappa': return 'tappe';
      case 'ristoranti':
      case 'ristorante': return 'ristoranti';
      case 'shopping': return 'shopping';
      case 'spese':
      case 'spesa': return 'spese';
      case 'note':
      case 'nota':
      case 'notes':
      case 'scadenza':
      case 'scadenze': return 'note';
      case 'bagagli':
      case 'bagaglio': return 'bagagli';
      case 'settings': return 'settings';
      default: return null;
    }
  }

  private mapCollectionToEntity(col: string): string | null {
    switch(col) {
      case 'giorni': return 'giorni';
      case 'attivita': return 'attivita';
      case 'alloggi': return 'alloggi';
      case 'trasporti': return 'trasporti';
      case 'documenti': return 'documenti';
      case 'tappe': return 'tappe';
      case 'ristoranti': return 'ristoranti';
      case 'shopping': return 'shopping';
      case 'spese': return 'spese';
      case 'note': return 'note';
      case 'bagagli': return 'bagagli';
      case 'settings': return 'settings';
      default: return null;
    }
  }
}
