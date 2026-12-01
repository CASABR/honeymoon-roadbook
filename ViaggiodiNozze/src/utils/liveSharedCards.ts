import type { LiveUpdate } from '../services/liveService';

const SHARE_MARKER = "Card condivisa dall'itinerario";
export function sharedCardText(date?: string): string {
  return SHARE_MARKER + (date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? '\nData prevista: ' + date : '');
}
export function isSharedItineraryCard(update: Pick<LiveUpdate,'title'|'text'|'photoUrl'>): boolean {
  const text = update.text?.trim() || '';
  return text === SHARE_MARKER || /^Card condivisa dall'itinerario\nData prevista: \d{4}-\d{2}-\d{2}$/.test(text) ||
    (!update.photoUrl?.trim() && text === 'Aggiornamento dal diario di viaggio' && /^(Iniziata attività:|In viaggio verso |Arrivati a |Shopping time:|Check-in:|A tavola:)/i.test(update.title));
}
export function sharedCardDate(update: Pick<LiveUpdate,'text'>): string | null {
  return (update.text || '').match(/^Card condivisa dall'itinerario\nData prevista: (\d{4}-\d{2}-\d{2})$/)?.[1] || null;
}
export function upcomingSharedCards(updates: LiveUpdate[], localDate?: string): LiveUpdate[] {
  if (!localDate) return [];
  return updates.filter(u => isSharedItineraryCard(u) && (sharedCardDate(u) || '') >= localDate)
    .sort((a,b) => (sharedCardDate(a) || '').localeCompare(sharedCardDate(b) || ''));
}
