/**
 * Wrapper asincrono e leggero per IndexedDB nativo (0 dipendenze esterne).
 * Isolato all'interno del layer di storage.
 */
const DB_NAME = 'ViaggiodiNozzeDB';
export const MASTER_TRIP_ID = '0000';
export const DB_VERSION = 8;

export const STORES = {
  GIORNI: 'giorni',
  ATTIVITA: 'attivita',
  ALLOGGI: 'alloggi',
  TRASPORTI: 'trasporti',
  DOCUMENTI: 'documenti',
  ROUTES: 'routes',
  TAPPE: 'tappe',
  RISTORANTI: 'ristoranti',
  SHOPPING: 'shopping',
  SPESE: 'spese',
  NOTE: 'note',
  BAGAGLI: 'bagagli',
  SETTINGS: 'settings'
} as const;

export type StoreName = typeof STORES[keyof typeof STORES];

const dbPromises = new Map<string, Promise<IDBDatabase>>();

export function getActiveTripId(): string {
  if (typeof localStorage === 'undefined') return MASTER_TRIP_ID;
  try {
    const config = JSON.parse(localStorage.getItem('roadbook_trip_config') || '{}');
    const fromConfig = String(config?.id || '').trim();
    if (fromConfig) return fromConfig;
    const fromHouni = String(localStorage.getItem('houni_trip_id') || '').trim();
    if (fromHouni) return fromHouni;
    return MASTER_TRIP_ID;
  } catch {
    return String(localStorage.getItem('houni_trip_id') || MASTER_TRIP_ID).trim() || MASTER_TRIP_ID;
  }
}

export async function closeAndResetDatabases(): Promise<void> {
  const closing = [...dbPromises.values()];
  dbPromises.clear();
  for (const promise of closing) {
    try {
      const db = await promise;
      db.close();
    } catch {}
  }
}

function getDatabaseName(tripId: string): string {
  // Il database storico non cambia nome: nessuna migrazione o scrittura sui dati di 0000.
  if (tripId === MASTER_TRIP_ID || tripId === 'default') return DB_NAME;
  return `${DB_NAME}_${encodeURIComponent(tripId)}`;
}

// Generic trips must never inherit an old global tombstone belonging to another
// workspace. IndexedDB settings are the durable evidence; the browser flag is
// only a fast projection. Keep the historical 0000 database format unchanged.
function genericTombstoneMarker(tripId: string, id: unknown): string | null {
  if (tripId === MASTER_TRIP_ID || tripId === 'default' || typeof id !== 'string' || !id.startsWith('tombstone_')) return null;
  return `hounigo_tombstone_v2:${encodeURIComponent(tripId)}:${id}`;
}

function updateGenericTombstoneMarker(tripId: string, id: unknown, active: boolean): void {
  const marker = genericTombstoneMarker(tripId, id);
  if (!marker) return;
  try { if (active) localStorage.setItem(marker, 'true'); else localStorage.removeItem(marker); } catch {}
}

function clearGenericTombstoneMarkers(tripId: string): void {
  if (tripId === MASTER_TRIP_ID || tripId === 'default') return;
  const prefix = `hounigo_tombstone_v2:${encodeURIComponent(tripId)}:`;
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) localStorage.removeItem(key);
    }
  } catch {}
}

function hydrateGenericTombstones(db: IDBDatabase, tripId: string): Promise<void> {
  if (tripId === MASTER_TRIP_ID || tripId === 'default') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.SETTINGS, 'readonly');
    const req = tx.objectStore(STORES.SETTINGS).getAll();
    tx.oncomplete = () => {
      for (const row of req.result) if (row?.value) updateGenericTombstoneMarker(tripId, row.id, row.value.pendingReview !== true);
      resolve();
    };
    tx.onabort = tx.onerror = () => reject(tx.error || new Error('Impossibile leggere i tombstone del viaggio'));
  });
}

