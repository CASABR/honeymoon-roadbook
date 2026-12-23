import { useState, useEffect } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { doc, getDoc, getDocFromServer } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { getTripConfig } from './tripConfig';
import type { DeviceRole } from '../types';

export type CloudRole = 'owner' | 'copilota' | 'viewer' | 'admin' | 'checking' | 'unverified' | 'offline';
export type SimulatedRole = 'owner' | 'copilota' | 'viewer' | null;

const SIMULATION_STORAGE_KEY = 'houni_dev_simulated_role';

export function getSimulatedRole(): SimulatedRole {
  if (!import.meta.env.DEV || typeof window === 'undefined') return null;
  const raw = sessionStorage.getItem(SIMULATION_STORAGE_KEY);
  if (raw === 'owner' || raw === 'copilota' || raw === 'viewer') {
    return raw;
  }
  return null;
}

export function setSimulatedRole(role: SimulatedRole): void {
  if (!import.meta.env.DEV || typeof window === 'undefined') return;
  if (!role) {
    sessionStorage.removeItem(SIMULATION_STORAGE_KEY);
  } else {
    sessionStorage.setItem(SIMULATION_STORAGE_KEY, role);
  }
  window.dispatchEvent(new CustomEvent('houni_simulated_role_changed', { detail: { role } }));
}

let authoritativeCloudRole: CloudRole = 'checking';
let authorizedIdentity: { uid: string; tripId: string } | null = null;

interface CachedCloudRoleResult {
  key: string;
  role: CloudRole;
  ownerUid: string | null;
  ownerName?: string;
  timestamp: number;
}
const CLOUD_ROLE_CACHE_TTL_MS = 3_000;
let cachedRoleResult: CachedCloudRoleResult | null = null;
let inFlightRoleVerification: { key: string; promise: Promise<CachedCloudRoleResult> } | null = null;
let lastObservedAuthKey: string | null = null;
let authorizationLookupEpoch = 0;
let lastObservedTripId: string | null = null;

function resetRoleVerification(): void {
  authorizationLookupEpoch++;
  cachedRoleResult = null;
  inFlightRoleVerification = null;
}

function hasMatchingEditorIdentity(tripId: string): boolean {
  const user = auth?.currentUser;
  return Boolean(user && (!user.isAnonymous || tripId === '0000') &&
    authorizedIdentity?.uid === user.uid && authorizedIdentity?.tripId === tripId);
}

export function getAuthoritativeCloudRole(): CloudRole {
  if ((authoritativeCloudRole === 'owner' || authoritativeCloudRole === 'copilota') &&
      !hasMatchingEditorIdentity(getTripConfig()?.id || '0000')) return 'checking';
  return authoritativeCloudRole;
}

export function setAuthoritativeCloudRole(role: CloudRole): void {
  const nextAuthorizedIdentity = (role === 'owner' || role === 'copilota') && auth?.currentUser?.uid
    ? { uid: auth.currentUser.uid, tripId: getTripConfig()?.id || '0000' } : null;
  const isUnchanged =
    authoritativeCloudRole === role &&
    authorizedIdentity?.uid === nextAuthorizedIdentity?.uid &&
    authorizedIdentity?.tripId === nextAuthorizedIdentity?.tripId;
  if (isUnchanged) return;

  authoritativeCloudRole = role;
  authorizedIdentity = nextAuthorizedIdentity;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('houni_cloud_role_changed', { detail: { cloudRole: role } }));
  }
}

/**
 * Determina se la sessione dispone di autorizzazione Cloud effettiva sul viaggio (owner o copilota).
 * In modalità online richiede conferma dal backend Cloud.
 * In modalità offline (o rete disconnessa) ammette mutazioni locali purché il dispositivo
 * sia accreditato con ruolo locale guida o copilota (verificato precedentemente).
 */

export interface VerifiedTripAuth {
  tripId: string;
  uid: string;
  role: 'owner' | 'copilota';
  verifiedAt: number;
}

