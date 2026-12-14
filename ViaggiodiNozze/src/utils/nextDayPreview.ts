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

  // A scheduled stop or constraint goes first. Never show a synthetic default time.
  const primary = planned
    .filter(item => explicitTime(item) && featureRank(item) < 6)
    .sort((a, b) => (timelineMinutes(explicitTime(a)) ?? 0) - (timelineMinutes(explicitTime(b)) ?? 0) || compareTimelineItems(a, b))[0]
    ?? [...planned].sort((a, b) => featureRank(a) - featureRank(b) || compareTimelineItems(a, b))[0];
  if (!primary) return [];

  const highlight = planned.filter(item => item !== primary && featureRank(item) < 6)
    .sort((a, b) => featureRank(a) - featureRank(b) || compareTimelineItems(a, b))[0];
  return [primary, highlight].flatMap(item => item ? [{
    id: `${item.type}:${item.id}`,
    title: item.title,
    time: explicitTime(item),
    approximate: item.timeStatus === 'indicativo',
  }] : []);
}