function openDatabase(tripIdOverride?: string): Promise<IDBDatabase> {
  const tripId = tripIdOverride || getActiveTripId();
  const dbName = getDatabaseName(tripId);
  const existing = dbPromises.get(dbName);
  if (existing) return existing;

  const dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      reject(new Error('IndexedDB non disponibile in questo ambiente'));
      return;
    }

    const timeoutId = setTimeout(() => {
      reject(new Error('Timeout connessione IndexedDB (2000ms)'));
    }, 2000);

    const request = window.indexedDB.open(dbName, DB_VERSION);

    request.onblocked = () => {
      console.warn('IndexedDB bloccato da una versione precedente aperta.');
    };

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;

      if (!db.objectStoreNames.contains(STORES.GIORNI)) {
        const store = db.createObjectStore(STORES.GIORNI, { keyPath: 'id' });
        store.createIndex('date', 'date', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.ATTIVITA)) {
        const store = db.createObjectStore(STORES.ATTIVITA, { keyPath: 'id' });
        store.createIndex('dayId', 'dayId', { unique: false });
        store.createIndex('status', 'status', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.ALLOGGI)) {
        const store = db.createObjectStore(STORES.ALLOGGI, { keyPath: 'id' });
        store.createIndex('checkIn', 'checkIn', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.TRASPORTI)) {
        const store = db.createObjectStore(STORES.TRASPORTI, { keyPath: 'id' });
        store.createIndex('date', 'date', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.DOCUMENTI)) {
        const store = db.createObjectStore(STORES.DOCUMENTI, { keyPath: 'id' });
        store.createIndex('category', 'category', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.ROUTES)) {
        db.createObjectStore(STORES.ROUTES, { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains(STORES.TAPPE)) {
        const store = db.createObjectStore(STORES.TAPPE, { keyPath: 'id' });
        store.createIndex('data', 'data', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.RISTORANTI)) {
        const store = db.createObjectStore(STORES.RISTORANTI, { keyPath: 'id' });
        store.createIndex('data', 'data', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.SHOPPING)) {
        const store = db.createObjectStore(STORES.SHOPPING, { keyPath: 'id' });
        store.createIndex('data', 'data', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.SPESE)) {
        const store = db.createObjectStore(STORES.SPESE, { keyPath: 'id' });
        store.createIndex('date', 'date', { unique: false });
        store.createIndex('category', 'category', { unique: false });
        store.createIndex('status', 'status', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.NOTE)) {
        const store = db.createObjectStore(STORES.NOTE, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.BAGAGLI)) {
        const store = db.createObjectStore(STORES.BAGAGLI, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.SETTINGS)) {
        db.createObjectStore(STORES.SETTINGS, { keyPath: 'id' });
      }
    };

    request.onsuccess = () => {
      clearTimeout(timeoutId);
      const db = request.result;
      hydrateGenericTombstones(db, tripId).then(() => resolve(db), error => {
        db.close(); reject(error);
      });
    };

    request.onerror = () => {
      clearTimeout(timeoutId);
      reject(request.error || new Error('Impossibile aprire il database IndexedDB'));
    };
  });

  dbPromises.set(dbName, dbPromise);
  // A transient opening failure must not make every later retry fail in this session.
  void dbPromise.catch(() => {
    if (dbPromises.get(dbName) === dbPromise) dbPromises.delete(dbName);
  });
  return dbPromise;
}

export async function idbGetAll<T>(storeName: StoreName, tripId?: string): Promise<T[]> {
  const db = await openDatabase(tripId);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const request = store.getAll();

    request.onsuccess = () => resolve(request.result as T[]);
    request.onerror = () => reject(request.error);
  });
}

/** Strict read: the caller gets all stores from one local snapshot or an error. */
export async function idbReadCollectionsForTrip(tripId: string, names: readonly StoreName[]): Promise<unknown[][]> {
  const db = await openDatabase(tripId);
  return new Promise((resolve, reject) => {
    const tx = db.transaction([...names], 'readonly');
    const requests = names.map(name => tx.objectStore(name).getAll());
    tx.oncomplete = () => resolve(requests.map(request => request.result));
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Impossibile leggere i dati locali del viaggio.'));
  });
}

export type BackupRecoveryResult = { recovered: number; alreadyPresent: number; excluded: number };
export type BackupRecoveryRow = { id: string; [key: string]: unknown };

/** Recover only missing records. The transaction never clears stores, replaces
 * a current record or resurrects a locally known deletion. Settings are read
 * in the same transaction, never restored from an arbitrary backup file. */
