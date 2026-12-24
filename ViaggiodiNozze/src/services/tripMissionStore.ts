import { collection, doc, documentId, getDocsFromServer, limit, where, endAt, onSnapshot, orderBy, query, runTransaction, startAt } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { getTripConfig } from '../utils/tripConfig';
import { getAuthoritativeCloudRole, isTripAuthRevoked } from '../utils/useAuthIdentity';
import { withTimeout } from '../utils/withTimeout';
import { getLocalIsoDate } from '../utils/reliableTimeZone';
import { asMissionReceipt, isMissionDay, isCurrentMissionDay, MISSION_RECORD_PREFIX, TRIP_CHALLENGE_PREFIX, isTripChallengeId, pickMission, type MissionHistory, type MissionReceipt, type TripChallengeHistory, type TripChallengeId } from '../utils/tripMissions';

import { emptyAutoProgress, stopProgress, transferProgress, noteProgress, travelNoteDayProgress, eligibleAutoAwards, autoAwardId, parseAutoAward, AUTO_AWARD_PREFIX, AUTO_AWARD_VERSION, type AutoProgress, type AutoAwards } from '../utils/tripMissionProgress';

export interface TripMissionStore {
  loadAutomatic?(tripId:string, uid:string, start:string, end:string, onProgress?:(progress:Partial<AutoProgress>)=>void, options?:{award?:boolean;known?:AutoAwards}):Promise<AutoProgress>;
  subscribe(tripId:string, uid:string, onValue:(history:MissionHistory, confirmed:boolean, challenges:TripChallengeHistory, awards:AutoAwards)=>void, onError:()=>void):()=>void;
  completeChallenge(tripId:string, uid:string, id:TripChallengeId):Promise<{created:boolean}>;
  record(tripId:string, uid:string, day:string, status:MissionReceipt['status']):Promise<{receipt:MissionReceipt; created:boolean}>;
}

function requireSession(tripId:string, uid:string) {
  const user=auth?.currentUser;
  const role=getAuthoritativeCloudRole();
  if (!uid || user?.uid !== uid || !db || getTripConfig()?.id!==tripId ||
    (user.isAnonymous&&tripId!=='0000') || isTripAuthRevoked(tripId) ||
    (role!=='owner'&&role!=='copilota')) throw new Error('Sessione non disponibile');
  return db;
}

// A switch away and back invalidates old reads too. Same-trip metadata updates
// do not reset the board. The actual Firebase rules remain the security boundary.
function missionSession(tripId:string,uid:string) {
  const firestore=requireSession(tripId,uid);
  let valid=true;
  const check=()=>{try{requireSession(tripId,uid);}catch{valid=false;}};
  const events=['trip_config_changed','houni_cloud_role_changed'];
  for(const event of events) window.addEventListener(event,check);
  const stopAuth=auth?.onAuthStateChanged(check);
  return {firestore,check:()=>{check();if(!valid)throw new Error('Sessione cambiata');},dispose:()=>{
    valid=false;for(const event of events)window.removeEventListener(event,check);stopAuth?.();
  }};
}

