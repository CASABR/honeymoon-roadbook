export const MISSION_POINTS = 10;
const missions = {
  pause: { title: 'Dieci minuti fuori programma', text: 'Alla prossima pausa tranquilla, prenditi dieci minuti per guardarti intorno. Niente obbligo di scattare foto.' },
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
export const MISSION_RECORD_PREFIX = 'trip_mission_v1_';

export function pickMission(isoDay:string): MissionKind {
  const offset = Math.trunc(Date.parse(isoDay + 'T00:00:00Z') / 86_400_000);
  const kinds = ['pause','sound','detail','choice','souvenir'] as const;
  return kinds[(Math.abs(offset) || 0) % kinds.length];
}

export function asMissionReceipt(value:unknown): MissionReceipt | null {
  if (!value || typeof value !== 'object') return null;
  const {kind,status} = value as Partial<MissionReceipt>;
  return typeof kind === 'string' && Object.prototype.hasOwnProperty.call(missions,kind) &&
    (status === 'done' || status === 'skipped') ? {kind,status} : null;
}

export function isMissionDay(day:string) { return dateFormat.test(day); }
export const missionPoints = (history: MissionHistory) =>
  Object.values(history).filter(item=>item.status==='done').length * MISSION_POINTS;
