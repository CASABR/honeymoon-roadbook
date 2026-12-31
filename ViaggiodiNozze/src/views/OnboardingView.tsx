import { hasRecoverableCopilotAccount } from '../utils/copilotAccount';
import React, { useState, useEffect, useRef } from 'react';
import { saveTripConfig, normalizeTripConfig, getTripConfig } from '../utils/tripConfig';
import { storageService } from '../storage/storageService';
import { auth, db } from '../firebase';
import { signInAnonymously, type User } from 'firebase/auth';
import { withTimeout, rejectAfter } from '../utils/withTimeout';
import { createPrivateTrip, validateTripFields, clearPendingTripCreation } from '../services/tripCreationService';
import { persistDeviceSession } from '../utils/deviceSession';
import {
  fetchUserTripsReport,
  loginWithEmailPassword,
  loginWithGoogle,
  checkPendingRedirectResult,
  type UserTripSummary
} from '../services/accountService';
import {
  validateTripInvite,
  redeemTripInvite,
  verifyInviteMembership
} from '../services/tripInviteService';
import HounigoLogo from '../components/common/HounigoLogo';
import { isPublicTripEntry, isEmbeddedSocialBrowser, SOCIAL_BROWSER_HELP } from '../utils/socialEntry';
import { hounigoStoryLink } from '../utils/storyPostcard';

export type OnboardingMode =
  | 'select'
  | 'sample'
  | 'create'
  | 'join'
  | 'role'
  | 'ai'
  | 'account_login';

