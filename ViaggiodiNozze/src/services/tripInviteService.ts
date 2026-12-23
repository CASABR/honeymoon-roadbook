import { hasRecoverableCopilotAccount } from '../utils/copilotAccount';
import {
  doc,
  setDoc,
  updateDoc,
  getDoc,
  getDocFromServer,
  getDocs,
  collection,
  serverTimestamp,
  Timestamp,
  writeBatch,
  arrayUnion
} from 'firebase/firestore';
import { type User, signInAnonymously } from 'firebase/auth';
import { db, auth } from '../firebase';
import { rejectAfter } from '../utils/withTimeout';

export interface TripInvite {
  inviteToken: string;
  tripId: string;
  role: 'copilota';
  createdBy: string;
  createdAt?: any;
  expiresAt: number; // millisecond timestamp
  status: 'active' | 'used' | 'revoked';
  usedBy?: string | null;
  usedAt?: number | null;
}

export interface InviteValidationResult {
  valid: boolean;
  error?: string;
  tripId?: string;
  tripTitle?: string;
  ownerName?: string;
  expiresAt?: number;
  invite?: TripInvite;
  isAlreadyMember?: boolean;
}

/**
 * Assicura che un utente Firebase sia autenticato (anonimo o Google) prima di interrogare Firestore.
 * Previene categoricamente l'errore "Missing or insufficient permissions" causato da letture premature al primo click.
 */
export async function ensureSignedInUser(): Promise<User> {
  if (!auth) throw new Error('Firebase Auth non disponibile.');
  if (typeof (auth as any).authStateReady === 'function') {
    await (auth as any).authStateReady();
  }
  if (auth.currentUser) return auth.currentUser;
  const cred = await signInAnonymously(auth);
  return cred.user;
}

/**
 * Genera un token crittografico ad alta entropia (128 bit).
 */
