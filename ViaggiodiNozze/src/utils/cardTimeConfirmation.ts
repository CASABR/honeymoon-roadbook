import type { TimeStatus } from '../types';

type TimeEntity = { id: string; timeStatus?: TimeStatus; updatedAt?: number };

/** Read the latest local entity before saving only the time status. Never recreate a removed card
 * or confirm an hour which has changed since the user saw it. The normal storage path handles sync. */
export async function confirmCardTime<T extends TimeEntity>(
  displayed: T,
  load: () => Promise<T[]>,
  save: (item: T) => Promise<void>,
  time: (item: T) => string,
  signature: (item: T) => string,
): Promise<T> {
  const latest = (await load()).find(item => item.id === displayed.id);
  if (!latest || !time(latest).trim() || signature(latest) !== signature(displayed)) {
    throw new Error('Orario cambiato o card non più disponibile. Riapri la card.');
  }
  if (latest.timeStatus === 'confermato') return latest;
  const updated: T = { ...latest, timeStatus: 'confermato', updatedAt: Math.max(Date.now(), (latest.updatedAt || 0) + 1) };
  await save(updated);
  return updated;
}