export async function idbRecoverBackupRecords(tripId: string,
  staged: ReadonlyMap<StoreName, readonly BackupRecoveryRow[]>,
  mayContinue: () => boolean): Promise<BackupRecoveryResult> {
  const names = [...staged.keys()];
  if (!names.length || names.includes(STORES.SETTINGS) || !mayContinue() || getActiveTripId() !== tripId) {
    throw new Error('Ripristino non autorizzato o nessun dato recuperabile.');
  }
  const db = await openDatabase(tripId);
  if (!mayContinue() || getActiveTripId() !== tripId) throw new Error('Viaggio o sessione cambiati.');
  return new Promise((resolve, reject) => {
    const tx = db.transaction([...names, STORES.SETTINGS], 'readwrite');
    const result: BackupRecoveryResult = { recovered: 0, alreadyPresent: 0, excluded: 0 };
    const settings = tx.objectStore(STORES.SETTINGS).getAll();
    const keys = names.map(name => tx.objectStore(name).getAllKeys());
    let remaining = keys.length + 1;
    let reason = 'Recupero non completato: nessun dato modificato.';
    const current = () => mayContinue() && getActiveTripId() === tripId;
    tx.onabort = () => reject(new Error(reason));
    tx.oncomplete = () => resolve(result);
    const stage = () => {
      if (--remaining !== 0) return;
      try {
        if (!current()) throw new Error('Viaggio o sessione cambiati. Nessun dato recuperato.');
        const tombstones = new Set(settings.result.filter(row => typeof row?.id === 'string' && row.id.startsWith('tombstone_')).map(row => row.id));
        for (const [i, name] of names.entries()) {
          const existing = new Set(keys[i].result);
          for (const row of staged.get(name) || []) {
            const marker = `tombstone_${name}_${row.id}`;
            const legacyMarker = (tripId === MASTER_TRIP_ID || tripId === 'default') && localStorage.getItem(marker) === 'true';
            if (tombstones.has(marker) || legacyMarker) { result.excluded++; continue; }
            if (existing.has(row.id)) { result.alreadyPresent++; continue; }
            const request = tx.objectStore(name).add(row);
            request.onsuccess = () => {
              if (!current()) { reason = 'Viaggio o sessione cambiati. Nessun dato recuperato.'; tx.abort(); }
            };
            result.recovered++;
          }
        }
      } catch (error) {
        reason = error instanceof Error ? error.message : reason;
        tx.abort();
      }
    };
    settings.onsuccess = stage;
    for (const request of keys) request.onsuccess = stage;
  });
}

export async function idbGet<T>(storeName: StoreName, id: string, tripId?: string): Promise<T | undefined> {
  const db = await openDatabase(tripId);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const request = store.get(id);

    request.onsuccess = () => resolve(request.result as T | undefined);
    request.onerror = () => reject(request.error);
  });
}

/** Legge un backup dal database del viaggio indicato, senza alterare il viaggio attivo. */
export async function idbGetForTrip<T>(tripId: string, storeName: StoreName, id: string): Promise<T | undefined> {
  const db = await openDatabase(tripId);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const request = tx.objectStore(storeName).get(id);
    request.onsuccess = () => resolve(request.result as T | undefined);
    request.onerror = () => reject(request.error);
  });
}

/** Private metadata upsert pinned to one trip, including an atomic create check. */
export async function idbPutPrivateMetadataAtRevision<T extends { id: string; updatedAt: number }>(
  tripId: string, storeName: StoreName, expectedRevision: number | null, item: T, mayContinue: () => boolean,
): Promise<void> {
  const db = await openDatabase(tripId);
  if (!mayContinue() || getActiveTripId() !== tripId) throw new Error('Sessione cambiata.');
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const current = store.get(item.id);
    let error = 'Salvataggio non completato.';
    current.onsuccess = () => {
      if (!mayContinue() || getActiveTripId() !== tripId || (current.result?.updatedAt ?? null) !== expectedRevision) {
        error = 'La cauzione è cambiata. Riaprila e riprova.';
        tx.abort();
        return;
      }
      store.put(item);
    };
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(new Error(error));
  });
}

export async function idbPut<T>(storeName: StoreName, item: T, tripId?: string, mayContinue?: () => boolean): Promise<void> {
  const scope = tripId || getActiveTripId();
  if (mayContinue && !mayContinue()) throw new Error("Sessione cambiata. Nessun dato modificato.");
  const db = await openDatabase(scope);
  if (mayContinue && !mayContinue()) throw new Error("Sessione cambiata. Nessun dato modificato.");
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const request = store.put(item);

    tx.oncomplete = () => {
      if (storeName === STORES.SETTINGS) updateGenericTombstoneMarker(scope, (item as any)?.id, Boolean((item as any)?.value && (item as any).value.pendingReview !== true));
      resolve();
    };
    tx.onabort = tx.onerror = () => reject(tx.error || request.error);
  });
}

/** Edit an existing local record only, without resurrecting a deletion or overwriting
 * a newer local revision. The check and put occur in the same trip-pinned transaction. */