export function generateSecureToken(): string {
  if (typeof window !== 'undefined' && window.crypto && typeof window.crypto.randomUUID === 'function') {
    return window.crypto.randomUUID().replace(/-/g, '');
  }
  const array = new Uint8Array(16);
  if (typeof window !== 'undefined' && window.crypto) {
    window.crypto.getRandomValues(array);
  } else {
    for (let i = 0; i < 16; i++) array[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(array, byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Crea un nuovo invito per il viaggio specificato.
 * Riservato all'Owner del viaggio.
 */
export async function createTripInvite(tripId: string): Promise<{
  inviteToken: string;
  inviteLink: string;
  expiresAt: number;
}> {
  if (!db) throw new Error('Firestore non inizializzato.');
  const user = auth.currentUser;
  if (!user) throw new Error('Devi essere autenticato per creare un invito.');
  if (tripId === '0000') throw new Error('Il viaggio master 0000 non supporta la generazione di inviti.');

  const inviteToken = generateSecureToken();
  const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7 giorni

  let tripTitle = 'Viaggio';
  let ownerName = user.displayName || 'Owner';
  try {
    const tripSnap = await getDoc(doc(db, 'trips', tripId));
    if (tripSnap.exists()) {
      const td = tripSnap.data();
      if (td.title) tripTitle = td.title;
      if (td.ownerName) ownerName = td.ownerName;
    }
  } catch {}

  const inviteRef = doc(db, 'trips', tripId, 'invites', inviteToken);
  await setDoc(inviteRef, {
    inviteToken,
    tripId,
    tripTitle,
    ownerName,
    role: 'copilota',
    createdBy: user.uid,
    createdAt: serverTimestamp(),
    expiresAt: Timestamp.fromMillis(expiresAt),
    status: 'active',
    usedBy: null,
    usedAt: null
  });

  const baseUrl = typeof window !== 'undefined' ? `${window.location.origin}${window.location.pathname}` : '';
  const inviteLink = `${baseUrl}?join=${encodeURIComponent(tripId)}&token=${encodeURIComponent(inviteToken)}`;

  return {
    inviteToken,
    inviteLink,
    expiresAt
  };
}

/** A used invitation or client cache is never evidence of current membership. */
export async function verifyInviteMembership(tripId: string, user: User): Promise<{tripData: Record<string, any>; role: 'owner' | 'copilota'} | null> {
  try {
    const trip = await getDocFromServer(doc(db, 'trips', tripId));
    if (!trip.exists()) return null;
    const data = trip.data();
    if (auth.currentUser?.uid !== user.uid) throw Error('Account cambiato. Accedi di nuovo.');
    if (data.ownerUid === user.uid || data.ownerId === user.uid) return {tripData: data, role:'owner'};
    const member = await getDocFromServer(doc(db, 'trips', tripId, 'members', user.uid));
    if (auth.currentUser?.uid !== user.uid) throw Error('Account cambiato. Accedi di nuovo.');
    const membership = member.data();
    return member.exists() && (membership?.uid == null || membership.uid === user.uid)
      && ['owner', 'copilota'].includes(membership?.role) ? {tripData:data,role:membership!.role} : null;
  } catch (error: any) {
    if (error?.code === 'permission-denied') return null;
    throw error;
  }
}

/**
 * Valida un token d'invito verificando esistenza, stato 'active' e scadenza.
 */
export async function validateTripInvite(tripId: string, token: string): Promise<InviteValidationResult> {
  if (!db || !tripId || !token) {
    return { valid: false, error: 'Parametri invito mancanti o database non disponibile.' };
  }
  if (tripId === '0000') {
    return { valid: false, error: 'Il viaggio master 0000 non supporta inviti copilota.' };
  }

  try {
    // 1. Assicura che l'autenticazione sia risolta PRIMA di qualsiasi operazione Firestore (elimina errori tecnici al 1° click)
    const user = await ensureSignedInUser();

    // Recover a genuinely existing owner/copilot without consuming another token.
    const existing = await verifyInviteMembership(tripId, user);
    if (existing) {
      return { valid: true, isAlreadyMember: true, tripId,
        tripTitle: existing.tripData.title || 'Viaggio', ownerName: existing.tripData.ownerName };
    }

    const inviteRef = doc(db, 'trips', tripId, 'invites', token);
    const snap = await getDocFromServer(inviteRef);
    if (auth.currentUser?.uid !== user.uid) throw Error('Account cambiato. Accedi di nuovo.');

    if (!snap.exists()) {
      return { valid: false, error: 'Questo link di invito non è valido o è stato revocato.' };
    }

    const data = snap.data();
    const expiresAt = data.expiresAt instanceof Timestamp
      ? data.expiresAt.toMillis()
      : typeof data.expiresAt === 'number'
      ? data.expiresAt
      : 0;

    if (data.status === 'revoked') {
      return { valid: false, error: 'Questo link di invito è stato revocato dall’organizzatore.' };
    }

    if (data.status === 'used') {
      return {
        valid: false,
        tripId,
        error: 'Questo link di invito è già stato utilizzato da un partecipante. Se fai già parte del viaggio accedi direttamente, altrimenti chiedi un nuovo invito all’organizzatore.'
      };
    }

    if (data.status !== 'active') {
      return { valid: false, error: 'Invito non più attivo.' };
    }

    if (!expiresAt || Date.now() > expiresAt) {
      return { valid: false, error: 'Questo link di invito è scaduto. Chiedi all’organizzatore un nuovo link.' };
    }

    // Carica metadati base del viaggio per conferma visiva all'utente
    let tripTitle = data.tripTitle || 'Viaggio';
    let ownerName: string | undefined = data.ownerName;
    try {
      const tripSnap = await getDoc(doc(db, 'trips', tripId));
      if (tripSnap.exists()) {
        const tData = tripSnap.data();
        tripTitle = tData.title || tripTitle;
        ownerName = tData.ownerName || ownerName;
      }
    } catch {
      // Ignora errore lettura trip metadati se limitato da rules
    }

    return {
      valid: true,
      tripId,
      tripTitle,
      ownerName,
      expiresAt,
      invite: {
        inviteToken: token,
        tripId,
        role: 'copilota',
        createdBy: data.createdBy,
        expiresAt,
        status: data.status,
        usedBy: data.usedBy,
        usedAt: data.usedAt
      }
    };
  } catch (err: any) {
    console.warn('[TripInviteService] Errore verifica invito:', err);
    const code = err?.code || '';
    if (code === 'permission-denied') {
      return { valid: false, error: 'Permesso negato: l’invito non è valido, è scaduto oppure non sei autorizzato.' };
    }
    if (code === 'unavailable') {
      return { valid: false, error: 'Connessione non disponibile. Controlla la rete e riprova.' };
    }
    return { valid: false, error: err?.message || 'Impossibile verificare l’invito. Controlla la connessione.' };
  }
}

/**
 * Riscatta un invito valido associando il copilota in modo atomico.
 */
export async function redeemTripInvite(
  tripId: string,
  token: string,
  user: User,
  displayName?: string
): Promise<{
  success: boolean;
  error?: string;
}> {
  if (!db) return { success: false, error: 'Database non disponibile.' };
  if (!user?.uid) return { success: false, error: 'Devi essere connesso per accettare l’invito.' };
  if (tripId === '0000') return { success: false, error: 'Il viaggio 0000 non supporta adesioni da invito.' };
  if (!hasRecoverableCopilotAccount(user)) return { success: false, error: 'Accedi con un account per poter ritrovare questo viaggio su un altro dispositivo.' };

  try {
    const assertAccount = () => {
      if (auth.currentUser?.uid !== user.uid || auth.currentUser.isAnonymous) {
        throw Error('Account cambiato. Accedi di nuovo.');
      }
    };
    assertAccount();
    const tripRef = doc(db, 'trips', tripId);
    const memberRef = doc(db, 'trips', tripId, 'members', user.uid);
    const userRef = doc(db, 'users', user.uid);
    const userIndex = {
      uid: user.uid, isAnonymous: false, associatedTripIds: arrayUnion(tripId),
      lastTripId: tripId, lastAccessAt: serverTimestamp(), lastSeenAt: serverTimestamp(),
      updatedAt: Date.now(), ...(user.displayName ? { displayName: user.displayName } : {})
    };
    // If an earlier atomic batch committed but its acknowledgement went missing,
    // membership is already confirmed: repair the user's recovery index only.
    const existing = await verifyInviteMembership(tripId, user);
    assertAccount();
    if (existing) {
      await rejectAfter(setDoc(userRef, userIndex, { merge: true }), 15000,
        'Accesso non confermato. Riprova.');
    } else {
      const inviteRef = doc(db, 'trips', tripId, 'invites', token);
      const snap = await getDocFromServer(inviteRef);
      if (!snap.exists() || snap.data().status !== 'active') {
        throw Error('Invito non più attivo. Chiedi un nuovo link all’organizzatore.');
      }
      assertAccount();
      const batch = writeBatch(db);
      const copilotName = (displayName && displayName.trim()) || user.displayName || 'Copilota';
      batch.set(memberRef, { uid: user.uid, role: 'copilota', name: copilotName,
        inviteToken: token, joinedAt: serverTimestamp(), updatedAt: serverTimestamp() });
      batch.update(inviteRef, { status: 'used', usedBy: user.uid, usedAt: serverTimestamp() });
      batch.update(tripRef, { members: arrayUnion(user.uid), updatedAt: serverTimestamp() });
      // The second phone finds the trip only if the account index is committed
      // together with membership. Never report success with a partial join.
      batch.set(userRef, userIndex, { merge: true });
      await rejectAfter(batch.commit(), 15000, 'Accesso non confermato. Riprova con lo stesso invito.');
    }
    assertAccount();

    // Memorizza token e aggiunge immediatamente il tripId ai viaggi noti su questo dispositivo
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(`roadbook_invite_token_${tripId}`, token);
        localStorage.setItem(`roadbook_member_uid_${tripId}`, user.uid);
        const rawKnown = localStorage.getItem('hounigo_known_trip_ids');
        const knownList = rawKnown ? JSON.parse(rawKnown) : [];
        if (!knownList.includes(tripId)) {
          knownList.push(tripId);
          localStorage.setItem('hounigo_known_trip_ids', JSON.stringify(knownList));
        }
      } catch {}
    }

    // Notifica ai componenti attivi (selettore viaggi) di ricaricare i viaggi disponibili
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('roadbook_trips_updated', { detail: { tripId } }));
    }

    return { success: true };
  } catch (err: any) {
    console.error('[TripInviteService] Errore riscatto invito:', err);
    return {
      success: false,
      error: err?.code === 'permission-denied'
        ? 'Permesso negato: l’invito non è valido, è scaduto oppure non sei autorizzato.'
        : err?.message || 'Errore durante l’adesione al viaggio.'
    };
  }
}

