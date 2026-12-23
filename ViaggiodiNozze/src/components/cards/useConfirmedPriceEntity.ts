import { useState } from 'react';
import { getActiveTripId } from '../../storage/indexedDB';
import { normalizeTimestamp } from '../../utils/tripDates';
import type { PriceEntity } from '../../utils/activityCancellation';

/** Render only the committed result while an asynchronous timeline reload catches up. */
export function useConfirmedPriceEntity<T extends PriceEntity>(entity: T) {
  const tripId = getActiveTripId();
  const [latest,setLatest]=useState<{tripId:string;entity:T}|null>(null);
  const local=latest?.tripId===tripId && latest.entity.id===entity.id &&
    normalizeTimestamp(latest.entity.createdAt)===normalizeTimestamp(entity.createdAt) &&
    normalizeTimestamp(latest.entity.updatedAt)>normalizeTimestamp(entity.updatedAt) ? latest.entity : entity;
  return [local,(updated:T)=>setLatest({tripId,entity:updated})] as const;
}
