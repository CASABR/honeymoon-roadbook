import type { Attivita, Tappa, FasciaLuceFotografica, TipologiaPercorsoTrekking } from '../types';

export const TREKKING_ROUTE_LABELS: Record<TipologiaPercorsoTrekking, string> = {
  anello: 'Ad anello',
  andata_ritorno: 'Andata e ritorno',
  lineare: 'Lineare'
};

export const PHOTO_LIGHT_LABELS: Record<FasciaLuceFotografica, string> = {
  alba: 'Alba',
  golden_hour: 'Golden hour',
  tramonto: 'Tramonto',
  notte: 'Notte',
  qualsiasi: 'Qualsiasi luce'
};

export const EXPERIENCE_ACTIVITY_PROFILES = {
  'Terme / Spa': {
    section: 'Ingresso e fascia prenotata',
    meetingTime: 'Ora di arrivo / check-in',
    startTime: 'Inizio fascia prenotata',
    addressLabel: 'Struttura / Ingresso',
    addressPlaceholder: 'es. Ingresso principale o indirizzo delle terme',
    notesPlaceholder: 'es. Costume, asciugamano, armadietti e cosa è incluso.',
    defaultCategory: 'relax',
  },
  'Escursione in barca': {
    section: 'Ritrovo e imbarco',
    meetingTime: 'Ora di ritrovo',
    startTime: 'Ora di partenza',
    addressLabel: 'Molo / Punto di imbarco',
    addressPlaceholder: 'es. Molo 4, terminal crociere o indirizzo',
    notesPlaceholder: 'es. Presentarsi 30 min prima, portare giacca e voucher.',
    defaultCategory: 'natura',
  },
} as const;

export type ExperienceActivitySubcategory = keyof typeof EXPERIENCE_ACTIVITY_PROFILES;
export const EXPERIENCE_ACTIVITY_SUBCATEGORIES = Object.keys(EXPERIENCE_ACTIVITY_PROFILES) as ExperienceActivitySubcategory[];

export function isExperienceActivitySubcategory(value: unknown): value is ExperienceActivitySubcategory {
  return typeof value === 'string' && Object.hasOwn(EXPERIENCE_ACTIVITY_PROFILES, value);
}

export function getExperienceActivityProfile(value: unknown) {
  return isExperienceActivitySubcategory(value) ? EXPERIENCE_ACTIVITY_PROFILES[value] : undefined;
}

export function isTrekkingActivity(activity: Pick<Attivita, 'title' | 'sottocategoria'>): boolean {
  if (isExperienceActivitySubcategory(activity.sottocategoria)) return false;
  return activity.sottocategoria === 'Trekking' || activity.sottocategoria === 'Escursione' || /\btrekking\b/i.test(activity.title || '');
}

export function isPhotoSpotActivity(activity: Pick<Attivita, 'sottocategoria'>): boolean {
  return (activity.sottocategoria as string) === 'Spot fotografico' || (activity.sottocategoria as string) === 'Sosta fotografica';
}

/** Display/edit projection only. The legacy Activity remains the source for
 * existing LIVE posts, documents, and attachments until an explicit migration. */
export function legacyPhotoSpotToTappa(activity: Attivita): Tappa {
  // Legacy Activities sometimes stored a plain-text place in the same fields
  // as transfer/map links; never put that text in the editor's URL input.
  const mapsUrl = [activity.link, activity.address, activity.location].find((value) => {
    if (!value) return false;
    try { return ['https:', 'http:'].includes(new URL(value).protocol); } catch { return false; }
  });
  return {
    id: activity.id,
    titolo: activity.title,
    sottocategoria: 'Spot fotografico',
    data: activity.date,
    date: activity.date,
    dayId: activity.dayId,
    orario: activity.time || activity.orarioInizio || activity.orarioRitrovo || (activity as any).orario,
    time: activity.time || activity.orarioInizio || activity.orarioRitrovo || (activity as any).orario,
    timeStatus: activity.timeStatus,
    coordinate: activity.coordinate,
    indirizzo: activity.address || activity.location,
    mapsUrl,
    nota: activity.notes,
    noteCopilota: activity.noteCopilota,
    copilota: activity.copilota,
    completed: activity.completed,
    openingHours: activity.openingHours,
    attachments: activity.attachments,
    lightWindow: activity.lightWindow,
    photoSubject: activity.photoSubject,
    createdAt: activity.createdAt,
    updatedAt: activity.updatedAt
  };
}

export function isPhotoSpotTappa(tappa: { sottocategoria?: string }): boolean {
  return tappa.sottocategoria === 'Spot fotografico' || tappa.sottocategoria === 'Sosta fotografica';
}

export function isPasseggiataActivity(activity: Pick<Attivita, 'title' | 'sottocategoria'>): boolean {
  if (isExperienceActivitySubcategory(activity.sottocategoria)) return false;
  return activity.sottocategoria === 'Passeggiata' || /\bpasseggiat[ae]\b/i.test(activity.title || '');
}

/**
 * Mappa la visualizzazione retrocompatibile: 'Escursione' viene mostrata come 'Trekking',
 * 'Sosta fotografica' unificata in 'Spot fotografico'.
 */
export function getDisplaySubcategory(sottocategoria?: string): string {
  if (!sottocategoria) return '';
  if (sottocategoria === 'Escursione') return 'Trekking';
  if (sottocategoria === 'Sosta fotografica') return 'Spot fotografico';
  if (sottocategoria === 'Sosta' || sottocategoria === 'Sosta generica') return 'Sosta tecnica';
  return sottocategoria;
}

export function formatHikingDuration(minutes?: number): string | null {
  if (!minutes || minutes <= 0) return null;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (!hours) return `${remainingMinutes} min`;
  if (!remainingMinutes) return `${hours} h`;
  return `${hours} h ${remainingMinutes} min`;
}
