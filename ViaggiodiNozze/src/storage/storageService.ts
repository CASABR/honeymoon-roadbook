import { DEPOSIT_RECORD_PREFIX, depositId, isDepositRecord, validateDepositUpdate, type DepositRecord, type DepositTerms, type DepositUpdate } from '../utils/depositTracker';
import { activityPaymentTogglePatch, samePriceSnapshot, canQuickCancelActivity, validateCancellation, priceEntityAsActivity, preserveCancelledPrice, cancellationPayment, type PriceCategory, type PriceEntity } from '../utils/activityCancellation';
import { restaurantPriceConfirmationPatch } from '../utils/restaurantMoney';
import { isTaskTappa } from '../utils/taskTappa';
import type { Giorno, Attivita, ActivityCancellation, Alloggio, Trasporto, TransportAttachment, TravelDocument, RoutingCacheItem, Tappa, Ristorante, Shopping, Spesa, DeviceRole, NotaViaggio, Scadenza, Bagaglio, DayMapsRoutes, DayMapRouteEntry, DayRouteTransportMode } from '../types';
import {
  STORES,
  type StoreName,
  idbGetAll,
  idbReadCollectionsForTrip,
  idbRecoverBackupRecords,
  idbCommitRemoteTombstone,
  type BackupRecoveryResult,
  type BackupRecoveryRow,
  idbGet,
  idbGetForTrip,
  idbPut,
  idbPutPrivateMetadataAtRevision,
  idbPutExistingAtRevision,
  idbPatchExisting,
  idbApplyDayStopBatch,
  idbReadDayImportSnapshot,
  idbApplyTypedDayPlan,
  idbDelete,
  getActiveTripId,
  MASTER_TRIP_ID
} from './indexedDB';
import { formatDateIT, normalizeTimestamp } from '../utils/tripDates';
import { getTripConfig } from '../utils/tripConfig';
import { assertCanMutate, getAuthorizedLocalEditorRole } from '../utils/useAuthIdentity';
import { isProtectedStop, matchingStops, type DayPlanRow, type DayPlan } from '../utils/dayPlanImport';
import { previewTypedDay, buildTypedDayOperations, type TypedDayPreview } from '../utils/typedDayPlan';
import { auth } from '../firebase';
import { getPendingMutations, getPendingConflictBackups } from './localMutationQueue';
import { compareTimelineItems } from '../utils/timelineOrdering';
import { sortDeadlines } from '../utils/deadlines';
import { lookupKnownCoordinate } from '../utils/geoCoordinatesHelper';

/** Canonical local itinerary records for one read cycle. Never mutate them in a projection. */
export interface TripScheduleSource {
  days: Giorno[];
  activities: Attivita[];
  transports: Trasporto[];
  tappe: Tappa[];
  ristoranti: Ristorante[];
  shopping: Shopping[];
  accommodations: Alloggio[];
}

export type TicketAttachmentEntity = 'trasporti' | 'attivita' | 'alloggi' | 'ristoranti' | 'shopping';
export interface TripWriteScope<E extends string = string> {
  readonly entity: E;
  readonly tripId: string;
  isCurrent: () => boolean;
  dispose: () => void;
}

export type TicketAttachmentScope = TripWriteScope<TicketAttachmentEntity | 'documenti'>;
export type ImportReviewRevision = {id:string;createdAt?:number|string;updatedAt?:number|string};
function assertImportRevision(expected: ImportReviewRevision | undefined, current: ImportReviewRevision | undefined): void {
  if (expected && (!current || current.id !== expected.id ||
      current.createdAt !== expected.createdAt || current.updatedAt !== expected.updatedAt)) {
    throw new Error('La card è stata modificata o rimossa. Riapri la revisione prima di salvare.');
  }
}

export interface TripBudgetGoal { amount: number; updatedAt: number; originalCurrency?: string; originalCost?: number; exchangeRate?: number; exchangeRateDate?: string; exchangeRateSource?: string; conversionType?: 'definitiva' | 'stimata'; syncScope?: 'device' | 'private' }
const PRIVATE_TRIP_BUDGET_ID = '__hounigo_trip_budget_goal_v1';
interface PrivateTripBudgetRecord extends Omit<TripBudgetGoal, 'amount' | 'syncScope'> {
  id: string;
  recordKind: 'budget_goal';
  amount: number | null;
  createdAt: number;
  baseUpdatedAt?: number;
}

export const SEED_FLAG_KEY = 'honeymoon_roadbook_seeded_v1';

/**
 * Calcola timestamp monotono crescente per prevenire regressioni temporali da clock skew tra dispositivi.
 * Conserva inoltre baseUpdatedAt per consentire al SyncService di distinguere tra clock skew e veri conflitti concorrenti.
 */
export function computeMonotonicUpdatedAt(candidate?: any): { updatedAt: number; baseUpdatedAt?: number } {
  const prevUpdated = normalizeTimestamp(candidate?.updatedAt || (typeof candidate === 'number' ? candidate : 0));
  const now = Date.now();
  const effectiveUpdated = Math.max(now, prevUpdated > 0 ? prevUpdated + 1 : now);
  return {
    updatedAt: effectiveUpdated,
    baseUpdatedAt: prevUpdated > 0 ? prevUpdated : undefined
  };
}

export function notifyDataChanged(entityType: string, action: 'save' | 'delete', data?: any, source: 'local' | 'cloud' = 'local'): void {
  if (typeof window === 'undefined') return;
  try {
    // 1. Evento specifico retrocompatibile
    window.dispatchEvent(new CustomEvent(`${entityType}_updated`, { detail: { action, data, source } }));
    // 2. Evento globale unificato per tutte le viste
    window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { entityType, action, data, source } }));
  } catch (err) {
    console.error('[StorageService] Errore dispatching notifyDataChanged:', err);
  }
}

/**
 * Unifica le note legacy ('notes', 'nota', 'noteCopilota') nel campo ufficiale 'noteCopilota'.
 * Preserva ogni contenuto senza cancellare nulla: se sono presenti più testi distinti,
 * li combina preservando ogni dettaglio.
 */
export function unifyCopilotNotes(...candidates: (string | undefined | null)[]): string | undefined {
  const clean = candidates
    .filter((c): c is string => typeof c === 'string' && Boolean(c.trim()))
    .map(c => c.trim());
  if (clean.length === 0) return undefined;
  const unique = Array.from(new Set(clean));
  return unique.join('\n\n');
}

/**
 * Servizio di persistenza locale astratto.
 * La UI interagisce esclusivamente con questa interfaccia asincrona,
 * garantendo che l'implementazione del database locale possa essere sostituita
 * o estesa per sincronizzazione remota senza intaccare i componenti.
 */
class StorageService {
  private memoryCache: Map<string, any[]> = new Map();
  private memoryScopeKey = '';
  private memoryScopeEpoch = 0;
  private memoryRevision = 0;
  private storeRevisions = new Map<string, number>();

  /** Even a delayed read from a previous account or a round-trip A→B→A
   * must not refill the latest cache or return another workspace's data. */
  private getMemoryScope() {
    const tripId = getActiveTripId();
    const key = JSON.stringify([tripId, auth?.currentUser?.uid || '']);
    if (key !== this.memoryScopeKey) {
      this.memoryScopeKey = key;
      this.memoryScopeEpoch++;
      this.memoryCache.clear();
      this.memoryRevision++;
      this.storeRevisions.clear();
    }
    return { tripId, epoch: this.memoryScopeEpoch };
  }

  private isMemoryScopeCurrent(scope: { tripId: string; epoch: number }): boolean {
    const now = this.getMemoryScope();
    return now.tripId === scope.tripId && now.epoch === scope.epoch;
  }

  private canContinueWrite(scope: { tripId: string; epoch: number }, entity?: string): boolean {
    if (!this.isMemoryScopeCurrent(scope)) return false;
    if (!entity) return true;
    try { assertCanMutate(entity); return true; } catch { return false; }
  }

  private assertWriteScope(scope: { tripId: string; epoch: number }, entity?: string): void {
    if (!this.canContinueWrite(scope, entity)) throw new Error('Sessione o autorizzazione cambiata. Riapri la schermata.');
  }

