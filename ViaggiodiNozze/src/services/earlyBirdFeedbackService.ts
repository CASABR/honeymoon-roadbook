import type { User } from 'firebase/auth';
import { doc, collection, getDoc, getDocs, getFirestore, limit, orderBy, query, serverTimestamp, writeBatch } from 'firebase/firestore/lite';
import { auth } from '../firebase';

// Feedback is deliberately read/written via Firestore Lite. Report text never
// enters the PWA's persistent trip-data cache, and no offline write is queued.
export function canSendEarlyBird(user: User | null | undefined): user is User {
  return Boolean(user && !user.isAnonymous && user.emailVerified && user.providerData.some(provider => provider.providerId === 'google.com'));
}

async function deadline<T>(task: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([task, new Promise<T>((_, reject) => {timer = setTimeout(() => reject(new Error('Feedback timeout')), ms);})]); }
  finally { if (timer !== undefined) clearTimeout(timer); }
}

function feedbackDb(uid: string) {
  if (!auth?.app || auth.currentUser?.uid !== uid || !canSendEarlyBird(auth.currentUser)) throw new Error('Account non disponibile');
  return getFirestore(auth.app);
}

export async function submitEarlyBirdFeedback(uid: string, reportId: string, message: string, version: string): Promise<void> {
  const text = message.trim();
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(reportId) || text.length < 5 || text.length > 1200 || version.length < 1 || version.length > 80) throw new Error('Segnalazione non valida');
  const db = feedbackDb(uid);
  const ref = doc(db, 'earlybird_feedback', reportId);
  const batch = writeBatch(db);
  batch.set(ref, {uid, message: text, version, createdAt: serverTimestamp()});
  batch.set(doc(db, 'earlybird_feedback_limits', uid), {lastId: reportId, updatedAt: serverTimestamp()});
  try { await deadline(batch.commit(), 12000); }
  catch (err) {
    // If the server saved the report but the acknowledgement never arrived,
    // retrying the same ID cannot create a duplicate or change the old text.
    if (auth?.currentUser?.uid !== uid) throw err;
    const existing = await deadline(getDoc(ref), 5000).catch(() => null);
    if (!existing?.exists() || existing.data().uid !== uid || existing.data().message !== text || existing.data().version !== version) throw err;
  }
  if (auth?.currentUser?.uid !== uid) throw new Error('Account cambiato');
}

export interface EarlyBirdReport { id: string; message: string; version: string; createdAt?: {toDate: () => Date} }
export async function readEarlyBirdReports(uid: string): Promise<EarlyBirdReport[]> {
  const db = feedbackDb(uid);
  const result = await deadline(getDocs(query(collection(db, 'earlybird_feedback'), orderBy('createdAt', 'desc'), limit(30))), 12000);
  if (auth?.currentUser?.uid !== uid) throw new Error('Account cambiato');
  return result.docs.map(d => ({...d.data(), id: d.id} as EarlyBirdReport));
}
