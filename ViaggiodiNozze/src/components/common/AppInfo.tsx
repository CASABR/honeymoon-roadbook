import { useEffect, useMemo, useRef, useState } from 'react';
import { Info } from 'lucide-react';
import Modal from './Modal';
import releaseHistory from '../../data/releaseHistory.json';
import { APP_VERSION, BUILD_TIME, COMMIT_HASH, INSTALLED_RELEASE, INSTALLED_RELEASE_NOTES, formatReleaseTimeOnly } from '../../utils/appVersion';
import {
  APP_UPDATE_STATE_EVENT,
  isAppUpdateAvailable,
} from '../../utils/appUpdateState';
import {
  disableUiDebugSession,
  enableUiDebugSession,
  isUiDebugEnabled,
  UI_DEBUG_CHANGED_EVENT,
} from '../dev/UiScrollDebugOverlay';

export const OPEN_APP_INFO_EVENT = 'open_hounigo_app_info';

interface ReleaseEntry {
  version: string;
  publishedAt: string;
  publishedAtIso?: string;
  sourceCommit: string;
  changes: string[];
}

function formatPublishedDate(value: string): string {
  const date = new Date(value.includes('T') ? value : `${value}T12:00:00`);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat('it-IT', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }).format(date);
}

export function openAppInfo(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_APP_INFO_EVENT));
  }
}

export function AppInfoButton() {
  return (
    <button
      type="button"
      onClick={openAppInfo}
      className="flex h-11 w-11 md:h-9 md:w-9 shrink-0 items-center justify-center rounded-xl bg-transparent text-slate-500 transition-colors hover:bg-slate-200/60 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400/40 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-200 cursor-pointer"
      aria-label="Informazioni su HOUNIGO"
      title={`Versione ${APP_VERSION} · Cronologia aggiornamenti`}
      data-testid="app-version-button"
    >
      <Info aria-hidden="true" size={18} strokeWidth={1.8} />
    </button>
  );
}