  private async readCachedCollection<T>(store: StoreName, normalize: (items: T[]) => T[] = items => items): Promise<T[]> {
    const scope = this.getMemoryScope();
    // A data mutation during the IDB read invalidates that read. Retry once;
    // never install stale results into the cache (including an apparent zero).
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!this.isMemoryScopeCurrent(scope)) return [];
      const existing = this.memoryCache.get(store);
      if (existing) return [...existing];
      const revision = this.memoryRevision;
      const storeRevision = this.storeRevisions.get(store) || 0;
      const items = await idbGetAll<T>(store, scope.tripId);
      if (!this.isMemoryScopeCurrent(scope)) return [];
      if (revision !== this.memoryRevision || storeRevision !== (this.storeRevisions.get(store) || 0)) continue;
      const next = normalize(items);
      this.memoryCache.set(store, next);
      return [...next];
    }
    // A busy sync can invalidate both attempts. Do not poison the cache.
    return [];
  }


  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('roadbook_data_mutated', (e: any) => {
        const entityType = e?.detail?.entityType;
        if (entityType && entityType !== 'all') {
          const storeMap: Record<string, string> = {
            giorni: STORES.GIORNI,
            giorno: STORES.GIORNI,
            day: STORES.GIORNI,
            days: STORES.GIORNI,
            attivita: STORES.ATTIVITA,
            attività: STORES.ATTIVITA,
            activity: STORES.ATTIVITA,
            activities: STORES.ATTIVITA,
            alloggi: STORES.ALLOGGI,
            alloggio: STORES.ALLOGGI,
            accommodation: STORES.ALLOGGI,
            accommodations: STORES.ALLOGGI,
            trasporti: STORES.TRASPORTI,
            trasporto: STORES.TRASPORTI,
            transport: STORES.TRASPORTI,
            transports: STORES.TRASPORTI,
            tappe: STORES.TAPPE,
            tappa: STORES.TAPPE,
            stage: STORES.TAPPE,
            stages: STORES.TAPPE,
            ristoranti: STORES.RISTORANTI,
            ristorante: STORES.RISTORANTI,
            restaurant: STORES.RISTORANTI,
            restaurants: STORES.RISTORANTI,
            shopping: STORES.SHOPPING,
            spese: STORES.SPESE,
            spesa: STORES.SPESE,
            documenti: STORES.DOCUMENTI,
            documento: STORES.DOCUMENTI,
            valigie: STORES.BAGAGLI,
            bagagli: STORES.BAGAGLI,
            bagaglio: STORES.BAGAGLI,
            note: STORES.NOTE,
            nota: STORES.NOTE,
            notes: STORES.NOTE,
            routes: STORES.ROUTES,
            settings: STORES.SETTINGS
          };
          const targetStore = storeMap[String(entityType).toLowerCase()] || entityType;
          this.clearMemoryCache(targetStore);
        } else {
          this.clearMemoryCache();
        }
      });

      window.addEventListener('roadbook_cloud_synced', () => {
        this.clearMemoryCache();
      });

      window.addEventListener('trip_config_changed', () => {
        this.getMemoryScope();
        this.clearMemoryCache();
      });
      window.addEventListener('houni_cloud_role_changed', () => { this.getMemoryScope(); });
    }
  }

  getCurrentTripId(): string {
    return getActiveTripId();
  }

  clearMemoryCache(store?: string): void {
    if (store) {
      this.storeRevisions.set(store, (this.storeRevisions.get(store) || 0) + 1);
      this.memoryCache.delete(store);
    } else {
      this.memoryRevision++;
      this.storeRevisions.clear();
      this.memoryCache.clear();
    }
  }

  // --- GIORNI ---
  async getDays(): Promise<Giorno[]> {
    try {
      const scope = this.getMemoryScope();
      const days = await this.readCachedCollection<Giorno>(STORES.GIORNI, items => items.sort((a, b) => ((a.date || '').split('-').length === 3 && (a.date || '').split('-')[0].length === 2 ? (a.date || '').split('-').reverse().join('-') : (a.date || '')).localeCompare(((b.date || '').split('-').length === 3 && (b.date || '').split('-')[0].length === 2 ? (b.date || '').split('-').reverse().join('-') : (b.date || '')))));
      return this.isMemoryScopeCurrent(scope) ? (scope.tripId === MASTER_TRIP_ID || scope.tripId === 'default' ? days : days.filter(day => !this.isTombstoneActiveSync('giorni', day.id))) : [];
    } catch (err) {
      console.error('[StorageService] Errore lettura giorni:', err);
      return [];
    }
  }

  async saveDay(day: Giorno): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('giorni');
    const now = Date.now();
    const item: Giorno = {
      ...day,
      createdAt: day.createdAt || now,
      updatedAt: now
    };
    this.assertWriteScope(scope, 'giorni');
    if (!await this.validateSaveAgainstTombstone('giorni', item.id, item.createdAt)) {
      return;
    }
    this.clearMemoryCache(STORES.GIORNI);
    await idbPut(STORES.GIORNI, item, scope.tripId, () => this.canContinueWrite(scope, 'giorni'));
    this.assertWriteScope(scope, 'giorni');
    notifyDataChanged('giorni', 'save', item);
    try {
      if (!this.canContinueWrite(scope, 'giorni')) return;
      await this.removeTombstoneIfRecreated('giorni', item.id, item.createdAt);
    } catch (err) {
      console.warn('[StorageService] Errore rimozione tombstone post-ricreazione giorni:', err);
    }
  }

  async deleteDay(id: string): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('giorni');
    this.clearMemoryCache(STORES.GIORNI);
    if (!this.isMemoryScopeCurrent(scope)) throw new Error('Sessione cambiata. Riapri la card.');
    await this.recordTombstone('giorni', id);
    if (!this.isMemoryScopeCurrent(scope)) return;
    notifyDataChanged('giorni', 'delete', { id });
    try {
      const activities = await this.getActivities(id);
      for (const act of activities) {
        if (!this.isMemoryScopeCurrent(scope)) return;
        await this.deleteActivity(act.id);
      }
    } catch (err) {
      console.warn('[StorageService] Pulizia attività a cascata parziale:', err);
    }
  }

  // --- DAY MAPS ROUTES (Auto & Piedi con retrocompatibilità assoluta) ---
  async getDayMapsRoutes(date: string): Promise<DayMapsRoutes> {
    const scope = this.getMemoryScope();
    const routesSetting = await idbGet<any>(STORES.SETTINGS, `day_maps_routes_${date}`, scope.tripId);
    if (!this.isMemoryScopeCurrent(scope)) return {};
    let routes: DayMapsRoutes = routesSetting?.value || {};

    // Migrazione / Fallback retrocompatibile trasparente:
    // Se non c'è una configurazione nuova per questa data, controlla se esiste il vecchio link legacy
    if (!routes.driving && !routes.walking) {
      const legacySetting = await idbGet<any>(STORES.SETTINGS, `day_maps_link_${date}`, scope.tripId);
      if (!this.isMemoryScopeCurrent(scope)) return {};
      if (legacySetting?.value && typeof legacySetting.value === 'string' && legacySetting.value.trim()) {
        const legacyUrl = legacySetting.value.trim();
        const isWalking = legacyUrl.toLowerCase().includes('travelmode=walking') || legacyUrl.toLowerCase().includes('dirflg=w');
        const mode: DayRouteTransportMode = isWalking ? 'walking' : 'driving';
        const entry: DayMapRouteEntry = {
          url: legacyUrl,
          mode,
          isComplete: false,
          updatedAt: Date.now()
        };
        if (mode === 'walking') {
          routes = { walking: entry };
        } else {
          routes = { driving: entry };
        }
      }
    }
    return routes;
  }

  async saveDayMapsRoutes(date: string, routes: DayMapsRoutes): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('settings');
    const id = `day_maps_routes_${date}`;
    const data = { id, value: routes };
    await idbPut(STORES.SETTINGS, data, scope.tripId, () => this.canContinueWrite(scope, 'settings'));
    this.assertWriteScope(scope, 'settings');
    notifyDataChanged('settings', 'save', data);

    // Manteniamo sincronizzato anche il link legacy 'day_maps_link_${date}'
    // per massima retrocompatibilità con parti di codice o esportazioni preesistenti
    const primaryUrl = routes.driving?.url || routes.walking?.url || '';
    const legacyId = `day_maps_link_${date}`;
    if (primaryUrl) {
      const legacyData = { id: legacyId, value: primaryUrl };
      await idbPut(STORES.SETTINGS, legacyData, scope.tripId, () => this.canContinueWrite(scope, 'settings'));
      this.assertWriteScope(scope, 'settings');
      notifyDataChanged('settings', 'save', legacyData);
    } else {
      const before = await idbGet<any>(STORES.SETTINGS, legacyId, scope.tripId);
      await idbDelete(STORES.SETTINGS, legacyId, scope.tripId, () => this.canContinueWrite(scope, 'settings'));
      this.assertWriteScope(scope, 'settings');
      if (before) notifyDataChanged('settings', 'delete', { id: legacyId, previousValue: before.value });
    }
  }

  async getDayMapLink(date: string): Promise<string | null> {
    const scope = this.getMemoryScope();
    const routes = await this.getDayMapsRoutes(date);
    if (!this.isMemoryScopeCurrent(scope)) return null;
    if (routes.driving?.url) return routes.driving.url;
    if (routes.walking?.url) return routes.walking.url;
    const setting = await idbGet<any>(STORES.SETTINGS, `day_maps_link_${date}`, scope.tripId);
    return this.isMemoryScopeCurrent(scope) && setting ? setting.value : null;
  }

  async saveDayMapLink(date: string, link: string): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('settings');
    const currentRoutes = await this.getDayMapsRoutes(date);
    const updatedRoutes: DayMapsRoutes = {
      ...currentRoutes,
      driving: link ? { url: link, mode: 'driving', updatedAt: Date.now() } : null
    };
    this.assertWriteScope(scope, 'settings');
    await this.saveDayMapsRoutes(date, updatedRoutes);
  }

  // --- GENERIC SETTINGS & TOMBSTONES ---
  async getSetting<T = any>(key: string): Promise<T | null> {
    const scope = this.getMemoryScope();
    const setting = await idbGet<any>(STORES.SETTINGS, key, scope.tripId);
    return this.isMemoryScopeCurrent(scope) && setting ? setting.value : null;
  }

  async saveSetting(key: string, value: any): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('settings');
    if (value === null || value === undefined) {
      if (key.startsWith('tombstone_')) throw new Error('Marker di eliminazione protetto.');
      const before = await idbGet<any>(STORES.SETTINGS, key, scope.tripId);
      await idbDelete(STORES.SETTINGS, key, scope.tripId, () => this.canContinueWrite(scope, 'settings'));
      this.assertWriteScope(scope, 'settings');
      if (before) notifyDataChanged('settings', 'delete', { id: key, previousValue: before.value });
    } else {
      const data = { id: key, value };
      await idbPut(STORES.SETTINGS, data, scope.tripId, () => this.canContinueWrite(scope, 'settings'));
      this.assertWriteScope(scope, 'settings');
      notifyDataChanged('settings', 'save', data);
    }
  }

  /**
   * Verifica sincrona ultrarapida dello stato tombstone per impedire che
   * record eliminati riaffiorino durante i cicli di rendering o prima del completamento del pull cloud.
   */
  private localTombstoneMarker(tripId: string, key: string): string {
    return tripId === MASTER_TRIP_ID || tripId === 'default' ? key : `hounigo_tombstone_v2:${encodeURIComponent(tripId)}:${key}`;
  }

  isTombstoneActiveSync(entityType: string, id: string): boolean {
    if (!id) return false;
    if (typeof localStorage !== 'undefined') {
      try {
        if (localStorage.getItem(this.localTombstoneMarker(getActiveTripId(), `tombstone_${entityType}_${id}`)) === 'true') {
          return true;
        }
      } catch {}
    }
    return false;
  }

  /**
   * Registra una pietra tombale (tombstone) per un elemento eliminato intenzionalmente dall'utente.
   * Evita che seed o sinc reintroducano l'elemento cancellato.
   */
  async recordTombstone(entityType: string, id: string, expected?: { tripId: string; revision?: number; createdAt?: number }): Promise<void> {
    if (!id) throw new Error('Elemento mancante.');
    const scope = this.getMemoryScope();
    this.assertWriteScope(scope, entityType);
    if (expected && expected.tripId !== scope.tripId) throw new Error('Viaggio cambiato. Riapri la spesa.');
    const store = Object.values(STORES).find(name => name === entityType && name !== STORES.SETTINGS && name !== STORES.ROUTES);
    if (!store) throw new Error('Categoria non eliminabile.');
    const tombstoneKey = `tombstone_${entityType}_${id}`;
    const [before, previous] = await Promise.all([
      idbGet<any>(store, id, scope.tripId),
      idbGet<any>(STORES.SETTINGS, tombstoneKey, scope.tripId),
    ]);
    this.assertWriteScope(scope, entityType);
    if (!before) throw new Error('La card non è più presente. Aggiorna la schermata.');
    if (expected && (before.updatedAt !== expected.revision || before.createdAt !== expected.createdAt)) {
      throw new Error('La spesa è cambiata. Riaprila prima di eliminarla.');
    }
    const now = Date.now();
    const user = auth?.currentUser;
    const verifiedUid = (user && !user.isAnonymous && user.uid) ? user.uid : undefined;
    const tombstoneData = {
      id: tombstoneKey,
      value: {
        entityType, deletedId: id, timestamp: now, deletedAt: now, pending: true,
        baseUpdatedAt: normalizeTimestamp(before.updatedAt),
        baseCreatedAt: normalizeTimestamp(before.createdAt),
        ...(verifiedUid ? { explicitDeleteBy: verifiedUid } : {}),
      },
    };
    // Persist the exact deletion intent and remove the previous local row
    // together. A marker must never be published independently of its target.
    if (!await idbCommitRemoteTombstone(scope.tripId, store, id, before, previous, tombstoneData, true,
      () => this.canContinueWrite(scope, entityType))) {
      throw new Error('La card è cambiata. Riaprila prima di eliminarla.');
    }
    if ((scope.tripId === MASTER_TRIP_ID || scope.tripId === 'default') && typeof localStorage !== 'undefined') {
      try { localStorage.setItem(tombstoneKey, 'true'); } catch {}
    }
  }

  /**
   * Valida se un salvataggio è lecito in presenza di un eventuale tombstone attivo.
   * Criterio coerente con removeTombstoneIfRecreated e pushToCloud:
   * Consente il salvataggio solo se l'elemento è una ricreazione intenzionale con data di creazione
   * strettamente posteriore alla data di eliminazione registrata (createdAt > deletedAt).
   * Blocca il salvataggio di copie obsolete o zombie memorizzati prima della cancellazione.
   */
  async validateSaveAgainstTombstone(entityType: string, id: string, createdAt?: number): Promise<boolean> {
    if (!id) return true;
    const scope = this.getMemoryScope();
    const tombstoneKey = `tombstone_${entityType}_${id}`;
    const setting = await idbGet<any>(STORES.SETTINGS, tombstoneKey, scope.tripId);
    this.assertWriteScope(scope);
    if (!setting || !setting.value) return true;

    const deletedAt = normalizeTimestamp(setting.value.deletedAt || setting.value.timestamp);
    const itemCreatedAt = normalizeTimestamp(createdAt);

    if (itemCreatedAt > 0 && deletedAt > 0 && itemCreatedAt > deletedAt) {
      return true;
    }

    console.warn(`[StorageService] Rifiutato salvataggio per ${entityType}/${id}: tombstone attivo (cancellato a ${new Date(deletedAt).toISOString()}), elemento creato a ${itemCreatedAt > 0 ? new Date(itemCreatedAt).toISOString() : 'sconosciuto'}.`);
    return false;
  }

  /**
   * Rimuove il tombstone se l'elemento è stato ricreato intenzionalmente con timestamp successivo alla cancellazione.
   * Ritorna true se il tombstone è stato rimosso, false altrimenti.
   */
  async removeTombstoneIfRecreated(entityType: string, id: string, createdAt?: number): Promise<boolean> {
    if (!id) return false;
    const scope = this.getMemoryScope();
    const tombstoneKey = `tombstone_${entityType}_${id}`;
    const setting = await idbGet<any>(STORES.SETTINGS, tombstoneKey, scope.tripId);
    if (!this.isMemoryScopeCurrent(scope) || !setting || !setting.value) return false;

    const deletedAt = normalizeTimestamp(setting.value.deletedAt || setting.value.timestamp);
    const itemCreatedAt = normalizeTimestamp(createdAt);

    // Se l'elemento ha una data di creazione valida e successiva alla cancellazione, è una ricreazione valida
    if (itemCreatedAt > 0 && deletedAt > 0 && itemCreatedAt > deletedAt) {
      await idbDelete(STORES.SETTINGS, tombstoneKey, scope.tripId);
      if ((scope.tripId === MASTER_TRIP_ID || scope.tripId === 'default') && typeof localStorage !== 'undefined') {
        try { localStorage.removeItem(tombstoneKey); } catch (e) {}
      }
      // Non inviamo notifyDataChanged('settings', 'delete') sul Cloud qui:
      // il tombstone condiviso su Firestore non deve essere rimosso prima che tutti i dispositivi
      // abbiano potuto sincronizzare e scartare le proprie copie zombie pre-cancellazione.
      return true;
    }
    return false;
  }


  /**
   * Verifica se un elemento è stato eliminato intenzionalmente.
   */
  async isItemDeleted(entityType: string, id: string): Promise<boolean> {
    if (!id) return false;
    const scope = this.getMemoryScope();
    const tombstoneKey = `tombstone_${entityType}_${id}`;
    if (typeof localStorage !== 'undefined' && localStorage.getItem(this.localTombstoneMarker(scope.tripId, tombstoneKey)) === 'true') {
      return true;
    }
    const setting = await idbGet<any>(STORES.SETTINGS, tombstoneKey, scope.tripId);
    return this.isMemoryScopeCurrent(scope) && Boolean(setting && setting.value && setting.value.pendingReview !== true);
  }

  /**
   * Seeding iniziale dei dati mock/default (tappe, attività, trasporti, documenti).
   * Viene eseguito ESCLUSIVAMENTE se e solo se l'app non è mai stata seedata
   * (verifica tramite SEED_FLAG_KEY in localStorage) o se lo store è TOTALMENTE VUOTO.
   *
   * VERIFICA DI INTEGRITÀ (fail-safe): se il flag è presente ma il DB è vuoto
   * (es. wipe dopo upgrade IndexedDB), esegue il re-seed di emergenza.
   */
  async initInitialSeedData(): Promise<void> {
    // No-op: il sistema non inietta più alcun mock data.
    // L'app partirà completamente vuota in caso di nuovo codice vacanza.
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SEED_FLAG_KEY, 'true');
    }
    await this.migrateNotesToCopilotNotes();
    return;
  }

  /**
   * Migrazione sicura: copia e unifica tutte le note legacy nel campo 'noteCopilota'
   * per tutte le categorie in IndexedDB, garantendo l'assoluta preservazione di ogni dato.
   */
  async migrateNotesToCopilotNotes(): Promise<void> {
    const scope = this.getMemoryScope();
    try {
      const stores = [
        STORES.ATTIVITA,
        STORES.ALLOGGI,
        STORES.TRASPORTI,
        STORES.TAPPE,
        STORES.RISTORANTI,
        STORES.SHOPPING
      ];
      for (const store of stores) {
        const items = await idbGetAll<any>(store, scope.tripId);
        if (!this.isMemoryScopeCurrent(scope)) return;
        let hasChanges = false;
        for (const item of items) {
          let itemChanged = false;
          if (store === STORES.TAPPE) {
            if (item.sottocategoria === 'Sosta fotografica') {
              item.sottocategoria = 'Spot fotografico';
              itemChanged = true;
            } else if (item.sottocategoria === 'Sosta' || item.sottocategoria === 'Sosta generica') {
              item.sottocategoria = 'Sosta tecnica';
              itemChanged = true;
            }
          }
          if (itemChanged) {
            await idbPut(store, item, scope.tripId, () => this.isMemoryScopeCurrent(scope));
            hasChanges = true;
          }
        }
        if (hasChanges) {
          this.clearMemoryCache(store);
        }
      }
    } catch (err) {
      console.warn('[StorageService] Errore migrazione:', err);
    }
  }

  async ensureMasterTripSeedData(): Promise<void> {
    return;
  }

  async ensureRefuels(): Promise<void> {
    return;
  }

  async logLocalDataCounts(prefix = '[StorageService] Conteggio IndexedDB'): Promise<void> {
    const [giorni, attivita, alloggi, trasporti, documenti, tappe, ristoranti, shopping, spese, note, bagagli] = await Promise.all([
      idbGetAll(STORES.GIORNI),
      idbGetAll(STORES.ATTIVITA),
      idbGetAll(STORES.ALLOGGI),
      idbGetAll(STORES.TRASPORTI),
      idbGetAll(STORES.DOCUMENTI),
      idbGetAll(STORES.TAPPE),
      idbGetAll(STORES.RISTORANTI),
      idbGetAll(STORES.SHOPPING),
      idbGetAll(STORES.SPESE),
      idbGetAll(STORES.NOTE),
      idbGetAll(STORES.BAGAGLI)
    ]);
    console.log(prefix, {
      giorni: giorni.length,
      attivita: attivita.length,
      alloggi: alloggi.length,
      trasporti: trasporti.length,
      documenti: documenti.length,
      tappe: tappe.length,
      ristoranti: ristoranti.length,
      shopping: shopping.length,
      spese: spese.length,
      note: note.length,
      bagagli: bagagli.length
    });
  }

  // --- ATTIVITA ---
  async getActivities(dayId?: string): Promise<Attivita[]> {
    try {
      const scope = this.getMemoryScope();
      const items = await this.readCachedCollection<Attivita>(STORES.ATTIVITA);
      if (!this.isMemoryScopeCurrent(scope)) return [];
      const activeItems = items.filter(a => !this.isTombstoneActiveSync('attivita', a.id));
      const filtered = dayId ? activeItems.filter(a => a.dayId === dayId) : activeItems;
      return [...filtered].map(a => {
        const cleanCopilot = (a.noteCopilota || '').trim() || undefined;
        const cleanNotes = (a.notes || (a as any).nota || '').trim() || undefined;
        return {
          ...a,
          noteCopilota: cleanCopilot,
          notes: cleanNotes,
          nota: cleanNotes,
          copilota: Boolean(cleanCopilot) || a.copilota || undefined
        };
      }).sort((a, b) => {
        if (a.time && b.time) return a.time.localeCompare(b.time);
        if (a.time) return -1;
        if (b.time) return 1;
        return a.title.localeCompare(b.title);
      });
    } catch (err) {
      console.error('[StorageService] Errore lettura attività:', err);
      return [];
    }
  }

  async saveActivity(activity: Attivita, editExisting = false, expectedReview?: ImportReviewRevision): Promise<void> {
    if (expectedReview) editExisting = true;
    const scope = this.getMemoryScope();
    assertCanMutate('attivita');
    const tripId = getActiveTripId();
    const uid = auth.currentUser?.uid;
    const mayContinue = () => {
      if (!this.isMemoryScopeCurrent(scope) || getActiveTripId() !== tripId || auth.currentUser?.uid !== uid) return false;
      try { assertCanMutate('attivita'); return true; } catch { return false; }
    };
    const previous = editExisting ? await idbGetForTrip<Attivita>(tripId, STORES.ATTIVITA, activity.id) : undefined;
    assertImportRevision(expectedReview, previous);
    if (editExisting) {
      if (!previous || !mayContinue()) throw new Error('Attività non disponibile o sessione cambiata. Nessun dato modificato.');
      activity = { ...previous, ...activity, id: previous.id, createdAt: previous.createdAt, updatedAt: previous.updatedAt };
    }
    const now = Date.now();
    let finalDayId = activity.dayId;
    let finalDate = activity.date;

    // Se l'attività ha una proprietà date valida, assicurati che dayId sia coerente
    if (finalDate && (!finalDayId || finalDayId.startsWith('day_'))) {
      finalDayId = `day_${finalDate}`;
    } else if (!finalDate && finalDayId && finalDayId.startsWith('day_')) {
      finalDate = finalDayId.replace('day_', '');
    }

    // Normalizza e sincronizza orario, orarioInizio, orarioRitrovo e time
    const rawTime = (activity.time || activity.orarioInizio || (activity as any).orario || activity.orarioRitrovo || '').trim();
    const effectiveTime = rawTime || undefined;
    const finalRitrovo = (activity.orarioRitrovo || rawTime || '').trim() || undefined;
    const finalInizio = (activity.orarioInizio || rawTime || '').trim() || undefined;

    const cleanCopilot = (activity.noteCopilota || '').trim() || undefined;
    const cleanNotes = (activity.notes || (activity as any).nota || '').trim() || undefined;
    const { updatedAt: effectiveUpdated, baseUpdatedAt } = computeMonotonicUpdatedAt(activity);

    const item: Attivita = {
      ...activity,
      dayId: finalDayId,
      date: finalDate,
      data: finalDate,
      time: effectiveTime,
      orarioInizio: finalInizio,
      orarioRitrovo: finalRitrovo,
      orario: effectiveTime, // Mantenuto allineato per compatibilità totale
      noteCopilota: cleanCopilot,
      notes: cleanNotes,
      copilota: Boolean(cleanCopilot) || activity.copilota || undefined,
      baseUpdatedAt: baseUpdatedAt || (activity as any).baseUpdatedAt,
      createdAt: activity.createdAt || now,
      updatedAt: effectiveUpdated
    } as any;
    this.assertWriteScope(scope, 'attivita');
    if (!await this.validateSaveAgainstTombstone('attivita', item.id, item.createdAt)) {
      if (editExisting) throw new Error('Attività rimossa. Nessun dato modificato.');
      return;
    }
    if (editExisting && previous) {
      await idbPutExistingAtRevision(tripId, STORES.ATTIVITA, previous, item, mayContinue);
      if (!mayContinue()) throw new Error('Attività salvata nel viaggio originale; sessione cambiata. Riapri la card.');
    } else {
      await idbPut(STORES.ATTIVITA, item, scope.tripId, () => this.canContinueWrite(scope, 'attivita'));
    }
    this.clearMemoryCache(STORES.ATTIVITA);
    this.assertWriteScope(scope, 'attivita');
    notifyDataChanged('attivita', 'save', item);
    if (editExisting) return;
    try {
      if (!this.canContinueWrite(scope, 'attivita')) return;
      await this.removeTombstoneIfRecreated('attivita', item.id, item.createdAt);
    } catch (err) {
      console.warn('[StorageService] Errore rimozione tombstone post-ricreazione attivita:', err);
    }
  }

  async setActivityCancellation(opened: Attivita, cancellation: ActivityCancellation | null, options?: { requireUnpaid?: boolean; restorePaid?: boolean }): Promise<Attivita> {
    return this.setPriceCancellation('attivita', opened as Attivita, cancellation, options);
  }

  async setPriceCancellation<T extends PriceEntity>(category: PriceCategory, opened: T, cancellation: ActivityCancellation | null, options?: { requireUnpaid?: boolean; restorePaid?: boolean }): Promise<T> {
    const store = { attivita: STORES.ATTIVITA, alloggi: STORES.ALLOGGI, trasporti: STORES.TRASPORTI,
      ristoranti: STORES.RISTORANTI, shopping: STORES.SHOPPING, spese: STORES.SPESE }[category];
    assertCanMutate(category);
    const tripId = getActiveTripId();
    const uid = auth.currentUser?.uid;
    const mayContinue = () => {
      if (getActiveTripId() !== tripId || auth.currentUser?.uid !== uid) return false;
      try { assertCanMutate(category); return true; } catch { return false; }
    };
    if (category === 'trasporti' && cancellation && !opened.cancellation) {
      const flight = opened as Trasporto;
      const ticket = (flight.bookingCode?.trim() || (flight as Trasporto & { pnr?: string }).pnr?.trim() || '').toLowerCase();
      if (flight.type === 'volo' && ticket) {
        const peers = await this.getTransports();
        if (peers.some(peer => peer.id !== flight.id && peer.type === 'volo' &&
          (peer.bookingCode?.trim() || (peer as Trasporto & { pnr?: string }).pnr?.trim() || '').toLowerCase() === ticket &&
          cancellationPayment(priceEntityAsActivity('trasporti', peer)).costNum > 0)) {
          throw new Error('Prezzo condiviso da più tratte dello stesso biglietto: separa gli importi prima di annullare una singola tratta.');
        }
      }
    }
    const item = await idbPatchExisting<T>(tripId, store, opened.id, current => {
      if (normalizeTimestamp(current.createdAt) !== normalizeTimestamp(opened.createdAt) ||
          this.isTombstoneActiveSync(category, opened.id)) {
        throw new Error('La card non è più disponibile. Nessun dato modificato.');
      }
      if (!samePriceSnapshot(opened, current)) {
        throw new Error('La card o il rimborso sono già cambiati. Riapri il prezzo aggiornato.');
      }
      const financial = priceEntityAsActivity(category, current);
      if (options?.restorePaid) {
        const previous = current.cancellation;
        if (cancellation !== null || previous?.refundStatus !== 'nessun_addebito' ||
            previous.paidEurCents || previous.refundEurCents ||
            !canQuickCancelActivity({ ...financial, cancellation: null })) {
          throw new Error('Il prezzo è cambiato. Controlla prima il rimborso.');
        }
        // One explicit tap, one atomic write. The original amount is never changed.
        if (category === 'spese') return { ...current, status: 'saldato', ...(Object.hasOwn(current, 'paymentStatus') ? { paymentStatus: 'saldato' } : {}), cancellation: null, ...computeMonotonicUpdatedAt(current) };
        const patch = activityPaymentTogglePatch({ ...financial, cancellation: null });
        return { ...current, ...patch, cancellation: null,
          ...(category === 'ristoranti' ? { status: patch.paymentStatus, costEstimated: false, completed: true } : {}),
          ...computeMonotonicUpdatedAt(current) };
      }
      if (options?.requireUnpaid && !canQuickCancelActivity(financial)) {
        throw new Error('Il pagamento è cambiato o non è verificato. Apri annullamento e rimborso.');
      }
      if (category !== 'attivita' && cancellation?.refundStatus === 'nessun_addebito' && !canQuickCancelActivity({ ...financial, cancellation: null })) {
        throw new Error('Risulta un pagamento o una valuta da verificare. Registra il rimborso senza azzerare l’addebito.');
      }
      validateCancellation(financial, cancellation);
      return { ...current, cancellation, ...computeMonotonicUpdatedAt(current) };
    }, mayContinue).catch(error => {
      if (mayContinue()) {
        this.clearMemoryCache(store);
        // Read-only notification: refresh stale UI, never enqueue a failed gesture.
        notifyDataChanged(category, 'save', undefined, 'cloud');
      }
      throw error;
    });
    if (!mayContinue()) throw new Error('Sessione cambiata. Riapri la card.');
    this.clearMemoryCache(store);
    notifyDataChanged(category, 'save', item);
    return item;
  }

  async togglePricePayment<T extends PriceEntity>(category: PriceCategory, opened: T): Promise<T> {
    const store = { attivita: STORES.ATTIVITA, alloggi: STORES.ALLOGGI, trasporti: STORES.TRASPORTI,
      ristoranti: STORES.RISTORANTI, shopping: STORES.SHOPPING, spese: STORES.SPESE }[category];
    assertCanMutate(category);
    const tripId = getActiveTripId();
    const uid = auth.currentUser?.uid;
    const mayContinue = () => {
      if (getActiveTripId() !== tripId || auth.currentUser?.uid !== uid) return false;
      try { assertCanMutate(category); return true; } catch { return false; }
    };
    const item = await idbPatchExisting<T>(tripId, store, opened.id, current => {
      if (normalizeTimestamp(current.createdAt) !== normalizeTimestamp(opened.createdAt) ||
          !samePriceSnapshot(opened, current) ||
          current.cancellation || this.isTombstoneActiveSync(category, opened.id)) {
        throw new Error('Prezzo non disponibile o già cambiato. Riprova.');
      }
      const financial = priceEntityAsActivity(category, current);
      if (category === 'spese') {
        const expense = current as Spesa;
        if (expense.currencyUncertain || !(expense.amount > 0)) throw new Error('Verifica prima importo e valuta.');
        const status = expense.status === 'saldato' ? 'da_saldare' : 'saldato';
        return { ...current, status, ...(Object.hasOwn(current, 'paymentStatus') ? { paymentStatus: status } : {}), ...computeMonotonicUpdatedAt(current) };
      }
      const patch = activityPaymentTogglePatch(financial);
      return { ...current, ...patch,
        ...(category === 'ristoranti' ? { status: patch.paymentStatus, costEstimated: false, completed: patch.paymentStatus === 'saldato' } : {}),
        ...computeMonotonicUpdatedAt(current) };
    }, mayContinue).catch(error => {
      if (mayContinue()) {
        this.clearMemoryCache(store);
        // Read-only notification: refresh stale UI, never enqueue a failed gesture.
        notifyDataChanged(category, 'save', undefined, 'cloud');
      }
      throw error;
    });
    if (!mayContinue()) throw new Error('Sessione cambiata. Riapri la card.');
    this.clearMemoryCache(store);
    notifyDataChanged(category, 'save', item);
    return item;
  }

  /** A type-only edit is a narrow, atomic patch. A simultaneous update to a
   * price, photo, coordinate or date is not a conflict, but changing the same
   * type or replacing/deleting the record still is. */
  async updateActivityType(opened: Attivita, next: Pick<Attivita, 'category' | 'sottocategoria'>): Promise<Attivita> {
    const scope = this.getMemoryScope();
    assertCanMutate('attivita');
    const uid = auth.currentUser?.uid;
    const mayContinue = () => this.canContinueWrite(scope, 'attivita') && auth.currentUser?.uid === uid;
    const item = await idbPatchExisting<Attivita>(scope.tripId, STORES.ATTIVITA, opened.id, current => {
      const created = normalizeTimestamp(current.createdAt);
      const openedCreated = normalizeTimestamp(opened.createdAt);
      if (!(created > 0 ? created === openedCreated : current.createdAt === opened.createdAt) ||
          current.sottocategoria !== opened.sottocategoria || current.category !== opened.category ||
          this.isTombstoneActiveSync('attivita', opened.id)) {
        throw new Error('La tipologia è stata modificata o la card rimossa. Riaprila prima di salvare.');
      }
      return { ...current, category: next.category, sottocategoria: next.sottocategoria, ...computeMonotonicUpdatedAt(current) };
    }, mayContinue);
    if (!mayContinue()) throw new Error('Sessione cambiata. Riapri la card.');
    this.clearMemoryCache(STORES.ATTIVITA);
    notifyDataChanged('attivita', 'save', item);
    return item;
  }

  async toggleActivityPayment(opened: Attivita): Promise<Attivita> {
    assertCanMutate('attivita');
    const tripId = getActiveTripId();
    const uid = auth.currentUser?.uid;
    const mayContinue = () => {
      if (getActiveTripId() !== tripId || auth.currentUser?.uid !== uid) return false;
      try { assertCanMutate('attivita'); return true; } catch { return false; }
    };
    const item = await idbPatchExisting<Attivita>(tripId, STORES.ATTIVITA, opened.id, current => {
      if (normalizeTimestamp(current.createdAt) !== normalizeTimestamp(opened.createdAt) ||
          !samePriceSnapshot(opened, current) ||
          this.isTombstoneActiveSync('attivita', opened.id)) {
        throw new Error('La scheda è cambiata. Riprova sul prezzo aggiornato.');
      }
      return { ...current, ...activityPaymentTogglePatch(current), ...computeMonotonicUpdatedAt(current) };
    }, mayContinue).catch(error => {
      if (mayContinue()) {
        this.clearMemoryCache(STORES.ATTIVITA);
        notifyDataChanged('attivita', 'save', undefined, 'cloud');
      }
      throw error;
    });
    if (!mayContinue()) throw new Error('Sessione cambiata. Riapri la card.');
    this.clearMemoryCache(STORES.ATTIVITA);
    notifyDataChanged('attivita', 'save', item);
    return item;
  }

  async deleteActivity(id: string): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('attivita');
    try {
      const tappe = await this.getTappe();
      const linked = tappe.filter(t => t.passeggiataId === id);
      for (const t of linked) {
        if (!this.isMemoryScopeCurrent(scope)) return;
        await this.updateTappa(t.id, { passeggiataId: undefined });
      }
    } catch (err) {
      console.warn('[StorageService] Errore scollegamento tappe figlie da passeggiata rimossa:', err);
    }
    this.clearMemoryCache(STORES.ATTIVITA);
    if (!this.isMemoryScopeCurrent(scope)) throw new Error('Sessione cambiata. Riapri la card.');
    await this.recordTombstone('attivita', id);
    if (!this.isMemoryScopeCurrent(scope)) return;
    notifyDataChanged('attivita', 'delete', { id });
  }

  // --- ALLOGGI ---
  async getAccommodations(): Promise<Alloggio[]> {
    try {
      const scope = this.getMemoryScope();
      const records = await this.readCachedCollection<Alloggio>(STORES.ALLOGGI, items => {
        const activeItems = items.filter(acc => !this.isTombstoneActiveSync('alloggi', acc.id));
        const normalized = activeItems.map(acc => {
          const cleanCopilot = (acc.noteCopilota || '').trim() || undefined;
        const cleanNotes = (acc.notes || (acc as any).nota || '').trim() || undefined;
        return {
          ...acc,
          noteCopilota: cleanCopilot,
          notes: cleanNotes,
          nota: cleanNotes,
          copilota: Boolean(cleanCopilot) || acc.copilota || undefined
        };
        });
        const sorted = normalized.sort((a, b) => ((a.checkIn || '').split('-').length === 3 && (a.checkIn || '').split('-')[0].length === 2 ? (a.checkIn || '').split('-').reverse().join('-') : (a.checkIn || '')).localeCompare(((b.checkIn || '').split('-').length === 3 && (b.checkIn || '').split('-')[0].length === 2 ? (b.checkIn || '').split('-').reverse().join('-') : (b.checkIn || ''))));
        return sorted;
      });
      if (!this.isMemoryScopeCurrent(scope)) return [];
      return records.filter(acc => !this.isTombstoneActiveSync('alloggi', acc.id));
    } catch (err) {
      console.error('[StorageService] Errore lettura alloggi:', err);
      return [];
    }
  }

  async getAlloggi(): Promise<Alloggio[]> {
    return this.getAccommodations();
  }

  async saveAccommodation(acc: Alloggio, editExisting = false, expectedReview?: ImportReviewRevision): Promise<void> {
    if (expectedReview) editExisting = true;
    const scope = this.getMemoryScope();
    assertCanMutate('alloggi');
    const priceTripId = getActiveTripId();
    const priceUid = auth.currentUser?.uid;
    const pricePrevious = await idbGetForTrip<Alloggio>(priceTripId, STORES.ALLOGGI, acc.id);
    if (!this.isMemoryScopeCurrent(scope) || getActiveTripId() !== priceTripId || auth.currentUser?.uid !== priceUid) throw new Error('Sessione cambiata. Riprova.');
    if (pricePrevious && Object.hasOwn(pricePrevious, 'cancellation')) acc = { ...acc, cancellation: pricePrevious.cancellation };
    const tripId = getActiveTripId();
    const uid = auth.currentUser?.uid;
    const mayContinue = () => {
      if (!this.isMemoryScopeCurrent(scope) || getActiveTripId() !== tripId || auth.currentUser?.uid !== uid) return false;
      try { assertCanMutate('alloggi'); return true; } catch { return false; }
    };
    const previous = editExisting ? await idbGetForTrip<Alloggio>(tripId, STORES.ALLOGGI, acc.id) : undefined;
    assertImportRevision(expectedReview, previous);
    if (editExisting) {
      if (!previous || !mayContinue()) throw new Error('Alloggio non disponibile o sessione cambiata. Nessun dato modificato.');
      // The form sends only editable fields. Keep every omitted field from the
      // stored record (including legacy metadata, booking references and files).
      acc = { ...previous, ...acc, id: previous.id, createdAt: previous.createdAt, updatedAt: previous.updatedAt };
    }
    const now = Date.now();
    const cleanCopilot = (acc.noteCopilota || '').trim() || undefined;
    const cleanNotes = (acc.notes || (acc as any).nota || '').trim() || undefined;
    const cleanAcconto = acc.acconto || acc.depositPaid || undefined;
    const { updatedAt: effectiveUpdated, baseUpdatedAt } = computeMonotonicUpdatedAt(acc);
    let item: Alloggio = {
      ...acc,
      acconto: cleanAcconto,
      depositPaid: cleanAcconto,
      deposit: acc.deposit || (acc as any).cauzione || undefined,
      cauzione: (acc as any).cauzione || acc.deposit || undefined,
      noteCopilota: cleanCopilot,
      notes: cleanNotes,
      copilota: Boolean(cleanCopilot) || acc.copilota || undefined,
      baseUpdatedAt: baseUpdatedAt || (acc as any).baseUpdatedAt,
      createdAt: acc.createdAt || now,
      updatedAt: effectiveUpdated
    } as any;
    item = preserveCancelledPrice('alloggi', pricePrevious, item);
    this.assertWriteScope(scope, 'alloggi');
    if (!await this.validateSaveAgainstTombstone('alloggi', item.id, item.createdAt)) {
      if (editExisting) throw new Error('Alloggio rimosso. Nessun dato modificato.');
      return;
    }
    if (editExisting && previous) {
      await idbPutExistingAtRevision(tripId, STORES.ALLOGGI, previous, item, mayContinue);
      if (!mayContinue()) throw new Error('Alloggio salvato nel viaggio originale; sessione cambiata. Riapri la card.');
    } else {
      if (pricePrevious) {
      item = await idbPatchExisting<Alloggio>(priceTripId, STORES.ALLOGGI, item.id, current => {
        if (JSON.stringify(current.cancellation ?? null) !== JSON.stringify(pricePrevious.cancellation ?? null)) throw new Error('Il prezzo è cambiato. Riapri la card.');
        return preserveCancelledPrice('alloggi', current, item);
      }, () => {
        if (!this.isMemoryScopeCurrent(scope) || getActiveTripId() !== priceTripId || auth.currentUser?.uid !== priceUid || this.isTombstoneActiveSync('alloggi', item.id)) return false;
        try { assertCanMutate('alloggi'); return true; } catch { return false; }
      });
    } else await idbPut(STORES.ALLOGGI, item, scope.tripId, () => this.canContinueWrite(scope, 'alloggi'));
    }
    this.clearMemoryCache(STORES.ALLOGGI);
    this.assertWriteScope(scope, 'alloggi');
    notifyDataChanged('alloggi', 'save', item);
    if (editExisting) return; // An edit is never an explicit recreation.
    try {
      if (!this.canContinueWrite(scope, 'alloggi')) return;
      await this.removeTombstoneIfRecreated('alloggi', item.id, item.createdAt);
    } catch (err) {
      console.warn('[StorageService] Errore rimozione tombstone post-ricreazione alloggi:', err);
    }
  }

  /** Patch attachments without overwriting payment, check-in or other concurrent edits. */
  async updateAccommodationAttachments(displayed: Alloggio, attachments: TransportAttachment[]): Promise<Alloggio> {
    assertCanMutate('alloggi');
    const tripId = getActiveTripId();
    const uid = auth?.currentUser?.uid;
    const mayContinue = () => {
      if (getActiveTripId() !== tripId || auth?.currentUser?.uid !== uid ||
          this.isTombstoneActiveSync('alloggi', displayed.id)) return false;
      try { assertCanMutate('alloggi'); return true; } catch { return false; }
    };
    const updated = await idbPatchExisting<Alloggio>(tripId, STORES.ALLOGGI, displayed.id, current => {
      if (current.createdAt !== displayed.createdAt ||
          JSON.stringify(current.attachments || []) !== JSON.stringify(displayed.attachments || [])) {
        throw new Error('Gli allegati sono cambiati. Chiudi e riapri la card.');
      }
      return { ...current, attachments, ...computeMonotonicUpdatedAt(current) };
    }, mayContinue);
    if (!mayContinue()) throw new Error('Sessione cambiata. Riapri la card.');
    this.clearMemoryCache(STORES.ALLOGGI);
    notifyDataChanged('alloggi', 'save', updated);
    return updated;
  }

  async saveAlloggio(acc: Alloggio): Promise<void> {
    return this.saveAccommodation(acc);
  }

  async deleteAccommodation(id: string): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('alloggi');
    this.clearMemoryCache(STORES.ALLOGGI);
    if (!this.isMemoryScopeCurrent(scope)) throw new Error('Sessione cambiata. Riapri la card.');
    await this.recordTombstone('alloggi', id);
    if (!this.isMemoryScopeCurrent(scope)) return;
    notifyDataChanged('alloggi', 'delete', { id });
  }

  async deleteAlloggio(id: string): Promise<void> {
    return this.deleteAccommodation(id);
  }

  // --- TRASPORTI ---
  async seedTransports(force = false): Promise<void> {
    void force;
    return;
  }
  async getTransports(): Promise<Trasporto[]> {
    try {
      const scope = this.getMemoryScope();
      const records = await this.readCachedCollection<Trasporto>(STORES.TRASPORTI, items => {
        const activeItems = items.filter(tr => !this.isTombstoneActiveSync('trasporti', tr.id));
        const normalized = activeItems.map(tr => {
          const cleanCopilot = (tr.noteCopilota || '').trim() || undefined;
        const cleanNotes = ((tr as any).notes || (tr as any).nota || '').trim() || undefined;
        return {
          ...tr,
          noteCopilota: cleanCopilot,
          notes: cleanNotes,
          nota: cleanNotes,
          copilota: Boolean(cleanCopilot) || tr.copilota || undefined
        };
        });

        const sorted = normalized.sort((a, b) => {
          const dateCompare = ((a.date || '').split('-').length === 3 && (a.date || '').split('-')[0].length === 2 ? (a.date || '').split('-').reverse().join('-') : (a.date || '')).localeCompare(((b.date || '').split('-').length === 3 && (b.date || '').split('-')[0].length === 2 ? (b.date || '').split('-').reverse().join('-') : (b.date || '')));
          if (dateCompare !== 0) return dateCompare;
          if (a.departureTime && b.departureTime) return a.departureTime.localeCompare(b.departureTime);
          return 0;
        });
        return sorted;
      });
      if (!this.isMemoryScopeCurrent(scope)) return [];
      return records.filter(tr => !this.isTombstoneActiveSync('trasporti', tr.id));
    } catch (err) {
      console.error('[StorageService] Errore lettura trasporti:', err);
      return [];
    }
  }

  async saveTransport(transport: Trasporto, expectedReview?: ImportReviewRevision): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('trasporti');
    const priceTripId = getActiveTripId();
    const priceUid = auth.currentUser?.uid;
    const pricePrevious = await idbGetForTrip<Trasporto>(priceTripId, STORES.TRASPORTI, transport.id);
    if (!this.isMemoryScopeCurrent(scope) || getActiveTripId() !== priceTripId || auth.currentUser?.uid !== priceUid) throw new Error('Sessione cambiata. Riprova.');
    assertImportRevision(expectedReview, pricePrevious);
    if (expectedReview && pricePrevious) transport = {...transport,createdAt:pricePrevious.createdAt,updatedAt:pricePrevious.updatedAt};
    if (pricePrevious && Object.hasOwn(pricePrevious, 'cancellation')) transport = { ...transport, cancellation: pricePrevious.cancellation };
    const now = Date.now();
    const cleanCopilot = (transport.noteCopilota || '').trim() || undefined;
    const cleanNotes = ((transport as any).notes || (transport as any).nota || '').trim() || undefined;
    const cleanAcconto = (transport as any).acconto || transport.depositPaid || (transport as any).amountPaid || undefined;
    const { updatedAt: effectiveUpdated, baseUpdatedAt } = computeMonotonicUpdatedAt(transport);
    let item: Trasporto = {
      ...transport,
      data: transport.date,
      acconto: cleanAcconto,
      depositPaid: cleanAcconto,
      amountPaid: cleanAcconto,
      noteCopilota: cleanCopilot,
      notes: cleanNotes,
      copilota: Boolean(cleanCopilot) || transport.copilota || undefined,
      baseUpdatedAt: baseUpdatedAt || (transport as any).baseUpdatedAt,
      createdAt: transport.createdAt || now,
      updatedAt: effectiveUpdated
    } as any;
    item = preserveCancelledPrice('trasporti', pricePrevious, item);
    this.assertWriteScope(scope, 'trasporti');
    if (!await this.validateSaveAgainstTombstone('trasporti', item.id, item.createdAt)) {
      if (expectedReview) throw new Error('La card è stata rimossa. Riapri la revisione.');
      return;
    }
    this.clearMemoryCache(STORES.TRASPORTI);
    if (pricePrevious) {
      item = await idbPatchExisting<Trasporto>(priceTripId, STORES.TRASPORTI, item.id, current => {
        assertImportRevision(expectedReview, current);
        if (JSON.stringify(current.cancellation ?? null) !== JSON.stringify(pricePrevious.cancellation ?? null)) throw new Error('Il prezzo è cambiato. Riapri la card.');
        return preserveCancelledPrice('trasporti', current, item);
      }, () => {
        if (!this.isMemoryScopeCurrent(scope) || getActiveTripId() !== priceTripId || auth.currentUser?.uid !== priceUid || this.isTombstoneActiveSync('trasporti', item.id)) return false;
        try { assertCanMutate('trasporti'); return true; } catch { return false; }
      });
    } else await idbPut(STORES.TRASPORTI, item, scope.tripId, () => this.canContinueWrite(scope, 'trasporti'));
    this.assertWriteScope(scope, 'trasporti');
    notifyDataChanged('trasporti', 'save', item);
    if (expectedReview) return;
    try {
      if (!this.canContinueWrite(scope, 'trasporti')) return;
      await this.removeTombstoneIfRecreated('trasporti', item.id, item.createdAt);
    } catch (err) {
      console.warn('[StorageService] Errore rimozione tombstone post-ricreazione trasporti:', err);
    }
  }

  /** A ticket upload may await FileReader/compression BEFORE any save call.
   * Pin the initiating trip/account and invalidate on a switch, even A→B→A. */
  captureTicketAttachmentScope(entity: TicketAttachmentEntity | 'documenti'): TicketAttachmentScope {
    return this.captureTripWriteScope(entity);
  }

  captureTripWriteScope<E extends string>(entity: E): TripWriteScope<E> {
    const scope = this.getMemoryScope();
    this.assertWriteScope(scope, entity);
    let active = true;
    const isCurrent = () => active && this.canContinueWrite(scope, entity);
    const check = () => { if (!isCurrent()) active = false; };
    const events = ['trip_config_changed', 'houni_cloud_role_changed', 'houni_simulated_role_changed'];
    for (const event of events) window.addEventListener(event, check);
    const stopAuth = auth?.onAuthStateChanged?.(check);
    return { entity, tripId: scope.tripId, isCurrent, dispose: () => {
      active = false;
      for (const event of events) window.removeEventListener(event, check);
      stopAuth?.();
    } };
  }

  async getSmartImportCandidates(category: string, edit: TripWriteScope): Promise<any[]> {
    const stores: Record<string, StoreName> = {alloggio:STORES.ALLOGGI,attivita:STORES.ATTIVITA,tappa:STORES.TAPPE,
      trasporto:STORES.TRASPORTI,ristorante:STORES.RISTORANTI,shopping:STORES.SHOPPING};
    const store = stores[category];
    if (!store || edit.entity !== 'smart-import' || !edit.isCurrent()) throw new Error('Viaggio o categoria non disponibili.');
    const rows = await idbGetAll<any>(store,edit.tripId);
    if (!edit.isCurrent() || getActiveTripId() !== edit.tripId) throw new Error('Sessione cambiata.');
    return rows.filter(r=>r?.id && !this.isTombstoneActiveSync(store,r.id));
  }

  /** Patch only attachments on the original existing card, not the stale full
   * transport/activity after file processing. A concurrent attachment change
   * needs a retry; unrelated edits (price, cancellation, timing) survive. */
  async updateTicketAttachments<T extends Trasporto | Attivita | Alloggio | Ristorante | Shopping>(entity: TicketAttachmentEntity,
    displayed: T, attachments: TransportAttachment[], edit: TicketAttachmentScope): Promise<T> {
    const mayContinue = () => edit.entity === entity && edit.isCurrent()
      && getActiveTripId() === edit.tripId && !this.isTombstoneActiveSync(entity, displayed.id);
    if (!mayContinue()) throw new Error('Sessione o autorizzazione cambiata. Riapri la card.');
    const store = {trasporti:STORES.TRASPORTI,attivita:STORES.ATTIVITA,alloggi:STORES.ALLOGGI,ristoranti:STORES.RISTORANTI,shopping:STORES.SHOPPING}[entity];
    const updated = await idbPatchExisting<T>(edit.tripId, store, displayed.id, current => {
      if (current.createdAt !== displayed.createdAt ||
          JSON.stringify(current.attachments || []) !== JSON.stringify(displayed.attachments || [])) {
        throw new Error('Gli allegati sono cambiati. Chiudi e riapri la card.');
      }
      return { ...current, attachments, ...computeMonotonicUpdatedAt(current) };
    }, mayContinue);
    if (!mayContinue()) throw new Error('Sessione cambiata. Riapri la card.');
    this.clearMemoryCache(store);
    notifyDataChanged(entity, 'save', updated);
    return updated;
  }

  async deleteTransport(id: string): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('trasporti');
    this.clearMemoryCache(STORES.TRASPORTI);
    if (!this.isMemoryScopeCurrent(scope)) throw new Error('Sessione cambiata. Riapri la card.');
    await this.recordTombstone('trasporti', id);
    if (!this.isMemoryScopeCurrent(scope)) return;
    notifyDataChanged('trasporti', 'delete', { id });
  }

  // --- DOCUMENTI ---
  async getDocuments(options?: { strict?: boolean }): Promise<TravelDocument[]> {
    try {
      const scope = this.getMemoryScope();
      const rawItems = await idbGetAll<any>(STORES.DOCUMENTI, scope.tripId);
      if (!this.isMemoryScopeCurrent(scope)) {
        if (options?.strict) throw new Error('Sessione cambiata durante la lettura dei documenti.');
        return [];
      }
      const validItems: TravelDocument[] = [];

      for (const doc of rawItems) {
        if (!doc || !doc.id) continue;
        // Legacy attachment chunks are not document cards. A list read must
        // never delete cached file bytes, especially during a trip switch.
        if (typeof doc.id === 'string' && doc.id.startsWith('att_chunk_')) continue;
        if (this.isTombstoneActiveSync('documenti', doc.id)) {
          continue;
        }
        validItems.push(doc as TravelDocument);
      }

      return validItems;
    } catch (err) {
      console.error('[StorageService] Errore lettura documenti:', err);
      if (options?.strict) throw err;
      return [];
    }
  }

  /** Legacy compatibility: document suggestions now live in the explicit creation form.
   * Reading an empty trip must not recreate deleted records or write placeholders. */
  async ensureGenericDocumentTemplates(): Promise<TravelDocument[]> {
    return this.getDocuments();
  }

  async getDocumentById(id: string): Promise<TravelDocument | undefined> {
    try {
      const scope = this.getMemoryScope();
      const result = await idbGetForTrip<TravelDocument>(scope.tripId, STORES.DOCUMENTI, id);
      return this.isMemoryScopeCurrent(scope) && (scope.tripId === MASTER_TRIP_ID || scope.tripId === 'default' || !this.isTombstoneActiveSync('documenti', id)) ? result : undefined;
    } catch (err) {
      console.error('[StorageService] Errore lettura documento:', err);
      return undefined;
    }
  }

  async saveDocument(doc: TravelDocument): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('documenti');
    const now = Date.now();
    const { updatedAt: effectiveUpdated, baseUpdatedAt } = computeMonotonicUpdatedAt(doc);
    const item: TravelDocument = {
      ...doc,
      baseUpdatedAt: baseUpdatedAt || (doc as any).baseUpdatedAt,
      createdAt: (doc as any).createdAt || now,
      updatedAt: effectiveUpdated
    } as any;
    this.assertWriteScope(scope, 'documenti');
    if (!await this.validateSaveAgainstTombstone('documenti', item.id, (item as any).createdAt)) {
      return;
    }
    await idbPut(STORES.DOCUMENTI, item, scope.tripId, () => this.canContinueWrite(scope, 'documenti'));
    this.assertWriteScope(scope, 'documenti');
    notifyDataChanged('documenti', 'save', item);
    try {
      if (!this.canContinueWrite(scope, 'documenti')) return;
      await this.removeTombstoneIfRecreated('documenti', item.id, (item as any).createdAt);
    } catch (err) {
      console.warn('[StorageService] Errore rimozione tombstone post-ricreazione documenti:', err);
    }
  }

  /** Existing document edits must never recreate a removed row or overwrite a
   * newer version (including a scan added on the other device). */
  async updateDocumentFromDraft(original: TravelDocument, updated: TravelDocument): Promise<void> {
    const scope = this.getMemoryScope();
    const mayContinue = () => this.canContinueWrite(scope, 'documenti') &&
      !this.isTombstoneActiveSync('documenti', original.id);
    if (original.id !== updated.id || !mayContinue()) throw new Error('Sessione o documento cambiato.');
    let unchanged = false;
    const item = await idbPatchExisting<TravelDocument>(scope.tripId, STORES.DOCUMENTI, original.id, current => {
      const fields = Object.keys(updated).filter(key => !['updatedAt','baseUpdatedAt','createdAt'].includes(key)) as (keyof TravelDocument)[];
      if (current.createdAt === original.createdAt &&
          fields.every(key => JSON.stringify(current[key]) === JSON.stringify(updated[key]))) {
        // Retry after an uncertain acknowledgement: no duplicate logical write.
        unchanged = true;
        return current;
      }
      if (current.createdAt !== original.createdAt ||
          normalizeTimestamp(current.updatedAt) !== normalizeTimestamp(original.updatedAt) ||
          JSON.stringify(current.attachments || []) !== JSON.stringify(original.attachments || [])) {
        throw new Error('Il documento è cambiato. Chiudi e riapri per non perdere modifiche.');
      }
      return { ...current, ...updated, ...computeMonotonicUpdatedAt(current), createdAt: current.createdAt };
    }, mayContinue);
    if (!mayContinue()) throw new Error('Sessione o documento cambiato.');
    if (!unchanged) notifyDataChanged('documenti', 'save', item);
  }

  async deleteDocument(id: string): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('documenti');
    if (!this.isMemoryScopeCurrent(scope)) throw new Error('Sessione cambiata. Riapri la card.');
    await this.recordTombstone('documenti', id);
    if (!this.isMemoryScopeCurrent(scope)) return;
    notifyDataChanged('documenti', 'delete', { id });
  }

  // --- ROUTING CACHE ---
  async getRouteCache(id: string): Promise<RoutingCacheItem | undefined> {
    try {
      const scope = this.getMemoryScope();
      const route = await idbGet<RoutingCacheItem>(STORES.ROUTES, id, scope.tripId);
      return this.isMemoryScopeCurrent(scope) ? route : undefined;
    } catch (err) {
      console.error('[StorageService] Errore lettura cache percorso:', err);
      return undefined;
    }
  }

  async getAllRouteCaches(): Promise<RoutingCacheItem[]> {
    try {
      const scope = this.getMemoryScope();
      const routes = await idbGetAll<RoutingCacheItem>(STORES.ROUTES, scope.tripId);
      return this.isMemoryScopeCurrent(scope) ? routes : [];
    } catch (err) {
      console.error('[StorageService] Errore lettura percorsi:', err);
      return [];
    }
  }

  async saveRouteCache(item: RoutingCacheItem): Promise<void> {
    const scope = this.getMemoryScope();
    try {
      await idbPut(STORES.ROUTES, {
        ...item,
        updatedAt: Date.now()
      }, scope.tripId, () => this.isMemoryScopeCurrent(scope));
    } catch (err) {
      console.error('[StorageService] Errore salvataggio cache percorso:', err);
    }
  }

  // --- TAPPE ---
  async getTappe(): Promise<Tappa[]> {
    try {
      const scope = this.getMemoryScope();
      const records = await this.readCachedCollection<Tappa>(STORES.TAPPE, items => {
        const activeItems = items.filter(t => !this.isTombstoneActiveSync('tappe', t.id));
        const normalized = activeItems.map(t => {
          const cleanCopilot = (t.noteCopilota || '').trim() || undefined;
        const cleanNotes = ((t as any).notes || t.nota || '').trim() || undefined;
        return {
          ...t,
          noteCopilota: cleanCopilot,
          notes: cleanNotes,
          nota: cleanNotes,
          copilota: Boolean(cleanCopilot) || t.copilota || undefined
        };
        });
        const sorted = normalized.sort((a, b) => {
          const dateA = a.data || a.date || '';
          const dateB = b.data || b.date || '';
          if (dateA !== dateB) return dateA.localeCompare(dateB);
          const timeA = a.orario || (a as any).time || '';
          const timeB = b.orario || (b as any).time || '';
          if (timeA && timeB && timeA !== timeB) return timeA.localeCompare(timeB);
          if (a.order !== undefined && b.order !== undefined && a.order !== b.order) {
            return a.order - b.order;
          }
          return a.titolo.localeCompare(b.titolo);
        });
        return sorted;
      });
      if (!this.isMemoryScopeCurrent(scope)) return [];
      return records.filter(t => !this.isTombstoneActiveSync('tappe', t.id));
    } catch (err) {
      console.error('[StorageService] Errore lettura tappe:', err);
      return [];
    }
  }

  async getTappePerData(data: string): Promise<Tappa[]> {
    try {
      const all = await this.getTappe();
      return all.filter(t => t.data === data);
    } catch (err) {
      console.error('[StorageService] Errore lettura tappe per data:', err);
      return [];
    }
  }

  async previewTypedDayPlan(tripId: string, uid: string, plan: DayPlan, current: () => boolean): Promise<TypedDayPreview> {
    if (!current() || getActiveTripId() !== tripId || auth.currentUser?.uid !== uid || !getAuthorizedLocalEditorRole(tripId,uid)) throw new Error('Viaggio o sessione non autorizzati.');
    const snapshot = await idbReadDayImportSnapshot(tripId);
    if (!current() || getActiveTripId() !== tripId || auth.currentUser?.uid !== uid || !getAuthorizedLocalEditorRole(tripId,uid)) throw new Error('Sessione cambiata.');
    return previewTypedDay(plan,snapshot,(store,id)=>this.isTombstoneActiveSync(store,id));
  }

  async applyTypedDayPlan(tripId: string, uid: string, plan: DayPlan, preview: TypedDayPreview, selected: number[], current: () => boolean): Promise<number> {
    const mayContinue = () => Boolean(current() && getActiveTripId() === tripId && auth.currentUser?.uid === uid && getAuthorizedLocalEditorRole(tripId,uid));
    if (!mayContinue()) throw new Error('Viaggio o sessione non autorizzati.');
    for (const store of (plan.patchMode?['tappe','ristoranti','trasporti','alloggi','attivita','shopping']:['tappe','ristoranti','trasporti'])) assertCanMutate(store);
    const operations = await idbApplyTypedDayPlan(tripId,mayContinue,snapshot=>buildTypedDayOperations(
      plan,snapshot,preview,selected,uid,Date.now(),()=>crypto.randomUUID(),(store,id)=>this.isTombstoneActiveSync(store,id)
    ));
    // A confirmed commit still needs its normal sync notification if the
    // panel was closed after the transaction committed in the same trip.
    if (getActiveTripId() !== tripId || auth.currentUser?.uid !== uid || !getAuthorizedLocalEditorRole(tripId,uid)) return selected.length;
    for (const operation of operations) {
      this.clearMemoryCache(operation.store);
      if ((tripId === MASTER_TRIP_ID || tripId === 'default') && operation.store === 'settings' && operation.record.id.startsWith('tombstone_')) {
        try { localStorage.setItem(operation.record.id,'true'); } catch {}
      }
      if (operation.store !== 'settings' || !operation.record.id.startsWith('tombstone_'))
        notifyDataChanged(operation.store,operation.action,operation.action==='delete'?{id:operation.record.id}:operation.record);
    }
    return selected.length;
  }

  async applyDayPlan(tripId: string, uid: string, date: string,
    rows: { row: DayPlanRow; before?: Tappa }[], snapshot: Tappa[]): Promise<number> {
    const mayContinue = () => Boolean(getActiveTripId() === tripId && auth.currentUser?.uid === uid &&
      getAuthorizedLocalEditorRole(tripId, uid));
    assertCanMutate('tappe');
    if (!mayContinue() || !rows.length || rows.length > 30) throw new Error('Viaggio o sessione non autorizzati.');
    const sameDay = (t: Tappa) => (t.data || t.date) === date;
    const changes = rows.map(({row, before}) => {
      if (before && (!sameDay(before) || isProtectedStop(before) || this.isTombstoneActiveSync('tappe',before.id))) throw new Error('Tappa protetta: nessuna modifica applicata.');
      const now = Date.now();
      const after: Tappa = before
        ? { ...before, orario:row.time, time:row.time, ...computeMonotonicUpdatedAt(before) }
        : { id: crypto.randomUUID(), titolo:row.title, sottocategoria:'Tappa', data:date, date, dayId:'day_'+date,
            orario:row.time, time:row.time, nota:row.notes, notes:row.notes, createdAt:now, updatedAt:now };
      return { before, after };
    });
    await idbApplyDayStopBatch(tripId, changes, mayContinue, current => {
      const active = current.filter(t => sameDay(t) && !this.isTombstoneActiveSync('tappe',t.id));
      const fingerprint = (list: Tappa[]) => JSON.stringify(list.map(t => [t.id,t.updatedAt]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))));
      return fingerprint(active) === fingerprint(snapshot) && rows.every(({row,before}) => {
        const matches = matchingStops(row,active);
        return before ? matches.length === 1 && matches[0].id === before.id && !isProtectedStop(matches[0]) : matches.length === 0;
      });
    });
    this.clearMemoryCache(STORES.TAPPE);
    for (const item of changes) notifyDataChanged('tappe','save',item.after);
    return changes.length;
  }

  async addTappa(tappa: Omit<Tappa, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }): Promise<Tappa> {
    const scope = this.getMemoryScope();
    assertCanMutate('tappe');
    const now = Date.now();
    const cleanDate = tappa.data || tappa.date || '';
    const dayId = tappa.dayId || (cleanDate ? `day_${cleanDate}` : undefined);
    const targetId = tappa.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'tappa_' + now);
    if (tappa.id && !await this.validateSaveAgainstTombstone('tappe', targetId, undefined)) {
      throw new Error(`Impossibile aggiungere la tappa: ID ${targetId} contrassegnato da tombstone attivo.`);
    }
    const rawTime = (tappa.orario || (tappa as any).time || '').trim();
    const effectiveTime = rawTime || undefined;
    const cleanCopilot = (tappa.noteCopilota || '').trim() || undefined;
    const cleanNotes = (tappa.nota || (tappa as any).notes || '').trim() || undefined;
    const rawSub = tappa.sottocategoria;
    const cleanSub = rawSub === 'Sosta fotografica' ? 'Spot fotografico' : (rawSub === 'Sosta' || rawSub === 'Sosta generica' ? 'Sosta tecnica' : (rawSub || 'Tappa'));
    const newTappa: Tappa = {
      ...tappa,
      sottocategoria: cleanSub,
      orario: effectiveTime,
      time: effectiveTime,
      data: cleanDate,
      date: cleanDate,
      dayId,
      id: targetId,
      noteCopilota: cleanCopilot,
      nota: cleanNotes,
      notes: cleanNotes,
      copilota: Boolean(cleanCopilot) || tappa.copilota || undefined,
      createdAt: now,
      updatedAt: now
    };
    this.clearMemoryCache(STORES.TAPPE);
    await idbPut(STORES.TAPPE, newTappa, scope.tripId, () => this.canContinueWrite(scope, 'tappe'));
    this.assertWriteScope(scope, 'tappe');
    notifyDataChanged('tappe', 'save', newTappa);
    return newTappa;
  }

  async updateTappa(id: string, partial: Partial<Tappa>, expectedReview?: ImportReviewRevision): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('tappe');
    try {
      const existing = await idbGet<Tappa>(STORES.TAPPE, id, scope.tripId);
      if (!existing) throw new Error(`Tappa con id ${id} non trovata`);
      assertImportRevision(expectedReview, existing);
      const cleanDate = partial.data !== undefined ? partial.data : (partial.date !== undefined ? partial.date : existing.data);
      const dayId = partial.dayId || (cleanDate ? `day_${cleanDate}` : existing.dayId);
      const rawTime = partial.orario !== undefined 
        ? partial.orario 
        : (partial.time !== undefined ? partial.time : (existing.orario || (existing as any).time || ''));
      const effectiveTime = (typeof rawTime === 'string' ? rawTime.trim() : rawTime) || undefined;
      const cleanCopilot = partial.noteCopilota !== undefined ? (partial.noteCopilota || '').trim() || undefined : existing.noteCopilota;
      const cleanNotes = partial.nota !== undefined ? (partial.nota || '').trim() || undefined : ((partial as any).notes !== undefined ? ((partial as any).notes || '').trim() || undefined : (existing.nota || (existing as any).notes));
      const rawSub = partial.sottocategoria !== undefined ? partial.sottocategoria : existing.sottocategoria;
      const cleanSub = rawSub === 'Sosta fotografica' ? 'Spot fotografico' : (rawSub === 'Sosta' || rawSub === 'Sosta generica' ? 'Sosta tecnica' : (rawSub || 'Tappa'));
      const updated: Tappa = {
        ...existing,
        ...partial,
        sottocategoria: cleanSub,
        orario: effectiveTime,
        time: effectiveTime,
        data: cleanDate,
        date: cleanDate,
        dayId,
        id, // Garantisce che l'ID primario non venga alterato
        noteCopilota: cleanCopilot,
        nota: cleanNotes,
        notes: cleanNotes,
        copilota: Boolean(cleanCopilot) || partial.copilota || existing.copilota || undefined,
        ...(expectedReview ? computeMonotonicUpdatedAt(existing) : {updatedAt:Date.now()})
      };
      this.clearMemoryCache(STORES.TAPPE);
      if (expectedReview) await idbPutExistingAtRevision(scope.tripId, STORES.TAPPE,existing,updated,
        () => this.canContinueWrite(scope,'tappe') && !this.isTombstoneActiveSync('tappe',id));
      else await idbPut(STORES.TAPPE, updated, scope.tripId, () => this.canContinueWrite(scope, 'tappe'));
      this.assertWriteScope(scope, 'tappe');
      notifyDataChanged('tappe', 'save', updated);
    } catch (err) {
      console.error('[StorageService] Errore aggiornamento tappa:', err);
      throw err;
    }
  }

  async saveTappa(tappa: Tappa): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('tappe');
    const now = Date.now();
    const cleanDate = tappa.data || tappa.date || '';
    const dayId = tappa.dayId || (cleanDate ? `day_${cleanDate}` : undefined);
    const rawTime = (tappa.orario || (tappa as any).time || '').trim();
    const effectiveTime = rawTime || undefined;
    const cleanCopilot = (tappa.noteCopilota || '').trim() || undefined;
    const cleanNotes = (tappa.nota || (tappa as any).notes || '').trim() || undefined;
    const rawSub = tappa.sottocategoria;
    const cleanSub = rawSub === 'Sosta fotografica' ? 'Spot fotografico' : (rawSub === 'Sosta' || rawSub === 'Sosta generica' ? 'Sosta tecnica' : (rawSub || 'Tappa'));
    const { updatedAt: effectiveUpdated, baseUpdatedAt } = computeMonotonicUpdatedAt(tappa);
    const item: Tappa = {
      ...tappa,
      sottocategoria: cleanSub,
      orario: effectiveTime,
      time: effectiveTime,
      data: cleanDate,
      date: cleanDate,
      dayId,
      noteCopilota: cleanCopilot,
      nota: cleanNotes,
      notes: cleanNotes,
      copilota: Boolean(cleanCopilot) || tappa.copilota || undefined,
      baseUpdatedAt: baseUpdatedAt || (tappa as any).baseUpdatedAt,
      createdAt: tappa.createdAt || now,
      updatedAt: effectiveUpdated
    } as any;
    this.assertWriteScope(scope, 'tappe');
    if (!await this.validateSaveAgainstTombstone('tappe', item.id, item.createdAt)) {
      return;
    }
    this.clearMemoryCache(STORES.TAPPE);
    await idbPut(STORES.TAPPE, item, scope.tripId, () => this.canContinueWrite(scope, 'tappe'));
    this.assertWriteScope(scope, 'tappe');
    notifyDataChanged('tappe', 'save', item);
    try {
      if (!this.canContinueWrite(scope, 'tappe')) return;
      await this.removeTombstoneIfRecreated('tappe', item.id, item.createdAt);
    } catch (err) {
      console.warn('[StorageService] Errore rimozione tombstone post-ricreazione tappe:', err);
    }
  }

  /** Changes only the indicative hour of an existing card, including while offline. */
  async rescheduleTappaTime(displayed: Tappa, time: string): Promise<Tappa> {
    assertCanMutate('tappe');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Scegli un orario valido.');
    const tripId = getActiveTripId();
    const uid = auth.currentUser?.uid;
    const mayContinue = () => {
      if (getActiveTripId() !== tripId || auth.currentUser?.uid !== uid ||
          this.isTombstoneActiveSync('tappe', displayed.id)) return false;
      try { assertCanMutate('tappe'); return true; } catch { return false; }
    };
    const previous = await idbGetForTrip<Tappa>(tripId, STORES.TAPPE, displayed.id);
    if (!mayContinue() || !previous || previous.createdAt !== displayed.createdAt ||
        (previous.data || previous.date) !== (displayed.data || displayed.date) ||
        (previous.orario || previous.time) !== (displayed.orario || displayed.time) ||
        previous.timeStatus !== displayed.timeStatus || previous.timeStatus === 'confermato' ||
        !(previous.orario || previous.time)) {
      throw new Error('La tappa o l’orario è cambiato. Chiudi e riapri la card.');
    }
    if ((previous.orario || previous.time) === time) return previous;
    const revision = computeMonotonicUpdatedAt(previous);
    const updated: Tappa = { ...previous, orario: time, time, timeStatus: 'indicativo', ...revision };
    if (!await this.validateSaveAgainstTombstone('tappe', updated.id, updated.createdAt)) {
      throw new Error('La tappa non è più disponibile.');
    }
    await idbPutExistingAtRevision(tripId, STORES.TAPPE, previous, updated, mayContinue);
    if (!mayContinue()) throw new Error('Sessione cambiata. Riapri la card.');
    this.clearMemoryCache(STORES.TAPPE);
    notifyDataChanged('tappe', 'save', updated);
    return updated;
  }

  /** Task completion changes only the status, using the current stored revision. */
  async setTaskCompletion(displayed: Tappa, completed: boolean): Promise<Tappa> {
    assertCanMutate('tappe');
    const tripId = getActiveTripId();
    const uid = auth?.currentUser?.uid;
    const mayContinue = () => {
      if (getActiveTripId() !== tripId || auth?.currentUser?.uid !== uid ||
          this.isTombstoneActiveSync('tappe', displayed.id)) return false;
      try { assertCanMutate('tappe'); return true; } catch { return false; }
    };
    const previous = await idbGetForTrip<Tappa>(tripId, STORES.TAPPE, displayed.id);
    if (!mayContinue() || !previous || !isTaskTappa(previous) ||
        previous.createdAt !== displayed.createdAt) {
      throw new Error('Il task non è più disponibile. Riapri la card.');
    }
    if (Boolean(previous.completed) === completed) return previous;
    const updated: Tappa = { ...previous, completed, ...computeMonotonicUpdatedAt(previous) };
    if (!await this.validateSaveAgainstTombstone('tappe', updated.id, updated.createdAt)) {
      throw new Error('Il task non è più disponibile.');
    }
    await idbPutExistingAtRevision(tripId, STORES.TAPPE, previous, updated, mayContinue);
    if (!mayContinue()) throw new Error('Sessione cambiata. Riapri la card.');
    this.clearMemoryCache(STORES.TAPPE);
    notifyDataChanged('tappe', 'save', updated);
    return updated;
  }

  async deleteTappa(id: string): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('tappe');
    this.clearMemoryCache(STORES.TAPPE);
    if (!this.isMemoryScopeCurrent(scope)) throw new Error('Sessione cambiata. Riapri la card.');
    await this.recordTombstone('tappe', id);
    if (!this.isMemoryScopeCurrent(scope)) return;
    notifyDataChanged('tappe', 'delete', { id });
  }

  // --- RISTORANTI ---
  async getRistoranti(): Promise<Ristorante[]> {
    try {
      const scope = this.getMemoryScope();
      const records = await this.readCachedCollection<Ristorante>(STORES.RISTORANTI, items => {
        const activeItems = items.filter(r => !this.isTombstoneActiveSync('ristoranti', r.id));
        const normalized = activeItems.map(r => {
          const cleanCopilot = (r.noteCopilota || '').trim() || undefined;
        const cleanNotes = ((r as any).notes || r.nota || '').trim() || undefined;
        return {
          ...r,
          noteCopilota: cleanCopilot,
          notes: cleanNotes,
          nota: cleanNotes,
          copilota: Boolean(cleanCopilot) || r.copilota || undefined
        };
        });
        const sorted = normalized.sort((a, b) => {
          if (a.data && b.data) return ((a.data || '').split('-').length === 3 && (a.data || '').split('-')[0].length === 2 ? (a.data || '').split('-').reverse().join('-') : (a.data || '')).localeCompare(((b.data || '').split('-').length === 3 && (b.data || '').split('-')[0].length === 2 ? (b.data || '').split('-').reverse().join('-') : (b.data || '')));
          if (a.data) return -1;
          if (b.data) return 1;
          return a.nome.localeCompare(b.nome);
        });
        return sorted;
      });
      if (!this.isMemoryScopeCurrent(scope)) return [];
      return records.filter(r => !this.isTombstoneActiveSync('ristoranti', r.id));
    } catch (err) {
      console.error('[StorageService] Errore lettura ristoranti:', err);
      return [];
    }
  }

  async getRistorantiPerData(data: string): Promise<Ristorante[]> {
    try {
      const all = await this.getRistoranti();
      return all.filter(r => r.data === data || r.date === data || r.dayId === `day_${data}`);
    } catch (err) {
      console.error('[StorageService] Errore lettura ristoranti per data:', err);
      return [];
    }
  }

  async addRistorante(ristorante: Omit<Ristorante, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }): Promise<Ristorante> {
    const scope = this.getMemoryScope();
    assertCanMutate('ristoranti');
    const now = Date.now();
    const cleanDate = ristorante.data || ristorante.date || '';
    const dayId = ristorante.dayId || (cleanDate ? `day_${cleanDate}` : undefined);
    const targetId = ristorante.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'ristorante_' + now);
    if (ristorante.id && !await this.validateSaveAgainstTombstone('ristoranti', targetId, undefined)) {
      throw new Error(`Impossibile aggiungere il ristorante: ID ${targetId} contrassegnato da tombstone attivo.`);
    }
    const rawTime = (ristorante.orario || (ristorante as any).time || '').trim();
    const effectiveTime = rawTime || undefined;
    const cleanCopilot = (ristorante.noteCopilota || '').trim() || undefined;
    const cleanNotes = (ristorante.nota || (ristorante as any).notes || '').trim() || undefined;
    const newRistorante: Ristorante = {
      ...ristorante,
      orario: effectiveTime,
      time: effectiveTime,
      data: cleanDate,
      date: cleanDate,
      dayId,
      id: targetId,
      noteCopilota: cleanCopilot,
      nota: cleanNotes,
      notes: cleanNotes,
      copilota: Boolean(cleanCopilot) || ristorante.copilota || undefined,
      createdAt: now,
      updatedAt: now
    } as any;
    this.clearMemoryCache(STORES.RISTORANTI);
    await idbPut(STORES.RISTORANTI, newRistorante, scope.tripId, () => this.canContinueWrite(scope, 'ristoranti'));
    this.assertWriteScope(scope, 'ristoranti');
    notifyDataChanged('ristoranti', 'save', newRistorante);
    return newRistorante;
  }

  async updateRistorante(id: string, partial: Partial<Ristorante>, expectedReview?: ImportReviewRevision): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('ristoranti');
    try {
      const existing = await idbGet<Ristorante>(STORES.RISTORANTI, id, scope.tripId);
      if (!existing) throw new Error(`Ristorante con id ${id} non trovato`);
      assertImportRevision(expectedReview, existing);
      const cleanDate = partial.data !== undefined ? partial.data : (partial.date !== undefined ? partial.date : existing.data);
      const dayId = partial.dayId || (cleanDate ? `day_${cleanDate}` : existing.dayId);
      const rawTime = partial.orario !== undefined
        ? partial.orario
        : ((partial as any).time !== undefined ? (partial as any).time : (existing.orario || (existing as any).time || ''));
      const effectiveTime = (typeof rawTime === 'string' ? rawTime.trim() : rawTime) || undefined;
      const cleanCopilot = partial.noteCopilota !== undefined ? (partial.noteCopilota || '').trim() || undefined : existing.noteCopilota;
      const cleanNotes = partial.nota !== undefined ? (partial.nota || '').trim() || undefined : ((partial as any).notes !== undefined ? ((partial as any).notes || '').trim() || undefined : (existing.nota || (existing as any).notes));
      let updated: Ristorante = {
        ...existing,
        ...partial,
        orario: effectiveTime,
        time: effectiveTime,
        data: cleanDate,
        date: cleanDate,
        dayId,
        id, // ID primario preservato
        noteCopilota: cleanCopilot,
        nota: cleanNotes,
        notes: cleanNotes,
        copilota: Boolean(cleanCopilot) || partial.copilota || existing.copilota || undefined,
        ...(expectedReview ? computeMonotonicUpdatedAt(existing) : {updatedAt:Date.now()})
      } as any;
      this.clearMemoryCache(STORES.RISTORANTI);
      updated = preserveCancelledPrice('ristoranti', existing, updated);
      if (expectedReview) await idbPutExistingAtRevision(scope.tripId, STORES.RISTORANTI,existing,updated,
        () => this.canContinueWrite(scope,'ristoranti') && !this.isTombstoneActiveSync('ristoranti',id));
      else await idbPut(STORES.RISTORANTI, updated, scope.tripId, () => this.canContinueWrite(scope, 'ristoranti'));
      this.assertWriteScope(scope, 'ristoranti');
      notifyDataChanged('ristoranti', 'save', updated);
    } catch (err) {
      console.error('[StorageService] Errore aggiornamento ristorante:', err);
      throw err;
    }
  }

  async saveRistorante(r: Ristorante): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('ristoranti');
    const priceTripId = getActiveTripId();
    const priceUid = auth.currentUser?.uid;
    const pricePrevious = await idbGetForTrip<Ristorante>(priceTripId, STORES.RISTORANTI, r.id);
    if (!this.isMemoryScopeCurrent(scope) || getActiveTripId() !== priceTripId || auth.currentUser?.uid !== priceUid) throw new Error('Sessione cambiata. Riprova.');
    if (pricePrevious && Object.hasOwn(pricePrevious, 'cancellation')) r = { ...r, cancellation: pricePrevious.cancellation };
    const now = Date.now();
    const cleanDate = r.data || r.date || '';
    const dayId = r.dayId || (cleanDate ? `day_${cleanDate}` : undefined);
    const rawTime = (r.orario || (r as any).time || '').trim();
    const effectiveTime = rawTime || undefined;
    const cleanCopilot = (r.noteCopilota || '').trim() || undefined;
    const cleanNotes = (r.nota || (r as any).notes || '').trim() || undefined;
    const { updatedAt: effectiveUpdated, baseUpdatedAt } = computeMonotonicUpdatedAt(r);
    let item: Ristorante = {
      ...r,
      orario: effectiveTime,
      time: effectiveTime,
      data: cleanDate,
      date: cleanDate,
      dayId,
      noteCopilota: cleanCopilot,
      nota: cleanNotes,
      notes: cleanNotes,
      copilota: Boolean(cleanCopilot) || r.copilota || undefined,
      baseUpdatedAt: baseUpdatedAt || (r as any).baseUpdatedAt,
      createdAt: r.createdAt || now,
      updatedAt: effectiveUpdated
    } as any;
    item = preserveCancelledPrice('ristoranti', pricePrevious, item);
    this.assertWriteScope(scope, 'ristoranti');
    if (!await this.validateSaveAgainstTombstone('ristoranti', item.id, item.createdAt)) {
      return;
    }
    this.clearMemoryCache(STORES.RISTORANTI);
    if (pricePrevious) {
      item = await idbPatchExisting<Ristorante>(priceTripId, STORES.RISTORANTI, item.id, current => {
        if (JSON.stringify(current.cancellation ?? null) !== JSON.stringify(pricePrevious.cancellation ?? null)) throw new Error('Il prezzo è cambiato. Riapri la card.');
        return preserveCancelledPrice('ristoranti', current, item);
      }, () => {
        if (!this.isMemoryScopeCurrent(scope) || getActiveTripId() !== priceTripId || auth.currentUser?.uid !== priceUid || this.isTombstoneActiveSync('ristoranti', item.id)) return false;
        try { assertCanMutate('ristoranti'); return true; } catch { return false; }
      });
    } else await idbPut(STORES.RISTORANTI, item, scope.tripId, () => this.canContinueWrite(scope, 'ristoranti'));
    this.assertWriteScope(scope, 'ristoranti');
    notifyDataChanged('ristoranti', 'save', item);
    try {
      if (!this.canContinueWrite(scope, 'ristoranti')) return;
      await this.removeTombstoneIfRecreated('ristoranti', item.id, item.createdAt);
    } catch (err) {
      console.warn('[StorageService] Errore rimozione tombstone post-ricreazione ristoranti:', err);
    }
  }

  async toggleRestaurantPriceConfirmation(opened: Ristorante): Promise<Ristorante> {
    assertCanMutate('ristoranti');
    const tripId = getActiveTripId();
    const uid = auth.currentUser?.uid;
    const mayContinue = () => {
      if (getActiveTripId() !== tripId || auth.currentUser?.uid !== uid) return false;
      try { assertCanMutate('ristoranti'); return true; } catch { return false; }
    };
    const item = await idbPatchExisting<Ristorante>(tripId, STORES.RISTORANTI, opened.id, current => {
      if (normalizeTimestamp(current.createdAt) !== normalizeTimestamp(opened.createdAt) ||
          !samePriceSnapshot(opened, current) ||
          current.cancellation || this.isTombstoneActiveSync('ristoranti', opened.id)) {
        throw new Error('La scheda è cambiata. Riprova sul prezzo aggiornato.');
      }
      return { ...current, ...restaurantPriceConfirmationPatch(current), ...computeMonotonicUpdatedAt(current) };
    }, mayContinue).catch(error => {
      if (mayContinue()) { this.clearMemoryCache(STORES.RISTORANTI); notifyDataChanged('ristoranti', 'save', undefined, 'cloud'); }
      throw error;
    });
    if (!mayContinue()) throw new Error('Sessione cambiata. Riapri la card.');
    this.clearMemoryCache(STORES.RISTORANTI);
    notifyDataChanged('ristoranti', 'save', item);
    return item;
  }

  async deleteRistorante(id: string): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('ristoranti');
    this.clearMemoryCache(STORES.RISTORANTI);
    if (!this.isMemoryScopeCurrent(scope)) throw new Error('Sessione cambiata. Riapri la card.');
    await this.recordTombstone('ristoranti', id);
    if (!this.isMemoryScopeCurrent(scope)) return;
    notifyDataChanged('ristoranti', 'delete', { id });
  }

  // --- SHOPPING ---
  async getShopping(): Promise<Shopping[]> {
    try {
      const scope = this.getMemoryScope();
      const records = await this.readCachedCollection<Shopping>(STORES.SHOPPING, items => {
        const activeItems = items.filter(s => !this.isTombstoneActiveSync('shopping', s.id));
        const normalized = activeItems.map(s => {
          const cleanCopilot = (s.noteCopilota || '').trim() || undefined;
        const cleanNotes = ((s as any).notes || s.nota || '').trim() || undefined;
        return {
          ...s,
          noteCopilota: cleanCopilot,
          notes: cleanNotes,
          nota: cleanNotes,
          copilota: Boolean(cleanCopilot) || s.copilota || undefined
        };
        });
        const sorted = normalized.sort((a, b) => {
          if (a.data && b.data) return ((a.data || '').split('-').length === 3 && (a.data || '').split('-')[0].length === 2 ? (a.data || '').split('-').reverse().join('-') : (a.data || '')).localeCompare(((b.data || '').split('-').length === 3 && (b.data || '').split('-')[0].length === 2 ? (b.data || '').split('-').reverse().join('-') : (b.data || '')));
          if (a.data) return -1;
          if (b.data) return 1;
          return a.nome.localeCompare(b.nome);
        });
        return sorted;
      });
      if (!this.isMemoryScopeCurrent(scope)) return [];
      return records.filter(s => !this.isTombstoneActiveSync('shopping', s.id));
    } catch (err) {
      console.error('[StorageService] Errore lettura shopping:', err);
      return [];
    }
  }

  async getShoppingPerData(data: string): Promise<Shopping[]> {
    try {
      const all = await this.getShopping();
      return all.filter(s => s.data === data || s.date === data || s.dayId === `day_${data}`);
    } catch (err) {
      console.error('[StorageService] Errore lettura shopping per data:', err);
      return [];
    }
  }

  async addShopping(shopping: Omit<Shopping, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }): Promise<Shopping> {
    const scope = this.getMemoryScope();
    assertCanMutate('shopping');
    const now = Date.now();
    const cleanDate = shopping.data || shopping.date || '';
    const dayId = shopping.dayId || (cleanDate ? `day_${cleanDate}` : undefined);
    const targetId = shopping.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'shopping_' + now);
    if (shopping.id && !await this.validateSaveAgainstTombstone('shopping', targetId, undefined)) {
      throw new Error(`Impossibile aggiungere lo shopping: ID ${targetId} contrassegnato da tombstone attivo.`);
    }
    const rawTime = (shopping.orario || (shopping as any).time || '').trim();
    const effectiveTime = rawTime || undefined;
    const cleanCopilot = (shopping.noteCopilota || '').trim() || undefined;
    const cleanNotes = (shopping.nota || (shopping as any).notes || '').trim() || undefined;
    const newShopping: Shopping = {
      ...shopping,
      orario: effectiveTime,
      time: effectiveTime,
      data: cleanDate,
      date: cleanDate,
      dayId,
      id: targetId,
      noteCopilota: cleanCopilot,
      nota: cleanNotes,
      notes: cleanNotes,
      copilota: Boolean(cleanCopilot) || shopping.copilota || undefined,
      createdAt: now,
      updatedAt: now
    } as any;
    this.clearMemoryCache(STORES.SHOPPING);
    await idbPut(STORES.SHOPPING, newShopping, scope.tripId, () => this.canContinueWrite(scope, 'shopping'));
    this.assertWriteScope(scope, 'shopping');
    notifyDataChanged('shopping', 'save', newShopping);
    return newShopping;
  }

  async updateShopping(id: string, partial: Partial<Shopping>): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('shopping');
    try {
      const existing = await idbGet<Shopping>(STORES.SHOPPING, id, scope.tripId);
      if (!existing) throw new Error(`Shopping con id ${id} non trovato`);
      const cleanDate = partial.data !== undefined ? partial.data : (partial.date !== undefined ? partial.date : existing.data);
      const dayId = partial.dayId || (cleanDate ? `day_${cleanDate}` : existing.dayId);
      const rawTime = partial.orario !== undefined
        ? partial.orario
        : ((partial as any).time !== undefined ? (partial as any).time : (existing.orario || (existing as any).time || ''));
      const effectiveTime = (typeof rawTime === 'string' ? rawTime.trim() : rawTime) || undefined;
      const cleanCopilot = partial.noteCopilota !== undefined ? (partial.noteCopilota || '').trim() || undefined : existing.noteCopilota;
      const cleanNotes = partial.nota !== undefined ? (partial.nota || '').trim() || undefined : ((partial as any).notes !== undefined ? ((partial as any).notes || '').trim() || undefined : (existing.nota || (existing as any).notes));
      let updated: Shopping = {
        ...existing,
        ...partial,
        orario: effectiveTime,
        time: effectiveTime,
        data: cleanDate,
        date: cleanDate,
        dayId,
        id, // ID primario preservato
        noteCopilota: cleanCopilot,
        nota: cleanNotes,
        notes: cleanNotes,
        copilota: Boolean(cleanCopilot) || partial.copilota || existing.copilota || undefined,
        updatedAt: Date.now()
      } as any;
      this.clearMemoryCache(STORES.SHOPPING);
      updated = preserveCancelledPrice('shopping', existing, updated);
      await idbPut(STORES.SHOPPING, updated, scope.tripId, () => this.canContinueWrite(scope, 'shopping'));
      this.assertWriteScope(scope, 'shopping');
      notifyDataChanged('shopping', 'save', updated);
    } catch (err) {
      console.error('[StorageService] Errore aggiornamento shopping:', err);
      throw err;
    }
  }

  async saveShopping(s: Shopping, editExisting = false, expectedReview?: ImportReviewRevision): Promise<void> {
    if (expectedReview) editExisting = true;
    const scope = this.getMemoryScope();
    assertCanMutate('shopping');
    const priceTripId = getActiveTripId();
    const priceUid = auth.currentUser?.uid;
    const pricePrevious = await idbGetForTrip<Shopping>(priceTripId, STORES.SHOPPING, s.id);
    if (!this.isMemoryScopeCurrent(scope) || getActiveTripId() !== priceTripId || auth.currentUser?.uid !== priceUid) throw new Error('Sessione cambiata. Riprova.');
    if (pricePrevious && Object.hasOwn(pricePrevious, 'cancellation')) s = { ...s, cancellation: pricePrevious.cancellation };
    const tripId = getActiveTripId();
    const uid = auth.currentUser?.uid;
    const mayContinue = () => {
      if (!this.isMemoryScopeCurrent(scope) || getActiveTripId() !== tripId || auth.currentUser?.uid !== uid ||
          this.isTombstoneActiveSync('shopping', s.id)) return false;
      try { assertCanMutate('shopping'); return true; } catch { return false; }
    };
    const previous = editExisting ? await idbGetForTrip<Shopping>(tripId, STORES.SHOPPING, s.id) : undefined;
    assertImportRevision(expectedReview, previous);
    if (editExisting) {
      if (!previous || !mayContinue()) throw new Error('Card non disponibile o sessione cambiata. Nessun dato modificato.');
      // The form has no controls for attachments or legacy metadata. Keep the
      // current local values instead of dropping them whenever the form saves.
      const dateUnchanged = (previous.data || previous.date) === (s.data || s.date);
      s = { ...previous, ...s, id: previous.id, createdAt: previous.createdAt, updatedAt: previous.updatedAt,
        dayId: s.dayId ?? (dateUnchanged ? previous.dayId : undefined) };
    }
    const now = Date.now();
    const cleanDate = s.data || s.date || '';
    const dayId = s.dayId || (cleanDate ? `day_${cleanDate}` : undefined);
    const rawTime = (s.orario || (s as any).time || '').trim();
    const effectiveTime = rawTime || undefined;
    const cleanCopilot = (s.noteCopilota || '').trim() || undefined;
    const cleanNotes = (s.nota || (s as any).notes || '').trim() || undefined;
    const cleanAcconto = (s as any).acconto || (s as any).depositPaid || undefined;
    const { updatedAt: effectiveUpdated, baseUpdatedAt } = computeMonotonicUpdatedAt(s);
    let item: Shopping = {
      ...s,
      acconto: cleanAcconto,
      depositPaid: cleanAcconto,
      budget: (s.budget || '').trim() || undefined,
      costo: (s as any).costo !== undefined ? (s as any).costo : (s as any).cost,
      cost: (s as any).cost !== undefined ? (s as any).cost : (s as any).costo,
      orario: effectiveTime,
      time: effectiveTime,
      data: cleanDate,
      date: cleanDate,
      dayId,
      noteCopilota: cleanCopilot,
      nota: cleanNotes,
      notes: cleanNotes,
      copilota: Boolean(cleanCopilot) || s.copilota || undefined,
      baseUpdatedAt: baseUpdatedAt || (s as any).baseUpdatedAt,
      createdAt: s.createdAt || now,
      updatedAt: effectiveUpdated
    } as any;
    item = preserveCancelledPrice('shopping', pricePrevious, item);
    this.assertWriteScope(scope, 'shopping');
    if (!await this.validateSaveAgainstTombstone('shopping', item.id, item.createdAt)) {
      if (editExisting) throw new Error('Card rimossa. Nessun dato modificato.');
      return;
    }
    if (editExisting && previous) {
      await idbPutExistingAtRevision(tripId, STORES.SHOPPING, previous, item, mayContinue);
      if (!mayContinue()) throw new Error('Sessione cambiata. Riapri la card.');
    } else {
      if (pricePrevious) {
      item = await idbPatchExisting<Shopping>(priceTripId, STORES.SHOPPING, item.id, current => {
        if (JSON.stringify(current.cancellation ?? null) !== JSON.stringify(pricePrevious.cancellation ?? null)) throw new Error('Il prezzo è cambiato. Riapri la card.');
        return preserveCancelledPrice('shopping', current, item);
      }, () => {
        if (!this.isMemoryScopeCurrent(scope) || getActiveTripId() !== priceTripId || auth.currentUser?.uid !== priceUid || this.isTombstoneActiveSync('shopping', item.id)) return false;
        try { assertCanMutate('shopping'); return true; } catch { return false; }
      });
    } else await idbPut(STORES.SHOPPING, item, scope.tripId, () => this.canContinueWrite(scope, 'shopping'));
    }
    this.clearMemoryCache(STORES.SHOPPING);
    this.assertWriteScope(scope, 'shopping');
    notifyDataChanged('shopping', 'save', item);
    try {
      if (!this.canContinueWrite(scope, 'shopping')) return;
      await this.removeTombstoneIfRecreated('shopping', item.id, item.createdAt);
    } catch (err) {
      console.warn('[StorageService] Errore rimozione tombstone post-ricreazione shopping:', err);
    }
  }

  async deleteShopping(id: string): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('shopping');
    this.clearMemoryCache(STORES.SHOPPING);
    if (!this.isMemoryScopeCurrent(scope)) throw new Error('Sessione cambiata. Riapri la card.');
    await this.recordTombstone('shopping', id);
    if (!this.isMemoryScopeCurrent(scope)) return;
    notifyDataChanged('shopping', 'delete', { id });
  }

  // --- SPESE & BUDGET ---
  async getBudgetCollections(tripId: string): Promise<{
    spese: Spesa[]; trasporti: Trasporto[]; alloggi: Alloggio[];
    attivita: Attivita[]; ristoranti: Ristorante[]; shopping: Shopping[];
  }> {
    const scope = this.getMemoryScope();
    if (!tripId || tripId !== scope.tripId) throw new Error('Viaggio non attivo.');
    const [spese, trasporti, alloggi, attivita, ristoranti, shopping] = await idbReadCollectionsForTrip(tripId, [
      STORES.SPESE, STORES.TRASPORTI, STORES.ALLOGGI, STORES.ATTIVITA, STORES.RISTORANTI, STORES.SHOPPING,
    ]) as [Spesa[], Trasporto[], Alloggio[], Attivita[], Ristorante[], Shopping[]];
    if (!this.isMemoryScopeCurrent(scope)) throw new Error('Sessione cambiata durante la lettura.');
    const active = <T extends { id: string }>(store: string, items: T[]) => items.filter(item => !this.isTombstoneActiveSync(store, item.id));
    const isoDay = (raw?: string) => {
      const value = typeof raw === 'string' ? raw : '';
      return /^\d{2}-\d{2}-\d{4}$/.test(value) ? value.split('-').reverse().join('-') : value;
    };
    return {
      spese: active('spese', spese).sort((a, b) => isoDay(b.date).localeCompare(isoDay(a.date))),
      // Flight cost deduplication retains the first leg; preserve the legacy ordering.
      trasporti: active('trasporti', trasporti).sort((a, b) => (
        isoDay(a.date).localeCompare(isoDay(b.date))
          || (a.departureTime && b.departureTime ? a.departureTime.localeCompare(b.departureTime) : 0)
      )),
      alloggi: active('alloggi', alloggi),
      attivita: active('attivita', attivita),
      ristoranti: active('ristoranti', ristoranti),
      shopping: active('shopping', shopping),
    };
  }

  async getSpese(): Promise<Spesa[]> {
    try {
      const scope = this.getMemoryScope();
      const items = await idbGetAll<Spesa>(STORES.SPESE, scope.tripId);
      if (!this.isMemoryScopeCurrent(scope)) return [];
      const activeItems = items.filter(s => !this.isTombstoneActiveSync('spese', s.id));
      return activeItems.sort((a, b) => ((b.date || '').split('-').length === 3 && (b.date || '').split('-')[0].length === 2 ? (b.date || '').split('-').reverse().join('-') : (b.date || '')).localeCompare(((a.date || '').split('-').length === 3 && (a.date || '').split('-')[0].length === 2 ? (a.date || '').split('-').reverse().join('-') : (a.date || ''))));
    } catch (err) {
      console.error('[StorageService] Errore lettura spese:', err);
      return [];
    }
  }

  async saveSpesa(spesa: Spesa, existing?: { tripId: string; revision?: number }): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('spese');
    const priceTripId = getActiveTripId();
    const priceUid = auth.currentUser?.uid;
    const pricePrevious = await idbGetForTrip<Spesa>(priceTripId, STORES.SPESE, spesa.id);
    if (!this.isMemoryScopeCurrent(scope) || getActiveTripId() !== priceTripId || auth.currentUser?.uid !== priceUid) throw new Error('Sessione cambiata. Riprova.');
    if (pricePrevious && Object.hasOwn(pricePrevious, 'cancellation')) spesa = { ...spesa, cancellation: pricePrevious.cancellation };
    const uid = auth.currentUser?.uid;
    const mayContinue = () => {
      if (!this.isMemoryScopeCurrent(scope) || existing?.tripId !== getActiveTripId() || auth.currentUser?.uid !== uid) return false;
      try { assertCanMutate('spese'); return true; } catch { return false; }
    };
    const previous = existing && mayContinue() ? await idbGetForTrip<Spesa>(existing.tripId, STORES.SPESE, spesa.id) : undefined;
    if (existing) {
      if (!previous || !mayContinue() || previous.updatedAt !== existing.revision) throw new Error('La spesa è cambiata. Riaprila e riprova.');
      spesa = { ...previous, ...spesa, id: previous.id, createdAt: previous.createdAt, updatedAt: previous.updatedAt };
    }
    const now = Date.now();
    const { updatedAt: effectiveUpdated, baseUpdatedAt } = computeMonotonicUpdatedAt(spesa);
    let item: Spesa = {
      ...spesa,
      baseUpdatedAt: baseUpdatedAt || (spesa as any).baseUpdatedAt,
      createdAt: spesa.createdAt || now,
      updatedAt: effectiveUpdated
    } as any;
    item = preserveCancelledPrice('spese', pricePrevious, item);
    this.assertWriteScope(scope, 'spese');
    if (!await this.validateSaveAgainstTombstone('spese', item.id, item.createdAt)) {
      if (existing) throw new Error('La spesa non è più disponibile.');
      return;
    }
    if (existing && previous) {
      type Revision = Spesa & { createdAt: number; updatedAt: number };
      await idbPutExistingAtRevision(existing.tripId, STORES.SPESE, previous as Revision, item as Revision, mayContinue);
      if (mayContinue()) notifyDataChanged('spese', 'save', item);
      return;
    }
    if (pricePrevious) {
      item = await idbPatchExisting<Spesa>(priceTripId, STORES.SPESE, item.id, current => {
        if (JSON.stringify(current.cancellation ?? null) !== JSON.stringify(pricePrevious.cancellation ?? null)) throw new Error('Il prezzo è cambiato. Riapri la card.');
        return preserveCancelledPrice('spese', current, item);
      }, () => {
        if (!this.isMemoryScopeCurrent(scope) || getActiveTripId() !== priceTripId || auth.currentUser?.uid !== priceUid || this.isTombstoneActiveSync('spese', item.id)) return false;
        try { assertCanMutate('spese'); return true; } catch { return false; }
      });
    } else await idbPut(STORES.SPESE, item, scope.tripId, () => this.canContinueWrite(scope, 'spese'));
    this.assertWriteScope(scope, 'spese');
    notifyDataChanged('spese', 'save', item);
    try {
      if (!this.canContinueWrite(scope, 'spese')) return;
      await this.removeTombstoneIfRecreated('spese', item.id, item.createdAt);
    } catch (err) {
      console.warn('[StorageService] Errore rimozione tombstone post-ricreazione spese:', err);
    }
  }

  async deleteSpesa(id: string, expected?: { tripId: string; revision?: number; createdAt?: number }): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('spese');
    if (!this.isMemoryScopeCurrent(scope)) throw new Error('Sessione cambiata. Riapri la card.');
    await this.recordTombstone('spese', id, expected);
    if (!this.isMemoryScopeCurrent(scope)) return;
    notifyDataChanged('spese', 'delete', { id });
  }

  private canAccessDepositTracker(tripId: string): boolean {
    if (getActiveTripId() !== tripId || (getTripConfig()?.id ?? MASTER_TRIP_ID) !== tripId) return false;
    try {
      assertCanMutate('note');
      return true;
    } catch { return false; }
  }

  async getDepositTracker(tripId: string): Promise<DepositRecord[]> {
    if (!this.canAccessDepositTracker(tripId)) return [];
    // Same private collection and authorization as the trip budget. Never exposed to LIVE.
    const scope = this.getMemoryScope();
    const [notes] = await idbReadCollectionsForTrip(tripId, [STORES.NOTE]);
    return this.isMemoryScopeCurrent(scope) && this.canAccessDepositTracker(tripId) ? notes.filter(isDepositRecord) : [];
  }

  async saveDepositTracker(tripId: string, deposit: DepositTerms, update: DepositUpdate, revision: number | null): Promise<DepositRecord> {
    assertCanMutate('note');
    const uid = auth?.currentUser?.uid;
    const mayContinue = () => auth?.currentUser?.uid === uid && this.canAccessDepositTracker(tripId);
    if (!mayContinue()) throw new Error('Sessione cambiata.');
    const clean = validateDepositUpdate(update);
    const { category, bookingId, title, rawText } = deposit;
    const id = depositId(category, bookingId);
    const previous = await idbGetForTrip<DepositRecord>(tripId, STORES.NOTE, id);
    if ((previous?.updatedAt ?? null) !== revision) throw new Error('La cauzione è cambiata. Riaprila e riprova.');
    const next: DepositRecord = {
      id, recordKind: 'deposit_tracker', category, bookingId, title: title.slice(0, 180), rawText: rawText.slice(0, 1600),
      ...clean, ...computeMonotonicUpdatedAt(previous), createdAt: previous?.createdAt ?? Date.now(),
    };
    await idbPutPrivateMetadataAtRevision(tripId, STORES.NOTE, revision, next, mayContinue);
    if (mayContinue()) notifyDataChanged('note', 'save', next);
    return next;
  }

  async getTripBudget(): Promise<TripBudgetGoal | null> {
    try {
      // Notes already use a privileged, trip-scoped collection and the persistent Sync queue.
      const scope = this.getMemoryScope();
      const shared = await idbGet<PrivateTripBudgetRecord>(STORES.NOTE, PRIVATE_TRIP_BUDGET_ID, scope.tripId);
      if (!this.isMemoryScopeCurrent(scope)) return null;
      if (shared?.recordKind === 'budget_goal') {
        if (shared.amount === null) return null; // Explicit clear must override legacy device caches.
        if (!Number.isFinite(shared.amount) || shared.amount < 0) throw new Error('Invalid private budget');
        return { ...shared, amount: shared.amount, syncScope: 'private' };
      }
      const setting = await idbGet<TripBudgetGoal & { id: string }>(STORES.SETTINGS, 'trip_budget_goal', scope.tripId);
      if (!this.isMemoryScopeCurrent(scope)) return null;
      if (!setting || typeof setting.amount !== 'number') return null;
      // Reading a legacy budget never migrates it or writes to the cloud.
      return { ...setting, amount: setting.amount, updatedAt: setting.updatedAt || Date.now(), syncScope: 'device' };
    } catch {
      return null;
    }
  }

  async saveTripBudget(amount: number | null, originalMoney: Partial<TripBudgetGoal> = {}): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('note');
    if (amount !== null && (!Number.isFinite(amount) || amount < 0)) throw new Error('Budget non valido');
    const existing = await idbGet<PrivateTripBudgetRecord>(STORES.NOTE, PRIVATE_TRIP_BUDGET_ID, scope.tripId);
    const { updatedAt, baseUpdatedAt } = computeMonotonicUpdatedAt(existing);
    const { originalCurrency, originalCost, exchangeRate, exchangeRateDate, exchangeRateSource, conversionType } = originalMoney;
    const record: PrivateTripBudgetRecord = {
      id: PRIVATE_TRIP_BUDGET_ID, recordKind: 'budget_goal', amount,
      originalCurrency, originalCost, exchangeRate, exchangeRateDate, exchangeRateSource, conversionType,
      createdAt: existing?.createdAt || Date.now(), updatedAt, baseUpdatedAt,
    };
    await idbPut(STORES.NOTE, record, scope.tripId, () => this.canContinueWrite(scope, 'note'));
    this.assertWriteScope(scope, 'note');
    notifyDataChanged('note', 'save', record);
    // Do not silently republish the legacy cache after an explicit clear or privilege change.
    await idbDelete(STORES.SETTINGS, 'trip_budget_goal', scope.tripId, () => this.canContinueWrite(scope, 'note'));
  }

  // --- NOTE DI VIAGGIO (Post-it) ---
  async getNote(): Promise<NotaViaggio[]> {
    try {
      const scope = this.getMemoryScope();
      const records = await idbGetAll<NotaViaggio | Scadenza | PrivateTripBudgetRecord | DepositRecord>(STORES.NOTE, scope.tripId);
      if (!this.isMemoryScopeCurrent(scope)) return [];
      const items = records.filter((item): item is NotaViaggio => (scope.tripId === MASTER_TRIP_ID || scope.tripId === 'default' || !this.isTombstoneActiveSync('note', item.id)) && item.id !== PRIVATE_TRIP_BUDGET_ID && !String(item.id ?? '').startsWith(DEPOSIT_RECORD_PREFIX) && item.recordKind !== 'scadenza' && item.recordKind !== 'budget_goal' && item.recordKind !== 'deposit_tracker');
      return items.sort((a, b) => {
        const orderA = Number.isFinite(a.order) ? Number(a.order) : null;
        const orderB = Number.isFinite(b.order) ? Number(b.order) : null;
        if (orderA !== null && orderB !== null && orderA !== orderB) return orderA - orderB;
        if (orderA !== null) return -1;
        if (orderB !== null) return 1;
        return normalizeTimestamp(b.updatedAt) - normalizeTimestamp(a.updatedAt);
      });
    } catch (err) {
      console.error('[StorageService] Errore lettura note:', err);
      return [];
    }
  }

  async saveNota(nota: NotaViaggio): Promise<void> {
    const scope = this.getMemoryScope();
    const now = Date.now();
    const { updatedAt: effectiveUpdated, baseUpdatedAt } = computeMonotonicUpdatedAt(nota);
    const item: NotaViaggio = {
      ...nota,
      recordKind: 'nota',
      baseUpdatedAt: baseUpdatedAt || (nota as any).baseUpdatedAt,
      createdAt: nota.createdAt || now,
      updatedAt: effectiveUpdated
    } as any;
    this.assertWriteScope(scope);
    if (!await this.validateSaveAgainstTombstone('note', item.id, item.createdAt)) {
      return;
    }
    await idbPut(STORES.NOTE, item, scope.tripId, () => this.canContinueWrite(scope));
    this.assertWriteScope(scope);
    notifyDataChanged('note', 'save', item);
    try {
      if (!this.canContinueWrite(scope)) return;
      await this.removeTombstoneIfRecreated('note', item.id, item.createdAt);
    } catch (err) {
      console.warn('[StorageService] Errore rimozione tombstone post-ricreazione note:', err);
    }
  }

  async reorderNote(noteIds: string[]): Promise<void> {
    const scope = this.getMemoryScope();
    const uniqueIds = Array.from(new Set(noteIds.filter(Boolean)));
    const now = Date.now();
    for (let index = 0; index < uniqueIds.length; index++) {
      const existing = await idbGet<NotaViaggio | Scadenza | PrivateTripBudgetRecord | DepositRecord>(STORES.NOTE, uniqueIds[index], scope.tripId);
      this.assertWriteScope(scope);
      if (!existing || (existing.recordKind && existing.recordKind !== 'nota') || existing.id === PRIVATE_TRIP_BUDGET_ID || existing.id.startsWith(DEPOSIT_RECORD_PREFIX)) continue;
      const updated: NotaViaggio = { ...existing, order: index, updatedAt: now + index };
      await idbPut(STORES.NOTE, updated, scope.tripId, () => this.canContinueWrite(scope));
      this.assertWriteScope(scope);
      notifyDataChanged('note', 'save', updated);
    }
  }

  async deleteNota(id: string): Promise<void> {
    const scope = this.getMemoryScope();
    if (!this.isMemoryScopeCurrent(scope)) throw new Error('Sessione cambiata. Riapri la card.');
    await this.recordTombstone('note', id);
    if (!this.isMemoryScopeCurrent(scope)) return;
    notifyDataChanged('note', 'delete', { id });
  }

  // --- SCADENZE (record tipizzati nella raccolta note, già autorizzata e sincronizzata) ---
  async getScadenze(): Promise<Scadenza[]> {
    try {
      const scope = this.getMemoryScope();
      const records = await idbGetAll<NotaViaggio | Scadenza>(STORES.NOTE, scope.tripId);
      if (!this.isMemoryScopeCurrent(scope)) return [];
      return sortDeadlines(records.filter((item): item is Scadenza => item.recordKind === 'scadenza' && (scope.tripId === MASTER_TRIP_ID || scope.tripId === 'default' || !this.isTombstoneActiveSync('note', item.id))));
    } catch (err) {
      console.error('[StorageService] Errore lettura scadenze:', err);
      return [];
    }
  }

  async saveScadenza(scadenza: Scadenza): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('note');
    const now = Date.now();
    const item: Scadenza = {
      ...scadenza,
      recordKind: 'scadenza',
      color: 'rose',
      createdAt: scadenza.createdAt || now,
      updatedAt: now
    };
    this.assertWriteScope(scope, 'note');
    if (!await this.validateSaveAgainstTombstone('note', item.id, item.createdAt)) return;
    await idbPut(STORES.NOTE, item, scope.tripId, () => this.canContinueWrite(scope, 'note'));
    this.assertWriteScope(scope, 'note');
    notifyDataChanged('note', 'save', item);
    try {
      if (!this.canContinueWrite(scope, 'note')) return;
      await this.removeTombstoneIfRecreated('note', item.id, item.createdAt);
    } catch (err) {
      console.warn('[StorageService] Errore rimozione tombstone scadenza:', err);
    }
  }

  async deleteScadenza(id: string): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('note');
    if (!this.isMemoryScopeCurrent(scope)) throw new Error('Sessione cambiata. Riapri la card.');
    await this.recordTombstone('note', id);
    if (!this.isMemoryScopeCurrent(scope)) return;
    notifyDataChanged('note', 'delete', { id });
  }

  // --- BACKUP & RIPRISTINO ---

  /** Esporta tutti i dati in una stringa JSON con metadati. */
  async exportAllData(): Promise<string> {
    const scope = this.getMemoryScope();
    const legacy = scope.tripId === MASTER_TRIP_ID || scope.tripId === 'default';
    // Generic workspaces must be authorized before reading private data.
    if (!legacy) this.assertWriteScope(scope, 'settings');
    const [giorni, attivita, alloggi, trasporti, documenti, tappe, ristoranti, shopping, spese, routes, bagagli, note] =
      await idbReadCollectionsForTrip(scope.tripId, [
        STORES.GIORNI, STORES.ATTIVITA, STORES.ALLOGGI, STORES.TRASPORTI,
        STORES.DOCUMENTI, STORES.TAPPE, STORES.RISTORANTI, STORES.SHOPPING,
        STORES.SPESE, STORES.ROUTES, STORES.BAGAGLI, STORES.NOTE,
      ]);

    this.assertWriteScope(scope, legacy ? undefined : 'settings');
    // Include live_status e preferenze da localStorage per un backup a 360 gradi
    let liveStatus: Record<string, any> = {};
    if (legacy && typeof localStorage !== 'undefined') {
      try {
        liveStatus = {
          live_travel_status_message: localStorage.getItem('live_travel_status_message'),
          live_travel_status_updated_at: localStorage.getItem('live_travel_status_updated_at'),
          live_last_photo: localStorage.getItem('live_last_photo'),
          live_current_location: localStorage.getItem('live_current_location'),
          app_device_role: localStorage.getItem('app_device_role')
        };
      } catch (e) {
        console.warn('[StorageService] Errore lettura local storage per backup live:', e);
      }
    }

    // The device-wide LIVE status and GPS keys have no proven generic-trip
    // ownership. Never transplant them into another trip's backup.
    if (!legacy && typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem('live_last_photo');
        const photo = JSON.parse(raw || 'null');
        if (raw && photo?.tripId === scope.tripId && photo.userId === auth?.currentUser?.uid && photo.userId) {
          liveStatus.live_last_photo = raw;
        }
      } catch {}
    }
    this.assertWriteScope(scope, legacy ? undefined : 'settings');
    const backup = {
      version: 1,
      tripId: scope.tripId,
      exportedAt: new Date().toISOString(),
      data: { giorni, attivita, alloggi, trasporti, documenti, tappe, ristoranti, shopping, spese, routes, bagagli, note },
      live_status: liveStatus
    };
    return JSON.stringify(backup, null, 2);
  }

  /** Capture the exact authorized context before opening the file picker. */
  captureBackupImportScope(): { tripId: string; epoch: number } {
    const scope = this.getMemoryScope();
    this.assertWriteScope(scope, 'settings');
    return scope;
  }

  private stageBackupRecovery(jsonString: string, scope: { tripId: string; epoch: number }): Map<StoreName, BackupRecoveryRow[]> {
    this.assertWriteScope(scope, 'settings');
    let parsed: any;
    try { parsed = JSON.parse(jsonString); } catch { throw new Error('File JSON non valido o corrotto.'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== 1) {
      throw new Error('Formato o versione del backup non supportati.');
    }
    // A legacy backup without trip metadata can only belong to the historical
    // workspace. A backup from any other trip must never be imported here.
    const expectedTrip = scope.tripId === 'default' ? MASTER_TRIP_ID : scope.tripId;
    const sourceTrip = parsed.tripId === 'default' ? MASTER_TRIP_ID : parsed.tripId;
    if (sourceTrip !== expectedTrip && !(sourceTrip == null && expectedTrip === MASTER_TRIP_ID)) {
      throw new Error('Questo backup appartiene a un altro viaggio o non indica quale viaggio contiene.');
    }
    if (!parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) throw new Error('Struttura dati del backup non valida.');
    const allowed = new Set<StoreName>(Object.values(STORES).filter(name => name !== STORES.SETTINGS));
    const staged = new Map<StoreName, BackupRecoveryRow[]>();
    for (const [key, list] of Object.entries(parsed.data)) {
      if (!allowed.has(key as StoreName) || !Array.isArray(list)) throw new Error('Backup non valido: categoria non riconosciuta o danneggiata.');
      const ids = new Set<string>();
      const rows: BackupRecoveryRow[] = [];
      for (const row of list) {
        if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.id !== 'string' || !row.id.trim() || ids.has(row.id)) {
          throw new Error('Backup non valido: elemento senza identificativo o duplicato.');
        }
        if (row.tripId != null && row.tripId !== scope.tripId && row.tripId !== expectedTrip) {
          throw new Error('Il backup contiene dati appartenenti a un altro viaggio.');
        }
        // Legacy aliases are accepted, but malformed values must not break
        // sorting, card rendering or price totals after a successful recovery.
        const textFields = ['title', 'titolo', 'nome', 'name', 'date', 'data', 'dayId',
          'location', 'checkIn', 'checkOut', 'content', 'departureLocation', 'arrivalLocation'];
        if (textFields.some(field => row[field] != null && typeof row[field] !== 'string')
          || (row.attachments != null && (!Array.isArray(row.attachments) || row.attachments.some((attachment: unknown) => !attachment || typeof attachment !== 'object' || Array.isArray(attachment))))) {
          throw new Error('Il backup contiene un elemento con campi non validi.');
        }
        // Reject malformed financial records instead of converting or guessing.
        if (key === STORES.SPESE && (typeof row.amount !== 'number' || !Number.isFinite(row.amount))) {
          throw new Error('Il backup contiene un importo non valido.');
        }
        ids.add(row.id);
        rows.push(row);
      }
      staged.set(key as StoreName, rows);
    }
    if (![...staged.values()].some(rows => rows.length)) throw new Error('Il backup non contiene dati da recuperare.');
    return staged;
  }

  previewBackupRecovery(jsonString: string, scope: { tripId: string; epoch: number }): number {
    return [...this.stageBackupRecovery(jsonString, scope).values()].reduce((sum, rows) => sum + rows.length, 0);
  }

  /** Local, additive recovery; never overwrite newer edits, existing private
   * data, membership, GPS consent, device identity or LIVE preferences. */
  async importAllData(jsonString: string, scope = this.captureBackupImportScope()): Promise<BackupRecoveryResult> {
    const staged = this.stageBackupRecovery(jsonString, scope);
    const [mutations, conflicts] = await Promise.all([getPendingMutations(), getPendingConflictBackups(scope.tripId)]);
    this.assertWriteScope(scope, 'settings');
    if (mutations.some(row => !row.tripId || row.tripId === scope.tripId) || conflicts.length) {
      throw new Error('Prima sincronizza le modifiche in attesa o risolvi i conflitti. Nessun dato è stato modificato.');
    }
    const result = await idbRecoverBackupRecords(scope.tripId, staged, () => this.canContinueWrite(scope, 'settings'));
    this.assertWriteScope(scope, 'settings');
    // Refresh local views only. Do not claim cloud recovery or generate
    // synthetic per-record edits/deletes for archived data.
    notifyDataChanged('all', 'save');
    return result;
  }

  // --- TIMELINE OGGI ---
  // One complete local read, independent of sync invalidations of the per-store caches.
  // In particular, never turn a busy/failed store read into a fake empty itinerary.
  getScheduleScopeKey(): string {
    const scope = this.getMemoryScope();
    return JSON.stringify([scope.tripId, scope.epoch]);
  }

  async readTripScheduleSource(): Promise<TripScheduleSource> {
    const scope = this.getMemoryScope();
    const [days, activities, transports, tappe, ristoranti, shopping, accommodations] = await idbReadCollectionsForTrip(scope.tripId, [
      STORES.GIORNI, STORES.ATTIVITA, STORES.TRASPORTI, STORES.TAPPE,
      STORES.RISTORANTI, STORES.SHOPPING, STORES.ALLOGGI,
    ]) as [Giorno[], Attivita[], Trasporto[], Tappa[], Ristorante[], Shopping[], Alloggio[]];
    if (!this.isMemoryScopeCurrent(scope)) throw new Error('Sessione cambiata durante la lettura del programma.');
    const isoDay = (value?: string) => value && /^\d{2}-\d{2}-\d{4}$/.test(value) ? value.split('-').reverse().join('-') : value || '';
    const active = <T extends { id: string; noteCopilota?: string; copilota?: boolean }>(store: string, rows: T[]): T[] => rows
      .filter(row => !this.isTombstoneActiveSync(store, row.id))
      .map(row => {
        const source = row as T & { notes?: string; nota?: string };
        const noteCopilota = typeof row.noteCopilota === 'string' ? row.noteCopilota.trim() || undefined : undefined;
        const rawNotes = source.notes || source.nota;
        const notes = typeof rawNotes === 'string' ? rawNotes.trim() || undefined : undefined;
        return { ...row, noteCopilota, notes, nota: notes, copilota: Boolean(noteCopilota) || row.copilota || undefined };
      });
    const daySorted = (scope.tripId === MASTER_TRIP_ID || scope.tripId === 'default' ? days : days.filter(day => !this.isTombstoneActiveSync('giorni', day.id)))
      .sort((a,b) => isoDay(a.date).localeCompare(isoDay(b.date)));
    // The final timeline has its own stable time/order/id comparator. Keep the
    // original collection ordering for overview and multi-night accommodation selection.
    return {
      days: daySorted,
      activities: active('attivita', activities).sort((a,b) => a.time && b.time ? a.time.localeCompare(b.time) : a.time ? -1 : b.time ? 1 : (a.title || '').localeCompare(b.title || '')),
      transports: active('trasporti', transports).sort((a,b) => isoDay(a.date).localeCompare(isoDay(b.date)) || (a.departureTime && b.departureTime ? a.departureTime.localeCompare(b.departureTime) : 0)),
      tappe: active('tappe', tappe).sort((a,b) => (a.data || a.date || '').localeCompare(b.data || b.date || '') || ((a.orario || (a as any).time) && (b.orario || (b as any).time) ? (a.orario || (a as any).time).localeCompare(b.orario || (b as any).time) : 0) || (a.order !== undefined && b.order !== undefined ? a.order - b.order : 0) || (a.titolo || '').localeCompare(b.titolo || '')),
      ristoranti: active('ristoranti', ristoranti).sort((a,b) => a.data && b.data ? isoDay(a.data).localeCompare(isoDay(b.data)) : a.data ? -1 : b.data ? 1 : (a.nome || '').localeCompare(b.nome || '')),
      shopping: active('shopping', shopping).sort((a,b) => a.data && b.data ? isoDay(a.data).localeCompare(isoDay(b.data)) : a.data ? -1 : b.data ? 1 : (a.nome || '').localeCompare(b.nome || '')),
      accommodations: active('alloggi', accommodations).sort((a,b) => isoDay(a.checkIn).localeCompare(isoDay(b.checkIn))),
    };
  }

  async getTimelineForDate(dateStr: string, source?: Promise<TripScheduleSource>): Promise<import('../types').TimelineItem[]> {
    try {
      const scope = this.getMemoryScope();
      const {
        days, activities: allActivities, transports, tappe, ristoranti, shopping: shoppingList, accommodations,
      } = await (source ?? this.readTripScheduleSource());
      if (!this.isMemoryScopeCurrent(scope)) throw new Error('Sessione cambiata durante la lettura della giornata.');
      const day = days.find(d => d.date === dateStr);
      
      // 1. Filtra le attività includendo tutti gli elementi che soddisfano:
      // item.dayId === day?.id || item.dayId === 'day_' + dateStr || item.date === dateStr
      const activities = allActivities.filter(a => {
        if (day && a.dayId === day.id) return true;
        if (a.dayId === `day_${dateStr}`) return true;
        if (a.date === dateStr) return true;
        return false;
      });
      
      // 2. Filtra Trasporti: data di partenza corrispondente a targetDate
      // oppure volo notturno / noleggio continuativo che include targetDate
      // oppure volo con scalo (layover) che attraversa o riparte in questa data
      const dayTransports = transports.filter(t => {
        if (t.date === dateStr) return true;
        if (t.arrivalDate === dateStr) return true;
        
        // Noleggi (pickupDate = t.date, dropoffDate = t.dropoffDate)
        if (t.dropoffDate && t.date && t.date < dateStr && t.dropoffDate >= dateStr) return true;
        
        // Scali multi-tratta o voli notturni
        if (t.layover) {
           // Giorno di arrivo finale
           if (t.layover.arrivalDate === dateStr) return true;
           // Giorno di ripartenza (non serve più una card separata, ma per sicurezza filtriamo)
           if (t.layover.departureDate === dateStr) return true;
           // Giorno intermedio
           if (t.layover.departureDate && t.date < dateStr && t.layover.departureDate > dateStr) return true;
        }
        return false;
      });

      // 3. Filtra Tappe: data corrispondente o dayId 'day_' + dateStr
      const dayTappe = tappe.filter(t => {
        if (t.data === dateStr || t.date === dateStr) return true;
        if (t.dayId === `day_${dateStr}`) return true;
        if (day && t.dayId === day.id) return true;
        return false;
      });

      // 4. Filtra Ristoranti: data corrispondente o dayId 'day_' + dateStr
      const dayRistoranti = ristoranti.filter(r => {
        if (r.data === dateStr || r.date === dateStr) return true;
        if (r.dayId === `day_${dateStr}`) return true;
        if (day && r.dayId === day.id) return true;
        return false;
      });

      // 5. Filtra Shopping: data corrispondente o dayId 'day_' + dateStr
      const dayShopping = shoppingList.filter(s => {
        if (s.data === dateStr || s.date === dateStr) return true;
        if (s.dayId === `day_${dateStr}`) return true;
        if (day && s.dayId === day.id) return true;
        return false;
      });

      // 6. Alloggi Notturni: l'alloggio deve comparire nella serata se targetDate >= checkIn && targetDate < checkOut
      // oppure se checkIn === targetDate (checkIn day)
      const dayAccommodations = accommodations.filter(acc => {
        if (!acc.checkIn) return false;
        if (acc.checkOut) {
          return dateStr >= acc.checkIn && dateStr < acc.checkOut;
        }
        return acc.checkIn === dateStr;
      });
      
      const timeline: import('../types').TimelineItem[] = [];
      
      // Trasporti del giorno e segmenti volo
      dayTransports.forEach(t => {
        const isRental = t.type === 'auto' || t.type === 'camper';
        const isShortTransfer = t.type === 'transfer' || t.type === 'taxi';
        
        if (isRental) {
          // Giorno di ritiro -> Card completa
          if (t.date === dateStr) {
            const pickupCoord = t.coordinate || (t.departureLocation ? lookupKnownCoordinate(t.departureLocation) : undefined) || undefined;
            timeline.push({
              id: `${t.id}_pickup`,
              type: 'trasporto',
              time: t.departureTime || '',
              title: `Ritiro ${t.type === 'camper' ? 'camper' : 'auto'}${t.carrier ? ` (${t.carrier.split('(')[0].trim()})` : ''}`,
              location: t.departureLocation || '',
              categoryOrType: t.type,
              copilota: t.copilota,
              completed: t.completed,
              noteCopilota: t.noteCopilota,
              coordinate: pickupCoord,
              originalData: t,
              displayMode: 'full',
              effectiveDate: t.date,
              physicalLocation: true
            });
          } 
          // Giorno di riconsegna -> Card completa o compatta
          else if (t.dropoffDate === dateStr) {
            const dropoffLoc = t.dropoffLocation || t.arrivalLocation || '';
            const dropoffCoord = t.dropoffCoordinate || (dropoffLoc ? lookupKnownCoordinate(dropoffLoc) : undefined) || undefined;
            timeline.push({
              id: `${t.id}_dropoff`,
              type: 'trasporto',
              time: t.dropoffTime || t.arrivalTime || '',
              title: `Riconsegna ${t.type === 'camper' ? 'camper' : 'auto'}${t.carrier ? ` (${t.carrier.split('(')[0].trim()})` : ''}`,
              location: dropoffLoc,
              categoryOrType: t.type,
              copilota: t.copilota,
              completed: t.completed,
              noteCopilota: t.noteCopilota,
              coordinate: dropoffCoord,
              originalData: t,
              displayMode: 'full',
              effectiveDate: t.dropoffDate,
              physicalLocation: true
            });
          } 
          // Giorni intermedi -> Solo stato
          else if (dateStr > t.date && (!t.dropoffDate || dateStr < t.dropoffDate)) {
            timeline.push({
              id: `${t.id}_state`,
              type: 'trasporto',
              time: '',
              title: '',
              location: '',
              categoryOrType: t.type,
              originalData: t,
              displayMode: 'state',
              effectiveDate: dateStr,
              informational: true,
              physicalLocation: false,
              stateLabel: `${t.type === 'auto' ? '🚗' : '🚐'} Veicolo attivo: ${t.carrier?.split('(')[0]?.trim() || 'Veicolo'} • Riconsegna il ${t.dropoffDate ? formatDateIT(t.dropoffDate) : '...'} a ${t.dropoffLocation?.split('(')[0]?.trim() || t.arrivalLocation || 'destinazione'}`
            });
          }
          return;
        }
        
        // --- VOLI E ALTRI TRASPORTI ---
        
        // 1. Partenza (genera un'unica card principale nel giorno di partenza)
        if (t.date === dateStr) {
          const departureTime = t.departureTime || '';
          const timeStatus = t.timeStatus || (departureTime ? 'confermato' : 'non_specificato');
          timeline.push({
            id: t.id,
            type: 'trasporto',
            time: departureTime,
            timeStatus,
            timeIsDefault: timeStatus === 'indicativo' || !departureTime,
            title: t.carrier ? `${t.type.toUpperCase()} • ${t.carrier}` : t.type.toUpperCase(),
            location: t.departureLocation ? `${t.departureLocation} ➔ ${t.arrivalLocation}` : t.arrivalLocation,
            categoryOrType: t.type,
            copilota: t.copilota,
            completed: t.completed,
            noteCopilota: t.noteCopilota,
            coordinate: t.coordinate,
            originalData: t,
            displayMode: isShortTransfer ? 'compact' : 'full',
            effectiveDate: t.date,
            segmentContext: 'leg1',
            physicalLocation: true
          });
        }
        
        // 2. Arrivi notturni / multi-giorno (crea un item compatto nel giorno di arrivo)
        const finalArrivalDate = t.layover?.arrivalDate || t.arrivalDate || t.date;
        const layoverDepartureDate = t.layover?.departureDate;

        // Se la tratta cade nel giorno dello scalo
        if (t.layover && (t.arrivalDate === dateStr || layoverDepartureDate === dateStr)) {
             timeline.push({
               id: `${t.id}_state`,
               type: 'trasporto',
               time: t.layover.departureTime || t.layover.arrivalTime || '',
               title: '',
               location: '',
               categoryOrType: 'scalo',
               originalData: t,
               displayMode: 'state',
               effectiveDate: dateStr,
               segmentContext: 'scalo',
               informational: true,
               physicalLocation: false,
               stateLabel: `🛬 Scalo a ${t.layover.airport.split(' ')[0]} ${t.layover.duration ? `• Attesa ${t.layover.duration}` : ''}`
             });
        }
        // L'arrivo finale e' un evento autonomo: non deve essere sostituito dal banner di scalo.
        if (finalArrivalDate === dateStr && finalArrivalDate !== t.date) {
             timeline.push({
               id: `${t.id}_arrival`,
               type: 'trasporto',
               time: t.layover?.arrivalTime || t.arrivalTime || '',
               title: `Arrivo a ${t.arrivalLocation}`,
               location: `Da ${t.departureLocation}`,
               categoryOrType: t.type,
               completed: t.completed,
               copilota: t.copilota,
               noteCopilota: t.noteCopilota,
               coordinate: t.coordinate,
               originalData: t,
               displayMode: 'compact',
               effectiveDate: finalArrivalDate,
               segmentContext: 'arrival',
               physicalLocation: true
             });
        }
        
        // 3. Stati intermedi di scalo (giorni interi passati in aeroporto senza voli)
        if (t.layover && t.layover.departureDate) {
           if (dateStr > t.date && dateStr < t.layover.departureDate) {
              timeline.push({
                id: `${t.id}_state`,
                type: 'trasporto',
                time: '',
                title: '',
                location: '',
                categoryOrType: 'scalo',
                originalData: t,
                displayMode: 'state',
                effectiveDate: dateStr,
                segmentContext: 'scalo',
                informational: true,
                physicalLocation: false,
                stateLabel: `⏳ In scalo a ${t.layover.airport.split(' ')[0]}`
              });
           }
        }
      });

      // Tappe programmate per la data:
      // se una tappa è subordinata a una Passeggiata del giorno, viene raggruppata come figlia
      // ed esclusa dalle card autonome di primo livello (evitando duplicazioni nella timeline).
      const childTappeMap = new Map<string, Tappa[]>();
      const standaloneTappe: Tappa[] = [];

      dayTappe.forEach(t => {
        if (!isTaskTappa(t) && t.passeggiataId && activities.some(a => a.id === t.passeggiataId)) {
          const list = childTappeMap.get(t.passeggiataId) || [];
          list.push(t);
          childTappeMap.set(t.passeggiataId, list);
        } else {
          standaloneTappe.push(t);
        }
      });

      // Associa le tappe figlie ordinate cronologicamente all'attività genitore
      childTappeMap.forEach(list => {
        list.sort((a, b) => {
          const timeA = a.orario || (a as any).time || '';
          const timeB = b.orario || (b as any).time || '';
          if (timeA && timeB && timeA !== timeB) return timeA.localeCompare(timeB);
          if (a.order !== undefined && b.order !== undefined && a.order !== b.order) return a.order - b.order;
          return (a.titolo || '').localeCompare(b.titolo || '');
        });
      });

      // Tappe autonome di primo livello
      standaloneTappe.forEach(t => {
        const time = t.orario || (t as any).time || '';
        const timeStatus = t.timeStatus || (time ? 'indicativo' : 'non_specificato');
        timeline.push({
          id: t.id,
          type: 'tappa',
          time,
          timeStatus,
          timeIsDefault: timeStatus === 'indicativo' || !time,
          title: t.titolo,
          location: isTaskTappa(t) ? '' : (t.indirizzo || t.titolo),
          categoryOrType: 'tappa',
          copilota: t.copilota,
          completed: t.completed,
          noteCopilota: t.noteCopilota,
          coordinate: isTaskTappa(t) ? undefined : t.coordinate,
          originalData: t,
          effectiveDate: dateStr,
          sortOrder: t.order,
          physicalLocation: !isTaskTappa(t)
        });
      });

      // Attività
      activities.forEach(a => {
        const childTappe = childTappeMap.get(a.id);
        const time = a.time || a.orarioInizio || a.orarioRitrovo || (a as any).orario || '';
        const timeStatus = a.timeStatus || (time ? 'indicativo' : 'non_specificato');
        timeline.push({
          id: a.id,
          type: 'attivita',
          time,
          timeStatus,
          timeIsDefault: timeStatus === 'indicativo' || !time,
          title: a.title,
          location: a.location,
          categoryOrType: a.category,
          copilota: a.copilota,
          completed: a.completed,
          noteCopilota: a.noteCopilota,
          coordinate: a.coordinate,
          originalData: childTappe ? { ...a, childTappe } : a,
          effectiveDate: a.date || dateStr,
          physicalLocation: true
        });
      });

      // Prenotazioni Ristoranti
      dayRistoranti.forEach(r => {
        const time = r.orario || (r as any).time || '';
        const timeStatus = r.timeStatus || (time ? 'indicativo' : 'non_specificato');
        timeline.push({
          id: r.id,
          type: 'ristorante',
          time: r.orario || '',
          timeStatus,
          timeIsDefault: timeStatus === 'indicativo' || !time,
          title: r.nome,
          location: r.indirizzo || r.nome,
          categoryOrType: 'ristorante',
          copilota: r.copilota,
          completed: r.completed,
          noteCopilota: r.noteCopilota,
          coordinate: r.coordinate,
          originalData: r,
          effectiveDate: r.data || r.date || dateStr,
          physicalLocation: true
        });
      });

      // Shopping & Acquisti
      dayShopping.forEach(s => {
        const time = s.orario || (s as any).time || '';
        const timeStatus = s.timeStatus || (time ? 'indicativo' : 'non_specificato');
        timeline.push({
          id: s.id,
          type: 'shopping',
          time,
          timeStatus,
          timeIsDefault: timeStatus === 'indicativo' || !time,
          title: s.nome,
          location: s.indirizzo || s.nome,
          categoryOrType: 'shopping',
          copilota: s.copilota,
          completed: s.completed,
          noteCopilota: s.noteCopilota,
          coordinate: s.coordinate,
          originalData: s,
          effectiveDate: s.data || s.date || dateStr,
          physicalLocation: true
        });
      });

      // Alloggi notturni (singolo promemoria a fine giornata alle 21:00)
      const seenAccIds = new Set<string>();
      dayAccommodations.forEach(acc => {
        if (!seenAccIds.has(acc.id)) {
          seenAccIds.add(acc.id);
          const time = acc.arrivalTime || acc.checkInTime || '';
          const timeStatus = acc.timeStatus || (time ? 'indicativo' : 'non_specificato');
          timeline.push({
            id: acc.id,
            type: 'alloggio',
            time,
            timeStatus,
            timeIsDefault: timeStatus === 'indicativo' || !time,
            title: `Pernottamento presso: ${acc.name}`,
            location: acc.address || acc.location,
            categoryOrType: 'alloggio',
            completed: acc.completed,
            copilota: acc.copilota,
            noteCopilota: acc.noteCopilota,
            coordinate: undefined,
            originalData: acc,
            effectiveDate: dateStr,
            informational: true,
            physicalLocation: false
          });
        }
      });
      
      // Deduplicazione stringente per item.id complessivo
      const uniqueMap = new Map<string, import('../types').TimelineItem>();
      timeline.forEach(item => {
        if (!uniqueMap.has(item.id)) {
          uniqueMap.set(item.id, item);
        }
      });

      const merged = Array.from(uniqueMap.values()).sort(compareTimelineItems);
      
      return merged;
    } catch (err) {
      console.error('[StorageService] Errore lettura timeline:', err);
      if (source) throw err;
      return [];
    }
  }

  // --- BAGAGLI ---
  async getBagagli(): Promise<Bagaglio[]> {
    try {
      const scope = this.getMemoryScope();
      const items = await idbGetAll<Bagaglio>(STORES.BAGAGLI, scope.tripId);
      if (!this.isMemoryScopeCurrent(scope)) return [];
      const activeItems = items.filter(b => !this.isTombstoneActiveSync('bagagli', b.id));
      return activeItems.sort((a, b) => normalizeTimestamp(b.createdAt) - normalizeTimestamp(a.createdAt));
    } catch (err) {
      console.error('[StorageService] Errore lettura bagagli:', err);
      return [];
    }
  }

  async saveBagaglio(bagaglio: Bagaglio): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('bagagli');
    const now = Date.now();
    const { updatedAt: effectiveUpdated, baseUpdatedAt } = computeMonotonicUpdatedAt(bagaglio);
    const item: Bagaglio = {
      ...bagaglio,
      baseUpdatedAt: baseUpdatedAt || (bagaglio as any).baseUpdatedAt,
      createdAt: bagaglio.createdAt || now,
      updatedAt: effectiveUpdated
    } as any;
    this.assertWriteScope(scope, 'bagagli');
    if (!await this.validateSaveAgainstTombstone('bagagli', item.id, item.createdAt)) {
      return;
    }
    await idbPut(STORES.BAGAGLI, item, scope.tripId, () => this.canContinueWrite(scope, 'bagagli'));
    this.assertWriteScope(scope, 'bagagli');
    notifyDataChanged('bagagli', 'save', item);
    try {
      if (!this.canContinueWrite(scope, 'bagagli')) return;
      await this.removeTombstoneIfRecreated('bagagli', item.id, item.createdAt);
    } catch (err) {
      console.warn('[StorageService] Errore rimozione tombstone post-ricreazione bagagli:', err);
    }
  }

  async deleteBagaglio(id: string): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('bagagli');
    if (!this.isMemoryScopeCurrent(scope)) throw new Error('Sessione cambiata. Riapri la card.');
    await this.recordTombstone('bagagli', id);
    if (!this.isMemoryScopeCurrent(scope)) return;
    notifyDataChanged('bagagli', 'delete', { id });
  }

  async toggleBagaglioVerificato(id: string): Promise<void> {
    const scope = this.getMemoryScope();
    assertCanMutate('bagagli');
    try {
      const item = await idbGet<Bagaglio>(STORES.BAGAGLI, id, scope.tripId);
      if (item) {
        const updated: Bagaglio = {
          ...item,
          verificato: !item.verificato,
          updatedAt: Date.now()
        };
        await idbPut(STORES.BAGAGLI, updated, scope.tripId, () => this.canContinueWrite(scope, 'bagagli'));
        this.assertWriteScope(scope, 'bagagli');
        notifyDataChanged('bagagli', 'save', updated);
      }
    } catch (err) {
      console.error('[StorageService] Errore toggle bagaglio verificato:', err);
    }
  }

  // Device Role Management ('guida' | 'copilota' | 'viewer') — rigorosamente per-dispositivo
  getDeviceRole(): DeviceRole {
    if (typeof window === 'undefined') return 'viewer';
    try {
      const tripId = getActiveTripId();
      const role = (
        localStorage.getItem(`houni_device_role_${tripId}`) ||
        localStorage.getItem('houni_device_role') ||
        localStorage.getItem('app_device_role')
      ) as DeviceRole | null;
      if (role === 'guida' || role === 'copilota' || role === 'viewer') {
        return role;
      }
      return 'viewer';
    } catch {
      return 'viewer';
    }
  }

  hasExplicitDeviceRole(): boolean {
    if (typeof window === 'undefined') return false;
    try {
      const tripId = getActiveTripId();
      const existing = localStorage.getItem(`houni_device_role_${tripId}`) || localStorage.getItem('houni_device_role') || localStorage.getItem('app_device_role');
      return localStorage.getItem('houni_device_role_explicit') === 'true' ||
             localStorage.getItem(`houni_device_role_explicit_${tripId}`) === 'true' ||
             existing === 'guida' || existing === 'copilota';
    } catch {
      return false;
    }
  }

  setDeviceRole(role: DeviceRole, explicit = true): void {
    if (typeof window === 'undefined') return;
    try {
      const tripId = getActiveTripId();
      localStorage.setItem('houni_device_role', role);
      localStorage.setItem('app_device_role', role);
      localStorage.setItem(`houni_device_role_${tripId}`, role);
      if (explicit) {
        localStorage.setItem('houni_device_role_explicit', 'true');
        localStorage.setItem(`houni_device_role_explicit_${tripId}`, 'true');
      }
      idbPut(STORES.SETTINGS, {
        id: 'device_role_backup',
        value: role,
        explicit,
        tripId,
        updatedAt: Date.now()
      }, tripId).catch(() => {});
      // Dispatch custom event to notify listeners across the app
      window.dispatchEvent(new CustomEvent('device_role_changed', { detail: { role, explicit } }));
    } catch (e) {
      console.error('[StorageService] Errore salvataggio device role:', e);
    }
  }

  async restoreDeviceRoleFromIndexedDB(): Promise<DeviceRole | null> {
    if (typeof window === 'undefined') return null;
    try {
      const tripId = getActiveTripId();
      const current = localStorage.getItem(`houni_device_role_${tripId}`) || localStorage.getItem('houni_device_role');
      if (current === 'guida' || current === 'copilota' || current === 'viewer') {
        return current;
      }
      const scope = this.getMemoryScope();
      const backup = await idbGet<any>(STORES.SETTINGS, 'device_role_backup', tripId);
      if (!this.isMemoryScopeCurrent(scope) || (backup?.tripId && backup.tripId !== tripId)) return null;
      const role = backup?.value as DeviceRole | undefined;
      if (role === 'guida' || role === 'copilota' || role === 'viewer') {
        localStorage.setItem('houni_device_role', role);
        localStorage.setItem('app_device_role', role);
        localStorage.setItem(`houni_device_role_${tripId}`, role);
        if (backup?.explicit) {
          localStorage.setItem('houni_device_role_explicit', 'true');
          localStorage.setItem(`houni_device_role_explicit_${tripId}`, 'true');
        }
        window.dispatchEvent(new CustomEvent('device_role_changed', { detail: { role } }));
        return role;
      }
    } catch {}
    return null;
  }

  getOrCreateDeviceId(): string {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
      return 'node-device-id';
    }
    let deviceId = localStorage.getItem('houni_device_id');
    if (!deviceId || deviceId.trim() === '') {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        deviceId = crypto.randomUUID();
      } else {
        deviceId = 'dev_' + Math.random().toString(36).substring(2, 15) + Date.now().toString(36);
      }
      localStorage.setItem('houni_device_id', deviceId);
    }
    return deviceId;
  }

  // --- SEED ATTIVITÀ REALI ---
  async seedRealActivities(): Promise<void> {
    return;
  }

}

export const storageService = new StorageService();

// Esposto globalmente per chiamare `window.storageService.seedRealActivities()` da console
if (typeof window !== 'undefined') {
  (window as any).storageService = storageService;
}
