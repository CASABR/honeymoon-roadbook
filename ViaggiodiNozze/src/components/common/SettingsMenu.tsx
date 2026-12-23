import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { storageService } from '../../storage/storageService';
import { clearTripConfig } from '../../utils/tripConfig';
import { clearDeviceSession } from '../../utils/deviceSession';
import { getActiveTripId, idbClearAll } from '../../storage/indexedDB';
import { checkTripLogoutSafety } from '../../utils/tripLogoutSafety';
import AccountSyncModal from '../modals/AccountSyncModal';
import PushNotificationModal from '../modals/PushNotificationModal';
import { APP_VERSION, BUILD_TIME, COMMIT_HASH, FORMATTED_RELEASE_TIME } from '../../utils/appVersion';
import { openAppInfo } from './AppInfo';
import DarkModeToggle from './DarkModeToggle';
import { BACKGROUND_PUSH_ENABLED } from '../../config/freeArchitecture';
import { checkPwaUpdate } from '../../utils/pwaUpdateStatus';

/**
 * Menu Impostazioni compatto, ordinato e mirato.
 * Raggruppa le opzioni essenziali e sposta gli strumenti tecnici
 * in una sezione avanzata comprimibile.
 */
export default function SettingsMenu({onOpenGuide}: {onOpenGuide?:()=>void} = {}) {
  const [open, setOpen] = useState(false);
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const logoutBusy = useRef(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'error'; msg: string } | null>(null);
  const [showAccountModal, setShowAccountModal] = useState(false);
  const [showPushModal, setShowPushModal] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const importScope = useRef<ReturnType<typeof storageService.captureBackupImportScope> | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [menuCoords, setMenuCoords] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);

  // Calcolo dinamico coordinate portale per non tagliare mai il menu
  useEffect(() => {
    if (!open || !triggerRef.current || typeof window === 'undefined') {
      setMenuCoords(null);
      return;
    }

    const updatePosition = () => {
      if (!triggerRef.current) return;
      const rect = triggerRef.current.getBoundingClientRect();
      const rootStyle = getComputedStyle(document.documentElement);
      const safeTop = parseFloat(rootStyle.getPropertyValue('--app-safe-top')) || 0;
      const safeRight = parseFloat(rootStyle.getPropertyValue('--app-safe-right')) || 0;
      const safeBottom = parseFloat(rootStyle.getPropertyValue('--app-safe-bottom')) || 0;
      const safeLeft = parseFloat(rootStyle.getPropertyValue('--app-safe-left')) || 0;

      const minLeft = safeLeft + 12;
      const maxWidth = Math.max(200, window.innerWidth - safeLeft - safeRight - 24);
      const menuWidth = Math.min(300, maxWidth);

      let left: number;
      if (rect.left < window.innerWidth / 2) {
        left = Math.max(minLeft, Math.min(rect.left, window.innerWidth - safeRight - menuWidth - 12));
      } else {
        left = Math.max(minLeft, Math.min(rect.right - menuWidth, window.innerWidth - safeRight - menuWidth - 12));
      }

      const maxTop = Math.max(safeTop + 8, window.innerHeight - safeBottom - 168);
      const top = Math.max(safeTop + 8, Math.min(rect.bottom + 8, maxTop));

      setMenuCoords({
        top,
        left,
        width: menuWidth,
        maxHeight: Math.max(140, window.innerHeight - safeBottom - 16 - top)
      });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open]);

  // Chiusura con Escape
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open]);

  const showToast = (type: 'ok' | 'error', msg: string) => {
    setToast({ type, msg });
    setTimeout(() => setToast(null), 3500);
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const json = await storageService.exportAllData();
      const date = new Date().toISOString().split('T')[0];
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `hounigo-roadbook-backup-${date}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('ok', 'Backup esportato con successo.');
    } catch (err) {
      showToast('error', 'Errore durante l\'esportazione.');
      console.error(err);
    } finally {
      setExporting(false);
      setOpen(false);
    }
  };

  const openBackupFile = () => {
    try {
      importScope.current = storageService.captureBackupImportScope();
      fileRef.current?.click();
    } catch { showToast('error', 'Apri il viaggio con un account autorizzato.'); }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const scope = importScope.current;
    importScope.current = null;
    if (!file || !scope) return;
    setImporting(true);
    try {
      const text = await file.text();
      const count = storageService.previewBackupRecovery(text, scope);
      if (!window.confirm(`Il backup contiene ${count} elementi. Recuperiamo solo quelli mancanti nel viaggio attuale. Le modifiche recenti e gli elementi già cancellati restano intatti. Non vengono ripristinati account, GPS o LIVE. Procedere?`)) return;
      const result = await storageService.importAllData(text, scope);
      showToast('ok', `Recuperati in locale: ${result.recovered}. Già presenti: ${result.alreadyPresent}. Esclusi: ${result.excluded}.`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Recupero non completato.');
    } finally {
      setImporting(false);
      setOpen(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <>
      <div className="relative">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          title="Impostazioni"
          aria-label="Apri menu impostazioni"
          aria-expanded={open}
          className="w-9 h-9 flex items-center justify-center rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors cursor-pointer"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2"
              d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
            />
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2"
              d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
            />
          </svg>
        </button>

        {/* Dropdown Menu renderizzato via React Portal sotto document.body */}
        {open && menuCoords && typeof document !== 'undefined' && createPortal(
          <div className="fixed inset-0 z-[9990] flex" onClick={() => setOpen(false)}>
            <div
              style={{
                position: 'fixed',
                top: `${menuCoords.top}px`,
                left: `${menuCoords.left}px`,
                width: `${menuCoords.width}px`,
                maxHeight: `${menuCoords.maxHeight}px`,
              }}
              onClick={(e) => e.stopPropagation()}
              tabIndex={-1}
              className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-y-auto outline-none animate-in fade-in zoom-in-95 duration-150 py-1"
            >
              {/* Header Compatto */}
              <p className="text-[10px] font-bold text-slate-400 dark:text-slate-400 uppercase tracking-widest px-4 pt-2.5 pb-2 border-b border-slate-100 dark:border-slate-800">
                Impostazioni
              </p>

              {/* 1. Profilo & Accesso */}
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setShowAccountModal(true);
                }}
                className="w-full flex items-center justify-between px-4 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2.5">
                  <span className="text-base">👤</span>
                  <div className="text-left">
                    <span className="block text-xs font-bold text-slate-800 dark:text-slate-100">Profilo &amp; Accesso</span>
                    <span className="block text-[10px] text-slate-400 font-normal">Account, Google ed Email</span>
                  </div>
                </div>
                <span className="text-slate-400 text-xs">›</span>
              </button>

              {/* 2. Notifiche Push */}
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setShowPushModal(true);
                }}
                className="w-full flex items-center justify-between px-4 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors cursor-pointer border-t border-slate-100 dark:border-slate-800"
              >
                <div className="flex items-center gap-2.5">
                  <span className="text-base">🔔</span>
                  <div className="text-left">
                    <span className="block text-xs font-bold text-slate-800 dark:text-slate-100">
                      {BACKGROUND_PUSH_ENABLED ? 'Notifiche e promemoria' : 'Promemoria'}
                    </span>
                    <span className="block text-[10px] text-slate-400 font-normal">
                      {BACKGROUND_PUSH_ENABLED ? 'Push in background e avvisi del viaggio' : 'Avvisi nell’app; push non attive'}
                    </span>
                  </div>
                </div>
                <span className="text-slate-400 text-xs">›</span>
              </button>

              <div className="border-t border-slate-100 dark:border-slate-800">
                <DarkModeToggle variant="menu" />
              </div>
              <details className="border-t border-slate-100 dark:border-slate-800">
                <summary className="flex min-h-11 cursor-pointer items-center gap-2.5 px-4 text-xs font-bold text-slate-700 dark:text-slate-200">
                  <span aria-hidden="true">ⓘ</span> Aiuto e informazioni
                </summary>
                {onOpenGuide && <button type="button" className="block min-h-11 w-full px-8 text-left text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
                  onClick={() => {setOpen(false);onOpenGuide();}}>Guida</button>}
                <button type="button" className="block min-h-11 w-full px-8 text-left text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800" onClick={()=>{setOpen(false);window.dispatchEvent(new Event('open_earlybird_feedback'));}}>Segnala un problema</button>
                <button type="button" className="block min-h-11 w-full px-8 text-left text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
                  onClick={() => {setOpen(false);openAppInfo();}}>Informazioni su HouniGo</button>
              </details>

              {/* 4. Esci dal viaggio */}
              <button
                type="button"
                disabled={loggingOut}
                onClick={async () => {
                  if (logoutBusy.current) return;
                  logoutBusy.current = true;
                  setLoggingOut(true);
                  try {
                    const first = await checkTripLogoutSafety();
                    if (!first.ok) { showToast('error', first.message); return; }
                    if (!confirm('Uscire da questo viaggio? Le modifiche sincronizzate restano online. I file offline sul dispositivo saranno rimossi e dovranno essere scaricati di nuovo.')) return;
                    const second = await checkTripLogoutSafety(first.scope);
                    if (!second.ok) { showToast('error', second.message); return; }
                    const { auth } = await import('../../firebase');
                    const { signOut } = await import('firebase/auth');
                    // An account switch during the imports must never clear the next trip.
                    if (!auth || auth.currentUser?.uid !== second.scope.uid || getActiveTripId() !== second.scope.tripId) {
                      showToast('error', 'Il viaggio o l’account è cambiato. Nessun dato locale eliminato.');
                      return;
                    }
                    // If sign-out fails, retain the current session and all its data.
                    await signOut(auth);
                    if (getActiveTripId() !== second.scope.tripId || auth.currentUser) {
                      showToast('error', 'La sessione è cambiata. I dati locali sono conservati.');
                      return;
                    }
                    await clearDeviceSession(second.scope.tripId);
                    if (getActiveTripId() !== second.scope.tripId || auth.currentUser ||
                        localStorage.getItem('houni_explicit_logout') !== 'true') {
                      showToast('error', 'La sessione è cambiata. I dati locali sono conservati.');
                      return;
                    }
                    await idbClearAll(second.scope.tripId, () => getActiveTripId() === second.scope.tripId && !auth.currentUser &&
                      localStorage.getItem('houni_explicit_logout') === 'true');
                    if (getActiveTripId() !== second.scope.tripId || auth.currentUser ||
                        localStorage.getItem('houni_explicit_logout') !== 'true') return;
                    clearTripConfig();
                    setOpen(false);
                    window.location.reload();
                  } catch {
                    showToast('error', 'Uscita non completata. Riprova dalla sezione Account.');
                  } finally {
                    logoutBusy.current = false;
                    setLoggingOut(false);
                  }
                }}
                className="w-full flex items-center justify-between px-4 py-2.5 text-xs font-semibold text-rose-500 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors border-t border-slate-100 dark:border-slate-800 cursor-pointer"
              >
                <div className="flex items-center gap-2.5">
                  <span>🚪</span>
                  <div className="text-left">
                    <span className="block text-xs font-bold">{loggingOut ? "Verifica in corso…" : "Esci dal viaggio"}</span>
                    <span className="block text-[10px] text-rose-400/80 font-normal">Cambia account o viaggio</span>
                  </div>
                </div>
                <span className="text-slate-400 text-xs">›</span>
              </button>

              {/* SEZIONE COMPATTABILE: OPZIONI AVANZATE */}
              <div className="border-t border-slate-100 dark:border-slate-800 mt-1">
                <button
                  type="button"
                  onClick={() => setIsAdvancedOpen(!isAdvancedOpen)}
                  className="w-full flex items-center justify-between px-4 py-2 text-xs font-bold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 bg-slate-50/60 dark:bg-slate-800/40 transition-colors cursor-pointer"
                >
                  <span className="flex items-center gap-1.5">
                    <span className="text-xs">⚙️</span>
                    <span>Opzioni Avanzate</span>
                  </span>
                  <span className="text-[10px] text-slate-400 transition-transform">
                    {isAdvancedOpen ? '▲' : '▼'}
                  </span>
                </button>

                {isAdvancedOpen && (
                  <div className="border-t border-slate-100 dark:border-slate-800 bg-slate-50/20 dark:bg-slate-900/40">
                    {/* Forza Allineamento Cloud */}
                    <button
                      type="button"
                      onClick={() => {
                        window.dispatchEvent(new CustomEvent('force_cloud_sync_requested'));
                        showToast('ok', 'Sincronizzazione cloud avviata');
                        setOpen(false);
                      }}
                      className="w-full flex items-center gap-2.5 px-4 py-2.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100/60 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
                    >
                      <span className="text-sky-500">🔄</span>
                      <span>Forza Allineamento Cloud</span>
                    </button>

                    {/* Esporta Backup JSON */}
                    <button
                      type="button"
                      disabled={exporting}
                      onClick={handleExport}
                      className="w-full flex items-center gap-2.5 px-4 py-2.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100/60 dark:hover:bg-slate-800/60 transition-colors cursor-pointer disabled:opacity-50 border-t border-slate-100 dark:border-slate-800"
                    >
                      <span className="text-amber-500">💾</span>
                      <span>{exporting ? 'Esportazione...' : 'Esporta backup JSON'}</span>
                    </button>

                    {/* Importa Backup JSON */}
                    <button
                      type="button"
                      disabled={importing}
                      onClick={openBackupFile}
                      className="w-full flex items-center gap-2.5 px-4 py-2.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100/60 dark:hover:bg-slate-800/60 transition-colors cursor-pointer disabled:opacity-50 border-t border-slate-100 dark:border-slate-800"
                    >
                      <span className="text-purple-500">📂</span>
                      <span>{importing ? 'Importazione...' : 'Recupera dati da backup'}</span>
                    </button>

                    {/* Verifica Aggiornamenti PWA */}
                    <button
                      type="button"
                      disabled={checkingUpdate}
                      onClick={async () => {
                        if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
                          showToast('error', 'PWA non supportata da questo browser.');
                          return;
                        }
                        setCheckingUpdate(true);
                        try {
                          const status = await checkPwaUpdate(navigator.serviceWorker, navigator.onLine);
                          if (status === 'offline') showToast('error', 'Sei offline. Riprova quando torna la connessione.');
                          else if (status === 'unavailable') showToast('error', 'Aggiornamenti non ancora disponibili. Riprova tra poco.');
                          else if (status === 'pending') showToast('ok', 'Aggiornamento rilevato. Si applicherà appena possibile.');
                          else showToast('ok', 'Nessun nuovo aggiornamento rilevato.');
                          // The app's controllerchange guard owns safe reloads, never force one here.
                        } catch {
                          showToast('error', 'Impossibile verificare aggiornamenti.');
                        } finally { setCheckingUpdate(false); }
                      }}
                      className="w-full flex items-center gap-2.5 px-4 py-2.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100/60 dark:hover:bg-slate-800/60 transition-colors cursor-pointer disabled:opacity-50 border-t border-slate-100 dark:border-slate-800"
                    >
                      <span className="text-emerald-500">🔄</span>
                      <span>{checkingUpdate ? 'Controllo aggiornamenti…' : 'Verifica aggiornamenti PWA'}</span>
                    </button>

                    {/* Versione Build Tecnica */}
                    <div className="px-4 py-2 text-[10px] text-slate-400 dark:text-slate-500 border-t border-slate-100 dark:border-slate-800 font-mono">
                      <span>Build: {COMMIT_HASH}</span>
                      {BUILD_TIME && <span> • {BUILD_TIME}</span>}
                    </div>

                    {/* Strumenti amministrativi protetti (visibili SOLO con parametro esplicito ?admin=1) */}
                    {typeof window !== 'undefined' && (window.location.search.includes('admin=1') || window.location.hash.includes('admin')) && (
                      <>
                        <a
                          href={`${window.location.pathname}?diag=identity&identityDiagnostics=1`}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => setOpen(false)}
                          className="w-full flex items-center gap-2.5 px-4 py-2.5 text-xs font-medium text-slate-500 dark:text-slate-400 hover:bg-slate-100/60 dark:hover:bg-slate-800/60 transition-colors border-t border-slate-100 dark:border-slate-800 cursor-pointer"
                        >
                          <span>🔍</span>
                          <span>Diagnostica Identità</span>
                        </a>

                        <button
                          type="button"
                          onClick={() => {
                            setOpen(false);
                            window.dispatchEvent(new CustomEvent('open_admin_console'));
                          }}
                          className="w-full flex items-center gap-2.5 px-4 py-2.5 text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 transition-colors border-t border-slate-100 dark:border-slate-800 cursor-pointer"
                        >
                          <span>🛡️</span>
                          <span>Console Amministratore</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  openAppInfo();
                }}
                className="w-full px-4 py-2.5 text-center text-[10px] font-bold tracking-wide text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 border-t border-slate-100 dark:border-slate-800 transition-colors cursor-pointer"
              >
                HOUNIGO v{APP_VERSION}{FORMATTED_RELEASE_TIME ? ` · ${FORMATTED_RELEASE_TIME}` : ''}
              </button>
            </div>
          </div>,
          document.body
        )}
      </div>

      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={handleImportFile}
      />

      {/* Account Sync Modal */}
      {showAccountModal && (
        <AccountSyncModal
          isOpen={showAccountModal}
          onClose={() => setShowAccountModal(false)}
        />
      )}

      {showPushModal && (
        <PushNotificationModal isOpen={showPushModal} onClose={() => setShowPushModal(false)} />
      )}

      {/* Toast Feedback */}
      {toast && (
        <div className="fixed app-fixed-bottom-floating right-[max(1rem,var(--app-safe-right))] md:right-[max(1.5rem,var(--app-safe-right))] max-w-[calc(100vw-max(2rem,var(--app-safe-left)+var(--app-safe-right)))] z-[9999] px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-semibold shadow-xl border border-slate-800 animate-in fade-in slide-in-from-bottom-2 duration-150 flex items-center gap-2">
          <span>{toast.type === 'ok' ? '✓' : '⚠️'}</span>
          <span>{toast.msg}</span>
        </div>
      )}
    </>
  );
}