const verificationKey = (tripId: string, uid: string) =>
  `houni_verified_trip_auth_v2:${encodeURIComponent(tripId)}:${encodeURIComponent(uid)}`;
const revocationKey = (tripId: string, uid: string) =>
  `houni_revoked_trip_v2:${encodeURIComponent(tripId)}:${encodeURIComponent(uid)}`;

function parseVerification(raw: string | null): VerifiedTripAuth | null {
  try {
    const value = JSON.parse(raw || 'null') as VerifiedTripAuth | null;
    return value && (value.role === 'owner' || value.role === 'copilota') ? value : null;
  } catch { return null; }
}

export function getVerifiedTripAuth(tripId?: string): VerifiedTripAuth | null {
  if (typeof window === 'undefined') return null;
  try {
    const targetTrip = tripId || getTripConfig()?.id || '0000';
    const uid = auth?.currentUser?.uid;
    if (uid && targetTrip !== '0000') {
      if (localStorage.getItem(revocationKey(targetTrip, uid)) === 'true') return null;
      const scoped = parseVerification(localStorage.getItem(verificationKey(targetTrip, uid)));
      if (scoped?.tripId === targetTrip && scoped.uid === uid) return scoped;
    }
    const legacy = parseVerification(localStorage.getItem('houni_verified_trip_auth'));
    if (!legacy || legacy.tripId !== targetTrip) return null;
    // Leave the historic master trip's offline recovery unchanged. For every
    // other trip the old record is usable only with the matching authenticated UID.
    if (targetTrip === '0000' || (uid && legacy.uid === uid)) return legacy;
    return null;
  } catch {
    return null;
  }
}

export function recordVerifiedTripAuth(tripId: string, uid: string, role: 'owner' | 'copilota'): void {
  if (typeof window === 'undefined' || !tripId || !uid) return;
  try {
    const value = JSON.stringify({ tripId, uid, role, verifiedAt: Date.now() });
    if (tripId !== '0000') {
      localStorage.setItem(verificationKey(tripId, uid), value);
      localStorage.removeItem(revocationKey(tripId, uid));
    }
    // Keep the existing master-trip offline fallback. The old mirror is also
    // retained for compatibility with the LIVE team-browser exclusion hint.
    const legacy = parseVerification(localStorage.getItem('houni_verified_trip_auth'));
    if (legacy?.tripId && legacy.tripId !== '0000' && legacy.uid) {
      // Preserve the single pre-upgrade record if it is still valid, but do
      // not resurrect a revoked entry or overwrite a more recent scoped one.
      const legacyKey = verificationKey(legacy.tripId, legacy.uid);
      if (!localStorage.getItem(legacyKey) &&
          localStorage.getItem(revocationKey(legacy.tripId, legacy.uid)) !== 'true' &&
          localStorage.getItem(`houni_revoked_trip_${legacy.tripId}`) !== 'true') {
        localStorage.setItem(legacyKey, JSON.stringify(legacy));
      }
    }
    if (tripId === '0000' || legacy?.tripId !== '0000') {
      localStorage.setItem('houni_verified_trip_auth', value);
    }
    localStorage.removeItem(`houni_revoked_trip_${tripId}`);
  } catch { }
}

/** Server-confirmed denial, not a network timeout. Invalidate this one account
 * and journey without erasing any itinerary, queue, documents or other proof. */
export function invalidateVerifiedTripAuth(tripId: string, uid: string): void {
  if (typeof window === 'undefined' || tripId === '0000' || !tripId || !uid) return;
  try {
    // Write the denial first so even an interrupted cleanup cannot grant access.
    localStorage.setItem(revocationKey(tripId, uid), 'true');
    localStorage.removeItem(verificationKey(tripId, uid));
    const legacy = parseVerification(localStorage.getItem('houni_verified_trip_auth'));
    if (legacy?.tripId === tripId && legacy.uid === uid) localStorage.removeItem('houni_verified_trip_auth');
  } catch { }
}