export default function OnboardingView({ onComplete, openAccountRecovery = false }: {
  onComplete?: (config: any, createdTrip?: boolean) => void;
  openAccountRecovery?: boolean;
}) {
  const [mode, setMode] = useState<OnboardingMode>(openAccountRecovery ? 'account_login' : 'select');
  const [sampleStop, setSampleStop] = useState<number | null>(null);
  const [samplePanel, setSamplePanel] = useState<'ticket' | 'expense' | null>(null);
  const [samplePaidStops, setSamplePaidStops] = useState<number[]>([]);
  const openSample = () => { setSampleStop(null); setSamplePanel(null); setSamplePaidStops([]); setMode('sample'); };
  const [tempConfig, setTempConfig] = useState<any>(null);
  const [savedLocalTrip] = useState<any>(() => (!openAccountRecovery && typeof localStorage !== 'undefined' ? getTripConfig() : null));
  const [tempRole, setTempRole] = useState<'guida' | 'copilota'>('guida');

  // Explicit destination for a future LIVE CTA. It carries no trip or guest data.
  const [directTripEntry] = useState(() => {
    if (openAccountRecovery || savedLocalTrip || typeof window === 'undefined') return false;
    const { search, hash } = window.location;
    return isPublicTripEntry(search, hash);
  });

  const [embeddedSocial] = useState(isEmbeddedSocialBrowser);
  const [socialLinkState, setSocialLinkState] = useState<'idle' | 'copied' | 'manual'>('idle');
  const copyPublicEntry = async () => {
    try {
      await navigator.clipboard.writeText(hounigoStoryLink());
      setSocialLinkState('copied');
    } catch { setSocialLinkState('manual'); }
  };

  // Create state
  const [title, setTitle] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [dateError, setDateError] = useState<string | null>(null);
  const creatingRef = useRef(false);
  const reopeningRef = useRef(false);

  // Join state & Cryptographic Invite State (P0-B)
  const [inviteCode, setInviteCode] = useState('');
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [inviteDetails, setInviteDetails] = useState<{
    tripId: string;
    tripTitle?: string;
    ownerName?: string;
    expiresAt?: number;
  } | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [isValidatingInvite, setIsValidatingInvite] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const p = new URLSearchParams(window.location.search);
    return Boolean(p.get('join') && p.get('token'));
  });

  // Multi-device account login state
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginProgressMsg, setLoginProgressMsg] = useState<string | null>(null);
  const [recoveredTrips, setRecoveredTrips] = useState<UserTripSummary[]>([]);
  const [isSearchingTrips, setIsSearchingTrips] = useState(false);
  const [tripLoadFailed, setTripLoadFailed] = useState(false);
  const [createAfterLookup, setCreateAfterLookup] = useState(false);
  const [authenticatedUser, setAuthenticatedUser] = useState<User | null>(null);
  const [manualTripId, setManualTripId] = useState('');
  const [copilotDisplayName, setCopilotDisplayName] = useState(() => auth?.currentUser?.displayName || '');
  const [activeAuthUser, setActiveAuthUser] = useState<User | null>(() => auth?.currentUser || null);

  const accountEpoch=useRef(0);
  const observedAccount=useRef(auth?.currentUser?.uid || null);
  const lookupEpoch=useRef(0);
  const accountIsCurrent=(uid:string,epoch:number)=>auth?.currentUser?.uid===uid&&accountEpoch.current===epoch;
  useEffect(() => {
    if (!auth) return;
    const unsub = auth.onAuthStateChanged((u: any) => {
      const nextUid=u?.uid||null;
      if(observedAccount.current!==nextUid){
        const hadAccount=Boolean(observedAccount.current);
        observedAccount.current=nextUid;
        accountEpoch.current++;
        lookupEpoch.current++;
        setAuthenticatedUser(null);setRecoveredTrips([]);setIsSearchingTrips(false);setTripLoadFailed(false);
        setManualTripId('');setLoginError(null);
        if(hadAccount){
          setTitle('');setStartDate('');setEndDate('');setDateError(null);
          setOwnerName(u?.displayName||u?.email?.split('@')[0]||'');
          setMode(previous=>previous==='create'?'account_login':previous);
        }
      }
      setActiveAuthUser(u);
      if(u?.displayName)setOwnerName(previous=>previous||u.displayName);
    });
    return () => {unsub();accountEpoch.current++;lookupEpoch.current++;};
  }, []);

  const [inviteEmailOpen, setInviteEmailOpen] = useState(false);
  const inviteAccountReady = hasRecoverableCopilotAccount(activeAuthUser);

  const executeJoin = async (codeToJoin: string, tokenOverride?: string | null, nameOverride?: string) => {
    const codeClean = codeToJoin.trim();
    if (!codeClean) return;
    const token = tokenOverride !== undefined ? tokenOverride : inviteToken;
    const cleanCopilotName = (nameOverride !== undefined ? nameOverride : copilotDisplayName).trim();

    setLoading(true);
    setInviteError(null);

    try {
      if (!auth) {
        throw new Error('Autenticazione Firebase non inizializzata.');
      }

      if (typeof (auth as any).authStateReady === 'function') {
        await (auth as any).authStateReady();
      }

      let user = auth.currentUser;
      if (!user && token && codeClean !== '0000') {
        throw new Error('Accedi con un account prima di accettare l’invito.');
      }
      if (!user) {
        const userCredential = await withTimeout(signInAnonymously(auth), 8000, undefined);
        if (!userCredential) {
          throw new Error('Autenticazione non disponibile.');
        }
        user = userCredential.user;
      }

      // Ordinary trips require server-confirmed Owner/Copilota membership.
      // A stale local snapshot or the root members array alone may be a read-only Viewer.
      if (db && codeClean !== '0000') {
        let membership = await verifyInviteMembership(codeClean, user);
        if (!membership && token) {
          if (!hasRecoverableCopilotAccount(user)) {
            throw new Error('Accedi con un account prima di accettare l’invito.');
          }
          const redeemRes = await redeemTripInvite(codeClean, token, user, cleanCopilotName);
          if (!redeemRes.success) throw new Error(redeemRes.error || 'Riscatto invito non riuscito.');
          membership = await verifyInviteMembership(codeClean, user);
        }
        if (!membership || auth.currentUser?.uid !== user.uid) {
          throw new Error('Accesso non confermato. Chiedi all’organizzatore un invito valido oppure riprova con il tuo account.');
        }
        const directTripData = membership.tripData;
        const config = normalizeTripConfig({
          id: codeClean,
          title: directTripData.title || 'Il nostro viaggio',
          startDate: directTripData.startDate || '',
          endDate: directTripData.endDate || '',
          ownerUid: directTripData.ownerUid || directTripData.ownerId || '',
          ownerName: directTripData.ownerName || ''
        });
        const role = membership.role === 'owner' ? 'guida' : 'copilota';
        setTempConfig(config);
        setTempRole(role);
        handleFinishOnboarding(undefined, config, role);
        return;
      }

      // Nessun token fornito: verifica se l'utente autenticato è GIÀ membro autorizzato
      const { doc, getDoc } = await import('firebase/firestore');
      const tripSnap = await getDoc(doc(db, 'trips', codeClean));
      if (!tripSnap.exists()) {
        throw new Error(`Nessun viaggio trovato con codice "${codeClean}".`);
      }
      const directTripData = tripSnap.data();
      const members = Array.isArray(directTripData.members) ? directTripData.members : [];
      const isAlreadyMember = members.includes(user.uid) || directTripData.ownerUid === user.uid;

      if (!isAlreadyMember) {
        throw new Error(
          'Per unirti a questo viaggio è necessario un link d’invito fornito dall’organizzatore. Chiedi all’organizzatore di condividere il link d’invito protetto.'
        );
      }

      const config = normalizeTripConfig({
        id: codeClean,
        title: directTripData.title || 'Il nostro viaggio',
        startDate: directTripData.startDate || '',
        endDate: directTripData.endDate || '',
        ownerUid: directTripData.ownerUid || '',
        ownerName: directTripData.ownerName || ''
      });

      setTempConfig(config);
      const assignedRole = (directTripData.ownerUid === user.uid) ? 'guida' : 'copilota';
      setTempRole(assignedRole);
      handleFinishOnboarding(undefined, config, assignedRole);
    } catch (err: any) {
      console.error('[Onboarding] Errore adesione viaggio:', err);
      setInviteError(err?.message || 'Impossibile verificare il viaggio.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // A clean LIVE “create your trip” link is an explicit new intent. An
    // abandoned invite must not silently take over its welcome screen.
    if (directTripEntry) {
      try {
        sessionStorage.removeItem('houni_pending_invite');
        if (sessionStorage.getItem('houni_pending_action') === 'accept_copilot_invite') {
          sessionStorage.removeItem('houni_pending_action');
        }
      } catch { /* Storage is optional for the welcome screen. */ }
    }
    // 1. Controllo eventuale esito di redirect OAuth Google (PWA Standalone o Safari)
    checkPendingRedirectResult().then(async (redirectRes) => {
      if (redirectRes.success && redirectRes.user && auth?.currentUser?.uid===redirectRes.user.uid) {
        let isCreateFlow = false;
        try {
          if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('houni_pending_action') === 'create_trip') {
            isCreateFlow = true;
            sessionStorage.removeItem('houni_pending_action');
          }
        } catch {}

        let isInviteFlow = false;
        try {
          isInviteFlow = sessionStorage.getItem('houni_pending_action') === 'accept_copilot_invite';
          if (isInviteFlow) sessionStorage.removeItem('houni_pending_action');
        } catch {}
        if (isInviteFlow) {
          setActiveAuthUser(redirectRes.user);
          setCopilotDisplayName((prev: string) => prev || redirectRes.user?.displayName || '');
          setMode('join');
          return;
        }
        if (isCreateFlow) {
          const user = redirectRes.user;
          setActiveAuthUser(user);
          setAuthenticatedUser(user);
          setOwnerName(user.displayName || user.email?.split('@')[0] || '');
          setMode('account_login');
          await inspectUserTrips(user, true);
        } else {
          setMode('account_login');
          await inspectUserTrips(redirectRes.user);
        }
      } else if (redirectRes.error) {
        setLoginError(redirectRes.error);
      }
    }).catch(() => {});

    // 2. Lettura parametri invito URL o ripristino da sessionStorage per flussi OAuth
    const urlParams = new URLSearchParams(window.location.search);
    let joinCode = urlParams.get('join');
    let tokenParam = urlParams.get('token');
    let roleParam = urlParams.get('role');

    if (joinCode) {
      try {
        sessionStorage.setItem('houni_pending_invite', JSON.stringify({
          joinCode,
          tokenParam: tokenParam || null,
          roleParam: roleParam || null
        }));
      } catch {}
    } else if (typeof sessionStorage !== 'undefined') {
      try {
        const stored = sessionStorage.getItem('houni_pending_invite');
        if (stored) {
          const parsed = JSON.parse(stored);
          if (parsed?.joinCode) {
            joinCode = parsed.joinCode;
            tokenParam = parsed.tokenParam || null;
            roleParam = parsed.roleParam || null;
          }
        }
      } catch {}
    }

    // A generic invite never confers a role by URL. Verify membership/invite first.
    if (joinCode === '0000' && (roleParam === 'copilota' || roleParam === 'guida' || roleParam === 'viewer')) {
      setTempRole(roleParam as any);
      storageService.setDeviceRole(roleParam as any);
    }

    if (joinCode) {
      setInviteCode(joinCode);
      setMode('join');

      if (tokenParam) {
        setInviteToken(tokenParam);
        setIsValidatingInvite(true);
        validateTripInvite(joinCode, tokenParam).then(async (res) => {
          if (res.valid) {
            setInviteDetails({
              tripId: joinCode,
              tripTitle: res.tripTitle,
              ownerName: res.ownerName,
              expiresAt: res.expiresAt
            });
            if (res.isAlreadyMember) {
              await executeJoin(joinCode, tokenParam);
            }
          } else {
            setInviteError(res.error || 'Invito non valido o scaduto.');
          }
        }).catch(err => {
          setInviteError(err?.message || 'Errore convalida invito.');
        }).finally(() => {
          setIsValidatingInvite(false);
        });
      }
    }

    if (urlParams.get('join') || urlParams.get('role') || urlParams.get('token')) {
      // Pulisce l'URL mantenendo i dati nello stato del componente e in sessionStorage
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, []);

  const handleGoogleLoginForCreate = async () => {
    setLoginError(null);
    setLoading(true);
    setLoginProgressMsg('Connessione a Google…');
    if (typeof sessionStorage !== 'undefined') {
      try {
        sessionStorage.setItem('houni_pending_action', 'create_trip');
      } catch {}
    }
    try {
      const res = await loginWithGoogle((stage) => setLoginProgressMsg(stage));
      if (!res.success || !res.user) {
        if (res.code === 'auth/redirect-started') {
          setLoading(true);
          setLoginProgressMsg('Reindirizzamento verso Google…');
          return;
        }
        try{if(sessionStorage.getItem('houni_pending_action')==='create_trip')sessionStorage.removeItem('houni_pending_action');}catch{}
        setLoading(false);
        setLoginProgressMsg(null);
        setLoginError(res.error || 'Accesso Google non completato.');
        return;
      }
      if (typeof sessionStorage !== 'undefined') {
        try {
          sessionStorage.removeItem('houni_pending_action');
        } catch {}
      }
      if(auth?.currentUser?.uid!==res.user.uid)throw Error('L’account è cambiato. Accedi di nuovo.');
      setActiveAuthUser(res.user);
      setAuthenticatedUser(res.user);
      if (res.user.displayName) {
        setOwnerName(res.user.displayName);
      } else if (res.user.email) {
        setOwnerName(res.user.email.split('@')[0]);
      }

      setLoading(false);
      setLoginProgressMsg(null);
      setMode('account_login');
      await inspectUserTrips(res.user, true);
    } catch (err: any) {
      try{if(sessionStorage.getItem('houni_pending_action')==='create_trip')sessionStorage.removeItem('houni_pending_action');}catch{}
      setLoading(false);
      setLoginProgressMsg(null);
      setLoginError(err?.message || 'Accesso con Google non riuscito. Riprova.');
    }
  };

  const handleStartCreateTrip = async () => {
    setLoginError(null);
    setDateError(null);
    if (embeddedSocial && (!activeAuthUser || activeAuthUser.isAnonymous)) {
      if (directTripEntry) await copyPublicEntry();
      else setLoginError(SOCIAL_BROWSER_HELP);
      return;
    }
    if (!activeAuthUser || activeAuthUser.isAnonymous) {
      await handleGoogleLoginForCreate();
    } else {
      setMode('account_login');
      await inspectUserTrips(activeAuthUser, true);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingRef.current) return;
    setDateError(null);
    const intendedUid=authenticatedUser?.uid||activeAuthUser?.uid;
    const epoch=accountEpoch.current;
    const fields = { title, ownerName, startDate, endDate };
    const invalid = validateTripFields(fields);
    if (invalid) { setDateError(invalid); return; }
    creatingRef.current = true;
    setLoading(true);
    try {
      if (typeof auth?.authStateReady === 'function') {
        await rejectAfter(auth.authStateReady(), 6000, 'Accesso non disponibile.');
      }
      const user = auth?.currentUser;
      if (!user || user.isAnonymous || !intendedUid || !accountIsCurrent(intendedUid,epoch) || user.uid!==intendedUid) {
        setLoginError('Accedi di nuovo con Google per salvare il tuo viaggio.');
        setMode('select');
        return;
      }
      const config = await createPrivateTrip(user.uid, fields);
      if(!accountIsCurrent(user.uid,epoch))throw Error('Account cambiato. Accedi di nuovo.');
      handleFinishOnboarding(undefined, config, 'guida', true);
    } catch (cloudErr) {
      console.error('[Onboarding] Creazione viaggio non confermata:', cloudErr);
      if(intendedUid&&accountIsCurrent(intendedUid,epoch))setDateError('Salvataggio non confermato. I campi sono ancora qui: controlla la connessione e riprova. Il viaggio non verrà duplicato.');
    } finally {
      creatingRef.current = false;
      setLoading(false);
    }
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteCode.trim()) return;
    await executeJoin(inviteCode.trim());
  };

  // Login con Account Esistente (Multi-Dispositivo)
  const handleEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setLoading(true);
    const res = await loginWithEmailPassword(loginEmail, loginPassword);
    setLoading(false);
    if (!res.success || !res.user) {
      setLoginError(res.error || 'Credenziali non valide.');
      return;
    }
    setMode('account_login');
    await inspectUserTrips(res.user);
  };

  const handleGoogleLogin = async () => {
    setLoginError(null);
    setLoading(true);
    setLoginProgressMsg('Connessione al servizio Google…');
    try {
      const res = await loginWithGoogle((stage) => setLoginProgressMsg(stage));
      if (!res.success || !res.user) {
        if (res.code === 'auth/redirect-started') {
          setLoading(true);
          setLoginProgressMsg('Reindirizzamento verso Google…');
          return;
        }
        setLoading(false);
        setLoginProgressMsg(null);
        setLoginError(res.error || 'Accesso Google non completato.');
        return;
      }
      setLoginProgressMsg('Caricamento viaggi autorizzati…');
      setLoading(false);
      setMode('account_login');
      await inspectUserTrips(res.user);
    } finally {
      setLoading(false);
      setLoginProgressMsg(null);
    }
  };

  const inspectUserTrips = async (user: User, createIfEmpty = false) => {
    if(auth?.currentUser?.uid!==user.uid||user.isAnonymous)return;
    // Popup completion may arrive before the first auth observer callback.
    // Bind this lookup to the returned live account before waiting for Firestore.
    if(observedAccount.current!==user.uid){observedAccount.current=user.uid;accountEpoch.current++;setTitle('');setStartDate('');setEndDate('');setOwnerName(user.displayName||user.email?.split('@')[0]||'');}
    const epoch=accountEpoch.current, request=++lookupEpoch.current;
    const current=()=>accountIsCurrent(user.uid,epoch)&&lookupEpoch.current===request;
    setActiveAuthUser(user);
    setAuthenticatedUser(user);
    setRecoveredTrips([]);
    setCreateAfterLookup(createIfEmpty);
    setLoginError(null);
    setIsSearchingTrips(true);
    setTripLoadFailed(false);
    try {
      const report = await rejectAfter(fetchUserTripsReport(user.uid), 16000, 'Tempo di attesa esaurito.');
      if(!current())return;
      const editableTrips=report.trips.filter(trip=>trip.role==='owner'||trip.role==='copilota');
      setRecoveredTrips(editableTrips);
      for (const trip of editableTrips) clearPendingTripCreation(user.uid, trip.id);
      if (report.failedIndexedTripIds.length > 0) {
        setLoginError('Non è stato possibile verificare tutti i tuoi viaggi. Controlla la connessione e tocca Riprova.');
        setTripLoadFailed(true);
      } else if (createIfEmpty && editableTrips.length === 0) {
        // Only a completed lookup may conclude that this is a first trip.
        setMode('create');
      }
    } catch (err) {
      if(!current())return;
      console.warn('[Onboarding] Errore recupero viaggi utente:', err);
      setRecoveredTrips([]);
      setTripLoadFailed(true);
      setLoginError('Impossibile caricare l’elenco dei viaggi. Controlla la connessione e tocca Riprova.');
    } finally {
      if(current())setIsSearchingTrips(false);
    }
  };

  const handleManualTripConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanId = manualTripId.trim();
    if (!cleanId || !authenticatedUser) return;
    const uid=authenticatedUser.uid, epoch=accountEpoch.current;
    if(!accountIsCurrent(uid,epoch))return;
    setLoading(true);
    setLoginError(null);
    try {
      if (cleanId !== '0000') {
        const membership = await verifyInviteMembership(cleanId, authenticatedUser);
        if (!membership || !accountIsCurrent(uid,epoch)) {
          setLoginError('Questo account non risulta tra gli organizzatori autorizzati di questo viaggio.');
          return;
        }
        const data = membership.tripData;
        await selectRecoveredTrip({ id: cleanId, title: data.title || 'Il nostro viaggio',
          startDate: data.startDate, endDate: data.endDate,
          ownerUid: data.ownerUid || data.ownerId, ownerName: data.ownerName,
          isOwner: membership.role === 'owner', role: membership.role });
        return;
      }
      const { doc, getDoc } = await import('firebase/firestore');
      const tripSnap = await getDoc(doc(db, 'trips', cleanId));
      if(!accountIsCurrent(uid,epoch))return;
      if (!tripSnap.exists()) {
        setLoginError(`Nessun viaggio trovato con ID "${cleanId}".`);
        setLoading(false);
        return;
      }
      const data = tripSnap.data();
      const isOwner = data?.ownerUid === authenticatedUser.uid;
      const members = Array.isArray(data?.members) ? data.members : [];
      const isMember = members.includes(authenticatedUser.uid) || isOwner;
      if (!isMember) {
        setLoginError(`Questo account (${authenticatedUser.email}) non risulta tra i partecipanti autorizzati del viaggio "${cleanId}".`);
        setLoading(false);
        return;
      }
      await selectRecoveredTrip({
        id: cleanId,
        title: data?.title || 'Il nostro viaggio',
        startDate: data?.startDate,
        endDate: data?.endDate,
        ownerUid: data?.ownerUid,
        ownerName: data?.ownerName,
        isOwner,
        role: isOwner ? 'owner' : 'copilota'
      });
    } catch (err: any) {
      console.warn('[Onboarding] Errore verifica viaggio manuale:', err);
      setLoginError(`Impossibile accedere al viaggio "${cleanId}" (Permission Denied). Assicurati che l'account sia autorizzato.`);
    } finally {
      setLoading(false);
    }
  };

  const selectRecoveredTrip = async (trip: UserTripSummary) => {
    if (reopeningRef.current) return;
    reopeningRef.current = true;
    const uid=authenticatedUser?.uid||activeAuthUser?.uid;
    const epoch=accountEpoch.current;
    setLoginError(null);
    setLoading(true);
    try {
      if(!uid||!accountIsCurrent(uid,epoch)||trip.role==='viewer')throw Error('Accesso al viaggio non confermato.');
      if (trip.id !== '0000') {
        const user = auth?.currentUser;
        if (!user || (authenticatedUser && authenticatedUser.uid !== user.uid)) {
          throw Error('Accedi di nuovo con il tuo account.');
        }
        // The list may be stale if the owner revoked membership while it was open.
        const membership = await verifyInviteMembership(trip.id, user);
        if (!membership || !accountIsCurrent(uid,epoch)) {
          throw Error('Accesso al viaggio non confermato. Chiedi all’organizzatore un invito valido.');
        }
        const data = membership.tripData;
        trip = { ...trip, title: data.title || 'Viaggio', startDate: data.startDate, endDate: data.endDate,
          ownerUid: data.ownerUid || data.ownerId, ownerName: data.ownerName,
          isOwner: membership.role === 'owner', role: membership.role };
      }
      const config = normalizeTripConfig({
        id: trip.id,
        title: trip.title,
        startDate: trip.startDate || '',
        endDate: trip.endDate || '',
        ownerUid: trip.ownerUid || '',
        ownerName: trip.ownerName || ''
      });
      setTempConfig(config);
      setTempRole(trip.isOwner ? 'guida' : 'copilota');
      handleFinishOnboarding(undefined, config, trip.isOwner ? 'guida' : 'copilota');
    } catch (error: any) {
      setLoginError(error?.message || 'Impossibile verificare il viaggio. Riprova.');
    } finally {
      reopeningRef.current = false;
      setLoading(false);
    }
  };

  const handleFinishOnboarding = (
    aiAction?: 'gmail' | 'manual',
    finalConfig: any = tempConfig,
    finalRole: 'guida' | 'copilota' = tempRole,
    createdTrip = false
  ) => {
    const targetTripId = finalConfig?.id || '0000';
    persistDeviceSession(targetTripId, finalRole);

    import('../utils/tripConfig').then(({ addKnownTripId }) => {
      addKnownTripId(targetTripId);
    });

    const finishingUid = auth?.currentUser?.uid || null;
    import('../storage/storageService').then(({ storageService }) => {
      if ((auth?.currentUser?.uid || null) !== finishingUid || getTripConfig()?.id !== targetTripId) return;
      storageService.setDeviceRole(finalRole);
      storageService.ensureRefuels().catch(console.error);
    });
    saveTripConfig(finalConfig);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('houni_onboarding_completed_v1', 'true');
    }
    if (typeof sessionStorage !== 'undefined') {
      try { sessionStorage.removeItem('houni_pending_invite'); } catch {}
    }
    if (directTripEntry && typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (url.searchParams.get('inizia') === 'viaggio') {
        url.searchParams.delete('inizia');
        try { window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash); } catch { /* Routing succeeds even if Safari rejects a history update. */ }
      }
    }
    if (finalConfig?.ownerUid === auth?.currentUser?.uid) clearPendingTripCreation(finalConfig.ownerUid, targetTripId);
    if (onComplete) onComplete(finalConfig, createdTrip);

    if (aiAction) {
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('open_smart_insert', { detail: { mode: aiAction } }));
      }, 500);
    }
  };

  const needsGoogle = !activeAuthUser || activeAuthUser.isAnonymous;
  const createLabel = loading ? (loginProgressMsg || 'Un momento…') : directTripEntry && needsGoogle ? (embeddedSocial ? 'Copia link per Safari o Chrome' : 'Continua con Google') : 'Crea il tuo viaggio';
  const createFeedback = <>
    {(!activeAuthUser || activeAuthUser.isAnonymous) && <p className="text-xs leading-snug text-slate-600">Per creare e ritrovare il viaggio userai il tuo account Google.</p>}
    {loading && loginProgressMsg && <p role="status" className="text-sm text-slate-600">{loginProgressMsg}</p>}
    {loginError && <p role="alert" className="text-sm text-rose-700">{loginError}</p>}
  </>;

  const renderLayout = (children: React.ReactNode) => (
    <div
      className="app-onboarding-shell min-h-[100dvh] flex flex-col items-center justify-center relative overflow-x-clip font-sans"
      style={{
        background: '#F8F7F3',
        paddingTop: 'calc(var(--app-safe-top) + 1rem)',
        paddingRight: 'max(1rem, var(--app-safe-right))',
        paddingBottom: 'calc(var(--app-safe-bottom) + 1rem)',
        paddingLeft: 'max(1rem, var(--app-safe-left))',
      }}
    >
      <div
        className="absolute top-[-120px] left-[-100px] w-96 h-96 rounded-full opacity-15 blur-3xl pointer-events-none"
        style={{ background: 'radial-gradient(circle, #FF6B5F, transparent 70%)' }}
      />
      <div
        className="absolute bottom-[-100px] right-[-80px] w-96 h-96 rounded-full opacity-10 blur-3xl pointer-events-none"
        style={{ background: 'radial-gradient(circle, #172033, transparent 70%)' }}
      />
      <div className="relative z-10 w-full max-w-sm">
        {embeddedSocial && needsGoogle && (
          <aside data-testid="social-browser-help" className="mb-3 rounded-2xl border border-amber-200 bg-amber-50 px-3 py-3 text-sm text-slate-800">
            <p className="font-bold">Un piccolo passaggio prima di partire</p>
            <p className="mt-1 leading-snug">{SOCIAL_BROWSER_HELP}</p>
            {directTripEntry && <>
              <p role="status" className="mt-1 text-xs">{socialLinkState === 'copied' ? 'Link copiato. Apri Safari o Chrome e incollalo nella barra degli indirizzi.' : socialLinkState === 'manual' ? 'Copia il link qui sotto e incollalo in Safari o Chrome.' : 'Se non trovi l’opzione, puoi copiare il link qui sotto.'}</p>
              {socialLinkState === 'manual' && <input readOnly aria-label="Link pubblico HouniGo" className="mt-2 w-full min-w-0 rounded-lg border border-amber-300 bg-white p-2 text-xs" value={hounigoStoryLink()} onFocus={e => e.currentTarget.select()} />}
            </>}
          </aside>
        )}
        {children}
      </div>
      <footer className="relative z-10 mt-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] font-medium text-slate-500">
        <a
          href={`${import.meta.env.BASE_URL}info.html`}
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-[#172033] hover:underline"
        >
          Cos'è HOUNIGO
        </a>
        <span aria-hidden="true">·</span>
        <a
          href={`${import.meta.env.BASE_URL}privacy.html`}
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-[#172033] hover:underline"
        >
          Privacy Policy
        </a>
        <span aria-hidden="true">·</span>
        <a
          href={`${import.meta.env.BASE_URL}termini.html`}
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-[#172033] hover:underline"
        >
          Termini
        </a>
      </footer>
    </div>
  );

  // ─────────────────────────────────────────
  // ─────────────────────────────────────────
  // 1. SELECT MODE (Schermata Principale Editoriale Light)
  // ─────────────────────────────────────────
  if (mode === 'sample') {
    // Purely fictitious local preview. It never writes a trip, ticket, expense,
    // user identity, trip configuration or location to any store.
    const stops = [
      { name: 'Arrivo in stazione', time: '09:00', y: 73, x: 14, detail: 'Tutti gli orari e i biglietti nello stesso posto.', ticket: 'Treno · posto di esempio', price: 18 },
      { name: 'Visita al museo', time: '11:30', y: 52, x: 48, detail: 'Ingresso prenotato. Niente caccia al PDF nella chat.', ticket: 'Ingresso museo · esempio', price: 12 },
      { name: 'Pranzo in centro', time: '13:00', y: 27, x: 81, detail: 'Una pausa e poi via, senza fare i conti a mente.', ticket: null, price: 15 },
    ];
    const selected = sampleStop ?? 0;
    const stop = stops[selected];
    const isPaid = samplePaidStops.includes(selected);
    const paidTotal = stops.reduce((total, item, i) => total + (samplePaidStops.includes(i) ? item.price : 0), 0);
    const euro = (value: number) => value.toLocaleString('it-IT', { style: 'currency', currency: 'EUR' });
    const chooseStop = (index: number) => { setSampleStop(index); setSamplePanel(null); };
    return renderLayout(
      <div className="space-y-3 rounded-3xl border border-slate-200 bg-white p-4 text-[#172033]" data-testid="onboarding-example">
        <div className="flex items-center justify-between gap-2">
          <button type="button" onClick={() => setMode('select')} className="min-h-11 rounded-lg px-2 text-sm font-bold hover:bg-slate-100">← Indietro</button>
          <span className="rounded-full bg-[#FFF2EF] px-2.5 py-1 text-xs font-bold text-[#98372f]">Esempio inventato</span>
        </div>
        <div>
          <h1 className="text-xl font-black tracking-tight">Un giorno in città</h1>
          <p className="mt-1 text-sm leading-snug text-slate-600">Prova tappe, biglietti e spese. Non serve accedere.</p>
        </div>
        <div className="relative h-36 overflow-hidden rounded-xl border border-slate-200 bg-[#eaf0e9]" aria-label="Mappa illustrativa delle tappe">
          <svg viewBox="0 0 300 160" preserveAspectRatio="none" aria-hidden="true" className="absolute inset-0 h-full w-full">
            <path d="M56-10 97 70 149 108 121 163 89 161 97 126 36 101 14 29Z" fill="#c6e2e4" />
            <path d="M208-4 249 0 235 62 282 102 273 164 244 166 232 109 197 80Z" fill="#c6e2e4" />
            <path d="M42 117 Q88 126 144 83 T243 43" fill="none" stroke="#b53f37" strokeWidth="3" strokeDasharray="5 6" />
          </svg>
          {stops.map((item,index) => <button key={item.name} type="button" aria-label={item.name} aria-pressed={selected === index}
            className={'absolute grid h-11 w-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-white text-sm font-black text-white shadow ' + (selected === index ? 'bg-[#a63830]' : 'bg-[#172033]')}
            style={{top:item.y+'%',left:item.x+'%'}} onClick={() => chooseStop(index)}>{index+1}</button>)}
        </div>
        <section className="rounded-2xl border border-slate-200 p-3" aria-label="Tappa di esempio">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wide text-[#98372f]">Tappa {selected+1} di {stops.length}</span>
            <button type="button" onClick={() => chooseStop((selected+1)%stops.length)} className="min-h-11 rounded-lg px-1 text-xs font-bold underline underline-offset-2">{selected === stops.length-1 ? 'Ricomincia' : 'Tappa successiva →'}</button>
          </div>
          <p role="status" className="text-sm font-extrabold">{stop.time} · {stop.name}</p>
          <p className="mt-1 text-sm text-slate-600">{stop.detail}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {stop.ticket && <button type="button" aria-expanded={samplePanel==='ticket'} onClick={() => setSamplePanel(samplePanel==='ticket'?null:'ticket')} className="min-h-11 flex-1 rounded-xl border border-slate-300 px-2 text-xs font-bold">Mostra biglietto</button>}
            <button type="button" aria-expanded={samplePanel==='expense'} onClick={() => setSamplePanel(samplePanel==='expense'?null:'expense')} className="min-h-11 flex-1 rounded-xl border border-slate-300 px-2 text-xs font-bold">Spesa {euro(stop.price)}</button>
          </div>
          {samplePanel==='ticket' && stop.ticket && <div data-testid="sample-ticket" className="mt-2 rounded-xl border border-dashed border-slate-400 bg-slate-50 p-3">
            <p className="text-[10px] font-bold uppercase text-slate-500">Biglietto di esempio · non valido</p>
            <p className="mt-1 text-sm font-bold">{stop.ticket}</p>
            <p className="text-xs text-slate-600">Ore {stop.time} · dimostrazione, non prenotato</p>
          </div>}
          {samplePanel==='expense' && <div data-testid="sample-expense" className="mt-2 rounded-xl bg-slate-50 p-3">
            <div className="flex items-center justify-between gap-2"><p className="text-sm font-bold">{euro(stop.price)}</p><span role="status" className={isPaid?'text-xs font-bold text-emerald-700':'text-xs font-bold text-amber-800'}>{isPaid?'Pagata':'Da pagare'}</span></div>
            <button type="button" aria-pressed={isPaid} onClick={() => setSamplePaidStops(previous => previous.includes(selected) ? previous.filter(i=>i!==selected) : [...previous,selected])} className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-2 text-xs font-bold">{isPaid?'Annulla pagamento di prova':'Segna come pagata'}</button>
          </div>}
        </section>
        <div className="flex flex-wrap items-center justify-between gap-1 rounded-xl bg-[#F8F7F3] p-3 text-xs">
          <span>Budget dell’esempio · <strong>{euro(stops.reduce((sum,item)=>sum+item.price,0))}</strong></span>
          <span role="status" className="font-bold text-emerald-700">Pagato {euro(paidTotal)}</span>
        </div>
        <button type="button" onClick={() => void handleStartCreateTrip()} disabled={loading}
          className="min-h-12 w-full rounded-xl bg-[#172033] px-4 font-bold text-white disabled:opacity-50">{createLabel}</button>
        {createFeedback}
      </div>
    );
  }

  if (mode === 'select' && directTripEntry) {
    return renderLayout(
      <div className="space-y-4 rounded-3xl border border-slate-200 bg-white p-5 text-[#172033] shadow-lg shadow-slate-900/5 sm:p-7" data-testid="onboarding-from-live">
        <HounigoLogo variant="onLight" size="md" />
        <div>
          <h1 className="text-2xl font-black leading-tight tracking-tight">Organizza il tuo viaggio</h1>
          <p className="mt-2 text-sm leading-snug text-slate-700">Usa Google per salvarlo e ritrovarlo anche su un altro telefono.</p>
        </div>
        <div className="grid gap-1">
          <button type="button" onClick={() => void handleStartCreateTrip()} disabled={loading}
            className="min-h-12 rounded-xl bg-[#172033] px-4 font-bold text-white disabled:opacity-50">{createLabel}</button>
          <button type="button" onClick={openSample} disabled={loading}
            className="min-h-11 rounded-xl px-2 text-sm font-bold underline underline-offset-4 disabled:opacity-50">Guarda un esempio senza accedere</button>
        </div>
        {loading && loginProgressMsg && <p role="status" className="text-sm text-slate-600">{loginProgressMsg}</p>}
        {loginError && <p role="alert" className="text-sm text-rose-700">{loginError}</p>}
        <div className="flex flex-wrap gap-x-3 border-t border-slate-200 pt-1">
          <button type="button" onClick={() => {setMode('account_login');if(activeAuthUser&&!activeAuthUser.isAnonymous)void inspectUserTrips(activeAuthUser);}} disabled={loading} className="min-h-11 px-1 text-sm font-bold underline underline-offset-4 disabled:opacity-50">Ho già un viaggio</button>
          <button type="button" onClick={() => setMode('join')} disabled={loading} className="min-h-11 px-1 text-sm font-bold underline underline-offset-4 disabled:opacity-50">Ho un invito</button>
        </div>
      </div>
    );
  }

  if (mode === 'select') {
    return renderLayout(
      <div className="space-y-5 rounded-3xl border border-slate-200 bg-white p-5 text-[#172033] shadow-lg shadow-slate-900/5 sm:p-7">
        <div className="space-y-3">
          <HounigoLogo variant="onLight" size="md" />
          <h1 className="text-2xl font-black leading-tight tracking-tight">Il biglietto era nella mail. O nella chat di famiglia?</h1>
          <p className="text-base leading-snug text-slate-700">Tappe, orari e biglietti nello stesso posto.</p>
        </div>
        {savedLocalTrip && (savedLocalTrip.id === '0000' || (!savedLocalTrip.ownerUid &&
          (savedLocalTrip.id?.startsWith('local_') || savedLocalTrip.id?.startsWith('demo_') || savedLocalTrip.isLocalDemo || savedLocalTrip.isLocalOnly))) ? <button type="button" onClick={() => handleFinishOnboarding(undefined, savedLocalTrip, tempRole)}
          className="min-h-12 w-full rounded-xl bg-[#172033] px-4 text-base font-bold text-white">
          Continua il viaggio
        </button> : <button type="button" onClick={openSample}
          className="min-h-12 w-full rounded-xl bg-[#172033] px-4 text-base font-bold text-white">
          Guarda un viaggio di esempio
        </button>}
        <div className="flex flex-wrap gap-x-3 border-t border-slate-200 pt-1.5">
          <button type="button" onClick={() => {setMode('account_login');if(activeAuthUser&&!activeAuthUser.isAnonymous)void inspectUserTrips(activeAuthUser);}}
            className="min-h-11 rounded-lg px-1 text-sm font-bold underline underline-offset-4">Ho già un viaggio</button>
          <button type="button" onClick={() => setMode('join')}
            className="min-h-11 rounded-lg px-1 text-sm font-bold underline underline-offset-4">Ho un invito</button>
          <button type="button" onClick={() => void handleStartCreateTrip()} disabled={loading}
            className="min-h-11 rounded-lg px-1 text-sm font-bold underline underline-offset-4 disabled:opacity-50">{createLabel}</button>
          {activeAuthUser && !activeAuthUser.isAnonymous && <button type="button" onClick={async () => {
            if (auth) await auth.signOut();
            setActiveAuthUser(null);
          }} className="min-h-11 rounded-lg px-1 text-sm font-bold underline underline-offset-4">Esci</button>}
        </div>
        {createFeedback}
      </div>
    );
  }

  // ─────────────────────────────────────────
  // 2. CREATE MODE
  // ─────────────────────────────────────────
  if (mode === 'create') {
    return renderLayout(
      <div className="rounded-3xl border border-slate-200/90 bg-white shadow-xl shadow-slate-900/5 p-6 sm:p-7 space-y-6">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => { setDateError(null); setMode('select'); }}
            className="w-9 h-9 rounded-xl flex items-center justify-center text-slate-500 hover:text-[#172033] hover:bg-slate-100 transition-colors cursor-pointer"
          >
            ←
          </button>
          <div>
            <h2 className="text-xl font-extrabold text-[#172033] font-brand-title">
              {recoveredTrips && recoveredTrips.length > 0 ? 'Crea un nuovo viaggio' : 'Il tuo primo viaggio'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {recoveredTrips && recoveredTrips.length > 0 ? 'Imposta nome e date del roadbook' : 'Inserisci pochi dettagli per iniziare il tuo roadbook'}
            </p>
          </div>
        </div>

        <form onSubmit={handleCreate} className="space-y-4">
          {activeAuthUser?.email && (
            <p className="truncate text-xs text-slate-600">Salvi con <strong>{activeAuthUser.email}</strong></p>
          )}

          <div>
            <label htmlFor="create-trip-title" className="block text-xs font-bold uppercase tracking-wider mb-2 text-slate-600">
              Nome del Viaggio *
            </label>
            <input id="create-trip-title"
              required
              type="text"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (dateError) setDateError(null);
              }}
              placeholder="Es. Giappone 2026 🌸"
              className="w-full px-4 py-3 rounded-xl font-medium text-sm outline-none transition-all border border-slate-200 bg-[#F8F7F3] text-[#172033] focus:border-[#FF6B5F] focus:ring-2 focus:ring-[#FF6B5F]/20 box-border"
            />
          </div>

          <div>
            <label htmlFor="create-trip-owner" className="block text-xs font-bold uppercase tracking-wider mb-2 text-slate-600">
              Nome dell'Organizzatore *
            </label>
            <input id="create-trip-owner"
              required
              type="text"
              value={ownerName}
              onChange={(e) => {
                setOwnerName(e.target.value);
                if (dateError) setDateError(null);
              }}
              placeholder="Es. Mario Rossi"
              className="w-full px-4 py-3 rounded-xl font-medium text-sm outline-none transition-all border border-slate-200 bg-[#F8F7F3] text-[#172033] focus:border-[#FF6B5F] focus:ring-2 focus:ring-[#FF6B5F]/20 box-border"
            />
            <p className="text-[11px] mt-1.5 leading-relaxed text-slate-400">
              È il nome che vedranno le persone con cui organizzi il viaggio.
            </p>
          </div>

          {/* Date Picker con protezione da overflow WebKit / Safari iOS */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 w-full min-w-0">
            <div className="w-full min-w-0">
              <label htmlFor="create-trip-start" className="block text-xs font-bold uppercase tracking-wider mb-2 text-slate-600">
                Partenza *
              </label>
              <input id="create-trip-start"
                required
                type="date"
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  if (dateError) setDateError(null);
                }}
                className="w-full min-w-0 max-w-full block px-3 py-2.5 rounded-xl text-sm outline-none border border-slate-200 bg-[#F8F7F3] text-[#172033] focus:border-[#FF6B5F] box-border"
                style={{ colorScheme: 'light', WebkitAppearance: 'none' }}
              />
            </div>
            <div className="w-full min-w-0">
              <label htmlFor="create-trip-end" className="block text-xs font-bold uppercase tracking-wider mb-2 text-slate-600">
                Rientro *
              </label>
              <input id="create-trip-end"
                required
                type="date"
                value={endDate}
                onChange={(e) => {
                  setEndDate(e.target.value);
                  if (dateError) setDateError(null);
                }}
                className="w-full min-w-0 max-w-full block px-3 py-2.5 rounded-xl text-sm outline-none border border-slate-200 bg-[#F8F7F3] text-[#172033] focus:border-[#FF6B5F] box-border"
                style={{ colorScheme: 'light', WebkitAppearance: 'none' }}
              />
            </div>
          </div>

          {dateError && (
            <div role="alert" className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold leading-relaxed flex items-start gap-2 shadow-2xs">
              <span className="shrink-0 text-base">⚠️</span>
              <p>{dateError}</p>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3.5 mt-2 rounded-2xl font-bold text-base transition-all active:scale-[0.98] hover:opacity-95 cursor-pointer disabled:opacity-60 shadow-md shadow-[#FF6B5F]/20"
            style={{ background: '#FF6B5F', color: '#ffffff' }}
          >
            {loading ? 'Creazione in corso…' : 'Crea viaggio'}
          </button>
        </form>
      </div>
    );
  }

  // ─────────────────────────────────────────
  // 4. ACCOUNT LOGIN MODE (MULTI-DISPOSITIVO REQUISITO A)
  // ─────────────────────────────────────────
  if (mode === 'account_login') {
    return renderLayout(
      <div className="rounded-3xl border border-slate-200/90 bg-white shadow-xl shadow-slate-900/5 p-6 sm:p-7 space-y-6">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => {lookupEpoch.current++;setIsSearchingTrips(false);setMode('select');}}
            disabled={loading}
            aria-label="Torna alla schermata iniziale"
            className="w-11 h-11 rounded-xl flex items-center justify-center text-slate-500 hover:text-[#172033] hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50"
          >
            ←
          </button>
          <div>
            <h2 className="text-xl font-extrabold text-[#172033] font-brand-title">Accedi al tuo Account</h2>
            <p className="text-xs text-slate-500 mt-0.5">Sincronizza lo stesso viaggio su smartphone e PC</p>
          </div>
        </div>

        {loginError && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold leading-relaxed">
            ⚠️ {loginError}
          </div>
        )}

        {/* Elenco Viaggi Riconosciuti dopo Login */}
        {isSearchingTrips ? (
          <div className="p-4 rounded-2xl bg-[#F8F7F3] border border-slate-200 text-center text-xs font-semibold text-slate-600 animate-pulse">
            ⏳ Ricerca viaggi sincronizzati in corso…
          </div>
        ) : recoveredTrips.length > 0 ? (
          <div className="space-y-4">
            {recoveredTrips.length === 1 ? (
              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 text-left space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                    Accesso Rapido al Tuo Viaggio
                  </span>
                  <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full ${
                    recoveredTrips[0].isOwner ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'
                  }`}>
                    {recoveredTrips[0].isOwner ? '👑 Organizzatore' : '🤝 Copilota'}
                  </span>
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-[#172033] font-brand-title">{recoveredTrips[0].title}</h3>
                  {recoveredTrips[0].startDate && (
                    <p className="text-xs text-slate-500 mt-0.5">
                      📅 {recoveredTrips[0].startDate} {recoveredTrips[0].endDate ? `– ${recoveredTrips[0].endDate}` : ''}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => selectRecoveredTrip(recoveredTrips[0])}
                  className="w-full py-3 rounded-xl font-bold text-sm bg-[#FF6B5F] hover:bg-[#e85c50] text-white shadow-md transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2"
                >
                  <span>Entra nel Viaggio</span>
                  <span>→</span>
                </button>
              </div>
            ) : (
              <div className="space-y-3 text-left">
                <p className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  I tuoi viaggi sincronizzati ({recoveredTrips.length}):
                </p>

                {/* Organizzatore */}
                {recoveredTrips.filter(t => t.isOwner).length > 0 && (
                  <div className="space-y-2">
                    <span className="text-[11px] font-extrabold text-amber-700 uppercase tracking-wider block">
                      👑 Organizzatore
                    </span>
                    {recoveredTrips.filter(t => t.isOwner).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => selectRecoveredTrip(t)}
                        className="w-full p-3.5 rounded-2xl bg-[#F8F7F3] hover:bg-slate-100 border border-slate-200 text-left transition-all active:scale-[0.98] cursor-pointer space-y-1 block shadow-2xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-[#172033] text-sm truncate">{t.title}</span>
                          {t.isLastUsed && (
                            <span className="text-[9px] font-bold bg-indigo-100 text-indigo-800 px-1.5 py-0.5 rounded">
                              Ultimo usato
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 flex items-center gap-2">
                          {t.startDate && <span>📅 {t.startDate}</span>}
                          <span className="font-mono text-slate-400">ID: {t.id}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {/* Co-pilota */}
                {recoveredTrips.filter(t => !t.isOwner).length > 0 && (
                  <div className="space-y-2 pt-2">
                    <span className="text-[11px] font-extrabold text-emerald-700 uppercase tracking-wider block">
                      🤝 Co-pilota
                    </span>
                    {recoveredTrips.filter(t => !t.isOwner).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => selectRecoveredTrip(t)}
                        className="w-full p-3.5 rounded-2xl bg-[#F8F7F3] hover:bg-slate-100 border border-slate-200 text-left transition-all active:scale-[0.98] cursor-pointer space-y-1 block shadow-2xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-[#172033] text-sm truncate">{t.title}</span>
                          {t.isLastUsed && (
                            <span className="text-[9px] font-bold bg-indigo-100 text-indigo-800 px-1.5 py-0.5 rounded">
                              Ultimo usato
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 flex items-center gap-2">
                          {t.startDate && <span>📅 {t.startDate}</span>}
                          <span className="font-mono text-slate-400">ID: {t.id}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Avviso informativo per viaggi condivisi / copilota (es. Giappone) */}
            <div className="p-3.5 rounded-2xl bg-[#F8F7F3] border border-slate-200/90 text-left text-xs space-y-1.5">
              <div className="flex items-center gap-1.5 text-[#172033] font-bold text-[11px] uppercase tracking-wider">
                <span>💡</span>
                <span>Cerchi un viaggio condiviso come copilota (es. Giappone)?</span>
              </div>
              <p className="text-slate-500 text-[11px] leading-relaxed">
                I viaggi a cui partecipi come copilota compaiono automaticamente non appena apri e riscatti il link d'invito generato dall'organizzatore con questo account.
              </p>
              <button
                type="button"
                onClick={() => setMode('join')}
                className="text-[11px] font-bold text-[#FF6B5F] hover:underline cursor-pointer block pt-0.5"
              >
                Partecipa con codice o link d'invito →
              </button>
            </div>

            {tripLoadFailed ? <div role="status" className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900">Alcuni viaggi non sono stati verificati. <button type="button" onClick={()=>authenticatedUser&&inspectUserTrips(authenticatedUser,createAfterLookup)} className="min-h-11 font-bold underline">Riprova</button></div> : <button
              type="button"
              onClick={() => setMode('create')}
              className="w-full py-3.5 px-4 rounded-2xl font-bold text-sm bg-[#FF6B5F] text-white hover:bg-[#ed5d52] transition-all active:scale-[0.98] cursor-pointer shadow-md shadow-[#FF6B5F]/20 flex items-center justify-center gap-2"
            >
              <span>+</span>
              <span>Crea un altro viaggio</span>
            </button>}
          </div>
        ) : authenticatedUser && tripLoadFailed ? (
          <div className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-left text-xs dark:border-amber-900/60 dark:bg-amber-950/30">
            <p className="font-bold text-amber-800 dark:text-amber-200">Non è stato possibile verificare l’elenco dei viaggi.</p>
            <p className="leading-relaxed text-slate-600 dark:text-slate-300">Nessun viaggio è stato dichiarato assente: il caricamento non è completo.</p>
            <button type="button" onClick={() => inspectUserTrips(authenticatedUser, createAfterLookup)} className="min-h-10 rounded-xl bg-[#172033] px-4 font-bold text-white dark:bg-white dark:text-[#172033]">Riprova</button>
          </div>
        ) : authenticatedUser ? (
          <div className="space-y-4">
            <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs space-y-1.5 text-left">
              <div className="flex items-center gap-2 text-emerald-700 font-bold">
                <span>✓</span>
                <span>Accesso completato</span>
              </div>
              <p className="text-slate-800">
                Connesso come: <strong className="text-[#172033]">{authenticatedUser.email || authenticatedUser.uid}</strong>
              </p>
              <p className="text-[11px] text-slate-500">
                Nessun viaggio trovato nella cronologia di questo account.
              </p>
            </div>

            {/* Invito in Sospeso Riconosciuto */}
            {inviteCode && (
              <div className="p-3.5 rounded-2xl bg-indigo-50 border border-indigo-200 text-left space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-extrabold uppercase tracking-wider text-indigo-700">
                    🤝 Invito in Sospeso
                  </span>
                  <span className="text-[10px] text-slate-500 font-mono">ID: {inviteCode}</span>
                </div>
                <p className="text-xs text-indigo-950">
                  {inviteDetails?.tripTitle ? `Unisciti al viaggio "${inviteDetails.tripTitle}"` : `Unisciti al viaggio ${inviteCode}`} con questo account!
                </p>
                <button
                  type="button"
                  onClick={() => executeJoin(inviteCode, inviteToken)}
                  disabled={loading}
                  className="w-full py-2.5 rounded-xl font-bold text-xs bg-[#FF6B5F] hover:bg-[#e85c50] text-white transition-all shadow-xs cursor-pointer"
                >
                  {loading ? 'Partecipazione in corso…' : 'Accetta Invito & Entra nel Viaggio →'}
                </button>
              </div>
            )}

            {/* Azioni dirette ed utili */}
            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() => setMode('create')}
                className="w-full py-3.5 px-4 rounded-xl font-bold text-sm transition-all active:scale-[0.98] shadow-md flex items-center justify-center gap-2 cursor-pointer text-white"
                style={{ background: '#FF6B5F' }}
              >
                <span>✨</span>
                <span>Crea il tuo primo viaggio</span>
              </button>

              <button
                type="button"
                onClick={() => setMode('join')}
                className="w-full py-3 px-4 rounded-xl font-bold text-xs border border-slate-200 bg-[#F8F7F3] text-[#172033] hover:bg-slate-100 transition-all flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>🤝</span>
                <span>Partecipa con un codice viaggio</span>
              </button>
            </div>

            <form onSubmit={handleManualTripConnect} className="pt-2 border-t border-slate-200 space-y-2 text-left">
              <label className="block text-[11px] font-semibold text-slate-500">
                Oppure inserisci un ID viaggio manuale:
              </label>
              <div className="flex gap-2">
                <input
                  required
                  type="text"
                  value={manualTripId}
                  onChange={(e) => setManualTripId(e.target.value)}
                  placeholder="Es. trip_ab12cd"
                  className="flex-1 px-3 py-2 rounded-xl text-xs outline-none border border-slate-200 bg-[#F8F7F3] text-[#172033] focus:border-[#FF6B5F]"
                />
                <button
                  type="submit"
                  disabled={loading}
                  className="px-4 py-2 rounded-xl font-bold text-xs bg-[#172033] text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  {loading ? '…' : 'Collega'}
                </button>
              </div>
            </form>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Continua con Google */}
            <button
              type="button"
              onClick={handleGoogleLogin}
              disabled={loading}
              className="w-full py-3.5 rounded-xl font-bold text-sm bg-[#172033] text-white hover:bg-slate-800 transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2.5 shadow-md disabled:opacity-50"
            >
              <div className="w-5 h-5 rounded-md bg-white flex items-center justify-center shrink-0">
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                </svg>
              </div>
              <span>{loading ? 'Accesso in corso…' : 'Continua con Google'}</span>
            </button>

            <div className="relative flex items-center justify-center pt-1 pb-1">
              <div className="border-t border-slate-200 w-full" />
              <span className="bg-white px-3 text-[10px] uppercase font-bold text-slate-400 absolute">
                oppure con email
              </span>
            </div>

            {/* Form Email / Password */}
            <form onSubmit={handleEmailLogin} className="space-y-3 text-left">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider mb-1 text-slate-600">
                  Email
                </label>
                <input
                  required
                  type="email"
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  placeholder="nome@esempio.com"
                  className="w-full px-3.5 py-2.5 rounded-xl text-sm outline-none border border-slate-200 bg-[#F8F7F3] text-[#172033] focus:border-[#FF6B5F]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider mb-1 text-slate-600">
                  Password
                </label>
                <input
                  required
                  type="password"
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3.5 py-2.5 rounded-xl text-sm outline-none border border-slate-200 bg-[#F8F7F3] text-[#172033] focus:border-[#FF6B5F]"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 rounded-xl font-bold text-sm transition-all active:scale-[0.98] cursor-pointer shadow-md text-white"
                style={{ background: '#FF6B5F' }}
              >
                {loading ? 'Accesso in corso…' : 'Accedi con Email e Password ✉️'}
              </button>
            </form>

            <p className="text-[10px] text-slate-400 text-center leading-relaxed">
              💡 Su iPhone o se hai installato l'app sulla schermata Home, puoi accedere direttamente con Email e Password.
            </p>
          </div>
        )}
      </div>
    );
  }

  // ─────────────────────────────────────────
  // 5. JOIN MODE (Light)
  // ─────────────────────────────────────────
  if (mode === 'join') {
    return renderLayout(
      <div className="rounded-3xl border border-slate-200/90 bg-white shadow-xl shadow-slate-900/5 p-6 sm:p-7 space-y-6">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setMode('select')}
            className="w-9 h-9 rounded-xl flex items-center justify-center text-slate-500 hover:text-[#172033] hover:bg-slate-100 transition-colors cursor-pointer"
          >
            ←
          </button>
          <div>
            <h2 className="text-xl font-extrabold text-[#172033] font-brand-title">Unisciti a un Viaggio</h2>
            <p className="text-xs text-slate-500 mt-0.5">Inserisci l'ID del viaggio o accetta un invito</p>
          </div>
        </div>

        {isValidatingInvite ? (
          <div className="py-10 text-center space-y-4">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-indigo-50 border border-indigo-200 flex items-center justify-center animate-pulse text-2xl">
              🤝
            </div>
            <div>
              <h3 className="text-base font-bold text-[#172033]">Verifica invito in corso…</h3>
              <p className="text-xs text-slate-500 mt-1">Connessione sicura al viaggio...</p>
            </div>
          </div>
        ) : inviteDetails ? (
          <div className="space-y-4">
            <div className="p-4 rounded-2xl bg-indigo-50 border border-indigo-200 text-left space-y-2">
              <div className="flex items-center gap-2 text-indigo-700 font-extrabold text-xs uppercase tracking-wider">
                <span>🤝</span>
                <span>Invito Co-pilota Valido</span>
              </div>
              <h3 className="text-lg font-black text-[#172033] font-brand-title">{inviteDetails.tripTitle || 'Il nostro viaggio'}</h3>
              {inviteDetails.ownerName && (
                <p className="text-xs text-slate-600">
                  Organizzato da: <strong className="text-[#172033]">{inviteDetails.ownerName}</strong>
                </p>
              )}
              <p className="text-[11px] text-slate-500">
                Sei stato invitato come Co-pilota. Potrai consultare il roadbook, aggiornare spese e note, e seguire la navigazione.
              </p>
            </div>

            {inviteError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold leading-relaxed">
                ⚠️ {inviteError}
              </div>
            )}

            <div className="text-left space-y-1.5 pt-1">
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600">
                Il tuo nome da mostrare nel viaggio
              </label>
              <input
                type="text"
                value={copilotDisplayName}
                onChange={(e) => setCopilotDisplayName(e.target.value)}
                placeholder="Es. Marco, Sara, etc."
                maxLength={40}
                className="w-full px-4 py-3 rounded-xl text-sm font-semibold outline-none border border-slate-200 bg-[#F8F7F3] text-[#172033] focus:border-[#FF6B5F] transition-colors"
              />
              <p className="text-[10px] text-slate-400">
                Questo nome sarà visibile all'organizzatore del viaggio e nelle tappe o spese condivise.
              </p>
            </div>

            {!inviteAccountReady && (
              <div className="space-y-2 pt-0.5">
                <p className="text-xs text-slate-600">Accedi per ritrovare il viaggio anche se cambi telefono.</p>
                <button
                  type="button"
                  disabled={loading}
                  onClick={async () => {
                    setLoading(true);
                    setInviteError(null);
                    try {
                      try { sessionStorage.setItem('houni_pending_action', 'accept_copilot_invite'); } catch {}
                      const res = await loginWithGoogle();
                      if (res.code === 'auth/redirect-started') return;
                      try { sessionStorage.removeItem('houni_pending_action'); } catch {}
                      if (res.success && res.user) {
                        setActiveAuthUser(res.user);
                        setCopilotDisplayName((prev: string) => prev || res.user?.displayName || '');
                      } else {
                        setInviteError(res.error || 'Accesso Google non completato. Riprova.');
                      }
                    } catch {
                      try { sessionStorage.removeItem('houni_pending_action'); } catch {}
                      setInviteError('Accesso Google non completato. Riprova.');
                    } finally {
                      setLoading(false);
                    }
                  }}
                  className="w-full py-2.5 px-3 rounded-xl border border-slate-200 hover:bg-slate-50 transition-colors text-xs font-bold text-slate-700 flex items-center justify-center gap-2 cursor-pointer shadow-2xs"
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24">
                    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                    <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                  </svg>
                  <span>Continua con Google</span>
                </button>
                <button type="button" className="text-xs underline text-slate-700" onClick={() => setInviteEmailOpen(v => !v)}>
                  Ho già un account con email e password
                </button>
                {inviteEmailOpen && (
                  <form className="space-y-2" onSubmit={async e => {
                    e.preventDefault();
                    setLoading(true);
                    setInviteError(null);
                    try {
                      const result = await loginWithEmailPassword(loginEmail, loginPassword);
                      if (!result.success || !result.user) {
                        setInviteError(result.error || 'Credenziali non valide.');
                        return;
                      }
                      setActiveAuthUser(result.user);
                      setCopilotDisplayName((prev: string) => prev || result.user?.displayName || '');
                      setLoginPassword('');
                    } catch {
                      setInviteError('Accesso non completato. Riprova.');
                    } finally { setLoading(false); }
                  }}>
                    <input type="email" aria-label="Email" autoComplete="email" placeholder="Email" required value={loginEmail}
                      onChange={e => setLoginEmail(e.target.value)} className="w-full border rounded-xl px-3 py-2 text-sm" />
                    <input type="password" aria-label="Password" autoComplete="current-password" placeholder="Password" required value={loginPassword}
                      onChange={e => setLoginPassword(e.target.value)} className="w-full border rounded-xl px-3 py-2 text-sm" />
                    <button type="submit" disabled={loading} className="w-full border rounded-xl px-3 py-2 text-sm font-bold">Accedi con email</button>
                  </form>
                )}
              </div>
            )}

            {inviteAccountReady && <button
              type="button"
              disabled={loading}
              onClick={() => executeJoin(inviteDetails.tripId, inviteToken, copilotDisplayName)}
              className="w-full py-4 rounded-2xl font-bold text-base transition-all active:scale-[0.98] hover:opacity-95 cursor-pointer disabled:opacity-60 shadow-md text-white"
              style={{ background: '#FF6B5F' }}
            >
              {loading ? 'Accesso in corso…' : 'Accetta invito'}
            </button>}
          </div>
        ) : (
          <form onSubmit={handleJoin} className="space-y-5">
            {inviteError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold leading-relaxed">
                ⚠️ {inviteError}
              </div>
            )}

            <div className="text-left">
              <label className="block text-xs font-bold uppercase tracking-wider mb-2 text-slate-600">
                Codice o ID del Viaggio
              </label>
              <input
                required
                type="text"
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                placeholder="Es. trip_ab12cd"
                className="w-full px-4 py-3.5 rounded-xl font-bold text-center tracking-widest text-base outline-none transition-all border border-slate-200 bg-[#F8F7F3] text-[#172033] focus:border-[#FF6B5F] uppercase"
              />
            </div>

            <div className="p-3.5 rounded-2xl bg-[#F8F7F3] border border-slate-200 space-y-1.5 text-xs text-left">
              <span className="font-bold text-[#172033] block">💡 Come funziona l'accesso:</span>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                Per motivi di sicurezza, per i nuovi viaggi è necessario aprire il <strong>link di invito completo</strong> condiviso dall'organizzatore. Il solo codice ID è utilizzabile solo se sei già stato autorizzato.
              </p>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-4 rounded-2xl font-bold text-base transition-all active:scale-[0.98] hover:opacity-95 cursor-pointer disabled:opacity-60 shadow-md text-white"
              style={{ background: '#FF6B5F' }}
            >
              {loading ? '⏳ Connessione…' : 'Connettiti al Viaggio 🔗'}
            </button>
          </form>
        )}
      </div>
    );
  }

  // ─────────────────────────────────────────
  // 6. ROLE MODE (Light)
  // ─────────────────────────────────────────
  if (mode === 'role') {
    const isTrip0000 = tempConfig?.id === '0000';
    const guidaTitle = isTrip0000
      ? 'Guida (Navigazione)'
      : `${tempConfig?.ownerName || 'Organizzatore'} • Guida (Master GPS)`;
    const copilotaTitle = isTrip0000
      ? 'Copilota (Organizzazione)'
      : 'Copilota (Roadbook & Spese)';

    return renderLayout(
      <div className="rounded-3xl border border-slate-200/90 bg-white shadow-xl shadow-slate-900/5 p-6 sm:p-7 space-y-6">
        <div className="text-center">
          <h2 className="text-2xl font-extrabold mb-1 text-[#172033] font-brand-title">Ruolo Dispositivo</h2>
          <p className="text-sm text-slate-500">
            Scegli come utilizzerai questo dispositivo durante il viaggio.
          </p>
        </div>

        <div className="space-y-4">
          <button
            id="onboarding-role-guida"
            onClick={() => {
              setTempRole('guida');
              setMode('ai');
            }}
            className="w-full text-left p-4 rounded-2xl transition-all hover:border-[#FF6B5F] active:scale-[0.98] cursor-pointer shadow-sm border border-slate-200 bg-[#F8F7F3]"
          >
            <div className="flex items-center gap-3 mb-1">
              <span className="text-2xl">🗺️</span>
              <div>
                <h3 className="font-bold text-base leading-tight text-[#172033]">{guidaTitle}</h3>
                <span className="text-[11px] font-semibold text-emerald-600">Master GPS • Mappe & Direzioni</span>
              </div>
            </div>
            <p className="text-xs leading-relaxed mt-1 text-slate-500">
              Dispositivo di riferimento per le mappe e la posizione GPS del viaggio.
            </p>
          </button>

          <button
            id="onboarding-role-copilota"
            onClick={() => {
              setTempRole('copilota');
              setMode('ai');
            }}
            className="w-full text-left p-4 rounded-2xl transition-all hover:border-[#FF6B5F] active:scale-[0.98] cursor-pointer shadow-sm border border-slate-200 bg-[#F8F7F3]"
          >
            <div className="flex items-center gap-3 mb-1">
              <span className="text-2xl">📝</span>
              <div>
                <h3 className="font-bold text-base leading-tight text-[#172033]">{copilotaTitle}</h3>
                <span className="text-[11px] font-semibold text-amber-600">Roadbook • Note, Spese & Orari</span>
              </div>
            </div>
            <p className="text-xs leading-relaxed mt-1 text-slate-500">
              Gestisce le note di viaggio, inserisce le spese, controlla gli orari e i documenti.
            </p>
          </button>
        </div>
      </div>
    );
  }

  // ─────────────────────────────────────────
  // 7. AI MODE (Light)
  // ─────────────────────────────────────────
  if (mode === 'ai') {
    return renderLayout(
      <div className="rounded-3xl border border-slate-200/90 bg-white shadow-xl shadow-slate-900/5 p-6 sm:p-7 space-y-6">
        <div className="text-center">
          <div
            className="w-14 h-14 mx-auto mb-3 rounded-2xl flex items-center justify-center text-3xl shadow-md text-white"
            style={{ background: '#FF6B5F' }}
          >
            ✨
          </div>
          <h2 className="text-2xl font-extrabold mb-1 text-[#172033] font-brand-title">Houni AI</h2>
          <p className="text-sm text-slate-500">
            Il tuo Concierge personale. Vuoi caricare automaticamente le prenotazioni?
          </p>
        </div>

        <div className="space-y-3">
          <button
            onClick={() => handleFinishOnboarding('manual')}
            className="w-full py-3.5 px-4 rounded-2xl font-bold text-sm transition-all active:scale-[0.98] hover:opacity-95 cursor-pointer flex items-center justify-center gap-2 shadow-sm text-white"
            style={{ background: '#FF6B5F' }}
          >
            <span>📋</span> Incolla conferme o voucher
          </button>

          <button
            onClick={() => handleFinishOnboarding('gmail')}
            className="w-full py-3.5 px-4 rounded-2xl font-bold text-sm transition-all active:scale-[0.98] hover:bg-slate-800 cursor-pointer flex items-center justify-center gap-2 text-white"
            style={{ background: '#172033' }}
          >
            <span>📧</span> Sincronizza con Gmail (Avanzato)
          </button>

          <button
            onClick={() => handleFinishOnboarding()}
            className="w-full py-2.5 mt-1 rounded-xl text-xs font-semibold transition-opacity hover:opacity-80 cursor-pointer text-slate-400"
          >
            Salta, crea itinerario a mano
          </button>
        </div>
      </div>
    );
  }

  return null;
}
