import releaseHistory from '../data/releaseHistory.json';

declare const __APP_VERSION__: string;
declare const __BUILD_TIME__: string;
declare const __COMMIT_HASH__: string;
declare const __APP_RELEASE_DRAFT__: { version: string; changes: string[] } | null;

export const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0';
export const BUILD_TIME = typeof __BUILD_TIME__ === 'string' ? __BUILD_TIME__ : '';
export const COMMIT_HASH = typeof __COMMIT_HASH__ === 'string' ? __COMMIT_HASH__ : 'unknown';

export interface ReleaseHistoryItem {
  version: string;
  publishedAt: string;
  publishedAtIso?: string;
  sourceCommit: string;
  changes: string[];
}

/**
 * Formatta la data e l'ora effettiva di pubblicazione nel fuso locale dell'utente.
 * Es. "09/11/2026, 11:19" oppure "09/11/2026" se l'orario non è disponibile.
 */
export function formatReleaseTimestamp(isoOrDate?: string): string {
  if (!isoOrDate) return '';
  const date = new Date(isoOrDate.includes('T') ? isoOrDate : `${isoOrDate}T12:00:00`);
  if (Number.isNaN(date.getTime())) return isoOrDate;

  if (!isoOrDate.includes('T')) {
    return new Intl.DateTimeFormat('it-IT', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(date);
  }

  return new Intl.DateTimeFormat('it-IT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

/**
 * Estrae e formatta l'orario effettivo di pubblicazione nel fuso locale dell'utente.
 * Es. "13:52" da un timestamp ISO come "2026-11-09T13:52:33+01:00".
 */
export function formatReleaseTimeOnly(isoOrDate?: string): string {
  if (!isoOrDate || !isoOrDate.includes('T')) return '';
  const date = new Date(isoOrDate);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('it-IT', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}


export const INSTALLED_RELEASE = (releaseHistory.releases as ReleaseHistoryItem[]).find(
  (r) => r.version === APP_VERSION
);
const installedDraft = typeof __APP_RELEASE_DRAFT__ !== 'undefined' && __APP_RELEASE_DRAFT__?.version === APP_VERSION
  ? __APP_RELEASE_DRAFT__
  : null;
export const INSTALLED_RELEASE_NOTES = INSTALLED_RELEASE?.changes ?? installedDraft?.changes ?? [];

export const LAST_PUBLISHED_VERSION = (releaseHistory.releases as ReleaseHistoryItem[])[0]?.version || '';
export const IS_RELEASE_DRAFT = !INSTALLED_RELEASE;

export const RELEASE_TIMESTAMP_ISO = INSTALLED_RELEASE?.publishedAtIso || INSTALLED_RELEASE?.publishedAt || '';
export const FORMATTED_RELEASE_TIME = formatReleaseTimestamp(RELEASE_TIMESTAMP_ISO);