export function revokeTripAuth(tripId: string): void {
  if (typeof window === 'undefined') return;
  try {
    const uid = auth?.currentUser?.uid;
    if (tripId !== '0000' && uid) invalidateVerifiedTripAuth(tripId, uid);
    else {
      const legacy = parseVerification(localStorage.getItem('houni_verified_trip_auth'));
      if (tripId === '0000' || legacy?.tripId === tripId) localStorage.removeItem('houni_verified_trip_auth');
      localStorage.setItem(`houni_revoked_trip_${tripId}`, 'true');
    }
    if ((getTripConfig()?.id || '0000') === tripId) {
      localStorage.setItem('houni_device_role', 'viewer');
      localStorage.setItem('app_device_role', 'viewer');
      setAuthoritativeCloudRole('viewer');
    }
    window.dispatchEvent(new CustomEvent('houni_trip_auth_revoked', { detail: { tripId } }));
  } catch { }
}

export function isTripAuthRevoked(tripId: string): boolean {
  if (typeof window === 'undefined') return false;
  const currentUid = auth?.currentUser?.uid;
  try {
    if (tripId !== '0000' && currentUid && localStorage.getItem(revocationKey(tripId, currentUid)) === 'true') return true;
  } catch {}
  // Se il backend cloud conferma owner o copilota, l'autorizzazione NON è revocata
  if ((authoritativeCloudRole === 'owner' || authoritativeCloudRole === 'copilota') && hasMatchingEditorIdentity(tripId)) {
    try {
      localStorage.removeItem(`houni_revoked_trip_${tripId}`);
    } catch {}
    return false;
  }
  // Se è presente una verifica locale valida per l'utente attivo non anonimo, ripulisce la revoca
  const verified = getVerifiedTripAuth(tripId);
  const user = auth?.currentUser;
  if (verified && user && !user.isAnonymous && verified.uid === user.uid && ['owner', 'copilota'].includes(verified.role)) {
    try {
      localStorage.removeItem(`houni_revoked_trip_${tripId}`);
    } catch {}
    return false;
  }
  try {
    return localStorage.getItem(`houni_revoked_trip_${tripId}`) === 'true';
  } catch {
    return false;
  }
}

export function isCloudAuthorized(targetTripId?: string): boolean {
  if (import.meta.env.DEV) {
    const sim = getSimulatedRole();
    if (sim === 'owner' || sim === 'copilota') return true;
    if (sim === 'viewer') return false;
  }
  const user = auth?.currentUser;
  const tripId = targetTripId || getTripConfig()?.id || '0000';
  return Boolean(user && !user.isAnonymous && authorizedIdentity?.uid === user.uid &&
    authorizedIdentity?.tripId === tripId && !isTripAuthRevoked(tripId) &&
    (typeof navigator === 'undefined' || navigator.onLine) &&
    (authoritativeCloudRole === 'owner' || authoritativeCloudRole === 'copilota'));
}

/**
 * Determina se il dispositivo ha i permessi per mutare e salvare dati in locale (IndexedDB / HounigoLocalQueueDB).
 * Distingue la preservazione delle modifiche locali dall'accesso a credenziali private cloud.
 */
/** Local access only: previous server verification never grants cloud writes. */
export function getAuthorizedLocalEditorRole(tripId: string | null, uid: string | null): 'owner' | 'copilota' | null {
  if (!tripId || !uid || auth?.currentUser?.uid !== uid || auth.currentUser.isAnonymous
    || isTripAuthRevoked(tripId)) return null;
  if (authoritativeCloudRole === 'owner' || authoritativeCloudRole === 'copilota') {
    return authorizedIdentity?.uid === uid && authorizedIdentity.tripId === tripId ? authoritativeCloudRole : null;
  }
  const isOfflineState = authoritativeCloudRole === 'offline' ||
    (authoritativeCloudRole === 'checking' && typeof navigator !== 'undefined' && !navigator.onLine);
  if (!isOfflineState || typeof navigator === 'undefined' || navigator.onLine) return null;
  const verified = getVerifiedTripAuth(tripId);
  return verified?.uid === uid && ['owner', 'copilota'].includes(verified.role) ? verified.role : null;
}