/**
 * Elenca gli inviti creati per il viaggio specificato (per l'Owner).
 */
export async function listTripInvites(tripId: string): Promise<TripInvite[]> {
  if (!db || !tripId || tripId === '0000') return [];
  try {
    const snap = await getDocs(collection(db, 'trips', tripId, 'invites'));
    const list: TripInvite[] = [];
    snap.docs.forEach((docSnap) => {
      const data = docSnap.data();
      const expiresAt = data.expiresAt instanceof Timestamp
        ? data.expiresAt.toMillis()
        : typeof data.expiresAt === 'number'
        ? data.expiresAt
        : 0;
      list.push({
        inviteToken: data.inviteToken || docSnap.id,
        tripId: data.tripId || tripId,
        role: data.role || 'copilota',
        createdBy: data.createdBy || '',
        createdAt: data.createdAt,
        expiresAt,
        status: data.status || 'active',
        usedBy: data.usedBy || null,
        usedAt: data.usedAt instanceof Timestamp ? data.usedAt.toMillis() : (data.usedAt || null)
      });
    });
    return list.sort((a, b) => (b.expiresAt || 0) - (a.expiresAt || 0));
  } catch (err) {
    console.warn('[TripInviteService] Impossibile leggere lista inviti:', err);
    return [];
  }
}

/**
 * Revoca un invito attivo da parte dell'Owner.
 */
export async function revokeTripInvite(tripId: string, token: string): Promise<void> {
  if (!db) throw new Error('Database non disponibile.');
  const user = auth.currentUser;
  if (!user) throw new Error('Non autenticato.');

  const inviteRef = doc(db, 'trips', tripId, 'invites', token);
  await updateDoc(inviteRef, {
    status: 'revoked',
    updatedAt: serverTimestamp()
  });
}
