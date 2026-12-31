import { useEffect, useMemo, useRef, useState } from 'react';
import { Info } from 'lucide-react';
import { RefreshCw } from 'lucide-react';
import Modal from './Modal';
import releaseHistory from '../../data/releaseHistory.json';
import { APP_VERSION, BUILD_TIME, COMMIT_HASH, INSTALLED_RELEASE, INSTALLED_RELEASE_NOTES, formatReleaseTimeOnly } from '../../utils/appVersion';
import {
  APP_UPDATE_STATE_EVENT,
  isAppUpdateAvailable,
  APP_RELOAD_PENDING_EVENT,
  isAppReloadPending,
  requestAppUpdateApply,
} from '../../utils/appUpdateState';
import { checkPwaUpdate, isInstalledPwa } from '../../utils/pwaUpdateStatus';
import { withTimeout } from '../../utils/withTimeout';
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
  const getPendingUpdate = () => isInstalledPwa() && (isAppUpdateAvailable() || isAppReloadPending());
  const [pendingUpdate, setPendingUpdate] = useState(getPendingUpdate);

  useEffect(() => {
    const refresh = () => setPendingUpdate(getPendingUpdate());
    const standalone = window.matchMedia('(display-mode: standalone)');
    window.addEventListener(APP_UPDATE_STATE_EVENT, refresh);
    window.addEventListener(APP_RELOAD_PENDING_EVENT, refresh);
    document.addEventListener('visibilitychange', refresh);
    standalone.addEventListener?.('change', refresh);
    refresh();
    return () => {
      window.removeEventListener(APP_UPDATE_STATE_EVENT, refresh);
      window.removeEventListener(APP_RELOAD_PENDING_EVENT, refresh);
      document.removeEventListener('visibilitychange', refresh);
      standalone.removeEventListener?.('change', refresh);
    };
  }, []);

  return (
    <button
      type="button"
      onClick={openAppInfo}
      className={`relative flex h-11 w-11 md:h-9 md:w-9 shrink-0 items-center justify-center rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 cursor-pointer ${pendingUpdate
        ? 'bg-amber-50 text-amber-700 hover:bg-amber-100 focus-visible:ring-amber-500/60 dark:bg-amber-950/40 dark:text-amber-300 dark:hover:bg-amber-950/70'
        : 'bg-transparent text-slate-500 hover:bg-slate-200/60 hover:text-slate-700 focus-visible:ring-slate-400/40 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-200'}`}
      aria-label={pendingUpdate ? 'Informazioni su HOUNIGO: aggiornamento disponibile' : 'Informazioni su HOUNIGO'}
      title={pendingUpdate ? 'Aggiornamento disponibile · Apri informazioni' : `Versione ${APP_VERSION} · Cronologia aggiornamenti`}
      data-testid="app-version-button"
    >
      <Info aria-hidden="true" size={18} strokeWidth={pendingUpdate ? 2 : 1.8} />
      {pendingUpdate && <span aria-hidden="true" data-testid="app-version-update-badge" className="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full bg-amber-500 ring-2 ring-amber-50 shadow-sm shadow-amber-500/40 dark:ring-slate-900" />}
    </button>
  );
}