function isLocalWorkspaceConfig(config: ReturnType<typeof getTripConfig>, tripId: string): boolean {
  return tripId !== '0000' && tripId !== 'default' && !config?.ownerUid &&
    (tripId.startsWith('demo_') || tripId.startsWith('local_') ||
      Boolean((config as any)?.isLocalDemo) || Boolean((config as any)?.isLocalOnly));
}

/** The cached "authenticated device" flag is navigation state, not permission
 * to render another account's private workspace. Local-only demos and the
 * historical 0000 travel recovery are separate, intentional paths. */
export function canOpenTripWorkspace(tripId: string): boolean {
  if (!tripId) return false;
  const config = getTripConfig();
  if (tripId === '0000') return true;
  if (config?.id !== tripId) return false;
  if (import.meta.env.DEV && getSimulatedRole()) return true;
  if (isLocalWorkspaceConfig(config, tripId)) return true;
  // Online: wait for a current server-confirmed role. Offline: only a
  // previously verified grant with the exact current UID can open the cache.
  return Boolean(getAuthorizedLocalEditorRole(tripId, auth?.currentUser?.uid || null));
}

export function canMutateLocally(targetTripId?: string): boolean {
  if (import.meta.env.DEV) {
    const sim = getSimulatedRole();
    if (sim === 'owner' || sim === 'copilota') return true;
    if (sim === 'viewer') return false;
  }
  const config = getTripConfig();
  const currentTripId = config?.id || '0000';
  // Rifiuta mutazioni indirizzate a un viaggio diverso da quello attualmente attivo
  if (targetTripId && targetTripId !== currentTripId) {
    return false;
  }
  if (isTripAuthRevoked(currentTripId)) {
    return false;
  }
  // Se il backend Cloud conferma esplicitamente il ruolo Viewer, le modifiche sono disabilitate
  if (authoritativeCloudRole === 'viewer') {
    return false;
  }
  // Se il backend Cloud conferma Owner o Copilota, modifiche consentite
  if (authoritativeCloudRole === 'owner' || authoritativeCloudRole === 'copilota') {
    return hasMatchingEditorIdentity(currentTripId);
  }
  // Membri precedentemente verificati e non revocati (offline, in verifica o transitori):
  // richiede tassativamente un utente autenticato non anonimo con lo stesso UID e per lo stesso viaggio.
  // Nel transitorio di avvio (checking o offline), se il dispositivo dispone di verifica valida,
  // consente l'accesso locale in attesa del completamento del restore auth asincrono.
  if (!isTripAuthRevoked(currentTripId)) {
    const verified = getVerifiedTripAuth(currentTripId);
    if (verified &&
      verified.tripId === currentTripId &&
      (verified.role === 'owner' || verified.role === 'copilota') &&
      !isTripAuthRevoked(currentTripId)) {
      const user = auth?.currentUser;
      if (user && !user.isAnonymous) {
        if (verified.uid === user.uid) {
          return true;
        }
      } else if (!user && currentTripId === '0000' && (authoritativeCloudRole === 'checking' || authoritativeCloudRole === 'offline')) {
        return true;
      }
    }
  }

  // The explicitly local demo is never a cloud workspace.
  const isExplicitLocalDemoTrip = isLocalWorkspaceConfig(config, currentTripId);

  if (isExplicitLocalDemoTrip) {
    const localRole = getLocalDeviceRole();
    return localRole === 'guida' || localRole === 'copilota';
  }

  // Per tutti i viaggi condivisi (incluso tassativamente '0000') e viaggi cloud:
  // nessun permesso di modifica accordato sulla base del solo ruolo locale
  return false;
}

/**
 * Controllo di guardia per scritture locali/remote:
 * Blocca le mutazioni se l'identità non è autorizzata o risulta revocata.
 */
