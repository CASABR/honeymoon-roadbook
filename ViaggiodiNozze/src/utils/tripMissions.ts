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

// Legacy receipt IDs are only format-checked so old points/history stay intact.
export function isMissionDay(day:string) { return dateFormat.test(day); }

// A real calendar date is required for NEW mission actions and computed progress.
// Date.parse alone may normalize an impossible date (e.g. 31 February) into March.
export function isRealMissionDay(day:string) {
  if (typeof day !== 'string' || !isMissionDay(day)) return false;
  const instant = Date.parse(day + 'T00:00:00Z');
  return Number.isFinite(instant) && new Date(instant).toISOString().slice(0,10) === day;
}

export function isMissionWithinTrip(day:string,start:string,end:string) {
  return [day,start,end].every(isRealMissionDay) && day>=start && day<=end;
}

/** A prompt is an invitation, not a claim or a point award. Use the actual
 * trip phase rather than giving every traveller the same daily suggestion.
 * Historical pickMission remains unchanged for existing receipts. */
export function contextualMissionPrompt(day:string,start:string,end:string) {
  if (isMissionWithinTrip(day,start,end)) {
    if (start===end) return {quick:'Un giorno, un ricordo',mode:'Osserva',title:'Un giorno, un ricordo',
      text:'Prima di tornare, scegli un dettaglio che non era scritto nell’itinerario. Sarà il ricordo migliore della giornata.'};
    if (day===start) return {quick:'Scegli il primo fotogramma',mode:'Osserva',title:'Il primo fotogramma',
      text:'Quale immagine racconterebbe l’inizio del viaggio? Anche il caffè dell’aeroporto è un candidato. Non serve pubblicarla.'};
    if (day===end) return {quick:'Scegliete il ricordo da rifare',mode:'Scegli',title:'Titoli di coda',
      text:'Scegli il ricordo più assurdo e quello che rifaresti domani. Se siete in più persone, confrontatevi. Nessuna classifica Excel.'};
  }
  return missionFor(pickMission(day));
}

export function isCurrentMissionDay(day:string,today:string) {
  return isRealMissionDay(day) && day===today;
}
export const missionPoints = (history: MissionHistory) =>
  Object.values(history).reduce((total, item) => total + (item.status === 'done' ? missionFor(item.kind).points : 0), 0);

const milestones = [
  {days:2,points:5}, {days:5,points:10}, {days:10,points:15}, {days:20,points:20},
] as const;
export function earnedTripMilestones(today:string,start:string,end:string) {
  if (![today,start,end].every(isRealMissionDay) || today<start || end<start) return [];
  const elapsed = Math.floor((Date.parse(today < end ? today : end) - Date.parse(start))/86_400_000)+1;
  return milestones.filter(item=>item.days<=elapsed);
}
export const tripMissionRanks = [
  {points:0,title:'Piede fuori casa'},
  {points:15,title:'Curiosi di strada'},
  {points:40,title:'Esploratori in proprio'},
  {points:80,title:'Capitani del fuori programma'},
  {points:150,title:'Maestri dell’imprevisto'},
] as const;
export function tripMissionRank(points:number) {
  const next = tripMissionRanks.findIndex(rank=>rank.points>points);
  return {current: next===-1 ? tripMissionRanks[tripMissionRanks.length-1] : tripMissionRanks[Math.max(0,next-1)], next: next===-1 ? null : tripMissionRanks[next]};
}

export const tripChallenges = [
  {id:'postcard',icon:'✎',mode:'Osserva',points:5,title:'Cartolina senza foto',text:'Descrivi un posto in una frase, senza nominarlo. Se viaggiate insieme, fate indovinare all’altro.'},
  {id:'souvenirs',icon:'◇',mode:'Fai',points:10,title:'Tre souvenir da zero euro',text:'Raccogli in tre momenti diversi un ricordo ciascuno: un suono, un dettaglio, una frase. Basta ricordarli o scriverli.'},
  {id:'improvise',icon:'↗',mode:'Scegli',points:15,title:'Il piano B che vince',text:'Quando cambia qualcosa, confronta due alternative fattibili e scegli quella che vi va di più. Anche riposarsi conta.'},
  {id:'local-soundtrack',icon:'♫',mode:'Fai',points:10,title:'La sigla del viaggio',text:'Scegli tre suoni o tre canzoni che assoceresti a momenti diversi del viaggio. Nessun acquisto e nessuna playlist obbligatoria.'},
  {id:'best-of',icon:'★',mode:'Scegli',points:15,title:'Il vostro podio improbabile',text:'A un certo punto, eleggi tre momenti: il più buffo, il più bello e il più inaspettato. Se siete in più persone, sceglieteli insieme.'},
] as const;
export type TripChallengeId = typeof tripChallenges[number]['id'];
export type TripChallengeHistory = Partial<Record<TripChallengeId,true>>;
export const TRIP_CHALLENGE_PREFIX = MISSION_RECORD_PREFIX + 'challenge_';
export const isTripChallengeId = (id:string):id is TripChallengeId => tripChallenges.some(item=>item.id===id);
export const challengePoints = (history:TripChallengeHistory) =>
  tripChallenges.reduce((sum,challenge)=>sum+(history[challenge.id] ? challenge.points : 0),0);
