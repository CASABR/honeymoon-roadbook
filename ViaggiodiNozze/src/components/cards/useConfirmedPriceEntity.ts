import { useEffect, useState } from 'react';
import { getActiveTripId } from '../../storage/indexedDB';
import { auth } from '../../firebase';
import { normalizeTimestamp } from '../../utils/tripDates';
import { samePriceSnapshot, type PriceCategory, type PriceEntity } from '../../utils/activityCancellation';

/** Bridge only the gap between a committed local write and the parent reload.
 * A cloud reconciliation can legitimately install an older server revision.
 * Never revive an already acknowledged local value by comparing timestamps alone. */
export function useConfirmedPriceEntity<T extends PriceEntity>(entity: T, category: PriceCategory) {
  const tripId = getActiveTripId();
  const uid = auth?.currentUser?.uid;
  const isCurrentScope = () => getActiveTripId() === tripId && auth?.currentUser?.uid === uid;
  const [latest,setLatest]=useState<{tripId:string;uid?:string;base:T;entity:T}|null>(null);
  const stillWaiting = latest?.tripId===tripId && latest.uid===uid &&
    latest.base.id===entity.id &&
    normalizeTimestamp(latest.base.createdAt)===normalizeTimestamp(entity.createdAt) &&
    normalizeTimestamp(latest.base.updatedAt)===normalizeTimestamp(entity.updatedAt) &&
    samePriceSnapshot(latest.base,entity) &&
    normalizeTimestamp(latest.entity.updatedAt)>normalizeTimestamp(entity.updatedAt);
  useEffect(() => {
    if (latest && !stillWaiting) setLatest(previous => previous === latest ? null : previous);
  }, [latest, stillWaiting]);
  useEffect(() => {
    const onConflict = (event: Event) => {
      const detail = (event as CustomEvent<{entityType?:string;id?:string}>).detail;
      if (detail?.entityType === category && detail.id === entity.id &&
          getActiveTripId() === tripId && auth?.currentUser?.uid === uid) setLatest(null);
    };
    window.addEventListener('roadbook_conflict_detected', onConflict);
    return () => window.removeEventListener('roadbook_conflict_detected', onConflict);
  }, [category, entity.id, tripId, uid]);
  const local=stillWaiting && latest ? latest.entity : entity;
  return [local,(updated:T)=>{ if(isCurrentScope()) setLatest({tripId,uid,base:entity,entity:updated}); },isCurrentScope,
    ()=>{ if(isCurrentScope()) setLatest(null); }] as const;
}
