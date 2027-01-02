import { useState, useEffect, useRef, useLayoutEffect, Suspense, type ReactNode, type TouchEvent as ReactTouchEvent } from 'react';
import type { SectionTab, CategoriaTab } from './types';
import NavBar from './components/NavBar';
import { useSectionReveal } from './hooks/useNavigationMotion';
import CategorieBar from './components/CategorieBar';
import OggiView from './views/OggiView';
import AttivitaView from './views/AttivitaView';
import TappeView from './views/altro/TappeView';
import RistorantiView from './views/altro/RistorantiView';
import AlloggiView from './views/AlloggiView';
import TrasportiView from './views/TrasportiView';
import ShoppingView from './views/altro/ShoppingView';
import SettingsMenu from './components/common/SettingsMenu';
import { lazyWithRetry } from './utils/lazyWithRetry';
import RouteErrorBoundary from './components/common/RouteErrorBoundary';

const MappaView = lazyWithRetry(() => import('./views/MappaView'), 'MappaView');
const SpeseBudgetView = lazyWithRetry(() => import('./views/altro/SpeseBudgetView'), 'SpeseBudgetView');
import TripMissionsDialog, { TripMissionsButton } from './components/common/TripMissionsDialog';
import NotificationBellButton from './components/common/NotificationBellButton';
import HounigoLogo from './components/common/HounigoLogo';
import UpdateToast from './components/common/UpdateToast';
import { APP_APPLY_UPDATE_EVENT, setAppReloadPending } from './utils/appUpdateState';
import { peekPushNavigation, clearPushNavigation, subscribePushNavigation } from './utils/pushNavigationInbox';
import { isInstalledPwa } from './utils/pwaUpdateStatus';
import { LIVE_FORM_PUBLISHED_EVENT } from './hooks/useLiveFormSubmission';
import { SyncService } from './storage/syncService';
import { getTripConfigForSession, restoreTripConfigFromIndexedDB, saveTripConfig, type TripConfig } from './utils/tripConfig';
import { getPersistedSession, registerDeviceOnFirestore } from './utils/deviceSession';
import { withTimeout } from './utils/withTimeout';
import { storageService } from './storage/storageService';
import { canOpenTripWorkspace, canMutateLocally, useAuthIdentity } from './utils/useAuthIdentity';
import { useWorkspaceBoundaryGeneration } from './utils/useDocumentWorkspaceKey';
import { getActiveTripId } from './storage/indexedDB';
import { useLiveGpsContinuity } from './services/liveGpsContinuity';
import { useLiveNextTransportPublisher } from './hooks/useLiveNextTransportPublisher';
import { useLiveDayPlanPublisher } from './hooks/useLiveDayPlan';
import { auth } from './firebase';
import UiScrollDebugOverlay, { bumpUiDebugCounter, isUiDebugEnabled, UI_DEBUG_CHANGED_EVENT } from './components/dev/UiScrollDebugOverlay';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { recordUserAccess, recordUserActivity } from './services/userAccessService';
import { blocksMainNavigationSwipe, getAdjacentMainSection } from './utils/mainNavigation';
import { decodeRoadbookDraft, mayOpenRoadbookDraft, ROADBOOK_DRAFT_PREFIX } from './utils/roadbookDraftHandoff';

const ExternalLiveEntry = lazyWithRetry(() => import('./views/altro/ExternalLiveEntry'), 'ExternalLiveEntry');
const AdminDashboardView = lazyWithRetry(() => import('./views/altro/AdminDashboardView'), 'AdminDashboardView');
import { InstallPWA } from './components/InstallPWA';
import DesktopNavigation, { type DesktopNavSection } from './components/common/DesktopNavigation';
import { readViewMode, resolveViewMode, type ViewMode } from './utils/viewMode';
import AppInfoModal, { AppInfoButton } from './components/common/AppInfo';

import { isAdminLocation, isExternalLiveLocation } from './utils/externalLiveLocation';
import StartupStatus from './components/common/StartupStatus';
import StartupReady from './components/common/StartupReady';

const PrenotazioniWorkspaceView = lazyWithRetry(() => import('./views/desktop/PrenotazioniWorkspaceView'), 'PrenotazioniWorkspaceView');
const AltroView = lazyWithRetry(() => import('./views/AltroView'), 'AltroView');
const OnboardingView = lazyWithRetry(() => import('./views/OnboardingView'), 'OnboardingView');
const WalkthroughModal = lazyWithRetry(() => import('./components/modals/WalkthroughModal'), 'WalkthroughModal');
const EarlyBirdFeedback = lazyWithRetry(() => import('./components/modals/EarlyBirdFeedback'), 'EarlyBirdFeedback');
const SmartInsertModal = lazyWithRetry(() => import('./components/modals/SmartInsertModal'), 'SmartInsertModal');
const GlobalSearchModal = lazyWithRetry(() => import('./components/modals/GlobalSearchModal'), 'GlobalSearchModal');

function DeferredAppSection({ children, label }: { children: ReactNode; label: string }) {
  return (
    <RouteErrorBoundary fallbackTitle={`Impossibile caricare: ${label}`}>
      <Suspense fallback={
        <p role="status" className="mx-auto my-2 max-w-sm rounded-xl bg-slate-50 p-3 text-center text-sm text-slate-700 dark:bg-slate-800 dark:text-slate-200">
          Caricamento {label}…
        </p>
      }>
        {children}
      </Suspense>
    </RouteErrorBoundary>
  );
}

function isActiveTripSession(session: ReturnType<typeof getPersistedSession>): boolean {
  let join = new URLSearchParams(window.location.search).get('join');
  try {
    // Google redirect follows the cleaned invite URL; do not reopen an unrelated saved trip.
    if (!join && sessionStorage.getItem('houni_pending_action') === 'accept_copilot_invite') {
      join = JSON.parse(sessionStorage.getItem('houni_pending_invite') || '{}').joinCode || null;
    }
  } catch { /* Browser storage may be unavailable. */ }
  return Boolean(session.isAuthenticated && session.tripId && (!join || join === session.tripId));
}

function getInitialTripConfig(): TripConfig | null {
  if (typeof localStorage === 'undefined') return null;
  const session = getPersistedSession();
  return isActiveTripSession(session) ? getTripConfigForSession(session.tripId!) : null;
}