export async function idbPutExistingAtRevision<T extends {id:string;createdAt:number;updatedAt:number}>(
  tripId:string,storeName:StoreName,before:T,after:T,mayContinue:()=>boolean
):Promise<void>{
  if(before.id!==after.id||!mayContinue()||getActiveTripId()!==tripId) throw new Error('Sessione o riferimento cambiato.');
  const db=await openDatabase(tripId);
  if(!mayContinue()||getActiveTripId()!==tripId) throw new Error('Sessione cambiata.');
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(storeName,'readwrite');
    const store=tx.objectStore(storeName);
    let reason='Salvataggio non completato. Nessun dato modificato.';
    tx.oncomplete=()=>resolve();
    tx.onabort=()=>reject(new Error(reason));
    tx.onerror=()=>{reason=tx.error?.message||reason;};
    const request=store.get(before.id);
    request.onsuccess=()=>{
      const current=request.result as T|undefined;
      if(!mayContinue()||getActiveTripId()!==tripId){
        reason='Sessione cambiata. Nessun dato modificato.';tx.abort();return;
      }
      if(!current||current.updatedAt!==before.updatedAt||current.createdAt!==before.createdAt){
        reason='La card è stata modificata o rimossa. Riaprila prima di salvare.';tx.abort();return;
      }
      store.put(after);
    };
  });
}

/** Commit a remote deletion and its marker together, only if both records
 * still match the revisions read by the reconciler. Never erase a new edit. */
export async function idbCommitRemoteTombstone(
  tripId: string, storeName: StoreName, id: string, before: any, previousMarker: any,
  marker: {id:string;value:any}, remove: boolean, mayContinue: () => boolean
): Promise<boolean> {
  const valid = () => mayContinue() && getActiveTripId() === tripId;
  if (!valid()) return false;
  const db = await openDatabase(tripId);
  if (!valid()) return false;
  return new Promise((resolve,reject) => {
    const tx = db.transaction([storeName, STORES.SETTINGS], 'readwrite');
    const target = tx.objectStore(storeName), settings = tx.objectStore(STORES.SETTINGS);
    const record = target.get(id), existingMarker = settings.get(marker.id);
    let remaining = 2, applied = false;
    const commit = () => {
      if (--remaining !== 0) return;
      if (!valid() || JSON.stringify(record.result) !== JSON.stringify(before)
          || JSON.stringify(existingMarker.result) !== JSON.stringify(previousMarker)) return;
      if (remove) target.delete(id);
      settings.put(marker);
      applied = true;
    };
    record.onsuccess = commit; existingMarker.onsuccess = commit;
    tx.oncomplete = () => {
      if (applied) updateGenericTombstoneMarker(tripId, marker.id, marker.value.pendingReview !== true);
      resolve(applied);
    };
    tx.onabort = tx.onerror = () => reject(tx.error || new Error('Tombstone non sincronizzato.'));
  });
}

/** Restore the current server copy after explicitly cancelling a conflicting
 * deletion. Do not overwrite any new local card, and remove only its own marker. */
export async function idbRestoreAfterDeleteConflict(tripId:string,storeName:StoreName,id:string,
  marker:any,restored:any,mayContinue:()=>boolean):Promise<boolean>{
  const valid=()=>mayContinue()&&getActiveTripId()===tripId;
  if(!valid()||(restored&&restored.id!==id))return false;
  const db=await openDatabase(tripId);
  if(!valid())return false;
  return new Promise((resolve,reject)=>{
    const tx=db.transaction([storeName,STORES.SETTINGS],'readwrite');
    const target=tx.objectStore(storeName),settings=tx.objectStore(STORES.SETTINGS);
    const current=target.get(id), existingMarker=settings.get(marker.id);
    let remaining=2,applied=false;
    const commit=()=>{
      if(--remaining!==0)return;
      if(!valid()||current.result||JSON.stringify(existingMarker.result)!==JSON.stringify(marker))return;
      if(restored)target.add(restored);
      settings.delete(marker.id);applied=true;
    };
    current.onsuccess=commit;existingMarker.onsuccess=commit;
    tx.oncomplete=()=>{if(applied)updateGenericTombstoneMarker(tripId,marker.id,false);resolve(applied);};
    tx.onabort=tx.onerror=()=>reject(tx.error||new Error('Recupero non completato.'));
  });
}

