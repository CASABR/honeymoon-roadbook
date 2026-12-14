import { useEffect, useMemo, useRef, useState } from 'react';
import { liveService, type LiveDiaryWindow, type LiveUpdate } from '../services/liveService';
import { sharedCardPhotoParent } from '../utils/liveSharedCards';

const EMPTY: LiveUpdate[] = [];
const EMPTY_IDS: ReadonlySet<string> = new Set();
const FALLBACK_CHUNKS = 2;
const lookupWarmupMs = 120;
// The composite index is project-wide. An older deployment without it should
// fail once per app load, not once per visible card, page, or trip.
let indexUnavailable = false;

type FallbackScope = { key: string; task?: Promise<LiveUpdate[]> };
type Lookup = { key: string; indexed: boolean; rows: LiveUpdate[]; removed: ReadonlySet<string> };

export function useLiveDiaryCardPhotos({ tripId, enabled, cardIds, head }: {
  tripId?: string | null; enabled: boolean; cardIds: readonly string[]; head?: LiveDiaryWindow;
}) {
  const tripKey = tripId || '';
  const parentsKey = JSON.stringify([...new Set(cardIds)].slice(0,5).sort());
  const lookupKey = JSON.stringify([tripKey, parentsKey]);
  const latestHead = useRef(head);
  latestHead.current = head;
  const fallback = useRef<FallbackScope>({ key: tripKey });
  const [lookup, setLookup] = useState<Lookup>();

  useEffect(() => {
    if (fallback.current.key !== tripKey) fallback.current = { key: tripKey };
    if (!tripId || !enabled || parentsKey === '[]') return;
    const parents: string[] = JSON.parse(parentsKey);
    const validParents = new Set(parents);
    const fallbackScope = fallback.current;
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    let prior: LiveUpdate[] = [];
    let priorComplete = false;
    const removedIds = new Set<string>();
    const runFallback = async () => {
      if (cancelled) return;
      if (!fallbackScope.task) {
        const start = latestHead.current;
        if (!start?.cursor || !start.hasMore) return;
        fallbackScope.task = (async () => {
          const found: LiveUpdate[] = [];
          let current = start;
          // A single capped scan shared by every card/page in this trip.
          // Only publicly verified photo links are retained, never other history.
          for (let i = 0; i < FALLBACK_CHUNKS && current.hasMore; i++) {
            if (fallback.current !== fallbackScope) break;
            const page = await liveService.fetchLiveDiaryChunk(tripId, 'newest', current.cursor, false);
            found.push(...page.updates.filter(row =>
              row.publicSchemaVersion === 2 && !!row.photoUrl?.trim() && !!sharedCardPhotoParent(row.text)));
            current = page;
          }
          return found;
        })();
      }
      try {
        const found = await fallbackScope.task;
        if (!cancelled) setLookup({ key: lookupKey, indexed: false, removed: EMPTY_IDS,
          rows: found.filter(photo => validParents.has(sharedCardPhotoParent(photo.text) || '')) });
      } catch {
        // A failed bounded lookup never blocks Diary or changes pagination.
        // Do not silently read unrelated data or retry per card.
      }
    };
    const begin = () => {
      if (indexUnavailable) { void runFallback(); return; }
      unsubscribe = liveService.subscribeToDiaryCardPhotos(tripId, parents, (rows, complete) => {
        if (cancelled) return;
        const present = new Set(rows.map(row => row.id));
        if (priorComplete && complete) {
          for (const row of prior) if (!present.has(row.id)) removedIds.add(row.id);
        }
        for (const id of present) removedIds.delete(id);
        prior = rows;
        priorComplete = complete;
        setLookup({ key: lookupKey, indexed: true, rows, removed: new Set(removedIds) });
      }, error => {
        if (cancelled || (error as { code?: string })?.code !== 'failed-precondition') return;
        indexUnavailable = true;
        void runFallback();
      });
    };
    // Render and request any already-known first image before archive probing.
    const timer = window.setTimeout(begin, lookupWarmupMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      unsubscribe?.();
    };
  }, [tripId, tripKey, enabled, parentsKey, lookupKey]);

  return useMemo(() => enabled && lookup?.key === lookupKey ? lookup : {
    rows: EMPTY, indexed: false, removed: EMPTY_IDS,
  }, [enabled, lookup, lookupKey]);
}
