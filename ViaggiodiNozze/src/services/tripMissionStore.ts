import { collection, doc, documentId, endAt, onSnapshot, orderBy, query, runTransaction, startAt } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { asMissionReceipt, isMissionDay, MISSION_RECORD_PREFIX, TRIP_CHALLENGE_PREFIX, isTripChallengeId, pickMission, type MissionHistory, type MissionReceipt, type TripChallengeHistory, type TripChallengeId } from '../utils/tripMissions';

export interface TripMissionStore {
  subscribe(tripId:string, uid:string, onValue:(history:MissionHistory, confirmed:boolean, challenges:TripChallengeHistory)=>void, onError:()=>void):()=>void;
  completeChallenge(tripId:string, uid:string, id:TripChallengeId):Promise<{created:boolean}>;
  record(tripId:string, uid:string, day:string, status:MissionReceipt['status']):Promise<{receipt:MissionReceipt; created:boolean}>;
}

function requireSession(uid:string) {
  if (!uid || auth?.currentUser?.uid !== uid || !db) throw new Error('Sessione non disponibile');
  return db;
}

export const sharedTripMissions:TripMissionStore = {
  subscribe(tripId,uid,onValue,onError) {
    try {
      const firestore = requireSession(uid);
      const records = query(collection(firestore,'trips',tripId,'settings'),orderBy(documentId()),
        startAt(MISSION_RECORD_PREFIX),endAt(MISSION_RECORD_PREFIX+'\uf8ff'));
      return onSnapshot(records,{includeMetadataChanges:true},snapshot => {
        if (auth?.currentUser?.uid !== uid) return;
        const history:MissionHistory = {};
        const challenges:TripChallengeHistory = {};
        for (const row of snapshot.docs) {
          if (row.id.startsWith(TRIP_CHALLENGE_PREFIX)) {
            const id = row.id.slice(TRIP_CHALLENGE_PREFIX.length);
            if (isTripChallengeId(id) && row.data().value?.status==='done' && !row.metadata.hasPendingWrites) challenges[id]=true;
            continue;
          }
          const day = row.id.slice(MISSION_RECORD_PREFIX.length);
          const receipt = asMissionReceipt(row.data().value);
          if (isMissionDay(day) && receipt && !row.metadata.hasPendingWrites) history[day] = receipt;
        }
        onValue(history,!snapshot.metadata.fromCache,challenges);
      },onError);
    } catch { onError();return ()=>{}; }
  },
  async completeChallenge(tripId,uid,challengeId) {
    if (!isTripChallengeId(challengeId)) throw new Error('Sfida non valida');
    const firestore = requireSession(uid);
    const id = TRIP_CHALLENGE_PREFIX + challengeId;
    const ref = doc(firestore,'trips',tripId,'settings',id);
    return runTransaction(firestore,async tx => {
      requireSession(uid);
      const snapshot = await tx.get(ref);
      requireSession(uid);
      if (snapshot.exists()) {
        if (snapshot.data().value?.status !== 'done') throw new Error('Esito non valido');
        return {created:false};
      }
      tx.set(ref,{id,value:{status:'done'},updatedAt:Date.now()});
      return {created:true};
    });
  },
  async record(tripId,uid,day,status) {
    if (!isMissionDay(day)) throw new Error('Giorno non valido');
    const firestore = requireSession(uid);
    const id = MISSION_RECORD_PREFIX + day;
    const ref = doc(firestore,'trips',tripId,'settings',id);
    // One immutable outcome per date. Concurrent taps retry the transaction
    // and return the existing outcome instead of awarding points again.
    return runTransaction(firestore,async tx => {
      requireSession(uid);
      const snapshot = await tx.get(ref);
      requireSession(uid);
      if (snapshot.exists()) {
        const previous = asMissionReceipt(snapshot.data().value);
        if (!previous) throw new Error('Esito non valido');
        return {receipt:previous,created:false};
      }
      const receipt:MissionReceipt = {kind:pickMission(day),status};
      tx.set(ref,{id,value:receipt,updatedAt:Date.now()});
      return {receipt,created:true};
    });
  },
};