/** Remove an obsolete local marker only if the exact snapshot is still present. */
export async function idbClearTombstoneAtRevision(tripId:string, before:{id:string;value:any}, mayContinue:()=>boolean):Promise<boolean>{
  const valid=()=>mayContinue()&&getActiveTripId()===tripId;
  if(!valid()) return false;
  const db=await openDatabase(tripId);
  if(!valid()) return false;
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(STORES.SETTINGS,'readwrite'), store=tx.objectStore(STORES.SETTINGS);
    const req=store.get(before.id);
    let applied=false;
    req.onsuccess=()=>{
      if(!valid()||JSON.stringify(req.result)!==JSON.stringify(before))return;
      store.delete(before.id);applied=true;
    };
    tx.oncomplete=()=>{if(applied)updateGenericTombstoneMarker(tripId,before.id,false);resolve(applied);};
    tx.onabort=tx.onerror=()=>reject(tx.error||new Error('Tombstone non aggiornato.'));
  });
}

/** Atomically patch the latest version of an existing record, without rewriting stale fields. */
export async function idbPatchExisting<T extends { id: string }>(
  tripId: string, storeName: StoreName, id: string,
  build: (current: T) => T, mayContinue: () => boolean
): Promise<T> {
  const validSession = () => mayContinue() && getActiveTripId() === tripId;
  if (!validSession()) throw new Error('Sessione cambiata. Nessun dato modificato.');
  const db = await openDatabase(tripId);
  if (!validSession()) throw new Error('Sessione cambiata. Nessun dato modificato.');
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    let next: T;
    let cause: unknown;
    tx.oncomplete = () => resolve(next);
    tx.onabort = () => reject(cause ?? tx.error ?? new Error('Salvataggio non completato.'));
    const request = store.get(id);
    request.onsuccess = () => {
      try {
        if (!validSession()) throw new Error('Sessione cambiata. Nessun dato modificato.');
        if (!request.result) throw new Error('La card non è più disponibile.');
        next = build(request.result as T);
        if (next.id !== id) throw new Error('La card non corrisponde.');
        store.put(next);
      } catch (error) {
        cause = error;
        tx.abort();
      }
    };
  });
}

/** Atomic, trip-pinned local batch. All writes are aborted if the preview is stale or authorization changes. */
export async function idbApplyDayStopBatch<T extends { id: string; updatedAt: number }>(
  tripId: string, items: { before?: T; after: T }[], mayContinue: () => boolean,
  validateSnapshot: (current: T[]) => boolean
): Promise<void> {
  if (!items.length || !mayContinue() || getActiveTripId() !== tripId) throw new Error('Sessione cambiata o nessuna modifica.');
  const db = await openDatabase(tripId);
  if (!mayContinue() || getActiveTripId() !== tripId) throw new Error('Sessione cambiata.');
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.TAPPE, 'readwrite');
    const store = tx.objectStore(STORES.TAPPE);
    let reason = 'Salvataggio non completato. Nessuna modifica applicata.';
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(new Error(reason));
    tx.onerror = () => { reason = tx.error?.message || reason; };
    const request = store.getAll();
    request.onsuccess = () => {
      const current = request.result as T[];
      if (!mayContinue() || getActiveTripId() !== tripId || !validateSnapshot(current) ||
        items.some(item => item.before
          ? !current.some(record => record.id === item.before!.id && record.updatedAt === item.before!.updatedAt)
          : current.some(record => record.id === item.after.id))) {
        reason = 'Il programma è cambiato. Riapri l’anteprima.';
        tx.abort();
        return;
      }
      for (const item of items) store.put(item.after);
    };
  });
}

/** Narrow, trip-pinned import transaction. Only the planner may propose changes. */
export const DAY_IMPORT_STORES = [STORES.TAPPE, STORES.RISTORANTI, STORES.TRASPORTI, STORES.ALLOGGI, STORES.ATTIVITA, STORES.SHOPPING, STORES.DOCUMENTI, STORES.SETTINGS] as const;
export type DayImportStore = typeof DAY_IMPORT_STORES[number];
export type DayImportRecord = { id: string; [key:string]: any };
export type DayImportSnapshot = Record<DayImportStore, DayImportRecord[]>;
export type DayImportOperation = { store: DayImportStore; record: DayImportRecord; action: 'save' | 'delete' };

export async function idbReadDayImportSnapshot(tripId: string): Promise<DayImportSnapshot> {
  const db = await openDatabase(tripId);
  return new Promise((resolve, reject) => {
    const tx = db.transaction([...DAY_IMPORT_STORES], 'readonly');
    const snapshot = {} as DayImportSnapshot;
    tx.onabort = () => reject(tx.error || new Error('Lettura programma non completata.'));
    tx.oncomplete = () => resolve(snapshot);
    for (const name of DAY_IMPORT_STORES) {
      const request = tx.objectStore(name).getAll();
      request.onsuccess = () => { snapshot[name] = request.result; };
    }
  });
}

