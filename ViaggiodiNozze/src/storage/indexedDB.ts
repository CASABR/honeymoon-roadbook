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
      resolve(request.result);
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

export async function idbGetAll<T>(storeName: StoreName): Promise<T[]> {
  const db = await openDatabase();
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

export async function idbGet<T>(storeName: StoreName, id: string): Promise<T | undefined> {
  const db = await openDatabase();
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

export async function idbPut<T>(storeName: StoreName, item: T, tripId?: string): Promise<void> {
  const db = await openDatabase(tripId);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const request = store.put(item);

    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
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
    tx.oncomplete = () => resolve(operations);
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

export async function idbDelete(storeName: StoreName, id: string): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const request = store.delete(id);

    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

export async function idbClear(storeName: StoreName): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const request = store.clear();

    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

export async function idbClearAll(): Promise<void> {
  const db = await openDatabase();
  const allStores = Object.values(STORES);
  
  return new Promise((resolve, reject) => {
    const tx = db.transaction(allStores, 'readwrite');
    
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    
    allStores.forEach(storeName => {
      tx.objectStore(storeName).clear();
    });
  });
}
