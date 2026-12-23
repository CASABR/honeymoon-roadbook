import { collection, doc, documentId, getDocsFromServer, limit, where, endAt, onSnapshot, orderBy, query, runTransaction, startAt } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { getLocalIsoDate } from '../utils/reliableTimeZone';
import { asMissionReceipt, isMissionDay, isCurrentMissionDay, MISSION_RECORD_PREFIX, TRIP_CHALLENGE_PREFIX, isTripChallengeId, pickMission, type MissionHistory, type MissionReceipt, type TripChallengeHistory, type TripChallengeId } from '../utils/tripMissions';

import { emptyAutoProgress, stopProgress, transferProgress, noteProgress, type AutoProgress } from '../utils/tripMissionProgress';

export interface TripMissionStore {
  loadAutomatic?(tripId:string, uid:string, start:string, end:string):Promise<AutoProgress>;
  subscribe(tripId:string, uid:string, onValue:(history:MissionHistory, confirmed:boolean, challenges:TripChallengeHistory)=>void, onError:()=>void):()=>void;
  completeChallenge(tripId:string, uid:string, id:TripChallengeId):Promise<{created:boolean}>;
  record(tripId:string, uid:string, day:string, status:MissionReceipt['status']):Promise<{receipt:MissionReceipt; created:boolean}>;
}

function requireSession(uid:string) {
  if (!uid || auth?.currentUser?.uid !== uid || !db) throw new Error('Sessione non disponibile');
  return db;
}

export const sharedTripMissions:TripMissionStore = {
  async loadAutomatic(tripId,uid,start,end) {
    const firestore = requireSession(uid);
    // Only confirmed cloud state; no mission-specific writer or public tracking.
    const [stops,members,transports,notes] = await Promise.allSettled([
      getDocsFromServer(query(collection(firestore,'trips',tripId,'tappe'),limit(160))),
      getDocsFromServer(query(collection(firestore,'trips',tripId,'members'),where('role','==','copilota'),limit(10))),
      getDocsFromServer(query(collection(firestore,'trips',tripId,'trasporti'),limit(100))),
      // Private, explicitly typed notes only. No public LIVE read or new telemetry.
      getDocsFromServer(query(collection(firestore,'trips',tripId,'note'),where('recordKind','==','nota'),limit(40))),
    ]);
    requireSession(uid);
    const progress = {...emptyAutoProgress};
    if (stops.status==='fulfilled') {
      const confirmed = stops.value.docs.filter(row=>!row.metadata.hasPendingWrites);
      Object.assign(progress,stopProgress(confirmed.map(row=>row.data()),start,end));
      // A partial window or unsynced local write cannot establish an incomplete total.
      if (stops.value.size===160 || confirmed.length!==stops.value.size) {
        if (progress.planner!==2) progress.planner=null;
        if (progress.pins!==3) progress.pins=null;
        if (progress.timedDay!==2) progress.timedDay=null;
      }
    }
    if (members.status==='fulfilled') {
      const confirmed = members.value.docs.filter(row=>!row.metadata.hasPendingWrites);
      if (confirmed.some(row=>!row.data().deleted && !row.data().revokedAt)) progress.copilot=1;
      else if (confirmed.length===members.value.size && members.value.size<10) progress.copilot=0;
    }
    if (transports.status==='fulfilled') {
      const confirmed=transports.value.docs.filter(row=>!row.metadata.hasPendingWrites);
      if (transferProgress(confirmed.map(row=>row.data()),start,end)) progress.transfer=1;
      else if (confirmed.length===transports.value.size && transports.value.size<100) progress.transfer=0;
    }
    if (notes.status==='fulfilled') {
      const confirmed=notes.value.docs.filter(row=>!row.metadata.hasPendingWrites);
      Object.assign(progress,noteProgress(confirmed.map(row=>({...row.data(),id:row.id}))));
      if (notes.value.size===40 || confirmed.length!==notes.value.size) {
        if (progress.note!==1) progress.note=null;
        if (progress.journal!==3) progress.journal=null;
      }
    }
    return progress;
  },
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
  // Retained for legacy clients and receipts. New mission UI does not call either
  // manual writer, and these records are never verified awards.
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
    if (!isCurrentMissionDay(day,getLocalIsoDate())) throw new Error('Giorno non valido');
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