export async function idbApplyTypedDayPlan(tripId: string, mayContinue: () => boolean,
  build: (snapshot: DayImportSnapshot) => DayImportOperation[]): Promise<DayImportOperation[]> {
  if (getActiveTripId() !== tripId || !mayContinue()) throw new Error('Sessione cambiata.');
  const db = await openDatabase(tripId);
  if (getActiveTripId() !== tripId || !mayContinue()) throw new Error('Sessione cambiata.');
  return new Promise((resolve,reject) => {
    const tx = db.transaction([...DAY_IMPORT_STORES], 'readwrite');
    const snapshot = {} as DayImportSnapshot;
    let remaining = DAY_IMPORT_STORES.length;
    let operations: DayImportOperation[] = [];
    let reason = 'Nessuna modifica applicata.';
    tx.onabort = () => reject(new Error(reason));
    tx.oncomplete = () => {
      for (const operation of operations) if (operation.store === STORES.SETTINGS) updateGenericTombstoneMarker(tripId, operation.record.id, operation.action !== 'delete');
      resolve(operations);
    };
    for (const name of DAY_IMPORT_STORES) {
      const request = tx.objectStore(name).getAll();
      request.onsuccess = () => {
        snapshot[name] = request.result;
        if (--remaining !== 0) return;
        try {
          if (getActiveTripId() !== tripId || !mayContinue()) throw new Error('Sessione cambiata.');
          operations = build(snapshot);
          for (const op of operations) {
            if (![STORES.TAPPE,STORES.RISTORANTI,STORES.TRASPORTI,STORES.ALLOGGI,STORES.ATTIVITA,STORES.SHOPPING,STORES.SETTINGS].includes(op.store as any)) throw new Error('Categoria protetta.');
            if ([STORES.ALLOGGI,STORES.ATTIVITA,STORES.SHOPPING].includes(op.store as any) && (op.action !== 'save' || !snapshot[op.store].some(r=>r.id===op.record.id))) throw new Error('Sono consentiti soltanto aggiornamenti di card esistenti.');
            if (op.action === 'delete') {
              if (op.store !== STORES.TAPPE) throw new Error('Non è possibile cancellare prenotazioni.');
              tx.objectStore(op.store).delete(op.record.id);
            } else tx.objectStore(op.store).put(op.record);
          }
        } catch (error) {
          reason = error instanceof Error ? error.message : reason;
          tx.abort();
        }
      };
    }
  });
}

export async function idbDelete(storeName: StoreName, id: string, tripId?: string, mayContinue?: () => boolean): Promise<void> {
  const scope = tripId || getActiveTripId();
  if (mayContinue && !mayContinue()) throw new Error("Sessione cambiata. Nessun dato modificato.");
  const db = await openDatabase(scope);
  if (mayContinue && !mayContinue()) throw new Error("Sessione cambiata. Nessun dato modificato.");
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const request = store.delete(id);

    tx.oncomplete = () => {
      if (storeName === STORES.SETTINGS) updateGenericTombstoneMarker(scope, id, false);
      resolve();
    };
    tx.onabort = tx.onerror = () => reject(tx.error || request.error);
  });
}

export async function idbClear(storeName: StoreName): Promise<void> {
  const scope = getActiveTripId();
  const db = await openDatabase(scope);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const request = store.clear();

    tx.oncomplete = () => { if (storeName === STORES.SETTINGS) clearGenericTombstoneMarkers(scope); resolve(); };
    tx.onabort = tx.onerror = () => reject(tx.error || request.error);
  });
}

export async function idbClearAll(tripId?: string, mayContinue?: () => boolean): Promise<void> {
  const scope = tripId || getActiveTripId();
  const db = await openDatabase(scope);
  if (mayContinue && !mayContinue()) throw new Error('Trip changed before clearing local data');
  const allStores = Object.values(STORES);
  
  return new Promise((resolve, reject) => {
    const tx = db.transaction(allStores, 'readwrite');
    
    tx.oncomplete = () => { clearGenericTombstoneMarkers(scope); resolve(); };
    tx.onerror = () => reject(tx.error);
    
    allStores.forEach(storeName => {
      tx.objectStore(storeName).clear();
    });
  });
}