export function assertCanMutate(entity: string): void {
  // In ambiente Node di migrazione/script senza window e in stato checking, non bloccare
  if (typeof window === 'undefined' && authoritativeCloudRole === 'checking') {
    return;
  }
  if (!canMutateLocally()) {
    throw new Error(`Operazione su "${entity}" bloccata: identità cloud non autorizzata o revocata (stato: ${authoritativeCloudRole}).`);
  }
}

export interface AuthIdentityState {
  // Autenticazione Firebase
  currentUser: User | null;
  currentUid: string | null;
  shortUid: string;
  email: string | null;
  isAnonymous: boolean;

  // Dati del Viaggio
  tripId: string;
  ownerName: string;
  ownerUid: string | null;
  shortOwnerUid: string;
  isOwnerUidVerified: boolean;

  // Ruoli
  cloudRole: CloudRole;
  deviceRole: DeviceRole;
  isCloudAuthorized: boolean;

  // Discrepanza tra cloud reale e localStorage locale
  hasDiscrepancy: boolean;
  discrepancyMessage: string | null;

  // Simulatore Dev
  isSimulated: boolean;
  simulatedRole: SimulatedRole;
  setSimulatedRole: (role: SimulatedRole) => void;
}

export function getLocalDeviceRole(): DeviceRole {
  if (typeof window === 'undefined') return 'viewer';
  try {
    const role = (localStorage.getItem('houni_device_role') || localStorage.getItem('app_device_role')) as DeviceRole | null;
    if (role === 'guida' || role === 'copilota' || role === 'viewer') {
      return role;
    }
    return 'viewer';
  } catch {
    return 'viewer';
  }
}

