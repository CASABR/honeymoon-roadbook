import { useState } from 'react';
import { getActiveTripId } from '../../storage/indexedDB';
import { auth } from '../../firebase';
import { normalizeTimestamp } from '../../utils/tripDates';
import type { PriceEntity } from '../../utils/activityCancellation';

/** Render only the committed result while an asynchronous timeline reload catches up. */
export function useConfirmedPriceEntity<T extends PriceEntity>(entity: T) {
  const tripId = getActiveTripId();
  const uid = auth?.currentUser?.uid;
  const isCurrentScope = () => getActiveTripId() === tripId && auth?.currentUser?.uid === uid;
  const [latest,setLatest]=useState<{tripId:string;uid?:string;entity:T}|null>(null);
  const local=latest?.tripId===tripId && latest.uid===uid && latest.entity.id===entity.id &&
    normalizeTimestamp(latest.entity.createdAt)===normalizeTimestamp(entity.createdAt) &&
    normalizeTimestamp(latest.entity.updatedAt)>normalizeTimestamp(entity.updatedAt) ? latest.entity : entity;
  return [local,(updated:T)=>{ if(isCurrentScope()) setLatest({tripId,uid,entity:updated}); },isCurrentScope] as const;
}