export const sharedTripMissions:TripMissionStore = {
  async loadAutomatic(tripId,uid,start,end,onProgress,options) {
    const session=missionSession(tripId,uid);
    const firestore=session.firestore;
    const progress = {...emptyAutoProgress};
    // Bound the wait and render each independent confirmed source immediately.
    // No new collection reads; incomplete or unavailable results stay unknown.
    const read=async<T>(request:Promise<T>,compute:(snapshot:T)=>Partial<AutoProgress>)=>{
      const snapshot=await withTimeout<T|null>(request,8_000,null);
      session.check();
      if(snapshot===null)return;
      const part=compute(snapshot);
      Object.assign(progress,part);
      onProgress?.(part);
    };
    try {
      await Promise.all([
        read(getDocsFromServer(query(collection(firestore,'trips',tripId,'tappe'),limit(160))),snapshot=>{
          if(snapshot.metadata.fromCache)return {};
          const confirmed=snapshot.docs.filter(row=>!row.metadata.hasPendingWrites);
          const result:Partial<AutoProgress>=stopProgress(confirmed.map(row=>row.data()),start,end);
          if(snapshot.size===160||confirmed.length!==snapshot.size){
            if(result.planner!==2)result.planner=null;
            if(result.pins!==3)result.pins=null;
            if(result.timedDay!==2)result.timedDay=null;
          }
          return result;
        }),
        read(getDocsFromServer(query(collection(firestore,'trips',tripId,'members'),where('role','==','copilota'),limit(10))),snapshot=>{
          if(snapshot.metadata.fromCache)return {};
          const confirmed=snapshot.docs.filter(row=>!row.metadata.hasPendingWrites);
          return {copilot:confirmed.some(row=>!row.data().deleted&&!row.data().revokedAt)?1:
            confirmed.length===snapshot.size&&snapshot.size<10?0:null};
        }),
        read(getDocsFromServer(query(collection(firestore,'trips',tripId,'trasporti'),limit(100))),snapshot=>{
          if(snapshot.metadata.fromCache)return {};
          const confirmed=snapshot.docs.filter(row=>!row.metadata.hasPendingWrites);
          return {transfer:transferProgress(confirmed.map(row=>row.data()),start,end)?1:
            confirmed.length===snapshot.size&&snapshot.size<100?0:null};
        }),
        read(getDocsFromServer(query(collection(firestore,'trips',tripId,'note'),where('recordKind','==','nota'),limit(40))),snapshot=>{
          if(snapshot.metadata.fromCache)return {};
          const confirmed=snapshot.docs.filter(row=>!row.metadata.hasPendingWrites);
          const rows=confirmed.map(row=>({...row.data(),id:row.id}));
          const result:Partial<AutoProgress>={...noteProgress(rows),chronicle:travelNoteDayProgress(rows,start,end)};
          if(snapshot.size===40||confirmed.length!==snapshot.size){
            if(result.note!==1)result.note=null;
            if(result.journal!==3)result.journal=null;
            if(result.chronicle!==3)result.chronicle=null;
          }
          return result;
        }),
      ]);
      session.check();
      // Only the confirmed positive data above may create new game points.
      // One deterministic record per trip/mission, using a single transaction.
      // Existing receipts remain earned if a note or plan is later edited.
      // This is a client-side game ledger, NOT a prize-qualified server proof.
      const eligible=options?.award?eligibleAutoAwards(progress,start,end,options.known):[];
      if(eligible.length){
        try {
          await withTimeout(runTransaction(firestore,async tx=>{
            session.check();
            const records=await Promise.all(eligible.map(id=>tx.get(doc(firestore,'trips',tripId,'settings',autoAwardId(id)))));
            session.check();
            for(let i=0;i<eligible.length;i++){
              // Never overwrite an existing receipt, even an unknown version.
              if(records[i].exists())continue;
              const id=autoAwardId(eligible[i]);
              tx.set(doc(firestore,'trips',tripId,'settings',id),{id,value:{status:'done',version:AUTO_AWARD_VERSION},updatedAt:Date.now()});
            }
          }),8_000,undefined);
          session.check();
        } catch {session.check();} // Evidence remains visible; points wait for a confirmed receipt.
      }
      return progress;
    }finally{session.dispose();}
  },
  subscribe(tripId,uid,onValue,onError) {
    let session:ReturnType<typeof missionSession>|undefined;
    try {
      session=missionSession(tripId,uid);
      const activeSession=session;
      const firestore=session.firestore;
      const records = query(collection(firestore,'trips',tripId,'settings'),orderBy(documentId()),
        startAt(MISSION_RECORD_PREFIX),endAt(MISSION_RECORD_PREFIX+'\uf8ff'));
      const unsubscribe=onSnapshot(records,{includeMetadataChanges:true},snapshot => {
        try{activeSession.check();}catch{return;}
        const history:MissionHistory = {};
        const challenges:TripChallengeHistory = {};
        const awards:AutoAwards = {};
        for (const row of snapshot.docs) {
          if(row.id.startsWith(AUTO_AWARD_PREFIX)){
            const id=parseAutoAward(row.id,row.data().value);
            if(id&&!row.metadata.hasPendingWrites)awards[id]=true;
            continue;
          }
          if (row.id.startsWith(TRIP_CHALLENGE_PREFIX)) {
            const id = row.id.slice(TRIP_CHALLENGE_PREFIX.length);
            if (isTripChallengeId(id) && row.data().value?.status==='done' && !row.metadata.hasPendingWrites) challenges[id]=true;
            continue;
          }
          const day = row.id.slice(MISSION_RECORD_PREFIX.length);
          const receipt = asMissionReceipt(row.data().value);
          if (isMissionDay(day) && receipt && !row.metadata.hasPendingWrites) history[day] = receipt;
        }
        onValue(history,!snapshot.metadata.fromCache&&!snapshot.docs.some(row=>row.metadata.hasPendingWrites),challenges,awards);
      },()=>{try{activeSession.check();onError();}catch{}});
      return ()=>{unsubscribe();activeSession.dispose();};
    } catch { session?.dispose();onError();return ()=>{}; }
  },
  // Retained for legacy clients and receipts. New mission UI does not call either
  // manual writer, and these records are never verified awards.
  async completeChallenge(tripId,uid,challengeId) {
    if (!isTripChallengeId(challengeId)) throw new Error('Sfida non valida');
    const session=missionSession(tripId,uid);
    const firestore=session.firestore;
    const id = TRIP_CHALLENGE_PREFIX + challengeId;
    const ref = doc(firestore,'trips',tripId,'settings',id);
    try{return await runTransaction(firestore,async tx => {
      session.check();
      const snapshot = await tx.get(ref);
      session.check();
      if (snapshot.exists()) {
        if (snapshot.data().value?.status !== 'done') throw new Error('Esito non valido');
        return {created:false};
      }
      tx.set(ref,{id,value:{status:'done'},updatedAt:Date.now()});
      return {created:true};
    });}finally{session.dispose();}
  },
  async record(tripId,uid,day,status) {
    if (!isCurrentMissionDay(day,getLocalIsoDate())) throw new Error('Giorno non valido');
    const session=missionSession(tripId,uid);
    const firestore=session.firestore;
    const id = MISSION_RECORD_PREFIX + day;
    const ref = doc(firestore,'trips',tripId,'settings',id);
    // One immutable outcome per date. Concurrent taps retry the transaction
    // and return the existing outcome instead of awarding points again.
    try{return await runTransaction(firestore,async tx => {
      session.check();
      const snapshot = await tx.get(ref);
      session.check();
      if (snapshot.exists()) {
        const previous = asMissionReceipt(snapshot.data().value);
        if (!previous) throw new Error('Esito non valido');
        return {receipt:previous,created:false};
      }
      const receipt:MissionReceipt = {kind:pickMission(day),status};
      tx.set(ref,{id,value:receipt,updatedAt:Date.now()});
      return {receipt,created:true};
    });}finally{session.dispose();}
  },
};
