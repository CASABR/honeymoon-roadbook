const missions = {
  pause: { points:10, mode:'Fai', title:'Dieci minuti senza programma', text:'Alla prossima pausa tranquilla, prenditi fino a dieci minuti solo per guardarti intorno. Il programma sopravvivrà.' },
  sound: { points:5, mode:'Osserva', title:'La colonna sonora del posto', text:'Durante una pausa, ascolta tre suoni. Quale metteresti nei titoli di testa di oggi?' },
  detail: { points:5, mode:'Osserva', title:'Turista in incognito', text:'Restando dove sei, scova un dettaglio che a uno di fretta sfuggirebbe. Missione riuscita anche senza foto.' },
  choice: { points:15, mode:'Scegli', title:'Cambio di regia', text:'Pensa a due cose facoltative: tienine una e lascia andare l’altra. Se viaggiate insieme, votate. Anche il piano originale può vincere.' },
  souvenir: { points:10, mode:'Fai', title:'Souvenir da zero euro', text:'Racconta o annota in una riga un dettaglio di oggi: una frase, un odore o un sapore. Niente scontrino.' },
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
  Object.values(history).reduce((total, item) => total + (item.status === 'done' ? missionFor(item.kind).points : 0), 0);
