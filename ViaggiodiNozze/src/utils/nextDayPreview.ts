import type { TimelineItem } from '../types';
import { compareTimelineItems, timelineMinutes } from './timelineOrdering';

function explicitTime(item: TimelineItem): string | undefined {
  return !item.timeIsDefault && timelineMinutes(item.time) !== null ? item.time : undefined;
}

function featureRank(item: TimelineItem): number {
  if (item.type === 'attivita') return 0;
  if (item.type === 'tappa') {
    const kind = String(item.originalData?.sottocategoria ?? item.categoryOrType).toLocaleLowerCase('it');
    return ['task', 'sosta tecnica'].includes(kind) ? 5 : 1;
  }
  if (item.type === 'trasporto') return 2;
  if (item.type === 'ristorante') return 3;
  return item.type === 'alloggio' ? 6 : 7;
}

export function getNextDayPreview(items: readonly TimelineItem[]) {
  const seen = new Set<string>();
  const planned = items.filter(item => {
    const key = `${item.type}:${item.id}`;
    if (seen.has(key) || !item.title?.trim() || item.displayMode === 'state' || item.informational ||
        item.originalData?.cancellation || item.originalData?.status === 'annullato' || item.originalData?.status === 'annullata') return false;
    seen.add(key);
    return true;
  }).sort(compareTimelineItems);

  // Keep the useful itinerary in chronological order, not an arbitrary pair
  // of highlights. Technical stops are still visible in the full day; include
  // them here when there is no other program. Never display a synthetic time.
  const highlights = planned.filter(item => featureRank(item) < 5);
  const selected = highlights.length ? highlights : planned;
  return selected.map(item => ({
    id: `${item.type}:${item.id}`,
    type: item.type,
    title: item.title,
    time: explicitTime(item),
    approximate: item.timeStatus === 'indicativo',
  }));
}