export default function App() {
  const [liveFormPublished,setLiveFormPublished]=useState(false);
  useEffect(()=>{
    let timer:number|undefined;
    const show=()=>{setLiveFormPublished(true);window.clearTimeout(timer);timer=window.setTimeout(()=>setLiveFormPublished(false),4500);};
    window.addEventListener(LIVE_FORM_PUBLISHED_EVENT,show);
    return ()=>{window.removeEventListener(LIVE_FORM_PUBLISHED_EVENT,show);window.clearTimeout(timer);};
  },[]);
  // Rileva se il visitatore ha aperto il link condiviso esterno (es. ?live=1 oppure #live)
  const [isExternalLive] = useState(() => typeof window !== 'undefined' && isExternalLiveLocation(window.location));

  // Rileva accesso diretto alla console Admin via URL dedicato autonomo (?admin=1 o #admin) o evento interno
  const [isAdminRoute, setIsAdminRoute] = useState(() =>
    typeof window !== 'undefined' && isAdminLocation(window.location));

  useEffect(() => {
    const checkAdmin = () => setIsAdminRoute(isAdminLocation(window.location));
    window.addEventListener('popstate', checkAdmin);
    window.addEventListener('hashchange', checkAdmin);
    window.addEventListener('open_admin_console', () => setIsAdminRoute(true));
    return () => {
      window.removeEventListener('popstate', checkAdmin);
      window.removeEventListener('hashchange', checkAdmin);
      window.removeEventListener('open_admin_console', () => setIsAdminRoute(true));
    };
  }, []);

  // PRIMISSIMA operazione sincrona: verifica se la sessione del dispositivo è autenticata
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    if (typeof localStorage === 'undefined') return false;
    const active = isActiveTripSession(getPersistedSession());
    if (active) {
      // Se l'utente è già autenticato da una sessione precedente, segna l'onboarding completato
      localStorage.setItem('houni_onboarding_completed_v1', 'true');
    }
    return active;
  });

  const [tripConfig, setTripConfig] = useState<TripConfig | null>(getInitialTripConfig);
  const { cloudRole, currentUid, isSimulated, simulatedRole, setSimulatedRole } = useAuthIdentity();
  const workspaceAllowed = Boolean(tripConfig?.id && canOpenTripWorkspace(tripConfig.id));
  const workspaceGeneration=useWorkspaceBoundaryGeneration();
  const workspaceKey=JSON.stringify([getActiveTripId(),tripConfig?.id,currentUid,workspaceAllowed,canMutateLocally(),workspaceGeneration]);
  useLiveGpsContinuity({
    enabled: Boolean(
      isAuthenticated &&
      workspaceAllowed &&
      tripConfig?.id &&
      currentUid &&
      !isExternalLive &&
      !isAdminRoute &&
      (cloudRole === 'owner' || cloudRole === 'copilota')
    ),
    tripId: tripConfig?.id || null,
    currentUid,
    cloudRole,
    isExternalLive
  });
  useLiveNextTransportPublisher({
    enabled: Boolean(
      isAuthenticated &&
      workspaceAllowed &&
      tripConfig?.id &&
      currentUid &&
      !isExternalLive &&
      !isAdminRoute &&
      (cloudRole === 'owner' || cloudRole === 'copilota')
    ),
    tripId: tripConfig?.id || null,
    tripTitle: tripConfig?.title,
    currentUid,
    cloudRole,
  });
  useLiveDayPlanPublisher(Boolean(isAuthenticated && workspaceAllowed && !isExternalLive && !isAdminRoute), tripConfig?.id || null, currentUid, cloudRole);
  const [uiDebugActive, setUiDebugActive] = useState<boolean>(() => isUiDebugEnabled());

  if (uiDebugActive) bumpUiDebugCounter('appRenders');
  useEffect(() => {
    bumpUiDebugCounter('appMounts');
    const syncDebugFlag = () => setUiDebugActive(isUiDebugEnabled());
    window.addEventListener(UI_DEBUG_CHANGED_EVENT, syncDebugFlag);
    return () => window.removeEventListener(UI_DEBUG_CHANGED_EVENT, syncDebugFlag);
  }, []);

  const [isInitializing, setIsInitializing] = useState(() =>
    !isExternalLive && !isAdminRoute && !getInitialTripConfig()
  );
  const [initError, setInitError] = useState<string | null>(null);
  const [openAccountRecovery, setOpenAccountRecovery] = useState(false);

  useEffect(() => {
    if (!isInitializing) return;
    let cancelled = false;

    async function hydrateState() {
      try {
        let session = getPersistedSession();
        if (!session.isAuthenticated) {
          const { restorePersistedSessionFromIndexedDB } = await import('./utils/deviceSession');
          let restoreAllowed = true;
          await withTimeout(restorePersistedSessionFromIndexedDB(() => restoreAllowed && !cancelled), 2000, undefined);
          restoreAllowed = false;
          session = getPersistedSession();
        }
        if (cancelled) return;

        if (!isActiveTripSession(session) || !session.tripId) {
          setIsAuthenticated(false);
          setTripConfig(null);
          return;
        }

        const tripId = session.tripId;
        const stillActive = () => {
          const current = getPersistedSession();
          return !cancelled && current.tripId === tripId && isActiveTripSession(current);
        };
        const config = getTripConfigForSession(tripId)
          ?? await restoreTripConfigFromIndexedDB(tripId, stillActive);
        if (config && stillActive() && !getPersistedSession().role) {
          const { idbGetForTrip } = await import('./storage/indexedDB');
          const backupRole = await withTimeout(
            idbGetForTrip<{ value?: string }>(tripId, 'settings', 'device_role_backup'),
            600, undefined
          );
          if (stillActive() && !getPersistedSession().role && backupRole?.value
            && ['guida', 'copilota', 'viewer'].includes(backupRole.value)) {
            localStorage.setItem('houni_device_role', backupRole.value);
            localStorage.setItem('app_device_role', backupRole.value);
            window.dispatchEvent(new CustomEvent('device_role_changed', { detail: { role: backupRole.value } }));
          }
        }
        if (!stillActive()) return;
        setIsAuthenticated(true);
        setTripConfig(config);
        if (!config) {
          setInitError('Non riesco a leggere la copia del viaggio su questo dispositivo. Riprova; se non si apre, accedi quando hai rete.');
        }
      } catch (err) {
        if (cancelled) return;
        console.warn('[App] Errore ripristino stato sessione:', err);
        setInitError('Non riesco a leggere la memoria di questo dispositivo. Riprova.');
      } finally {
        if (!cancelled) setIsInitializing(false);
      }
    }

    void hydrateState();
    return () => { cancelled = true; };
  }, [isInitializing]);

  useEffect(() => {
    const handleConfigChange = () => {
      const session = getPersistedSession();
      const active = isActiveTripSession(session);
      const config = active && session.tripId ? getTripConfigForSession(session.tripId) : null;
      setIsAuthenticated(active);
      setTripConfig(config);
      if (config || !active) setInitError(null);
      if (active && !config && !isExternalLive && !isAdminRoute) setIsInitializing(true);
    };
    const handleStorageChange = (event: StorageEvent) => {
      if (event.key === null || ['roadbook_trip_config', 'houni_trip_id', 'houni_authenticated',
        'houni_pin_authenticated', 'auth_pin_verified', 'houni_explicit_logout'].includes(event.key)) {
        handleConfigChange();
      }
    };
    window.addEventListener('trip_config_changed', handleConfigChange);
    window.addEventListener('storage', handleStorageChange);

    // L'apertura dell'app non deve mai eliminare record.
    return () => {
      window.removeEventListener('trip_config_changed', handleConfigChange);
      window.removeEventListener('storage', handleStorageChange);
    };
  }, [isExternalLive, isAdminRoute]);

  const livePushOpeningUntil = useRef(0);

  // Aggiornamento immediato Service Worker per allineamento PWA
  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

    let disposed = false;
    let lastUpdateCheck = 0;
    let checking = false;
    const checkForUpdate = async () => {
      if (disposed || checking || !navigator.onLine || Date.now() - lastUpdateCheck < 60_000) return;
      checking = true;
      lastUpdateCheck = Date.now();
      try {
        const registration = await navigator.serviceWorker.ready;
        if (!disposed) await registration.update();
      } catch {} finally { checking = false; }
    };
    void checkForUpdate();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') void checkForUpdate();
    };
    document.addEventListener('visibilitychange', handleVisibility);

    let refreshing = false;
    let pendingReload = false;
    let manualReload = false;
    let liveExitObserver: MutationObserver | undefined;
    const editorIsOpen = () => Boolean(document.querySelector('[role="dialog"], form'));
    const liveIsOpen = () => {
      if (document.querySelector('[data-testid="live-tab-panel"]')) {
        livePushOpeningUntil.current = 0;
        return true;
      }
      return livePushOpeningUntil.current > Date.now();
    };
    const stopWatchingLive = () => {
      liveExitObserver?.disconnect();
      liveExitObserver = undefined;
    };
    let previousController = navigator.serviceWorker.controller;

    const trySafeReload = () => {
      if (refreshing) return;
      if (typeof window !== 'undefined' && (window as any).__HOUNIGO_DISABLE_SW_RELOAD__) {
        return;
      }
      // A new release must not interrupt GPS acquisition, photos or navigation in an open LIVE.
      if (liveIsOpen() || editorIsOpen() || peekPushNavigation()) {
        pendingReload = true;
        if (!liveExitObserver && typeof MutationObserver !== 'undefined') {
          liveExitObserver = new MutationObserver(() => {
            if (liveIsOpen() || editorIsOpen() || peekPushNavigation()) return;
            stopWatchingLive();
            trySafeReload();
          });
          liveExitObserver.observe(document.body, { childList: true, subtree: true });
        }
        return;
      }
      if (!navigator.onLine || document.visibilityState !== 'visible') {
        pendingReload = true;
        return;
      }
      // A WebKit process can be relaunched with a fresh JS context; guard across reloads too.
      try {
        const key = 'hounigo_sw_reload_at';
        const now = Date.now();
        const previous = Number(sessionStorage.getItem(key) || 0);
        if (!manualReload && previous > 0 && now - previous < 120_000) { pendingReload = true; return; }
        sessionStorage.setItem(key, String(now));
      } catch { return; }
      stopWatchingLive();
      refreshing = true;
      pendingReload = false;
      setAppReloadPending(false);
      console.log('[App] Nuovo Service Worker attivo: ricarico per applicare l\'aggiornamento.');
      window.location.reload();
    };

    const handleControllerChange = () => {
      const current = navigator.serviceWorker.controller;
      const previous = previousController;
      previousController = current;
      if (!current || !previous || current === previous) return;
      pendingReload = true;
      setAppReloadPending(true);
      trySafeReload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);

    const handleCheckPendingReload = () => {
      if (pendingReload) {
        trySafeReload();
      }
    };
    // Manual request arrives after the information modal has unmounted. An
    // installing worker still waits for controllerchange; never reload it early.
    const applyManualUpdate = (event: Event) => {
      if (!isInstalledPwa() || !navigator.onLine || !navigator.serviceWorker.controller) return;
      const reloadCurrent = (event as CustomEvent<{ reloadCurrent?: boolean }>).detail?.reloadCurrent === true;
      manualReload = true;
      if (!pendingReload && !reloadCurrent) return;
      pendingReload = true;
      trySafeReload();
    };
    window.addEventListener(APP_APPLY_UPDATE_EVENT, applyManualUpdate);
    document.addEventListener('focusout', handleCheckPendingReload);
    document.addEventListener('visibilitychange', handleCheckPendingReload);
    window.addEventListener('online', handleCheckPendingReload);

    return () => {
      disposed = true;
      stopWatchingLive();
      document.removeEventListener('visibilitychange', handleVisibility);
      navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
      document.removeEventListener('focusout', handleCheckPendingReload);
      document.removeEventListener('visibilitychange', handleCheckPendingReload);
      window.removeEventListener('online', handleCheckPendingReload);
      window.removeEventListener(APP_APPLY_UPDATE_EVENT, applyManualUpdate);
      setAppReloadPending(false);
    };
  }, []);

  const [authUser, setAuthUser] = useState<User | null>(null);

  useEffect(() => {
    if (!auth) {
      console.warn("Auth not initialized (e.g. Firebase blocked). Running in offline mode without cloud sync.");
      return;
    }
    let isCancelled = false;

    // Gestione rientro da redirect OAuth (PWA Standalone iOS / browser con blocco popup)
    import('./services/accountService').then(async ({ checkPendingRedirectResult }) => {
      try {
        if (typeof (auth as any).authStateReady === 'function') {
          await (auth as any).authStateReady();
        }
        const redirectRes = await checkPendingRedirectResult();
        if (!isCancelled && redirectRes.success && redirectRes.user && auth.currentUser?.uid===redirectRes.user.uid) {
          setAuthUser(redirectRes.user);
          console.log('[Auth] Rientro da redirect OAuth completato per UID:', redirectRes.user.uid);
          return;
        }
      } catch {}
    });

    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setAuthUser(user);
      if (user) {
        // Registrazione ultimo accesso utente compatibile Firebase Spark
        recordUserAccess(user, tripConfig?.id === '0000' ? tripConfig.id : undefined);
      }
    });
    return () => {
      isCancelled = true;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!authUser) return;
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        recordUserActivity(authUser, tripConfig?.id === '0000' ? tripConfig.id : undefined);
      }
    };
    if (document.visibilityState === 'visible') {
      recordUserActivity(authUser, tripConfig?.id === '0000' ? tripConfig.id : undefined);
    }
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [authUser, tripConfig?.id]);

  // A public/admin route must not initialize a private generic workspace in the background.
  // The protected legacy trip retains its established startup lifecycle.
  const genericStartupAllowed = tripConfig?.id === '0000' || (isAuthenticated && workspaceAllowed && !isExternalLive && !isAdminRoute);
  useEffect(() => {
    // Aspettiamo di avere sia il config del viaggio sia l'autenticazione prima di avviare il sync
    if (!tripConfig || !authUser || !genericStartupAllowed) return;
    if (tripConfig.id !== '0000' && auth.currentUser?.uid !== authUser.uid) return;

    let isMounted = true;
    let syncService: SyncService | null = null;
    let checking = false;

    const verifyGenericTrip = async () => {
      if (checking || !isMounted || !navigator.onLine || auth.currentUser?.uid !== authUser.uid) return;
      checking = true;
      try {
        // Existing trips are read-only during initialization. Only explicit atomic
        // onboarding creates the trip, owner membership and profile index.
        const { verifyInviteMembership } = await import('./services/tripInviteService');
        const verified = await verifyInviteMembership(tripConfig.id, authUser);
        if (!verified || !isMounted || auth.currentUser?.uid !== authUser.uid) return;
        // A trip switch/logout can update the persisted session before React cleanup.
        const activeSession = getPersistedSession();
        if (!activeSession.isAuthenticated || activeSession.tripId !== tripConfig.id) return;
        if (verified.tripData.ownerName && !tripConfig.ownerName) {
          saveTripConfig({ ...tripConfig, ownerName: verified.tripData.ownerName });
        }
        recordUserAccess(authUser, tripConfig.id);
        const verifiedRole = verified.role === 'owner' ? 'guida' : 'copilota';
        registerDeviceOnFirestore(tripConfig.id, verifiedRole, authUser.uid).catch(console.error);
        await storageService.ensureRefuels();
      } catch (err) {
        // Network failure is not proof of absence and must never recreate anything.
        console.warn('[App] Viaggio non verificato, riproveremo online:', err);
      } finally { checking = false; }
    };

    const initializeTrip = async () => {
      try {
        if (!isMounted) return;
        syncService = new SyncService(tripConfig.id);
        if (tripConfig.id === '0000') {
          // Existing master-trip lifecycle stays unchanged.
          recordUserAccess(authUser, tripConfig.id);
          const deviceRole = storageService.getDeviceRole();
          registerDeviceOnFirestore(tripConfig.id, deviceRole).catch(console.error);
          await storageService.ensureRefuels();
        } else {
          await verifyGenericTrip();
        }
      } catch (err) {
        console.error('[App] Errore inizializzazione viaggio:', err);
      }
    };

    initializeTrip();
    const retryWhenOnline = () => { if (tripConfig.id !== '0000') void verifyGenericTrip(); };
    window.addEventListener('online', retryWhenOnline);

    return () => {
      isMounted = false;
      window.removeEventListener('online', retryWhenOnline);
      if (syncService) syncService.destroy();
    };
  }, [tripConfig?.id, authUser?.uid, genericStartupAllowed]);

  // Quando il cloud porta nuovi dati, forza il re-render delle view
  
  useEffect(() => {
    const handleCloudSync = () => {
      console.log('[App] Cloud sync ricevuto, aggiorno views');
      
    };
    window.addEventListener('roadbook_cloud_synced', handleCloudSync);
    return () => window.removeEventListener('roadbook_cloud_synced', handleCloudSync);
  }, []);

  const [activeTab, setActiveTab] = useState<SectionTab>('oggi');
  useEffect(() => {
    bumpUiDebugCounter('tabChanges', activeTab);
  }, [activeTab]);
  const [activeCategoria, setActiveCategoria] = useState<CategoriaTab | null>(null);
  const [altroSubView, setAltroSubView] = useState<'live' | 'assicurazione' | 'documenti' | 'emergenza' | 'info' | 'spese' | 'bagagli' | 'note' | 'scadenze' | 'galleria' | null>(null);
  const [isCategorieOpen, setIsCategorieOpen] = useState(false);
  const [livePushOpenCount, setLivePushOpenCount] = useState(0);

  const [isSmartInsertOpen, setIsSmartInsertOpen] = useState(false);
  const [smartInsertMode, setSmartInsertMode] = useState<'gmail' | 'manual'>('manual');
  const [roadbookDraftText, setRoadbookDraftText] = useState('');
  useEffect(() => {
    const openDraft = () => {
      if (isSmartInsertOpen || !window.location.hash.startsWith(ROADBOOK_DRAFT_PREFIX)) return;
      const draft = decodeRoadbookDraft(window.location.hash);
      if (!draft || !mayOpenRoadbookDraft(draft, {
        authenticated: isAuthenticated && workspaceAllowed, external: isExternalLive, admin: isAdminRoute,
        simulated: Boolean(isSimulated), tripId: tripConfig?.id, role: cloudRole,
        uid: currentUid, authUid: auth.currentUser?.uid || null,
        anonymous: Boolean(auth.currentUser?.isAnonymous),
      })) return;
      // Remove the local fragment before opening the prefilled input. No network request or mutation.
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
      setRoadbookDraftText(draft.text);
      setSmartInsertMode('manual');
      setIsSmartInsertOpen(true);
    };
    openDraft();
    window.addEventListener('hashchange', openDraft);
    return () => window.removeEventListener('hashchange', openDraft);
  }, [isSmartInsertOpen, isAuthenticated, workspaceAllowed, isExternalLive, isAdminRoute, isSimulated, tripConfig?.id, cloudRole, currentUid]);

  

  useEffect(() => {
    const handleOpenSmartInsert = (e: Event) => {
      const customEvent = e as CustomEvent;
      if (customEvent.detail?.mode) {
        setSmartInsertMode(customEvent.detail.mode);
      } else {
        setSmartInsertMode('manual');
      }
      setIsSmartInsertOpen(true);
    };
    const handleNavigateTo = (e: Event) => {
      const customEvent = e as CustomEvent;
      const { view, subView, categoria } = customEvent.detail || {};
      if (view) {
        handleTabChange(view as SectionTab, categoria as CategoriaTab, subView);
      }
    };
    window.addEventListener('open_smart_insert', handleOpenSmartInsert);
    window.addEventListener('navigate_to', handleNavigateTo);
    return () => {
      window.removeEventListener('open_smart_insert', handleOpenSmartInsert);
      window.removeEventListener('navigate_to', handleNavigateTo);
    };
  }, []);

  useEffect(() => {
    // Don't consume a notification while auth/session recovery is still mounting.
    if (isInitializing || !isAuthenticated || !workspaceAllowed || !tripConfig?.id || isExternalLive || isAdminRoute) return;
    const consumePushLink = (url: string) => {
    let target: URL;
    try { target = new URL(url, window.location.href); } catch { return; }
    if (target.origin !== window.location.origin) return;
    const pushParams = target.searchParams;
    const pushView = pushParams.get('pushView');
    const pushLiveTab = pushParams.get('liveTab');
    const pushPhotoId = pushParams.get('photoId');
    const pushMessageId = pushParams.get('messageId');
    const pushCommentId = pushParams.get('commentId');
    if (
      pushView === 'oggi' || pushView === 'trasporti' || pushView === 'attivita' ||
      pushView === 'alloggi' || pushView === 'tappe' || pushView === 'ristoranti' ||
      pushView === 'shopping' || pushView === 'scadenze' || pushView === 'live'
    ) {
      if (pushView === 'live') {
        livePushOpeningUntil.current = Date.now() + 10_000;
        handleTabChange('altro', undefined, 'live');
        // Altro can close LIVE internally while its initialSubView prop still says LIVE.
        setLivePushOpenCount(count => count + 1);
        try {
          sessionStorage.setItem('hounigo_live_deeplink', JSON.stringify({
            liveTab: pushLiveTab || 'mappa',
            photoId: pushPhotoId || '',
            messageId: pushMessageId || '',
            commentId: pushCommentId || '',
            ts: Date.now(), tripId: tripConfig.id,
          }));
        } catch {}
        window.dispatchEvent(new CustomEvent('hounigo_live_deeplink', {
          detail: { liveTab: pushLiveTab || 'mappa', photoId: pushPhotoId || '', messageId: pushMessageId || '', commentId: pushCommentId || '', tripId: tripConfig.id },
        }));
      } else if (pushView === 'scadenze') {
        handleTabChange('altro', undefined, 'scadenze');
      } else {
        handleTabChange(pushView === 'oggi' ? 'oggi' : 'categorie', pushView === 'oggi' ? undefined : pushView as CategoriaTab);
      }
      if (new URLSearchParams(window.location.search).has('pushView')) {
        const current = new URL(window.location.href);
        for (const key of ['pushView', 'liveTab', 'photoId', 'messageId', 'commentId']) current.searchParams.delete(key);
        window.history.replaceState(window.history.state, '', current.pathname + current.search + current.hash);
      }
      clearPushNavigation();
    }
    };
    const receive = () => {
      const queued = peekPushNavigation();
      if (queued) {
        if (queued.tripId && queued.tripId !== tripConfig.id) { clearPushNavigation(); return; }
        consumePushLink(queued.url);
      }
    };
    receive();
    return subscribePushNavigation(receive);
  }, [isInitializing, isAuthenticated, workspaceAllowed, tripConfig?.id, isExternalLive, isAdminRoute]);

  // IMPORTANT: must be declared here (before any conditional returns) to comply with React Rules of Hooks
  const [missionOpen, setMissionOpen] = useState(false);
  // Automatic guide is offered only after a successful new-trip creation, never on a restored session.
  const [isWalkthroughOpen, setIsWalkthroughOpen] = useState(false);
  const [earlyBirdOpen, setEarlyBirdOpen] = useState(false);
  useEffect(() => {
    const show = () => setEarlyBirdOpen(true);
    window.addEventListener('open_earlybird_feedback', show);
    return () => window.removeEventListener('open_earlybird_feedback', show);
  }, []);
  useEffect(() => { setEarlyBirdOpen(false); }, [currentUid, tripConfig?.id]);
  const [isGlobalSearchOpen, setIsGlobalSearchOpen] = useState(false);
  const previousWorkspaceKey=useRef(workspaceKey);
  useLayoutEffect(()=>{
    if(previousWorkspaceKey.current===workspaceKey)return;
    previousWorkspaceKey.current=workspaceKey;
    // Clear only transient private overlays; ordinary navigation/date changes
    // and equivalent offline authorization keep their state.
    setIsGlobalSearchOpen(false);setIsSmartInsertOpen(false);setRoadbookDraftText('');setMissionOpen(false);
  },[workspaceKey]);

  useEffect(() => {
    const handleOpenSearch = () => setIsGlobalSearchOpen(true);
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsGlobalSearchOpen(true);
      }
    };
    window.addEventListener('open_global_search', handleOpenSearch);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('open_global_search', handleOpenSearch);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const [desktopSection, setDesktopSection] = useState<DesktopNavSection>('prenotazioni');

  // Layout preference is device-local; tablet detection never touches trip data.
  const readViewport = () => ({ width: window.innerWidth, height: window.innerHeight, touch: navigator.maxTouchPoints > 0 || window.matchMedia('(pointer: coarse)').matches });
  const [viewport, setViewport] = useState(readViewport);
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try {
      const v = readViewport();
      return readViewMode(localStorage.getItem('houni_view_mode_v2'), localStorage.getItem('houni_view_mode'), v.width, v.height, v.touch);
    } catch { return 'auto'; }
  });
  const effectiveViewMode = resolveViewMode(viewMode, viewport.width, viewport.height, viewport.touch);
  const isTabletView = effectiveViewMode === 'tablet';
  const isForcedMobileView = effectiveViewMode === 'mobile' && viewMode === 'mobile' && viewport.width >= 600;
  const isCompactShell = effectiveViewMode !== 'desktop';
  const preferenceRef = useRef(viewMode);
  preferenceRef.current = viewMode;
  const changeViewMode = (next: ViewMode) => {
    setViewMode(next);
    try { localStorage.setItem('houni_view_mode_v2', next); } catch {}
  };
  useEffect(() => {
    const refresh = () => setViewport(readViewport());
    window.addEventListener('resize', refresh);
    window.addEventListener('orientationchange', refresh);
    return () => {
      window.removeEventListener('resize', refresh);
      window.removeEventListener('orientationchange', refresh);
    };
  }, []);


  useEffect(() => {
    const handleReplayTutorial = () => {
      setIsWalkthroughOpen(true);
    };
    window.addEventListener('replay_tutorial_requested', handleReplayTutorial);
    return () => window.removeEventListener('replay_tutorial_requested', handleReplayTutorial);
  }, []);

  const handleCloseWalkthrough = () => {
    setIsWalkthroughOpen(false);
    try {
      localStorage.setItem('walkthrough_seen', 'true'); // legacy compatibility
      const uid = auth?.currentUser?.uid;
      if (uid) localStorage.setItem(`hounigo_guide_seen_v2:${uid}`, 'true');
    } catch { /* Guide dismissal still works without storage. */ }
  };

  const handleTabChange = (tab: SectionTab, categoria?: CategoriaTab, subView?: any) => {
    setActiveTab(tab);
    setIsCategorieOpen(false);
    if (mainScrollContainerRef.current) {
      mainScrollContainerRef.current.scrollTo({ top: 0, behavior: 'instant' });
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (tab === 'oggi') {
      setActiveCategoria(null);
      setDesktopSection('itinerario');
    } else if (tab === 'mappa') {
      setDesktopSection('mappa');
    } else if (tab === 'altro') {
      setActiveCategoria(null);
      setAltroSubView(subView || null);
      if (subView === 'live') {
        setDesktopSection('live');
      } else {
        setDesktopSection('documenti');
      }
      if (!subView) {
        window.dispatchEvent(new CustomEvent('reset_altro_root'));
      }
    } else if (tab === 'categorie') {
      const cat = categoria || activeCategoria || 'tappe';
      setActiveCategoria(cat);
      setDesktopSection(cat as DesktopNavSection);
    }
  };

  const handleToggleCategorie = () => {
    setIsCategorieOpen(prev => !prev);
  };

  const handleSelectCategoria = (cat: CategoriaTab) => {
    setActiveCategoria(cat);
    setActiveTab('categorie');
    setIsCategorieOpen(false);
    if (mainScrollContainerRef.current) {
      mainScrollContainerRef.current.scrollTo({ top: 0, behavior: 'instant' });
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  const handleCloseCategorie = () => {
    setIsCategorieOpen(false);
  };

  const mainScrollContainerRef = useRef<HTMLDivElement>(null);
  const workspaceMotionRef=useRef<HTMLElement>(null);
  useSectionReveal(workspaceMotionRef, !isCompactShell&&desktopSection==='prenotazioni'?'prenotazioni':activeTab==='categorie'?activeTab+':'+(activeCategoria||'tappe'):activeTab==='altro'?activeTab+':'+(altroSubView||'root'):activeTab,workspaceKey);
  const isForcedMobileViewRef = useRef(false);
  const lastScrollSnapshotRef = useRef<{ isDesktopScroll: boolean; top: number }>({
    isDesktopScroll: !isCompactShell && viewport.width >= 768,
    top: 0,
  });

  // Preserva la posizione di scorrimento durante la rotazione (es. iPad mini 744x1133 <-> 1133x744)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const recordScroll = () => {
      const isDesktopScroll = !isForcedMobileViewRef.current && window.innerWidth >= 768;
      const top = isDesktopScroll
        ? (mainScrollContainerRef.current?.scrollTop ?? 0)
        : (window.scrollY || window.pageYOffset || 0);
      lastScrollSnapshotRef.current = { isDesktopScroll, top };
    };

    const handleResizeOrOrientation = () => {
      const prev = lastScrollSnapshotRef.current;
      const v = readViewport();
      const nextIsDesktopScroll = resolveViewMode(preferenceRef.current, v.width, v.height, v.touch) === 'desktop' && v.width >= 768;
      if (prev.isDesktopScroll !== nextIsDesktopScroll && prev.top > 0) {
        const targetTop = prev.top;
        window.requestAnimationFrame(() => {
          if (nextIsDesktopScroll && mainScrollContainerRef.current) {
            mainScrollContainerRef.current.scrollTop = targetTop;
          } else if (!nextIsDesktopScroll) {
            window.scrollTo(0, targetTop);
          }
          lastScrollSnapshotRef.current = { isDesktopScroll: nextIsDesktopScroll, top: targetTop };
        });
      } else {
        recordScroll();
      }
    };

    const container = mainScrollContainerRef.current;
    window.addEventListener('scroll', recordScroll, { passive: true });
    container?.addEventListener('scroll', recordScroll, { passive: true });
    window.addEventListener('resize', handleResizeOrOrientation);
    window.addEventListener('orientationchange', handleResizeOrOrientation);
    return () => {
      window.removeEventListener('scroll', recordScroll);
      container?.removeEventListener('scroll', recordScroll);
      window.removeEventListener('resize', handleResizeOrOrientation);
      window.removeEventListener('orientationchange', handleResizeOrOrientation);
    };
  }, []);

  const mainSwipeStartRef = useRef<{ x: number; y: number } | null>(null);

  const handleMainSwipeStart = (event: ReactTouchEvent<HTMLElement>) => {
    if (activeTab === 'oggi' || event.touches.length !== 1 || blocksMainNavigationSwipe(event.target)) {
      mainSwipeStartRef.current = null;
      return;
    }
    mainSwipeStartRef.current = {
      x: event.touches[0].clientX,
      y: event.touches[0].clientY
    };
  };

  const handleMainSwipeEnd = (event: ReactTouchEvent<HTMLElement>) => {
    const start = mainSwipeStartRef.current;
    mainSwipeStartRef.current = null;
    if (activeTab === 'oggi' || !start || event.changedTouches.length !== 1) return;

    const deltaX = event.changedTouches[0].clientX - start.x;
    const deltaY = event.changedTouches[0].clientY - start.y;
    if (Math.abs(deltaX) < 56 || Math.abs(deltaX) <= Math.abs(deltaY) * 1.35) return;

    const nextSection = getAdjacentMainSection(activeTab, deltaX < 0 ? 'next' : 'previous');
    if (nextSection) handleTabChange(nextSection);
  };

  // Se non c'è un viaggio configurato e NON siamo in modalità Live esterna con tripId, mostra l'Onboarding
  const urlParams = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
  const externalTripId = urlParams.get('tripId') || urlParams.get('trip');
  
  if (initError && !tripConfig && !isInitializing && !isExternalLive && !isAdminRoute) {
    return (
      <div className="min-h-screen bg-[#F8F7F3] dark:bg-[#172033] flex flex-col items-center justify-center p-6 text-center">
        <StartupReady />
        <div className="w-12 h-12 rounded-full bg-rose-500/10 flex items-center justify-center text-rose-500 mb-4 text-xl font-bold">
          !
        </div>
        <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100 mb-2">Impossibile completare il caricamento</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400 max-w-sm mb-6">{initError}</p>
        <button
          onClick={() => { setInitError(null); setIsInitializing(true); }}
          className="px-5 py-2.5 bg-[#FF6B5F] hover:bg-[#ff5545] text-white text-sm font-semibold rounded-xl shadow-sm transition"
        >
          Riprova
        </button>
        {isAuthenticated && (
          <button
            onClick={() => { setOpenAccountRecovery(true); setInitError(null); setIsAuthenticated(false); }}
            className="mt-3 px-4 py-2 text-sm font-semibold text-slate-700 dark:text-slate-200"
          >
            Accedi al tuo viaggio
          </button>
        )}
      </div>
    );
  }

  if (isInitializing) {
    return (
      <div className="min-h-screen bg-[#F8F7F3] dark:bg-[#172033] flex flex-col items-center justify-center p-4">
        <div className="w-10 h-10 border-3 border-[#FF6B5F] border-t-transparent rounded-full animate-spin mb-3" />
        <span role="status" className="text-xs font-semibold text-slate-600 dark:text-slate-300">
          Apro il viaggio…
        </span>
      </div>
    );
  }

  if (isAdminRoute) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 flex flex-col p-4 sm:p-6 font-sans antialiased">
        <Suspense fallback={
          <div className="flex flex-col h-64 items-center justify-center rounded-3xl border border-slate-200 dark:border-slate-800 bg-slate-100/60 dark:bg-slate-900/60 animate-pulse">
            <div className="flex flex-col items-center gap-2">
              <div className="w-8 h-8 border-3 border-indigo-500 border-t-transparent rounded-full animate-spin" />
              <span className="text-xs font-bold text-slate-500 dark:text-slate-400">Caricamento Console Admin...</span>
            </div>
          </div>
        }>
          <StartupReady />
          <AdminDashboardView onBack={() => {
            const url = new URL(window.location.href);
            url.searchParams.delete('admin');
            url.searchParams.delete('view');
            url.hash = '';
            window.history.pushState({}, '', url.pathname + (url.search ? url.search : ''));
            setIsAdminRoute(false);
          }} />
        </Suspense>
      </div>
    );
  }

  // Se l'utente non è ancora autenticato e non siamo in vista ospite Live esterna
  if (!isAuthenticated && !(isExternalLive && externalTripId)) {
    return (
      <DeferredAppSection label="configurazione">
        <StartupReady />
        <OnboardingView
          key={openAccountRecovery ? 'recovery' : 'entry'}
          openAccountRecovery={openAccountRecovery}
          onComplete={(newCfg, createdTrip) => {
            // An absent/mismatched completion must never turn into the historic master trip.
            // Onboarding persists the selected session synchronously before confirming entry.
            const session = getPersistedSession();
            if (typeof newCfg?.id !== 'string' || !newCfg.id.trim() ||
                !session.isAuthenticated || session.tripId !== newCfg.id ||
                (createdTrip && newCfg.id === '0000')) {
              setIsAuthenticated(false);
              setTripConfig(null);
              setOpenAccountRecovery(true);
              return;
            }
            setOpenAccountRecovery(false);
            setIsAuthenticated(true);
            setTripConfig(newCfg);
            if (createdTrip) {
              try {
                const uid = auth?.currentUser?.uid;
                // A returning user on the same device has already seen the guide;
                // a different account should not inherit another person's dismissal.
                const key = uid ? `hounigo_guide_seen_v2:${uid}` : 'walkthrough_seen';
                if (!localStorage.getItem(key)) setIsWalkthroughOpen(true);
              } catch { setIsWalkthroughOpen(true); }
            }
          }}
        />
      </DeferredAppSection>
    );
  }

  if (isExternalLive) {
    // A public link must open its explicit trip, never an unrelated cached trip.
    const activeTripId = externalTripId || tripConfig?.id || '';
    return (
      <Suspense fallback={<StartupStatus label="Apertura LIVE…" />}>
        <ExternalLiveEntry tripId={activeTripId} excludeFromInsights={Boolean(
          isAuthenticated && tripConfig?.id === activeTripId &&
          (cloudRole === 'owner' || cloudRole === 'copilota' || cloudRole === 'checking')
        )} />
      </Suspense>
    );
  }


  // The public LIVE and Admin entry points above are independent. Never mount
  // a generic private workspace (including its search and sync) just because
  // this browser remembers a trip ID from a previous user.
  if (tripConfig && !workspaceAllowed) {
    return (
      <div data-testid="private-workspace-locked" className="min-h-screen bg-[#F8F7F3] dark:bg-[#172033] flex flex-col items-center justify-center p-6 text-center">
        <StartupReady />
        <HounigoLogo variant="onLight" size="md" />
        <h2 className="mt-4 text-lg font-bold text-slate-800 dark:text-slate-100">Verifica il tuo account</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400 max-w-sm my-4">Per proteggere il viaggio, aprilo con l’account autorizzato. I dati sul dispositivo restano conservati.</p>
        <button type="button" onClick={()=>{setOpenAccountRecovery(true);setIsAuthenticated(false);}}
          className="min-h-12 px-5 rounded-xl bg-[#172033] text-white text-sm font-bold">Accedi al tuo viaggio</button>
        <button type="button" onClick={()=>window.location.reload()} className="min-h-11 px-4 text-sm font-semibold">Riprova</button>
      </div>
    );
  }

  const handleSelectDesktopSection = (section: DesktopNavSection) => {
    setDesktopSection(section);
    if (section === 'itinerario') {
      setActiveTab('oggi');
      setActiveCategoria(null);
    } else if (section === 'tappe') {
      setActiveTab('categorie');
      setActiveCategoria('tappe');
    } else if (section === 'alloggi') {
      setActiveTab('categorie');
      setActiveCategoria('alloggi');
    } else if (section === 'trasporti') {
      setActiveTab('categorie');
      setActiveCategoria('trasporti');
    } else if (section === 'attivita') {
      setActiveTab('categorie');
      setActiveCategoria('attivita');
    } else if (section === 'ristoranti') {
      setActiveTab('categorie');
      setActiveCategoria('ristoranti');
    } else if (section === 'shopping') {
      setActiveTab('categorie');
      setActiveCategoria('shopping');
    } else if (section === 'spese') {
      setActiveTab('categorie');
      setActiveCategoria('spese');
    } else if (section === 'documenti') {
      setActiveTab('altro');
      setAltroSubView('documenti');
    } else if (section === 'mappa') {
      setActiveTab('mappa');
    } else if (section === 'gestione') {
      setActiveTab('altro');
      setAltroSubView('gestione' as any);
    } else if (section === 'live') {
      setActiveTab('altro');
      setAltroSubView('live');
    }
  };

  isForcedMobileViewRef.current = isCompactShell;
  const canOpenMissions = Boolean(isAuthenticated && workspaceAllowed && !isExternalLive && !isAdminRoute && tripConfig?.id && currentUid && (cloudRole === 'owner' || cloudRole === 'copilota'));
  const missionControl = canOpenMissions ? <TripMissionsButton onClick={() => setMissionOpen(true)} /> : null;

  return (
    <div className="app-safe-shell flex flex-col min-h-screen overflow-x-clip">
      {/* ─── BANNER MODALITÀ TEST SIMULATA (Solo ambiente Dev) ────────────────────────── */}
      {isSimulated && (
        <div className="w-full bg-amber-500 text-slate-950 px-4 py-2 text-xs font-black flex items-center justify-between sticky top-0 z-50 shadow-lg border-b border-amber-600">
          <div className="flex items-center gap-2">
            <span className="text-base">🧪</span>
            <span>MODALITÀ TEST SIMULATA ATTIVA: <strong>{simulatedRole?.toUpperCase()}</strong></span>
            <span className="hidden sm:inline text-amber-950/80 font-normal text-[11px]">— Solo simulazione locale dell'interfaccia. Nessun dato reale né permessi Firestore modificati.</span>
          </div>
          <button
            type="button"
            onClick={() => setSimulatedRole(null)}
            className="px-2.5 py-1 bg-slate-900 text-white hover:bg-slate-800 rounded-lg text-[10px] font-extrabold cursor-pointer transition-colors shadow-xs"
          >
            Ripristina Reale ✕
          </button>
        </div>
      )}

      <StartupReady />
      <div className={`flex-1 min-h-screen bg-[#F8F7F3] dark:bg-slate-950 text-[#172033] dark:text-slate-100 flex flex-col ${isForcedMobileView ? 'items-center justify-start bg-[#e9e5dd] dark:bg-slate-900/90' : isCompactShell ? 'w-full' : 'md:flex-row'} selection:bg-[#FF6B5F] selection:text-white font-sans antialiased`}>
      
      {/* ─── DESKTOP SIDEBAR NAVIGATION (Schermi md+ e solo se non in vista mobile forzata) ─── */}
      {!isCompactShell && (
        <div className="hidden md:block shrink-0 w-60 xl:w-80">
          <DesktopNavigation
            currentSection={desktopSection}
            onSelectSection={handleSelectDesktopSection}
            onOpenSmartInsert={() => {
              setSmartInsertMode('manual');
              setIsSmartInsertOpen(true);
            }}
            tripConfig={tripConfig}
            missionControl={missionControl}
            onOpenGuide={() => setIsWalkthroughOpen(true)}
            onToggleMobileView={() => changeViewMode('mobile')}
            onToggleTabletView={() => changeViewMode('tablet')}
          />
        </div>
      )}

      {/* ─── MAIN CONTENT CONTAINER (Responsive: mobile native document scroll, desktop internal scroll) ─ */}
      <div
        ref={mainScrollContainerRef}
        data-main-scroll-container="true"
        data-view-mode={effectiveViewMode}
        className={`flex-1 flex flex-col min-w-0 ${isForcedMobileView ? 'w-full max-w-md min-h-screen shadow-2xl border-x border-slate-200/80 dark:border-slate-800 bg-[#F8F7F3] dark:bg-[#172033] relative app-forced-mobile' : isTabletView ? 'app-tablet-view w-full min-h-[100svh] overflow-x-clip bg-[#F8F7F3] dark:bg-[#172033]' : isCompactShell ? 'app-native-mobile w-full min-h-[100svh] bg-[#F8F7F3] dark:bg-[#172033]' : 'min-h-[100svh] overflow-x-clip md:h-[100dvh] md:overflow-y-auto bg-[#F8F7F3] dark:bg-[#172033]'}`}
      >
        
        {/* Top Header Mobile / Tablet Header (o sempre in modalità mobile forzata) */}
        <header className={`app-mobile-header w-full flex ${isCompactShell ? 'flex' : 'md:hidden'} items-center justify-between pb-1.5 border-b border-slate-200/80 dark:border-slate-800 bg-[#F8F7F3]/92 dark:bg-[#172033]/92 backdrop-blur-md sticky top-0 z-30`}>
          <div className="flex items-center gap-1.5 shrink-0">
            <HounigoLogo size={23.5} />
            <button
              type="button"
              onClick={() => setIsGlobalSearchOpen(true)}
              className="w-11 h-11 rounded-xl flex items-center justify-center text-slate-500 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 focus-visible:ring-2 focus-visible:ring-[#FF6B5F] outline-hidden transition-colors cursor-pointer"
              aria-label="Ricerca globale nel viaggio"
              aria-haspopup="dialog"
              aria-expanded={isGlobalSearchOpen}
              title="Cerca nel viaggio (Ctrl+K)"
            >
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></svg>
            </button>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <AppInfoButton />
            {missionControl}
            <NotificationBellButton />
            <SettingsMenu onOpenGuide={() => setIsWalkthroughOpen(true)} />
          </div>
          {/* Viaggio docks its existing calendar here, underneath the same sticky
              toolbar. The slot is absolute and contributes no header height. */}
          <div className="oggi-calendar-dock-slot" data-viaggio-calendar-slot />
        </header>

        {/* Workspace Body */}
        <main
          ref={workspaceMotionRef}
          key={workspaceKey}
          className={`app-workspace flex-1 px-3 sm:px-6 md:px-6 xl:px-8 py-3 md:py-4 xl:py-6 ${isForcedMobileView ? 'max-w-md w-full px-4 py-3' : isTabletView ? 'app-tablet-workspace w-full mx-auto' : isCompactShell ? 'w-full mx-auto pb-24' : 'max-w-7xl w-full mx-auto pb-24 md:pb-10 xl:pb-12'}`}
          onTouchStart={handleMainSwipeStart}
          onTouchEnd={handleMainSwipeEnd}
          onTouchCancel={() => { mainSwipeStartRef.current = null; }}
        >
          {(isTabletView || isForcedMobileView || (isCompactShell && Math.min(viewport.width,viewport.height) >= 600)) && (
            <div data-testid="layout-mode-selector" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white/80 dark:border-slate-700 dark:bg-slate-800/80 px-3 py-2 text-xs">
              <span className="font-bold">Visualizzazione {isTabletView ? 'tablet' : 'mobile'}</span>
              <div className="flex flex-wrap gap-1" role="group" aria-label="Modalità di visualizzazione">
                {(['auto','mobile','tablet','desktop'] as ViewMode[]).map(mode => <button key={mode} type="button" aria-pressed={viewMode === mode} onClick={() => changeViewMode(mode)} className={`min-h-9 rounded-lg px-2.5 text-xs font-bold ${viewMode === mode ? 'bg-[#FF6B5F] text-white' : 'bg-slate-100 dark:bg-slate-700'}`}>{mode === 'auto' ? 'Auto' : mode === 'desktop' ? 'Torna a Desktop' : mode === 'tablet' ? 'Tablet' : 'Mobile'}</button>)}
              </div>
            </div>
          )}
          {/* Sezione Desktop Esclusiva Hub Prenotazioni (disponibile solo in modalità desktop piena) */}
          {!isCompactShell && desktopSection === 'prenotazioni' ? (
            <div className="hidden md:block">
              <DeferredAppSection label="prenotazioni">
                <PrenotazioniWorkspaceView
                  onOpenSmartInsert={() => {
                    setSmartInsertMode('manual');
                    setIsSmartInsertOpen(true);
                  }}
                  onNavigateToTab={(tab, cat) => handleTabChange(tab as SectionTab, cat as CategoriaTab)}
                />
              </DeferredAppSection>
            </div>
          ) : null}

          {/* Viste Standard (Visibili sempre su mobile o in modalità mobile forzata, e su desktop quando selezionate dalla sidebar) */}
          <div className={!isCompactShell && desktopSection === 'prenotazioni' ? 'block md:hidden' : 'block'}>
            {activeTab === 'oggi' && <OggiView onNavigateTab={handleTabChange} />}
            
            {activeTab === 'mappa' && (
              <RouteErrorBoundary fallbackTitle="Impossibile caricare la Mappa">
                <Suspense fallback={
                  <div className="flex flex-col h-[52vh] min-h-[340px] items-center justify-center rounded-3xl border border-slate-200 dark:border-slate-800 bg-slate-100/60 dark:bg-slate-900/60 animate-pulse">
                    <div className="flex flex-col items-center gap-2">
                      <div className="w-8 h-8 border-3 border-indigo-500 border-t-transparent rounded-full animate-spin" />
                      <span className="text-xs font-bold text-slate-500 dark:text-slate-400">Caricamento mappa...</span>
                    </div>
                  </div>
                }>
                  <MappaView onNavigateTab={handleTabChange} />
                </Suspense>
              </RouteErrorBoundary>
            )}

            {activeTab === 'categorie' && (
              <>
                {activeCategoria === 'tappe' && <TappeView />}
                {activeCategoria === 'attivita' && <AttivitaView />}
                {activeCategoria === 'ristoranti' && <RistorantiView />}
                {activeCategoria === 'alloggi' && <AlloggiView />}
                {activeCategoria === 'trasporti' && <TrasportiView />}
                {activeCategoria === 'shopping' && <ShoppingView />}
                {activeCategoria === 'spese' && (
                  <RouteErrorBoundary fallbackTitle="Impossibile caricare Spese e Budget">
                    <Suspense fallback={
                      <div className="flex flex-col h-72 items-center justify-center rounded-3xl border border-slate-200 dark:border-slate-800 bg-slate-100/60 dark:bg-slate-900/60 animate-pulse m-4">
                        <div className="flex flex-col items-center gap-2">
                          <div className="w-8 h-8 border-3 border-emerald-500 border-t-transparent rounded-full animate-spin" />
                          <span className="text-xs font-bold text-slate-500 dark:text-slate-400">Caricamento spese e budget...</span>
                        </div>
                      </div>
                    }>
                      <SpeseBudgetView />
                    </Suspense>
                  </RouteErrorBoundary>
                )}
                {!activeCategoria && <TappeView />}
              </>
            )}

            {activeTab === 'altro' && <DeferredAppSection label="menu"><AltroView initialSubView={altroSubView} livePushOpenCount={livePushOpenCount} /></DeferredAppSection>}
          </div>
        </main>
      </div>

      {/* ─── MOBILE BOTTOM BAR (Visibile su schermi < md oppure quando forzata la modalità mobile) ─ */}
      <div data-testid="mobile-nav-anchor" className={`block fixed bottom-0 left-0 right-0 z-40 pointer-events-none ${isForcedMobileView ? 'app-mobile-preview-dock max-w-md w-full' : isTabletView ? 'app-tablet-dock w-full' : isCompactShell ? 'w-full' : 'md:hidden'}`}>
        <div className="pointer-events-auto w-full">
        <NavBar
          embedded
          floating={!isTabletView}
          activeTab={activeTab}
          onTabChange={handleTabChange}
          onOpenCategorie={handleToggleCategorie}
          onOpenSmartInsert={() => {
            setSmartInsertMode('manual');
            setIsSmartInsertOpen(true);
          }}
          isCategorieActive={activeTab === 'categorie' || isCategorieOpen}
        />

        </div>
        {/* Dock orizzontale Categorie su Mobile */}
        {isCategorieOpen && (
          <div className="pointer-events-auto w-full">
            <CategorieBar
              activeCategoria={activeCategoria}
              onSelectCategoria={handleSelectCategoria}
              onClose={handleCloseCategorie}
            />
          </div>
        )}
      </div>

      {/* Onboarding / Guida */}
      {isWalkthroughOpen && (
        <DeferredAppSection label="guida">
          <WalkthroughModal isOpen={isWalkthroughOpen} onClose={handleCloseWalkthrough}
            onFeedback={() => setEarlyBirdOpen(true)}
            onNavigate={destination => {
              if (!isCompactShell) {
                handleSelectDesktopSection(destination === 'viaggio' ? 'itinerario' : destination === 'aggiungi' ? 'tappe' : destination === 'copilota' ? 'gestione' : destination);
              } else if (destination === 'viaggio') handleTabChange('oggi');
              else if (destination === 'aggiungi') {
                handleTabChange('oggi'); setIsCategorieOpen(true);
              } else handleTabChange('altro', undefined, destination === 'copilota' ? 'gestione' : destination);
            }} />
        </DeferredAppSection>
      )}

      {earlyBirdOpen && <DeferredAppSection label="segnalazione">
        <EarlyBirdFeedback onClose={() => setEarlyBirdOpen(false)} />
      </DeferredAppSection>}

      {/* Inserimento Smart AI */}
      {isSmartInsertOpen && (
        <DeferredAppSection label="inserimento">
          <SmartInsertModal
            isOpen={isSmartInsertOpen}
            onClose={() => { setIsSmartInsertOpen(false); setRoadbookDraftText(''); }}
            mode={smartInsertMode}
            initialDraftText={roadbookDraftText}
          />
        </DeferredAppSection>
      )}

      {/* Ricerca Globale */}
      {isGlobalSearchOpen && (
        <DeferredAppSection label="ricerca">
          <GlobalSearchModal
            isOpen={isGlobalSearchOpen}
            onClose={() => setIsGlobalSearchOpen(false)}
            onNavigate={(tab, cat, subView) => handleTabChange(tab, cat, subView)}
          />
        </DeferredAppSection>
      )}

      {/* PWA Update Toast */}
      <UpdateToast />
      {liveFormPublished && <div role="status" className="fixed z-[100] bottom-24 left-1/2 -translate-x-1/2 w-[min(90%,24rem)] rounded-2xl bg-[#172033] px-4 py-3 text-center text-sm font-bold text-white shadow-xl">Card salvata e pubblicata nel LIVE.</div>}

      {/* Versione installata e cronologia aggiornamenti */}
      {missionOpen && canOpenMissions && tripConfig && currentUid &&
        <TripMissionsDialog key={JSON.stringify([tripConfig.id,currentUid,tripConfig.startDate,tripConfig.endDate])} tripId={tripConfig.id} uid={currentUid}
          start={tripConfig.startDate} end={tripConfig.endDate} onClose={() => setMissionOpen(false)} />}
      <AppInfoModal />

      {/* PWA Install Button */}
      <InstallPWA />
      {uiDebugActive && <UiScrollDebugOverlay />}
      </div>
    </div>
  );
}