export default function AppInfoModal() {
  const [isOpen, setIsOpen] = useState(false);
  const [updateAvailable, setUpdateAvailable] = useState(isAppUpdateAvailable);
  const [reloadPending, setReloadPending] = useState(isAppReloadPending);
  const [installedPwa, setInstalledPwa] = useState(isInstalledPwa);
  const [checkState, setCheckState] = useState<'idle' | 'checking' | 'pending' | 'none' | 'offline' | 'unavailable' | 'error'>('idle');
  const applyRef = useRef<'pending' | 'current' | null>(null);
  const checkSequence = useRef(0);
  const openRef = useRef(false);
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
      openRef.current = true;
      setInstalledPwa(isInstalledPwa());
      setCheckState('idle');
      setReloadPending(isAppReloadPending());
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
    const handleReloadPending = () => setReloadPending(isAppReloadPending());
    window.addEventListener(APP_RELOAD_PENDING_EVENT, handleReloadPending);
    window.addEventListener(OPEN_APP_INFO_EVENT, handleOpen);
    window.addEventListener(APP_UPDATE_STATE_EVENT, handleUpdateState);
    window.addEventListener(UI_DEBUG_CHANGED_EVENT, handleDebugChanged);
    return () => {
      window.removeEventListener(APP_RELOAD_PENDING_EVENT, handleReloadPending);
      window.removeEventListener(OPEN_APP_INFO_EVENT, handleOpen);
      window.removeEventListener(APP_UPDATE_STATE_EVENT, handleUpdateState);
      window.removeEventListener(UI_DEBUG_CHANGED_EVENT, handleDebugChanged);
    };
  }, []);

  const closeInfo = () => {
    openRef.current = false;
    checkSequence.current++;
    setIsOpen(false);
  };
  const applyUpdate = (reloadCurrent = false) => {
    applyRef.current = reloadCurrent ? 'current' : 'pending';
    closeInfo();
  };
  useEffect(() => {
    if (isOpen || !applyRef.current) return;
    const mode = applyRef.current;
    applyRef.current = null;
    // The modal portal must be gone before App checks for open editors.
    requestAppUpdateApply(mode === 'current');
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || checkState !== 'pending' || !reloadPending || !navigator.onLine) return;
    applyRef.current = 'pending';
    openRef.current = false;
    checkSequence.current++;
    setIsOpen(false);
  }, [isOpen, checkState, reloadPending]);

  const checkUpdates = async () => {
    if (!isInstalledPwa() || checkState === 'checking') return;
    if (!navigator.onLine) { setCheckState('offline'); return; }
    if (!('serviceWorker' in navigator)) { setCheckState('unavailable'); return; }
    const sequence = ++checkSequence.current;
    setCheckState('checking');
    const status = await withTimeout(checkPwaUpdate(navigator.serviceWorker, navigator.onLine), 15000, 'error');
    if (!openRef.current || sequence !== checkSequence.current) return;
    if ((status === 'pending' || status === 'none') && isAppReloadPending()) {
      applyUpdate();
      return;
    }
    setCheckState(status);
  };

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
      onClose={closeInfo}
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
            (updateAvailable || reloadPending)
              ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
              : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
          }`}>
            {updateAvailable || reloadPending ? 'Aggiornamento disponibile' : 'Installata'}
          </span>
        </div>
        {installedPwa ? (
          <div className="mt-3 border-t border-slate-200 pt-3 dark:border-slate-700">
            <button type="button" onClick={checkUpdates} disabled={checkState === 'checking'}
              data-testid="pwa-check-update"
              className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#172033] px-3 py-2 text-sm font-bold text-white disabled:opacity-60 dark:bg-slate-700">
              <RefreshCw size={16} aria-hidden="true" className={checkState === 'checking' ? 'motion-safe:animate-spin' : ''} />
              {checkState === 'checking' ? 'Verifica in corso…' : 'Verifica aggiornamenti'}
            </button>
            <div aria-live="polite" className="text-xs text-slate-600 dark:text-slate-300">
              {checkState === 'pending' && <p className="mt-2">Aggiornamento rilevato. In attesa che sia pronto…</p>}
              {checkState === 'none' && <p className="mt-2">Nessun nuovo aggiornamento rilevato. Puoi comunque riaprire l’app.</p>}
              {checkState === 'offline' && <p className="mt-2">Sei offline. Riprova con la connessione attiva.</p>}
              {checkState === 'unavailable' && <p className="mt-2">Aggiornamenti non ancora disponibili. Riprova tra poco.</p>}
              {checkState === 'error' && <p className="mt-2">Verifica non riuscita. Riprova tra poco.</p>}
              {reloadPending && checkState !== 'checking' && <p className="mt-2">Nuova versione pronta: verrà applicata senza interrompere una modifica in corso.</p>}
            </div>
            {checkState === 'none' && (
              <button type="button" onClick={() => {
                if (!navigator.onLine) { setCheckState('offline'); return; }
                applyUpdate(true);
              }} className="mt-1 min-h-11 w-full rounded-lg text-xs font-bold text-sky-700 dark:text-sky-300">
                Ricarica app
              </button>
            )}
          </div>
        ) : (updateAvailable || reloadPending) && (
          <p className="mt-3 text-xs text-slate-600 dark:text-slate-300">
            L’aggiornamento è pronto: verrà applicato appena possibile.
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
