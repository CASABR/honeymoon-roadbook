import type { TransportAttachment } from '../types';

interface SavedFile { id: string; tripId: string; uid: string; key: string; attachment: TransportAttachment }
const STORE = 'files';
const NAME = 'HouniGoOfflineDayFiles';
const LIMIT_BY_ACCOUNT = 35 * 1024 * 1024;

function openCache(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: 'id' });
      store.createIndex('scope', ['tripId', 'uid']);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Archivio locale non disponibile.'));
    request.onblocked = () => reject(new Error('Archivio locale occupato.'));
  });
}

export async function readOfflineDayFiles(tripId: string, uid: string, keys: string[]): Promise<Map<string, TransportAttachment>> {
  if (!keys.length) return new Map();
  const db = await openCache();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const store = tx.objectStore(STORE);
      const files = new Map<string, TransportAttachment>();
      for (const key of keys) {
        const request = store.get(JSON.stringify([tripId, uid, key]));
        request.onsuccess = () => {
          const row = request.result as SavedFile | undefined;
          if (row?.attachment) files.set(key, row.attachment);
        };
      }
      tx.oncomplete = () => resolve(files);
      tx.onerror = tx.onabort = () => reject(new Error('Lettura archivio locale non riuscita.'));
    });
  } finally { db.close(); }
}

export async function saveOfflineDayFile(tripId: string, uid: string, key: string, attachment: TransportAttachment,
  mayContinue: () => boolean): Promise<void> {
  const db = await openCache();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const id = JSON.stringify([tripId, uid, key]);
      const request = store.index('scope').getAll(IDBKeyRange.only([tripId, uid]));
      let problem = 'Non ho potuto salvare il file su questo dispositivo.';
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(new Error(problem));
      request.onsuccess = () => {
        if (!mayContinue()) { problem = 'Sessione cambiata: nessun file salvato.'; tx.abort(); return; }
        const used = (request.result as SavedFile[]).reduce((sum, row) => sum + (row.id === id ? 0 : row.attachment.dataUrl.length), 0);
        if (used + attachment.dataUrl.length > LIMIT_BY_ACCOUNT) {
          problem = 'Archivio offline pieno. I file precedenti non sono stati rimossi.'; tx.abort(); return;
        }
        store.put({ id, tripId, uid, key, attachment } satisfies SavedFile);
      };
    });
  } finally { db.close(); }
}
