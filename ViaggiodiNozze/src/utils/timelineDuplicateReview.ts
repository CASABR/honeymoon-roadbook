import type { TimelineItem } from '../types';

// Read-only hints: never merge or delete bookings, repeated segments, or undated cards.
export function findPossibleTimelineDuplicates(items: readonly TimelineItem[]): TimelineItem[][] {
  const groups = new Map<string, TimelineItem[]>();
  const normalize = (value: unknown) => typeof value === 'string'
    ? value.normalize('NFKC').trim().toLocaleLowerCase('it-IT').replace(/\s+/g, ' ')
    : '';
  for (const item of items) {
    if (!['attivita', 'tappa', 'ristorante', 'shopping'].includes(item.type) ||
        item.informational || item.timeIsDefault || item.timeStatus === 'indicativo') continue;
    const time = normalize(item.time);
    const title = normalize(item.title);
    const place = normalize(item.location);
    if (!/^\d{1,2}:\d{2}$/.test(time) || !title) continue;
    const key = JSON.stringify([item.type, item.effectiveDate || '', time.padStart(5, '0'), title, place]);
    const group = groups.get(key) || [];
    if (!group.some(existing => existing.id === item.id)) group.push(item);
    groups.set(key, group);
  }
  return [...groups.values()].filter(group => group.length > 1);
}
