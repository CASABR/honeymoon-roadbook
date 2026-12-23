import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { liveService, type LiveDiaryWindow, type LiveUpdate } from '../services/liveService';
import { isDiaryUpdate, type DiaryOrder } from '../utils/liveSharedCards';

type Archive = LiveDiaryWindow & { key: string; updates: LiveUpdate[]; loading: boolean; error: string | null; scanOrder: DiaryOrder };
const MAX_SCANS_PER_ACTION = 4;
const PAGE_SIZE = 5;

function mergeUpdates(archive: LiveUpdate[], recent: LiveUpdate[]): LiveUpdate[] {
  return [...new Map([...archive, ...recent].map(update => [update.id, update])).values()];
}

export function useLiveDiaryHistory({ tripId, enabled, order, head, recent, includeUnreviewed, photosOnly = false }: {
  tripId?: string | null; enabled: boolean; order: DiaryOrder; head?: LiveDiaryWindow;
  recent: LiveUpdate[]; includeUnreviewed: boolean; photosOnly?: boolean;
}) {
  const key = JSON.stringify([tripId, includeUnreviewed, order]);
  const scope = useRef(key);
  scope.current = key;
  const [stored, setStored] = useState<Archive | null>(null);
  const request = useRef<{ key: string } | null>(null);
  // One stored archive belongs to one trip/order. Cancel an abandoned token
  // and discard its loading state before effects in the new scope run. Without
  // this, switching order twice while a slow read finishes can leave the old
  // archive stuck loading permanently (and no request left to finish it).
  useLayoutEffect(() => {
    if (request.current?.key !== key) request.current = null;
    setStored(previous => previous?.key === key ? previous : null);
  }, [key]);
  const archive = stored?.key === key ? stored : null;
  const loading = Boolean(archive?.loading);
  const findingOldest = order === 'oldest' && archive?.scanOrder === 'newest' && archive.hasMore;
  const removedIds = useMemo(() => new Set([...(head?.removedIds ?? []), ...(archive?.removedIds ?? [])]),
    [head?.removedIds, archive?.removedIds]);
  const updates = useMemo(() => {
    const rows = !enabled ? recent : order === 'newest' ? mergeUpdates(archive?.updates ?? [], recent)
      : findingOldest ? [] : archive?.updates ?? [];
    return removedIds.size ? rows.filter(row => !removedIds.has(row.id)) : rows;
  }, [archive?.updates, recent, order, enabled, findingOldest, removedIds]);
  const hasMore = enabled && Boolean(archive ? archive.hasMore : order === 'oldest' || head?.hasMore);
  const boundary = archive?.boundary ?? (order === 'newest' ? head?.boundary : null);

  function countVisible(rows: LiveUpdate[]) {
    if (!photosOnly) return rows.filter(isDiaryUpdate).length;
    return new Set(rows.map(row => row.photoUrl?.trim()).filter(Boolean)).size;
  }

  async function load(minimumDiaryItems: number, targetPhotoId?: string): Promise<number> {
    if (!tripId || !enabled || request.current?.key === key || !hasMore) return 0;
    const token = { key };
    request.current = token;
    const isCurrent = () => scope.current === key && request.current === token;
    let next: Archive = {
      key, updates: archive?.updates ?? (order === 'newest' ? recent : []),
      cursor: archive?.cursor ?? (order === 'newest' ? head?.cursor ?? null : null),
      boundary: boundary ?? null, hasMore, loading: true, error: null, scanOrder: archive?.scanOrder ?? order,
      removedIds: archive?.removedIds,
    };
    setStored(next);
    let count = countVisible(next.updates.filter(row => !removedIds.has(row.id)));
    try {
      for (let i = 0; i < MAX_SCANS_PER_ACTION && next.hasMore; i++) {
        let chunk;
        try {
          chunk = await liveService.fetchLiveDiaryChunk(tripId, next.scanOrder, next.cursor, includeUnreviewed);
        } catch (error) {
          // Existing deployments already have the descending public index. If the
          // inverse index isn't installed, use that same safe query and reveal the
          // oldest end only once reached, rather than mislabeling a recent slice.
          if (order !== 'oldest' || next.scanOrder !== 'oldest' || next.cursor
              || (error as { code?: string })?.code !== 'failed-precondition') throw error;
          next = { ...next, scanOrder: 'newest' };
          chunk = await liveService.fetchLiveDiaryChunk(tripId, 'newest', null, includeUnreviewed);
        }
        if (!isCurrent()) return 0;
        const chunkRemoved = [...new Set([...(next.removedIds ?? []), ...(chunk.removedIds ?? [])])];
        const excluded = new Set([...removedIds, ...chunkRemoved]);
        const combined = mergeUpdates(next.updates, chunk.updates).filter(row => !excluded.has(row.id));
        next = { ...next, ...chunk, boundary: chunk.boundary ?? next.boundary, updates: combined, removedIds: chunkRemoved };
        count = countVisible(combined);
        if (targetPhotoId
          ? combined.some(row => row.id === targetPhotoId && Boolean(row.photoUrl?.trim())) || excluded.has(targetPhotoId)
          : count >= minimumDiaryItems && (order === next.scanOrder || !next.hasMore)) break;
      }
    } catch {
      next = { ...next, error: 'Non riesco a caricare altri ricordi. Riprova quando torna la connessione.' };
    } finally {
      if (isCurrent()) setStored({ ...next, loading: false });
      if (request.current === token) request.current = null;
    }
    return scope.current === key && (order === next.scanOrder || !next.hasMore) ? count : 0;
  }
  return { updates, removedIds, hasMore, boundary, loading, error: archive?.error, findingOldest, load, started: Boolean(archive), pageSize: PAGE_SIZE };
}
