import { arrayUnion, collection, doc, runTransaction, serverTimestamp } from 'firebase/firestore';
import { auth, db } from '../firebase';
import type { TripConfig } from '../utils/tripConfig';
import { rejectAfter } from '../utils/withTimeout';

type TripFields = Pick<TripConfig, 'title' | 'ownerName' | 'startDate' | 'endDate'>;
const pendingKey = (uid: string) => 'hounigo_pending_trip_creation_' + uid;
const validId = (id: string | null): id is string => Boolean(id && /^trip_[A-Za-z0-9]{20}$/.test(id));

export function validateTripFields(fields: TripFields): string | null {
  if (!fields.title.trim()) return 'Inserisci il nome del viaggio.';
  if (!fields.ownerName?.trim()) return "Inserisci il nome dell’organizzatore.";
  if (fields.title.trim().length > 100 || fields.ownerName.trim().length > 100) return 'Usa un nome di massimo 100 caratteri.';
  const date = (s: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return NaN;
    const time = Date.parse(s + 'T00:00:00Z');
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === s && Number(s.slice(0, 4)) >= 1000 ? time : NaN;
  };
  const start = date(fields.startDate), end = date(fields.endDate);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 'Inserisci due date valide.';
  if (end < start) return 'La data di rientro non può precedere la partenza.';
  // Un errore nel selettore dell'anno non deve generare milioni di giorni.
  if ((end - start) / 86400000 > 3659) return 'Controlla gli anni: il viaggio supera dieci anni.';
  return null;
}

/** A retry after an uncertain network result reuses the same ID. No trip contents in the marker. */
export function clearPendingTripCreation(uid: string, tripId: string) {
  try {
    const key = pendingKey(uid);
    if (localStorage.getItem(key) === tripId) localStorage.removeItem(key);
  } catch {}
}

export async function createPrivateTrip(uid: string, fields: TripFields): Promise<TripConfig> {
  if (!db || !auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== uid) throw Error('Accedi di nuovo per creare il viaggio.');
  const error = validateTripFields(fields);
  if (error) throw Error(error);
  const key = pendingKey(uid);
  const stored = localStorage.getItem(key);
  const id = validId(stored) ? stored : 'trip_' + doc(collection(db, 'trips')).id;
  localStorage.setItem(key, id);
  const config: TripConfig = { id, title: fields.title.trim(), startDate: fields.startDate, endDate: fields.endDate, ownerUid: uid, ownerName: fields.ownerName!.trim() };
  const tripRef = doc(db, 'trips', id), memberRef = doc(db, 'trips', id, 'members', uid), userRef = doc(db, 'users', uid);
  const now = Date.now();
  const assertAccount = () => {
    if (auth?.currentUser?.uid !== uid || auth.currentUser.isAnonymous) throw Error('L’account è cambiato. Accedi di nuovo.');
  };
  // Index, owner membership and trip are one atomic transaction. The index is
  // also our receipt: if a previous attempt committed, never rewrite its data.
  const result = await rejectAfter(runTransaction(db, async tx => {
    assertAccount();
    const index = await tx.get(userRef);
    const ids = index.data()?.associatedTripIds;
    if (Array.isArray(ids) && ids.includes(id)) {
      const existing = await tx.get(tripRef);
      const data = existing.data();
      if (!existing.exists() || data?.ownerUid !== uid) throw Error('Non è possibile confermare il viaggio. Riprova.');
      return { id, title: data.title, ownerName: data.ownerName, ownerUid: uid, startDate: data.startDate, endDate: data.endDate } as TripConfig;
    }
    assertAccount();
    tx.set(tripRef, { ...config, members: [uid], createdAt: now, updatedAt: now });
    tx.set(memberRef, { uid, role: 'owner', name: config.ownerName, createdAt: now, updatedAt: now });
    // Existing current rules require BOTH timestamps equal to request.time, even on merge.
    tx.set(userRef, { uid, isAnonymous: false, lastTripId: id, associatedTripIds: arrayUnion(id), lastAccessAt: serverTimestamp(), lastSeenAt: serverTimestamp(), updatedAt: now }, { merge: true });
    return config;
  }), 15000, 'Salvataggio non confermato. Riprova: non verrà creato un doppione.');
  assertAccount();
  return result;
}