export function useAuthIdentity(): AuthIdentityState {
  const [currentUser, setCurrentUser] = useState<User | null>(auth?.currentUser || null);
  const [cloudRole, setCloudRole] = useState<CloudRole>('checking');
  const [deviceRole, setDeviceRole] = useState<DeviceRole>(() => getLocalDeviceRole());
  const [simulatedRole, setSimRole] = useState<SimulatedRole>(() => getSimulatedRole());

  const [authoritativeOwnerUid, setAuthoritativeOwnerUid] = useState<string | null>(null);
  const [authoritativeOwnerName, setAuthoritativeOwnerName] = useState<string | null>(null);
  const [activeConfig, setActiveConfig] = useState(() => getTripConfig());

  const config = activeConfig || getTripConfig();
  const tripId = config?.id || '0000';

  // Listener Trip Config Change. Metadata and unrelated storage events for
  // the same trip must not cancel an in-flight membership check.
  useEffect(() => {
    const observeTrip = (next: ReturnType<typeof getTripConfig>) => {
      const nextId = next?.id || '0000';
      if (lastObservedTripId !== nextId) {
        lastObservedTripId = nextId;
        resetRoleVerification();
      }
    };
    observeTrip(getTripConfig());
    const handleConfig = () => {
      const next = getTripConfig();
      observeTrip(next);
      setActiveConfig(next);
    };
    window.addEventListener('trip_config_changed', handleConfig);
    window.addEventListener('storage', handleConfig);
    return () => {
      window.removeEventListener('trip_config_changed', handleConfig);
      window.removeEventListener('storage', handleConfig);
    };
  }, []);

  // ownerName: usa il dato autorevole, la configurazione locale o un ruolo generico
  const ownerName = authoritativeOwnerName || config?.ownerName || (tripId === '0000' ? 'Owner' : 'Non specificato');

  // ownerUid: proviene prioritariamente dal documento remoto Firestore attendibile
  const ownerUid = authoritativeOwnerUid || config?.ownerUid || null;
  const isOwnerUidVerified = !!authoritativeOwnerUid;

  const shortUid = currentUser?.uid
    ? `${currentUser.uid.slice(0, 4)}...${currentUser.uid.slice(-4)}`
    : 'Non connesso';

  const shortOwnerUid = ownerUid
    ? `${ownerUid.slice(0, 4)}...${ownerUid.slice(-4)}`
    : isOwnerUidVerified ? 'Non impostato' : 'Non verificato';

  // Listener Auth
  useEffect(() => {
    if (!auth) {
      setCloudRole('offline');
      return;
    }
    const unsub = onAuthStateChanged(auth, user => {
      const nextAuthKey = user ? `${user.uid}:${Boolean(user.isAnonymous)}` : 'none';
      if (lastObservedAuthKey !== nextAuthKey) {
        lastObservedAuthKey = nextAuthKey;
        resetRoleVerification();
        setAuthoritativeCloudRole('checking');
      }
      setCurrentUser(prev => {
        const prevKey = prev ? `${prev.uid}:${Boolean(prev.isAnonymous)}` : 'none';
        return prevKey === nextAuthKey ? prev : user;
      });
    });
    return () => unsub();
  }, []);

  // Listener Ruolo Dispositivo Locale
  useEffect(() => {
    const handleRoleChanged = (e: Event) => {
      const customEvent = e as CustomEvent<{ role: DeviceRole }>;
      if (customEvent.detail?.role) {
        setDeviceRole(customEvent.detail.role);
      } else {
        setDeviceRole(getLocalDeviceRole());
      }
    };
    window.addEventListener('device_role_changed', handleRoleChanged);
    return () => window.removeEventListener('device_role_changed', handleRoleChanged);
  }, []);

  // Listener Simulazione Dev
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const handleSimChanged = (e: Event) => {
      const customEvent = e as CustomEvent<{ role: SimulatedRole }>;
      setSimRole(customEvent.detail?.role ?? getSimulatedRole());
    };
    window.addEventListener('houni_simulated_role_changed', handleSimChanged);
    return () => window.removeEventListener('houni_simulated_role_changed', handleSimChanged);
  }, []);

  // Verifica Cloud Role da Firestore attendibile
  useEffect(() => {
    let isMounted = true;

    const stillCurrentTrip = () => (getTripConfig()?.id || '0000') === tripId;
    function updateRole(newRole: CloudRole) {
      if (!isMounted || !stillCurrentTrip()) return;
      setCloudRole(newRole);
      setAuthoritativeCloudRole(newRole);
    }

    async function verifyCloudRole(forceRefresh = false) {
      // 1. Controllo offline immediato
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        updateRole('offline');
        return;
      }

      // Attendi che Firebase Auth sia pronto prima di prendere decisioni definitive
      if (auth && typeof (auth as any).authStateReady === 'function') {
        try {
          await (auth as any).authStateReady();
        } catch { }
      }
      if (!isMounted || !stillCurrentTrip()) return;
      const activeUser = auth?.currentUser;
      // 2. Utente non autenticato -> sessione non verificata sul backend Cloud
      if (!activeUser) {
        updateRole('unverified');
        return;
      }
      // Se l'utente è anonimo e non ha alcuna corrispondenza come creatore/membro verificato del viaggio, è un ospite non verificato
      if ((activeUser as any).isAnonymous) {
        const verified = getVerifiedTripAuth(tripId);
        const isCandidate = (config?.ownerUid && config.ownerUid === activeUser.uid) || (verified && verified.uid === activeUser.uid);
        if (!isCandidate) {
          updateRole('unverified');
          return;
        }
      }

      // I privilegi globali sono verificati esclusivamente dalle Firestore Rules
      // tramite /system_admins/{uid} o custom claim: mai dall'indirizzo e-mail client.
      const isAdmin = false;

      if (!db || !tripId) {
        updateRole(isAdmin ? 'admin' : 'unverified');
        return;
      }

      const verifyKey = `${activeUser.uid}:${tripId}`;
      const now = Date.now();
      if (!forceRefresh && cachedRoleResult && cachedRoleResult.key === verifyKey && now - cachedRoleResult.timestamp < CLOUD_ROLE_CACHE_TTL_MS) {
        if (isMounted && stillCurrentTrip() && auth?.currentUser?.uid === activeUser.uid) {
          if (cachedRoleResult.ownerUid) setAuthoritativeOwnerUid(cachedRoleResult.ownerUid);
          if (cachedRoleResult.ownerName) setAuthoritativeOwnerName(cachedRoleResult.ownerName);
          updateRole(cachedRoleResult.role);
        }
        return;
      }

      let verificationEpoch = authorizationLookupEpoch;
      const stillCurrentRequest = () => authorizationLookupEpoch === verificationEpoch &&
        stillCurrentTrip() && auth?.currentUser?.uid === activeUser.uid;

      try {
        // Evita di far oscillare il ruolo già risolto tornando a 'checking' su altri mount
        if (
          authoritativeCloudRole === 'checking' ||
          authoritativeCloudRole === 'unverified' ||
          authoritativeCloudRole === 'offline' ||
          cachedRoleResult?.key !== verifyKey
        ) {
          updateRole('checking');
        }

        if (!inFlightRoleVerification || inFlightRoleVerification.key !== verifyKey) {
          verificationEpoch = ++authorizationLookupEpoch;
          const firestoreDb = db;
          const runCheck = async (): Promise<CachedCloudRoleResult> => {
            const tripRef = doc(firestoreDb, 'trips', tripId);
            const readTripDoc = tripId === '0000' ? getDoc : getDocFromServer;
            const tripSnap = await readTripDoc(tripRef);

            if (!tripSnap.exists()) {
              if (stillCurrentRequest()) invalidateVerifiedTripAuth(tripId, activeUser.uid);
              return { key: verifyKey, role: isAdmin ? 'admin' : 'unverified', ownerUid: null, timestamp: Date.now() };
            }

            if (!stillCurrentRequest()) {
              return { key: verifyKey, role: 'unverified', ownerUid: null, timestamp: Date.now() };
            }

            const tripData = tripSnap.data();
            const remoteOwnerUid = tripData?.ownerUid || tripData?.ownerId || null;
            const remoteOwnerName = tripData?.ownerName || (tripId === '0000' ? 'Owner' : undefined);

            if (remoteOwnerUid && activeUser.uid === remoteOwnerUid) {
              recordVerifiedTripAuth(tripId, activeUser.uid, 'owner');
              return { key: verifyKey, role: 'owner', ownerUid: remoteOwnerUid, ownerName: remoteOwnerName, timestamp: Date.now() };
            }

            const memRef = doc(firestoreDb, 'trips', tripId, 'members', activeUser.uid);
            let memSnap = null;
            try {
              memSnap = await readTripDoc(memRef);
            } catch (memErr) {
              console.warn('[useAuthIdentity] Errore lettura membro (transitorio):', memErr);
              if (tripId !== '0000' && (memErr as {code?: string})?.code === 'permission-denied' &&
                  stillCurrentRequest()) {
                invalidateVerifiedTripAuth(tripId, activeUser.uid);
                return { key: verifyKey, role: 'viewer', ownerUid: remoteOwnerUid, ownerName: remoteOwnerName, timestamp: Date.now() };
              }
              // NON interpretare errori temporanei come revoche definitive: mantieni offline
              return { key: verifyKey, role: 'offline', ownerUid: remoteOwnerUid, ownerName: remoteOwnerName, timestamp: Date.now() };
            }

            if (!stillCurrentRequest()) {
              return { key: verifyKey, role: 'unverified', ownerUid: remoteOwnerUid, ownerName: remoteOwnerName, timestamp: Date.now() };
            }
            if (memSnap?.exists() && ['owner', 'copilota'].includes(memSnap.data()?.role)) {
              const memRole: CloudRole = memSnap.data()?.role === 'owner' ? 'owner' : 'copilota';
              recordVerifiedTripAuth(tripId, activeUser.uid, memRole);
              return { key: verifyKey, role: memRole, ownerUid: remoteOwnerUid, ownerName: remoteOwnerName, timestamp: Date.now() };
            }

            if (isAdmin) {
              return { key: verifyKey, role: 'admin', ownerUid: remoteOwnerUid, ownerName: remoteOwnerName, timestamp: Date.now() };
            }

            invalidateVerifiedTripAuth(tripId, activeUser.uid);
            return { key: verifyKey, role: 'viewer', ownerUid: remoteOwnerUid, ownerName: remoteOwnerName, timestamp: Date.now() };
          };

          const sharedPromise = runCheck().then(
            (res) => {
              if (inFlightRoleVerification?.promise === sharedPromise) {
                if (stillCurrentRequest()) cachedRoleResult = res;
                inFlightRoleVerification = null;
              }
              return res;
            },
            (err) => {
              if (inFlightRoleVerification?.promise === sharedPromise) {
                inFlightRoleVerification = null;
              }
              throw err;
            }
          );
          inFlightRoleVerification = { key: verifyKey, promise: sharedPromise };
        }

        const result = await inFlightRoleVerification.promise;
        if (!isMounted || !stillCurrentRequest()) return;
        if (result.ownerUid) setAuthoritativeOwnerUid(result.ownerUid);
        if (result.ownerName) setAuthoritativeOwnerName(result.ownerName);
        updateRole(result.role);
      } catch (err: any) {
        if (!isMounted || !stillCurrentRequest()) return;
        console.warn('[useAuthIdentity] Errore lettura remota autorizzazioni:', err);
        if (tripId !== '0000' && err?.code === 'permission-denied' &&
            stillCurrentRequest()) {
          invalidateVerifiedTripAuth(tripId, activeUser.uid);
          updateRole('viewer');
          return;
        }
        const isOffline = (typeof navigator !== 'undefined' && !navigator.onLine) ||
          err?.code === 'unavailable' ||
          err?.code === 'failed-precondition' ||
          err?.name === 'FirebaseError';
        updateRole(isOffline ? 'offline' : (isAdmin ? 'admin' : 'offline'));
      }
    }

    verifyCloudRole(false);

    // Riascolta ritorno online
    const handleOnline = () => {
      cachedRoleResult = null;
      verifyCloudRole(true);
    };
    const handleOffline = () => {
      resetRoleVerification();
      updateRole('offline');
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      isMounted = false;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [currentUser?.uid, currentUser?.isAnonymous, tripId]);

  // Calcolo Discrepanza
  let hasDiscrepancy = false;
  let discrepancyMessage: string | null = null;

  if (cloudRole !== 'checking' && cloudRole !== 'unverified' && cloudRole !== 'offline') {
    if (deviceRole === 'guida' && cloudRole !== 'owner') {
      hasDiscrepancy = true;
      discrepancyMessage = "Dispositivo impostato su Guida (GPS), ma la sessione Cloud corrente non è l'Owner.";
    } else if (deviceRole === 'copilota' && cloudRole !== 'owner' && cloudRole !== 'copilota') {
      hasDiscrepancy = true;
      discrepancyMessage = "Dispositivo impostato su Copilota, ma la sessione Cloud non risulta tra i membri autorizzati.";
    }
  }

  const isCloudAuthorizedState = isCloudAuthorized();

  return {
    currentUser,
    currentUid: currentUser?.uid || null,
    shortUid,
    email: currentUser?.email || null,
    isAnonymous: currentUser?.isAnonymous ?? true,
    tripId,
    ownerName,
    ownerUid,
    shortOwnerUid,
    isOwnerUidVerified,
    cloudRole: (cloudRole === 'owner' || cloudRole === 'copilota') && !hasMatchingEditorIdentity(tripId) ? 'checking' : cloudRole,
    deviceRole,
    isCloudAuthorized: isCloudAuthorizedState,
    hasDiscrepancy,
    discrepancyMessage,
    isSimulated: !!simulatedRole,
    simulatedRole,
    setSimulatedRole
  };
}
