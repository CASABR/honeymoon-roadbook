const missions = {
  pause: { quick:'Prenditi una pausa senza programma', points:10, mode:'Fai', title:'Dieci minuti senza programma', text:'Alla prossima pausa tranquilla, prenditi fino a dieci minuti solo per guardarti intorno. Il programma sopravvivrà.' },
  sound: { quick:'Ascolta tre suoni del posto', points:5, mode:'Osserva', title:'La colonna sonora del posto', text:'Durante una pausa, ascolta tre suoni. Quale metteresti nei titoli di testa di oggi?' },
  detail: { quick:'Scova un dettaglio curioso', points:5, mode:'Osserva', title:'Turista in incognito', text:'Restando dove sei, scova un dettaglio che a uno di fretta sfuggirebbe. Missione riuscita anche senza foto.' },
  choice: { quick:'Scegli fra due cose facoltative', points:15, mode:'Scegli', title:'Cambio di regia', text:'Pensa a due cose facoltative: tienine una e lascia andare l’altra. Se viaggiate insieme, votate. Anche il piano originale può vincere.' },
  souvenir: { quick:'Racconta o annota un ricordo', points:10, mode:'Fai', title:'Souvenir da zero euro', text:'Racconta o annota in una riga un dettaglio di oggi: una frase, un odore o un sapore. Niente scontrino.' },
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

const milestones = [
  {days:2,points:5}, {days:5,points:10}, {days:10,points:15}, {days:20,points:20},
] as const;
export function earnedTripMilestones(today:string,start:string,end:string) {
  if (![today,start,end].every(isMissionDay) || today<start || end<start) return [];
  const elapsed = Math.floor((Date.parse(today < end ? today : end) - Date.parse(start))/86_400_000)+1;
  return milestones.filter(item=>item.days<=elapsed);
}
const ranks = [
  {points:0,title:'Piede fuori casa'},
  {points:15,title:'Curiosi di strada'},
  {points:40,title:'Esploratori in proprio'},
  {points:80,title:'Capitani del fuori programma'},
  {points:150,title:'Maestri dell’imprevisto'},
] as const;
export function tripMissionRank(points:number) {
  const next = ranks.findIndex(rank=>rank.points>points);
  return {current: next===-1 ? ranks[ranks.length-1] : ranks[Math.max(0,next-1)], next: next===-1 ? null : ranks[next]};
}