export default function AppInfoModal() {
  const [isOpen, setIsOpen] = useState(false);
  const [updateAvailable, setUpdateAvailable] = useState(isAppUpdateAvailable);
  const [debugActive, setDebugActive] = useState<boolean>(() => isUiDebugEnabled());
  const [debugHint, setDebugHint] = useState<string | null>(null);
  const versionTapRef = useRef<{ count: number; lastTapAt: number }>({ count: 0, lastTapAt: 0 });
  const releases = useMemo(
    () => (releaseHistory.releases as ReleaseEntry[]).filter((release) => release.version !== APP_VERSION).slice(0, 10),
    []
  );
  const installedRelease = INSTALLED_RELEASE;
  const releaseTimeFormatted = installedRelease?.publishedAtIso
    ? formatReleaseTimeOnly(installedRelease.publishedAtIso)
    : '';

  useEffect(() => {
    const handleOpen = () => {
      setIsOpen(true);
      setDebugActive(isUiDebugEnabled());
      setDebugHint(null);
    };
    const handleUpdateState = (event: Event) => {
      const detail = (event as CustomEvent<{ available?: boolean }>).detail;
      setUpdateAvailable(Boolean(detail?.available));
    };
    const handleDebugChanged = () => {
      setDebugActive(isUiDebugEnabled());
    };
    window.addEventListener(OPEN_APP_INFO_EVENT, handleOpen);
    window.addEventListener(APP_UPDATE_STATE_EVENT, handleUpdateState);
    window.addEventListener(UI_DEBUG_CHANGED_EVENT, handleDebugChanged);
    return () => {
      window.removeEventListener(OPEN_APP_INFO_EVENT, handleOpen);
      window.removeEventListener(APP_UPDATE_STATE_EVENT, handleUpdateState);
      window.removeEventListener(UI_DEBUG_CHANGED_EVENT, handleDebugChanged);
    };
  }, []);

  const handleVersionTap = () => {
    const now = Date.now();
    const withinWindow = now - versionTapRef.current.lastTapAt < 2500;
    const nextCount = withinWindow ? versionTapRef.current.count + 1 : 1;
    versionTapRef.current = { count: nextCount, lastTapAt: now };
    if (nextCount < 5) return;

    versionTapRef.current = { count: 0, lastTapAt: 0 };
    if (isUiDebugEnabled()) {
      disableUiDebugSession();
      setDebugActive(false);
      setDebugHint('Diagnostica scroll disattivata.');
    } else {
      enableUiDebugSession();
      setDebugActive(true);
      setDebugHint('Diagnostica scroll attivata: chiudi questa finestra per usarla.');
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => setIsOpen(false)}
      title="Informazioni su HOUNIGO"
      accentVariant="sky"
      centered
    >
      <section className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/50 p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-slate-400">Versione installata</p>
            <p
              onClick={handleVersionTap}
              data-testid="app-version-label"
              className="mt-1 text-xl font-black text-[#172033] dark:text-white select-none cursor-default"
            >
              HOUNIGO v{APP_VERSION}
            </p>
            {(debugHint || debugActive) && (
              <p className="mt-1 text-[11px] font-semibold text-sky-600 dark:text-sky-400">
                {debugHint || 'Diagnostica iPhone attiva per questa sessione.'}
              </p>
            )}
            <div className="mt-2 space-y-0.5 text-xs text-slate-500 dark:text-slate-400">
              <p>
                <span className="font-semibold text-slate-700 dark:text-slate-300">Data di pubblicazione:</span>{' '}
                {installedRelease ? formatPublishedDate(installedRelease.publishedAtIso || installedRelease.publishedAt) : 'Non registrata per questa versione'}
              </p>
              {releaseTimeFormatted ? (
                <p>
                  <span className="font-semibold text-slate-700 dark:text-slate-300">Ora effettiva release:</span>{' '}
                  {releaseTimeFormatted} (fuso locale)
                </p>
              ) : null}
            </div>
          </div>
          <span className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-extrabold ${
            updateAvailable
              ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
              : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
          }`}>
            {updateAvailable ? 'Aggiornamento disponibile' : 'Installata'}
          </span>
        </div>
        {updateAvailable && (
          <p className="mt-3 text-xs text-slate-600 dark:text-slate-300">
            L’aggiornamento è pronto: usa il messaggio di aggiornamento della PWA per installarlo.
          </p>
        )}
      </section>

      {INSTALLED_RELEASE_NOTES.length > 0 && (
        <section aria-labelledby="current-release-title" className="rounded-2xl bg-[#172033] p-4 text-white">
          <div className="flex items-center justify-between gap-2">
            <h3 id="current-release-title" className="text-sm font-extrabold">Cosa c’è di nuovo</h3>
            <span className="rounded-full bg-white/10 px-2 py-1 text-[10px] font-bold text-amber-200">v{APP_VERSION}</span>
          </div>
          <ul className="mt-2 space-y-2 text-sm leading-relaxed text-slate-100">
            {INSTALLED_RELEASE_NOTES.slice(0, 3).map((change) => (
              <li key={change} className="flex gap-2">
                <span aria-hidden="true" className="text-amber-300">•</span>
                <span>{change}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="release-history-title">
        <h3 id="release-history-title" className="text-sm font-black text-[#172033] dark:text-white">
          Aggiornamenti precedenti
        </h3>
        <div className="mt-3 space-y-3">
          {releases.map((release) => (
            <article key={release.version} className="rounded-2xl border border-slate-200 dark:border-slate-700 p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="font-extrabold text-sm text-[#172033] dark:text-white">Versione {release.version}</p>
                <time className="text-[11px] text-slate-500 dark:text-slate-400" dateTime={release.publishedAtIso || release.publishedAt}>
                  {formatPublishedDate(release.publishedAtIso || release.publishedAt)}
                </time>
              </div>
              <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                {release.changes.slice(0, 3).map((change) => (
                  <li key={change} className="flex gap-2">
                    <span aria-hidden="true" className="text-[#FF6B5F]">•</span>
                    <span>{change}</span>
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </section>

      <section aria-label="Documenti pubblici e trasparenza" className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/40 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-slate-600 dark:text-slate-300">Documentazione pubblica</span>
        <div className="flex flex-wrap items-center gap-3 font-bold">
          <a
            href={`${import.meta.env.BASE_URL}info.html`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sky-700 dark:text-sky-400 hover:underline"
          >
            Cos’è HOUNIGO ↗
          </a>
          <a
            href={`${import.meta.env.BASE_URL}privacy.html`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sky-700 dark:text-sky-400 hover:underline"
          >
            Privacy ↗
          </a>
          <a
            href={`${import.meta.env.BASE_URL}termini.html`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sky-700 dark:text-sky-400 hover:underline"
          >
            Termini ↗
          </a>
        </div>
      </section>

      <details className="rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs text-slate-500 dark:text-slate-400">
        <summary className="cursor-pointer font-bold">Dettagli tecnici</summary>
        <p className="mt-2 font-mono">Commit {COMMIT_HASH}{BUILD_TIME ? ` · Build ${BUILD_TIME}` : ''}</p>
      </details>
    </Modal>
  );
}
