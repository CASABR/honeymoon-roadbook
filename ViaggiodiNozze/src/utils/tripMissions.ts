export const MISSION_POINTS = 10;
const missions = {
  pause: { title: 'Dieci minuti fuori programma', text: 'Alla prossima sosta sicura, scegli un posto dove fermarti dieci minuti. Niente obbligo di scattare foto.' },
  sound: { title: 'Un minuto ad ascoltare', text: 'Durante una pausa, ascolta tre suoni diversi. Quale ti ricorderà questo posto?' },
  detail: { title: 'Il dettaglio che sfugge', text: 'In un posto in cui sei già, cerca un dettaglio che non avresti notato passando di fretta.' },
  choice: { title: 'Togli una cosa, goditene una', text: 'Scegli una cosa facoltativa da saltare e regalati quei minuti per qualcosa che ti va davvero di fare.' },
  souvenir: { title: 'Un ricordo senza scontrino', text: 'Scegli un dettaglio di oggi da ricordare: una frase, un odore o un sapore. Non serve comprare nulla.' },
} as const;
export type MissionKind = keyof typeof missions;
export type MissionReceipt = { kind: MissionKind; status: 'done' | 'skipped' };
export type MissionHistory = Record<string, MissionReceipt>;
const dateFormat = /^\d{4}-\d{2}-\d{2}$/;

export const missionFor = (kind: MissionKind) => missions[kind];
export function pickMission(isoDay: string, types: readonly string[]): MissionKind {
  if (types.includes('trasporto')) return 'pause';
  const day = Number(isoDay.slice(-2)) || 1;
  if (types.includes('tappa') || types.includes('attivita')) return day % 2 ? 'detail' : 'sound';
  return (['sound', 'detail', 'choice', 'souvenir'] as const)[day % 4];
}

export function missionStorageKey(tripId: string, uid: string) {
  return `hounigo.missions.v1:${encodeURIComponent(tripId)}:${encodeURIComponent(uid)}`;
}

export function readMissionHistory(store: Storage, key: string): MissionHistory {
  const result: MissionHistory = {};
  try {
    const raw: unknown = JSON.parse(store.getItem(key) || '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
    for (const [day,value] of Object.entries(raw)) {
      if (!dateFormat.test(day) || !value || typeof value !== 'object') continue;
      if (Object.prototype.hasOwnProperty.call(missions, value.kind) && (value.status === 'done' || value.status === 'skipped')) result[day] = value;
    }
  } catch { /* Corrupt or unavailable storage starts empty. */ }
  return result;
}

export function recordMission(store: Storage, key: string, day: string, receipt: MissionReceipt): MissionHistory {
  const history = readMissionHistory(store,key);
  if (!dateFormat.test(day) || history[day]) return history;
  const updated = {...history,[day]:receipt};
  store.setItem(key,JSON.stringify(updated));
  return updated;
}

export const missionPoints = (history: MissionHistory) =>
  Object.values(history).filter(item=>item.status==='done').length * MISSION_POINTS;
