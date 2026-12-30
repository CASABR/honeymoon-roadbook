import BookingPlatformInput from '../common/BookingPlatformInput';
import { verifySingleTappa, parseTappaSequence, parseRawMultiLineTappe, parseMixedTappaAndActivity } from '../../services/tappaVerificationService';
import { createPortal } from 'react-dom';
import { useState, useEffect, useRef, useLayoutEffect } from 'react';
import { extractFromText, extractFromAttachment, type ExtractedEntity, type ExtractedTappa } from '../../services/aiExtractor';
import { storageService, type TripWriteScope } from '../../storage/storageService';
import { IMAGE_OR_PDF_FILE_ACCEPT, processFileForAttachment, formatFileSize, openAttachmentInNewTab } from '../../utils/fileAttachment';
import type { TransportAttachment } from '../../types';

import { getActiveTripId } from '../../storage/indexedDB';
import { importEntityDedupKey, hasImportIdentity, matchingImportRecords } from '../../utils/smartImportMatching';
import { getTripConfig } from '../../utils/tripConfig';
import { auth } from '../../firebase';
import { GoogleAuthProvider } from 'firebase/auth';
import { TrailAi } from '../icons/TrailIcons';
import { GMAIL_READONLY_SCOPE, getFriendlyGmailMessage } from '../../services/gmailOAuth';
import {
  EXTERNAL_AI_ENABLED,
  PRIVATE_AI_DISABLED_MESSAGE,
  grantCloudflareAiConsent,
  hasCloudflareAiConsent,
} from '../../config/freeArchitecture';
import TimePickerInput from '../common/TimePickerInput';
import { buildOpeningHoursFromTimes } from '../../utils/openingHours';
import {
  getStoredHouniAiQuota,
  formatQuotaCountdown,
  formatLocalResetTime,
  type HouniAiQuotaState
} from '../../services/houniAiGateway';
import { useVisualViewportBox } from '../../hooks/useVisualViewportBox';
import DayPlanImportPanel from '../common/DayPlanImportPanel';

interface SmartInsertModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved?: (entityType: 'alloggio' | 'tappa' | 'trasporto') => void;
  mode?: 'gmail' | 'manual';
  initialDraftText?: string;
}

export interface ChatMessage {
  role: 'user' | 'ai';
  text: string;
  suggestions?: any[];
}

type Step = 'input' | 'extracting' | 'queue' | 'review' | 'saving' | 'done' | 'error' | 'gmailLoading';
type QueueStatus = 'pending' | 'approved' | 'skipped';

interface ImportQueueItem {
  id: string;
  entity: ExtractedEntity;
  status: QueueStatus;
  attachment?: TransportAttachment | null;
}

// ─── Utility ──────────────────────────────────────────────────────────────────
function generateId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

/** Estrae oggetto, mittente, data e corpo leggibile da un file email .eml (RFC 822). */
export function parseEmlContent(rawEml: string): string {
  if (!rawEml || typeof rawEml !== 'string') return '';
  const normalized = rawEml.replace(/\r\n/g, '\n');
  const headerEndIdx = normalized.indexOf('\n\n');
  const headerPart = headerEndIdx >= 0 ? normalized.slice(0, headerEndIdx) : '';
  let bodyPart = headerEndIdx >= 0 ? normalized.slice(headerEndIdx + 2) : normalized;

  const extractHeader = (name: string): string => {
    const match = headerPart.match(new RegExp(`^${name}:\\s*(.+)$`, 'im'));
    return match ? match[1].trim() : '';
  };

  const subject = extractHeader('Subject');
  const from = extractHeader('From');
  const date = extractHeader('Date');

  // Decodifica Quoted-Printable conforme RFC 2045 con supporto completo sequenze multibyte UTF-8 (=C3=A8 -> è)
  bodyPart = bodyPart
    .replace(/=\r?\n/g, '')
    .replace(/(?:=[0-9A-Fa-f]{2})+/g, (match) => {
      const hexPairs = match.match(/=[0-9A-Fa-f]{2}/g) || [];
      const bytes = new Uint8Array(hexPairs.map(h => parseInt(h.slice(1), 16)));
      try {
        return new TextDecoder('utf-8').decode(bytes);
      } catch {
        return match;
      }
    });

  // Rimuove tag HTML e boundary MIME rumorosi preservando il testo
  const cleanBody = bodyPart
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^--[-a-zA-Z0-9_.=_]+.*$/gm, '')
    .replace(/^Content-[A-Za-z-]+:.*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim();

  const headerLines = [
    subject ? `[Oggetto Email]: ${subject}` : '',
    from ? `[Da]: ${from}` : '',
    date ? `[Data]: ${date}` : '',
  ].filter(Boolean);

  return [...headerLines, cleanBody.slice(0, 6000)].filter(Boolean).join('\n');
}

/** Rende cliccabili gli URL nella risposta del Concierge. */
function renderMessage(message: string) {
  const parts = message.split(/(https?:\/\/[^\s)\]]+)/g);
  return parts.map((part, i) =>
    /^https?:\/\//.test(part) ? (
      <a
        key={i}
        href={part}
        target="_blank"
        rel="noopener noreferrer"
        className="text-[#FF9a91] underline underline-offset-2 break-all hover:text-[#ffd2ce]"
      >
        {part.includes('google.com/maps') ? '📍 Apri in Maps' : part}
      </a>
    ) : (
      <span key={i}>{part}</span>
    )
  );
}

/** Data predefinita per un suggerimento: oggi se dentro al viaggio, altrimenti il Giorno 1. */
function defaultSuggestionDate(): string {
  const config = getTripConfig();
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  if (!config?.startDate) return today;
  if (today < config.startDate) return config.startDate;
  if (config.endDate && today > config.endDate) return config.endDate;
  return today;
}

// ─── Modal principale ─────────────────────────────────────────────────────────
export default function SmartInsertModal({ isOpen, onClose, onSaved, mode = 'manual', initialDraftText = '' }: SmartInsertModalProps) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const scopeRef = useRef<TripWriteScope | null>(null);
  const [openScope, setOpenScope] = useState<TripWriteScope | null>(null);
  const closeSmart = () => {
    scopeRef.current?.dispose();
    scopeRef.current = null;
    setOpenScope(null);
    closeRef.current();
  };
  useLayoutEffect(() => {
    if (!isOpen) { setOpenScope(null); return; }
    let captured: TripWriteScope;
    try { captured = storageService.captureTripWriteScope('smart-import'); }
    catch { setOpenScope(null); return; }
    scopeRef.current = captured;
    setOpenScope(captured);
    const check = () => {
      if (scopeRef.current === captured && !captured.isCurrent()) {
        setOpenScope(null);
        closeRef.current();
      }
    };
    const events = ['trip_config_changed','houni_cloud_role_changed','houni_simulated_role_changed'];
    for (const event of events) window.addEventListener(event,check);
    const stopAuth = auth?.onAuthStateChanged?.(check);
    return () => {
      for (const event of events) window.removeEventListener(event,check);
      stopAuth?.();
      captured.dispose();
      if (scopeRef.current === captured) scopeRef.current = null;
    };
  }, [isOpen, mode, initialDraftText]);
  const canContinue = () => !!openScope && scopeRef.current === openScope &&
    openScope.isCurrent() && openScope.tripId === getActiveTripId();
  const ensureOpen = () => {
    if (!canContinue()) throw new Error('Viaggio o autorizzazione cambiata. Riapri HouniAI.');
  };
  const viewportBox = useVisualViewportBox(isOpen);
  const [step, setStep] = useState<Step>('input');
  const [text, setText] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
    const textAreaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [inputMode, setInputMode] = useState<'import' | 'chat'>('import');
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [existingData, setExistingData] = useState<any>(null);
  const [editData, setEditData] = useState<any>({});
  const [attachedFiles, setAttachedFiles] = useState<TransportAttachment[]>([]);
  const attachedFile = attachedFiles[0] || null;
  const setAttachedFile = (val: TransportAttachment | null) => setAttachedFiles(val ? [val] : []);
  const [isProcessingFile, setIsProcessingFile] = useState(false);
  const [importQueue, setImportQueue] = useState<ImportQueueItem[]>([]);
  const [activeQueueId, setActiveQueueId] = useState<string | null>(null);
  const [duplicateConfirmed, setDuplicateConfirmed] = useState(false);
  const [isBulkSaving, setIsBulkSaving] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');
  const saveInFlightRef = useRef(false);
  const extractInFlightRef = useRef(false);
  const fileInFlightRef = useRef(false);
  const [reviewConflict, setReviewConflict] = useState(false);
  const [pendingSuggestion, setPendingSuggestion] = useState<any>(null);
  const [pickerDate, setPickerDate] = useState(defaultSuggestionDate());
  const [pickerTime, setPickerTime] = useState('');
  const [showPrivacyDetails, setShowPrivacyDetails] = useState(false);
  const [showCloudflareConsent, setShowCloudflareConsent] = useState(false);

  const [quotaState, setQuotaState] = useState<HouniAiQuotaState>(() => getStoredHouniAiQuota());
  const [countdownStr, setCountdownStr] = useState<string>(() => formatQuotaCountdown(quotaState.resetAtUtc));
  const [minuteCountdown, setMinuteCountdown] = useState<number>(0);

  useEffect(() => {
    const syncQuota = () => {
      const q = getStoredHouniAiQuota();
      setQuotaState(q);
      setCountdownStr(formatQuotaCountdown(q.resetAtUtc));
      if (q.blockedUntil && q.blockedUntil > Date.now()) {
        setMinuteCountdown(Math.ceil((q.blockedUntil - Date.now()) / 1000));
      } else {
        setMinuteCountdown(0);
      }
    };

    syncQuota();
    const timer = setInterval(syncQuota, 1000);

    const handleUpdated = (e: any) => {
      if (e?.detail) {
        setQuotaState(e.detail);
        setCountdownStr(formatQuotaCountdown(e.detail.resetAtUtc));
      }
    };
    window.addEventListener('houniai_quota_updated' as any, handleUpdated);

    return () => {
      clearInterval(timer);
      window.removeEventListener('houniai_quota_updated' as any, handleUpdated);
    };
  }, []);

  const handleGmailImport = async () => {
    if (!canContinue()) return;
    if (!EXTERNAL_AI_ENABLED) {
      setStep('input');
            return;
    }
    try {
      const provider = new GoogleAuthProvider();
      provider.addScope(GMAIL_READONLY_SCOPE);
      
      let token: string | undefined;

      // Protezione identità Firebase:
      // Se l'utente è attualmente anonimo (sessione standard del dispositivo),
      // signInWithPopup terminerebbe la sessione anonima e creerebbe un NUOVO UID Google,
      // facendo perdere al dispositivo il ruolo di owner o copilota nel viaggio!
      if (auth.currentUser) {
        const { linkWithPopup, reauthenticateWithPopup } = await import('firebase/auth');
        ensureOpen();
        if (auth.currentUser.isAnonymous) {
          try {
            const linkResult = await linkWithPopup(auth.currentUser, provider);
            ensureOpen();
            const cred = GoogleAuthProvider.credentialFromResult(linkResult);
            token = cred?.accessToken;
          } catch (linkErr: any) {
            if (linkErr?.code === 'auth/credential-already-in-use') {
              throw new Error(
                'Questo account Google è già registrato su un altro profilo. Per proteggere l\'identità del dispositivo corrente ed evitare la perdita dei permessi del viaggio, il collegamento è stato interrotto. Usa l\'inserimento manuale o incolla il testo della conferma.'
              );
            }
            throw linkErr;
          }
        } else {
          try {
            const reauthResult = await reauthenticateWithPopup(auth.currentUser, provider);
            ensureOpen();
            const cred = GoogleAuthProvider.credentialFromResult(reauthResult);
            token = cred?.accessToken;
          } catch (reauthErr: any) {
            ensureOpen();
            // Se l'utente non ha ancora collegato Google al profilo attuale, prova il collegamento senza cambiare UID
            try {
              const linkResult = await linkWithPopup(auth.currentUser, provider);
            ensureOpen();
              const cred = GoogleAuthProvider.credentialFromResult(linkResult);
              token = cred?.accessToken;
            } catch (linkErr: any) {
              if (linkErr?.code === 'auth/credential-already-in-use') {
                throw new Error(
                  'Questo account Google è già registrato su un altro profilo. Per proteggere i permessi del viaggio su questo dispositivo, il collegamento è stato interrotto.'
                );
              }
              throw new Error(
                'Autorizzazione Gmail non riuscita (' + (linkErr?.message || reauthErr?.message || 'errore autorizzazione') + ').'
              );
            }
          }
        }
      } else {
        throw new Error('Nessuna sessione di autenticazione attiva. Ricarica la pagina e riprova.');
      }
      
      ensureOpen();
      if (!token) throw new Error('Token di autorizzazione Google non disponibile.');

      const config = getTripConfig();
      if (!config) throw new Error('Viaggio non configurato.');

      // Le conferme di prenotazione arrivano tipicamente mesi prima della partenza.
      // Non vincolare after:startDate per non escludere tutte le prenotazioni anticipate.
      const end = config.endDate ? config.endDate.replace(/-/g, '/') : '';
      const dateFilter = end ? `before:${end}` : '';
      const query = `${dateFilter} (booking OR reservation OR flight OR hotel OR tour OR ticket OR conferma OR volo OR biglietto OR alloggio OR treno)`.trim();

      const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(query)}&maxResults=5`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? 'gmail/not-authorized' : 'gmail/unavailable');
      const data = await res.json();
      ensureOpen();
      if (!data.messages || data.messages.length === 0) {
        throw new Error('Nessuna email di viaggio trovata con le parole chiave di prenotazione.');
      }

      let combinedText = '';
      for (const msg of data.messages) {
        ensureOpen();
        const msgRes = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=full`, {
           headers: { Authorization: `Bearer ${token}` }
        });
        if (!msgRes.ok) throw new Error(msgRes.status === 401 || msgRes.status === 403 ? 'gmail/not-authorized' : 'gmail/unavailable');
        const msgData = await msgRes.json();
        ensureOpen();
        let emailText = '';

        const headers = msgData?.payload?.headers || [];
        const subject = headers.find((h: any) => h.name?.toLowerCase() === 'subject')?.value;
        if (subject) emailText += `[Oggetto]: ${subject}\n`;
        if (msgData.snippet) emailText += `[Anteprima]: ${msgData.snippet}\n`;

        // Tentativo decodifica body testuale
        try {
          let bodyEncoded = msgData?.payload?.body?.data;
          if (!bodyEncoded && Array.isArray(msgData?.payload?.parts)) {
            const textPart = msgData.payload.parts.find((p: any) => p.mimeType === 'text/plain') || msgData.payload.parts[0];
            bodyEncoded = textPart?.body?.data;
          }
          if (bodyEncoded && typeof atob === 'function') {
            const sanitizedB64 = bodyEncoded.replace(/-/g, '+').replace(/_/g, '/');
            const decoded = atob(sanitizedB64);
            if (decoded && decoded.trim()) {
              emailText += `[Dettagli Prenotazione]:\n${decoded.slice(0, 1500)}\n`;
            }
          }
        } catch {}

        if (emailText.trim()) {
          combinedText += `=== EMAIL PRENOTAZIONE ===\n${emailText}\n\n`;
        }
      }

      if (!combinedText.trim()) {
        throw new Error('Nessun testo leggibile estratto dalle email trovate.');
      }

      ensureOpen();
      setText(combinedText);
            setStep('input');
    } catch (err: any) {
      if (!canContinue()) return;
      setErrorMsg(getFriendlyGmailMessage(err));
      setStep('input');
      setTimeout(() => textAreaRef.current?.focus(), 100);
    }
  };

  useEffect(() => {
    if (isOpen && openScope && canContinue()) {
      setChatMessages([]);setExistingData(null);setDuplicateConfirmed(false);setPendingSuggestion(null);setShowCloudflareConsent(false);setSuccessMsg('');setReviewConflict(false);
      setIsBulkSaving(false);setIsProcessingFile(false);saveInFlightRef.current=false;extractInFlightRef.current=false;fileInFlightRef.current=false;
      if (mode === 'gmail' && EXTERNAL_AI_ENABLED) {
        setStep('gmailLoading');
        setText('');
        setErrorMsg('');
                setEditData({});
        setAttachedFile(null);
        setImportQueue([]);
        setActiveQueueId(null);
        handleGmailImport();
      } else {
        setStep('input');
        setText(initialDraftText);
        if (initialDraftText) setInputMode('import');
        setErrorMsg('');
                setEditData({});
        setAttachedFile(null);
        setImportQueue([]);
        setActiveQueueId(null);
        setTimeout(() => textAreaRef.current?.focus(), 100);
      }
    }
  }, [isOpen, mode, initialDraftText, openScope]);

  if (!isOpen || !openScope) return null;

  // Caricamento allegato/i utente (PDF, Immagine o Email .eml, anche multipli)
  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = e.target.files ? Array.from(e.target.files) : [];
    if (!canContinue() || fileInFlightRef.current || selectedFiles.length === 0) return;
    fileInFlightRef.current = true;

    setIsProcessingFile(true);
    setErrorMsg('');
    try {
      const newAttachments: TransportAttachment[] = [];
      const emlChunks: string[] = [];

      for (const file of selectedFiles) {
        ensureOpen();
        const isEml = file.name.toLowerCase().endsWith('.eml') || file.type === 'message/rfc822';
        if (isEml) {
          const rawText = await file.text();
          ensureOpen();
          const parsed = parseEmlContent(rawText);
          if (!parsed.trim()) {
            throw new Error(`Il file "${file.name}" non contiene testo leggibile.`);
          }
          emlChunks.push(parsed);
        } else {
          const processed = await processFileForAttachment(file);
          ensureOpen();
          newAttachments.push(processed);
        }
      }

      ensureOpen();
      if (emlChunks.length > 0) {
        const combinedEml = emlChunks.join('\n\n');
        setText(prev => (prev.trim() ? `${prev}\n\n${combinedEml}` : combinedEml));
      }

      if (newAttachments.length > 0) {
        setAttachedFiles(prev => {
          const merged = [...prev];
          for (const att of newAttachments) {
            const alreadyAdded = merged.some(m => m.name === att.name && m.size === att.size);
            if (!alreadyAdded) merged.push(att);
          }
          return merged.slice(0, 6);
        });
      }
    } catch (err: any) {
      if (!canContinue()) return;
      console.error('Errore elaborazione file:', err);
      setErrorMsg(err.message || 'Impossibile elaborare il file selezionato.');
    } finally {
      if (canContinue()) {fileInFlightRef.current = false;setIsProcessingFile(false);}
      if (canContinue() && fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // Chiave deterministica di deduplicazione per evitare doppioni nello stesso batch multi-file
  const getEntityDedupKey = importEntityDedupKey;
  const findExistingForEntity = async (entity: ExtractedEntity): Promise<any[]> => {
    ensureOpen();
    if (!openScope) return [];
    if (!hasImportIdentity(entity)) return [];
    const all = await storageService.getSmartImportCandidates(entity.type,openScope);
    ensureOpen();
    return matchingImportRecords(entity, all as any[]);
  };

  // Prepara la scheda di revisione per una data entità estratta
  const prepareReviewForEntity = async (entity: ExtractedEntity, currentAttachment?: TransportAttachment | null, queueId?: string) => {
    if (!canContinue()) return;
    setErrorMsg('');
    const d: any = entity;
    const cat = entity.type;
    const initial: any = { category: cat };

    const matches = await findExistingForEntity(entity);
    ensureOpen();
    const existingItem = matches.length === 1 ? matches[0] : null;
    if (cat === 'alloggio') {
      initial.title = d.name || '';
      initial.location = d.location || '';
      initial.address = d.address || d.location || '';
      initial.dateStart = d.checkIn || '';
      initial.dateEnd = d.checkOut || '';
      initial.time = d.checkInTime || '';
      initial.cost = d.cost || '';
      initial.bookingCode = d.bookingCode || '';
      initial.notes = d.notes || '';
    } else if (cat === 'attivita') {
      initial.title = d.title || '';
      initial.location = d.location || '';
      initial.address = d.location || '';
      initial.dateStart = d.date || '';
      initial.time = d.time || '';
      initial.orarioRitrovo = d.orarioRitrovo || '';
      initial.openingTime = d.openingTime || '';
      initial.closingTime = d.closingTime || '';
      initial.platform = d.platform || '';
      initial.cost = d.cost || '';
      initial.bookingCode = d.bookingCode || '';
      initial.notes = d.notes || '';
    } else if (cat === 'ristorante') {
      initial.title = d.name || '';
      initial.location = d.location || '';
      initial.dateStart = d.date || '';
      initial.time = d.time || '';
      initial.cost = d.cost || '';
      initial.notes = d.notes || '';
    } else if (cat === 'tappa') {
      initial.title = d.titolo || '';
      initial.dateStart = d.data || '';
      initial.time = d.orario || d.time || '';
      initial.location = d.indirizzo || d.mapsUrl || '';
      initial.sottocategoria = d.sottocategoria || 'Tappa';
      initial.notes = d.nota || '';
    } else if (cat === 'trasporto') {
      initial.title = `${d.departureLocation || ''} -> ${d.arrivalLocation || ''}`;
      initial.tipoTrasporto = d.tipoTrasporto || 'volo';
      initial.carrier = d.carrier || '';
      initial.dateStart = d.date || '';
      initial.dateEnd = d.arrivalDate || '';
      initial.cost = d.cost || '';
      initial.time = d.departureTime || '';
      initial.arrivalTime = d.arrivalTime || '';
      initial.bookingCode = d.bookingCode || '';
      initial.notes = d.notes || '';
      initial.layover = d.layover || null;
    } else if (cat === 'shopping') {
      initial.title = d.nome || '';
      initial.location = d.indirizzo || '';
      initial.dateStart = d.data || '';
      initial.time = d.orario || '';
      initial.cost = d.budget || '';
      initial.sottocategoria = d.sottocategoria || 'Altro';
      initial.notes = d.nota || '';
    }

    if (currentAttachment) {
      initial.attachmentToSave = currentAttachment;
    }

    ensureOpen();
    setReviewConflict(matches.length > 1);
    setExistingData(existingItem || null);
    setDuplicateConfirmed(false);
    setActiveQueueId(queueId || null);
    if (existingItem) {
      initial.id = existingItem.id;
      const recordedCost = cat === 'ristorante' || cat === 'shopping' ? (existingItem.budget ?? existingItem.cost) : existingItem.cost;
      if (recordedCost !== undefined && recordedCost !== null && String(recordedCost).trim()) initial.cost = recordedCost;
      const recordedNotes = existingItem.notes || existingItem.nota;
      if (recordedNotes) initial.notes = recordedNotes;
    }
    setEditData(initial);
    setStep('review');
  };

  const handleExtract = async () => {
    if (!canContinue() || extractInFlightRef.current || fileInFlightRef.current) return;
    if (!EXTERNAL_AI_ENABLED) {
      setErrorMsg(PRIVATE_AI_DISABLED_MESSAGE);
      setStep('error');
      return;
    }
    if (!hasCloudflareAiConsent()) {
      setShowCloudflareConsent(true);
      return;
    }
    // Verifica se c'è testo oppure un allegato caricato
    if (!text.trim() && !attachedFile) return;

    extractInFlightRef.current = true;
    if (inputMode === 'import') setStep('extracting');
    const currentUserText = text.trim();
    try {
    ensureOpen();

    // Riconoscimento intelligente deterministico tappe prima dell'AI (garantisce categoria 'tappa' e non 'attivita')
    if (currentUserText && !attachedFile) {
      // Caso Mix: Tappa + Attività ("Arrivo a Kyoto e visita al tempio Fushimi Inari")
      const mixed = parseMixedTappaAndActivity(currentUserText);
      if (mixed && mixed.tappa && mixed.attivita) {
        const vTappa = await verifySingleTappa(mixed.tappa.titolo, { data: mixed.tappa.data });
        ensureOpen();
        const items: ExtractedEntity[] = [
          {
            ...mixed.tappa,
            titolo: vTappa.titolo,
            indirizzo: vTappa.indirizzo || mixed.tappa.indirizzo,
            mapsUrl: vTappa.mapsUrl
          },
          mixed.attivita
        ];
        setImportQueue(items.map((entity, idx) => ({
          id: `queue_${Date.now()}_${idx}`,
          entity,
          status: 'pending',
          attachment: null,
          verificationStatus: idx === 0 ? vTappa.verificationStatus : 'verified',
          verificationDetails: idx === 0 ? vTappa.verificationDetails : undefined
        })));
        setActiveQueueId(null);
        setStep('queue');
        return;
      }

      // Caso Sequenza tappe con freccia (Tokyo -> Hakone -> Kyoto)
      const seqTappe = parseTappaSequence(currentUserText);
      if (seqTappe && seqTappe.length >= 2) {
        const verifiedItems = await Promise.all(seqTappe.map(async (t) => {
          const v = await verifySingleTappa(t.titolo, { data: t.data, orario: t.orario });
          ensureOpen();
          return {
            entity: {
              ...t,
              titolo: v.titolo,
              indirizzo: v.indirizzo || t.indirizzo,
              mapsUrl: v.mapsUrl
            } as ExtractedEntity,
            verificationStatus: v.verificationStatus,
            verificationDetails: v.verificationDetails
          };
        }));
        ensureOpen();
        setImportQueue(verifiedItems.map((vi, idx) => ({
          id: `queue_${Date.now()}_${idx}`,
          entity: vi.entity,
          status: 'pending',
          attachment: null,
          verificationStatus: vi.verificationStatus,
          verificationDetails: vi.verificationDetails
        })));
        setActiveQueueId(null);
        setStep('queue');
        return;
      }

      // Caso Elenco grezzo multi-riga o numerato
      const rawLines = parseRawMultiLineTappe(currentUserText);
      if (rawLines && rawLines.length >= 2) {
        const verifiedItems = await Promise.all(rawLines.map(async (t) => {
          const v = await verifySingleTappa(t.titolo, { data: t.data, orario: t.orario });
          ensureOpen();
          return {
            entity: {
              ...t,
              titolo: v.titolo,
              indirizzo: v.indirizzo || t.indirizzo,
              mapsUrl: v.mapsUrl
            } as ExtractedEntity,
            verificationStatus: v.verificationStatus,
            verificationDetails: v.verificationDetails
          };
        }));
        ensureOpen();
        setImportQueue(verifiedItems.map((vi, idx) => ({
          id: `queue_${Date.now()}_${idx}`,
          entity: vi.entity,
          status: 'pending',
          attachment: null,
          verificationStatus: vi.verificationStatus,
          verificationDetails: vi.verificationDetails
        })));
        setActiveQueueId(null);
        setStep('queue');
        return;
      }
    }
    if (inputMode === 'chat') {
      setChatMessages(prev => [...prev, { role: 'user', text: currentUserText || `[Allegato inviato: ${attachedFile?.name}]` }]);
      setText('');
    } else {
      setStep('extracting');
    }
    
    setErrorMsg('');

    const config = getTripConfig();
    const today = new Date().toISOString().split('T')[0];
    let contextStr = `Oggi: ${today}. Viaggio: ${config?.title || 'Viaggio'} (${config?.startDate || ''} - ${config?.endDate || ''}).`;

    if (inputMode === 'chat' && chatMessages.length > 0) {
      const recentChat = chatMessages.slice(-4).map(m => `${m.role === 'user' ? 'U' : 'A'}: ${m.text}`).join(' | ');
      contextStr += ` STORICO CHAT: ${recentChat}`;
    }

    let res: any = null;

    if (attachedFiles.length > 1 && inputMode === 'import') {
      const collectedBatch: Array<{ entity: ExtractedEntity; attachment: TransportAttachment | null }> = [];
      const seenKeys = new Set<string>();
      let lastFileError = '';

      for (const att of attachedFiles) {
        ensureOpen();
        const fileRes = await extractFromAttachment(att, contextStr);
        ensureOpen();
        if (fileRes.success) {
          const candidates = (fileRes.multipleItems && fileRes.multipleItems.length > 0)
            ? fileRes.multipleItems
            : (fileRes.data && fileRes.entityType !== 'info' ? [fileRes.data] : []);
          for (const ent of candidates) {
            const key = getEntityDedupKey(ent);
            if (!seenKeys.has(key)) {
              seenKeys.add(key);
              collectedBatch.push({ entity: ent, attachment: att });
            }
          }
        } else if (fileRes.error) {
          lastFileError = fileRes.error;
        }
      }

      if (currentUserText) {
        ensureOpen();
        const textRes = await extractFromText(currentUserText, contextStr, 'import');
        ensureOpen();
        if (textRes.success) {
          const textCandidates = (textRes.multipleItems && textRes.multipleItems.length > 0)
            ? textRes.multipleItems
            : (textRes.data && textRes.entityType !== 'info' ? [textRes.data] : []);
          for (const ent of textCandidates) {
            const key = getEntityDedupKey(ent);
            if (!seenKeys.has(key)) {
              seenKeys.add(key);
              collectedBatch.push({ entity: ent, attachment: null });
            }
          }
        }
      }

      if (collectedBatch.length > 1) {
        setImportQueue(collectedBatch.map((item, index) => ({
          id: `queue_${Date.now()}_${index}`,
          entity: item.entity,
          status: 'pending',
          attachment: item.attachment
        })));
        setActiveQueueId(null);
        setStep('queue');
        return;
      }

      if (collectedBatch.length === 1) {
        await prepareReviewForEntity(collectedBatch[0].entity, collectedBatch[0].attachment);
        return;
      }

      res = { success: false, error: lastFileError || 'Nessuna prenotazione valida trovata nei file allegati.' };
    } else if (attachedFile) {
      // Se l'utente ha allegato un file, usa l'estrazione visiva/documentale multimodale
      res = await extractFromAttachment(attachedFile, contextStr);
    } else {
      res = await extractFromText(currentUserText, contextStr, inputMode);
    }

    ensureOpen();
    if (res.success && (res.data || res.multipleItems?.length)) {
      if (inputMode === 'chat' || res.entityType === 'info') {
        const d: any = res.data;
        setChatMessages(prev => [...prev, { 
          role: 'ai', 
          text: d.message || '', 
          suggestions: d.suggestion ? [d.suggestion] : (d.suggestions || []) 
        }]);
        setStep('input');
        setTimeout(() => {
          const el = document.getElementById('chat-scroll-container');
          if (el) el.scrollTop = el.scrollHeight;
        }, 100);
        return;
      }

      // Se sono state rilevate più prenotazioni distinte (es. Volo andata + ritorno)
      if (res.multipleItems && res.multipleItems.length > 1) {
        const seenKeys = new Set<string>();
        const dedupedItems = res.multipleItems.filter((entity: ExtractedEntity) => {
          const k = getEntityDedupKey(entity);
          if (seenKeys.has(k)) return false;
          seenKeys.add(k);
          return true;
        });
        if (dedupedItems.length > 1) {
          setImportQueue(dedupedItems.map((entity: ExtractedEntity, index: number) => ({
            id: `queue_${Date.now()}_${index}`,
            entity,
            status: 'pending',
            attachment: attachedFile
          })));
          setActiveQueueId(null);
          setStep('queue');
          return;
        }
        if (dedupedItems.length === 1) {
          await prepareReviewForEntity(dedupedItems[0], attachedFile);
          return;
        }
      }

      // Singola prenotazione estratta
      if (res.data) {
        await prepareReviewForEntity(res.data, attachedFile);
        return;
      }
    }

    setErrorMsg(res?.error || 'Estrazione fallita.');
    if (inputMode === 'chat') {
      setChatMessages(prev => [...prev, { role: 'ai', text: res?.error || 'Errore di comunicazione col Concierge.' }]);
      setStep('input');
    } else {
      setStep('error');
    }
    } catch (err) {
      if (!canContinue()) return;
      setErrorMsg(err instanceof Error ? err.message : 'Estrazione non completata.');
      setStep(inputMode === 'chat' ? 'input' : 'error');
    } finally {
      if (canContinue()) extractInFlightRef.current = false;
    }
  };

  const handleSave = async () => {
    if (!canContinue() || reviewConflict || saveInFlightRef.current || (existingData && !duplicateConfirmed)) return;
    const parts = String(editData.title || '').split('->').map(s=>s.trim());
    const reviewIdentity = {type:editData.category,name:editData.title,title:editData.title,titolo:editData.title,nome:editData.title,
      date:editData.dateStart,data:editData.dateStart,checkIn:editData.dateStart,
      departureLocation:parts[0],arrivalLocation:parts[1]};
    if (!hasImportIdentity(reviewIdentity)) {
      setErrorMsg(editData.category === 'trasporto' ? 'Inserisci partenza -> arrivo e una data valida.' : 'Inserisci un titolo e una data validi.');
      return;
    }
    saveInFlightRef.current = true;
    setStep('saving');
    try {
      const now = Date.now();
      const cat = editData.category;
      const att = editData.attachmentToSave as TransportAttachment | undefined;
      
      ensureOpen();
      if (existingData) {
        // UPDATE (Unione intelligente con preservazione allegati e campi)
        if (cat === 'alloggio') {
          const existingAtts = existingData.attachments || [];
          const updatedAtts = att ? [...existingAtts.filter((a: any) => a.id !== att.id), att] : existingAtts;
          const updated = {
            ...existingData,
            name: editData.title || existingData.name,
            location: editData.location || existingData.location,
            address: editData.address || editData.location || existingData.address,
            checkIn: editData.dateStart || existingData.checkIn,
            checkOut: editData.dateEnd || existingData.checkOut,
            checkInTime: editData.time || existingData.checkInTime,
            cost: editData.cost || existingData.cost,
            bookingCode: editData.bookingCode || existingData.bookingCode,
            notes: editData.notes || existingData.notes,
            attachments: updatedAtts,
            updatedAt: now
          };
          await storageService.saveAccommodation(updated, true, existingData);

        } else if (cat === 'tappa') {
          await storageService.updateTappa(existingData.id, {
            titolo: editData.title,
            data: editData.dateStart,
            date: editData.dateStart,
            orario: editData.time || undefined,
            time: editData.time || undefined,
            indirizzo: editData.location || undefined,
            mapsUrl: editData.location || undefined,
            sottocategoria: editData.sottocategoria || existingData.sottocategoria,
            nota: editData.notes,
            ...(att ? {attachments:[...(existingData.attachments || []).filter((a: TransportAttachment)=>a.id !== att.id),att]} : {})
          }, existingData);

        } else if (cat === 'trasporto') {
          const parts = editData.title.split('->').map((s: string) => s.trim());
          const existingAtts = existingData.attachments || [];
          const updatedAtts = att ? [...existingAtts.filter((a: any) => a.id !== att.id), att] : existingAtts;
          const updated = {
            ...existingData,
            carrier: editData.carrier || existingData.carrier,
            departureLocation: parts[0] || editData.title,
            arrivalLocation: parts[1] || existingData.arrivalLocation || '',
            date: editData.dateStart || existingData.date,
            arrivalDate: editData.dateEnd || existingData.arrivalDate,
            cost: editData.cost || existingData.cost,
            departureTime: editData.time || existingData.departureTime,
            arrivalTime: editData.arrivalTime || existingData.arrivalTime,
            layover: editData.layover ? { ...existingData.layover, ...editData.layover } : existingData.layover,
            bookingCode: editData.bookingCode || existingData.bookingCode,
            notes: editData.notes || existingData.notes,
            attachments: updatedAtts,
            updatedAt: now
          };
          await storageService.saveTransport(updated, existingData);

        } else if (cat === 'attivita') {
          const existingAtts = existingData.attachments || [];
          const updatedAtts = att ? [...existingAtts.filter((a: any) => a.id !== att.id), att] : existingAtts;
          const actDate = editData.dateStart || existingData.date;
          const updated = {
            ...existingData,
            title: editData.title || existingData.title,
            location: editData.location || existingData.location,
            date: actDate,
            time: editData.time || existingData.time,
            orarioRitrovo: (editData.orarioRitrovo || '').trim() || existingData.orarioRitrovo,
            platform: (editData.platform || '').trim() || existingData.platform,
            openingHours: (editData.openingTime || editData.closingTime)
              ? buildOpeningHoursFromTimes(editData.openingTime || '', editData.closingTime || '', existingData.openingHours, actDate, 'verified')
              : existingData.openingHours,
            cost: editData.cost || existingData.cost,
            qrCode: editData.bookingCode || existingData.qrCode,
            notes: editData.notes || existingData.notes,
            attachments: updatedAtts,
            updatedAt: now
          };
          await storageService.saveActivity(updated, true, existingData);

        } else if (cat === 'ristorante') {
          const existingAtts = existingData.attachments || [];
          const updatedAtts = att ? [...existingAtts.filter((a: any) => a.id !== att.id), att] : existingAtts;
          const updated = {
            ...existingData,
            nome: editData.title || existingData.nome,
            indirizzo: editData.location || existingData.indirizzo,
            data: editData.dateStart || existingData.data,
            date: editData.dateStart || existingData.date,
            budget: editData.cost || existingData.budget,
            nota: editData.notes || existingData.nota,
            attachments: updatedAtts,
            updatedAt: now
          };
          await storageService.updateRistorante(existingData.id, updated, existingData);

        } else if (cat === 'shopping') {
          const existingAtts = existingData.attachments || [];
          const updatedAtts = att ? [...existingAtts.filter((a: any) => a.id !== att.id), att] : existingAtts;
          const updated = {
            ...existingData,
            nome: editData.title || existingData.nome,
            indirizzo: editData.location || existingData.indirizzo,
            data: editData.dateStart || existingData.data,
            date: editData.dateStart || existingData.date,
            dayId: editData.dateStart ? `day_${editData.dateStart}` : existingData.dayId,
            orario: editData.time || existingData.orario,
            budget: editData.cost || existingData.budget,
            cost: editData.cost || existingData.cost,
            sottocategoria: editData.sottocategoria || existingData.sottocategoria || 'Altro',
            nota: editData.notes || existingData.nota,
            attachments: updatedAtts,
            updatedAt: now
          };
          await storageService.saveShopping(updated, true, existingData);

        } else {
          throw new Error(`Tipologia '${cat}' non supportata per l'aggiornamento.`);
        }
      } else {
        // CREATE (Nuovo inserimento con persistenza e sincronizzazione)
        if (cat === 'alloggio') {
          const newAlloggio = {
            id: generateId('alloggio'),
            name: editData.title,
            location: editData.location || '',
            checkIn: editData.dateStart || '',
            checkOut: editData.dateEnd || editData.dateStart || '',
            checkInTime: editData.time || '',
            address: editData.address || editData.location || '',
            cost: editData.cost || '',
            bookingCode: editData.bookingCode || '',
            notes: editData.notes || '',
            status: 'prenotato',
            attachments: att ? [att] : [],
            createdAt: now,
            updatedAt: now
          };
          await storageService.saveAccommodation(newAlloggio as any);

        } else if (cat === 'tappa') {
          const newTappa = {
            titolo: editData.title,
            data: editData.dateStart,
            date: editData.dateStart,
            dayId: editData.dateStart ? `day_${editData.dateStart}` : undefined,
            orario: editData.time || undefined,
            time: editData.time || undefined,
            indirizzo: editData.location || undefined,
            mapsUrl: editData.location || undefined,
            sottocategoria: editData.sottocategoria || 'Tappa',
            nota: editData.notes,
            attachments: att ? [att] : [],
          };
          await storageService.addTappa(newTappa);

        } else if (cat === 'trasporto') {
          const parts = editData.title.split('->').map((s: string) => s.trim());
          const newTr = {
            id: generateId('trasporto'),
            type: (editData.tipoTrasporto || 'volo') as any,
            carrier: editData.carrier || '',
            date: editData.dateStart || '',
            arrivalDate: editData.dateEnd || editData.dateStart || '',
            departureLocation: parts[0] || editData.title,
            arrivalLocation: parts[1] || '',
            cost: editData.cost || '',
            departureTime: editData.time || '',
            arrivalTime: editData.arrivalTime || '',
            layover: editData.layover || undefined,
            bookingCode: editData.bookingCode || '',
            notes: editData.notes || '',
            status: 'prenotato',
            attachments: att ? [att] : [],
            createdAt: now,
            updatedAt: now
          };
          await storageService.saveTransport(newTr as any);

        } else if (cat === 'attivita') {
          const actDate = editData.dateStart || '';
          const newAct = {
            id: generateId('attivita'),
            dayId: actDate ? `day_${actDate}` : 'day_1',
            date: actDate,
            title: editData.title,
            location: editData.location || '',
            cost: editData.cost || '',
            time: editData.time || '',
            orarioRitrovo: (editData.orarioRitrovo || '').trim() || undefined,
            platform: (editData.platform || '').trim() || undefined,
            openingHours: (editData.openingTime || editData.closingTime)
              ? buildOpeningHoursFromTimes(editData.openingTime || '', editData.closingTime || '', undefined, actDate, 'verified')
              : undefined,
            qrCode: editData.bookingCode || '',
            category: 'visita',
            status: 'prenotato',
            notes: editData.notes || '',
            attachments: att ? [att] : [],
            createdAt: now,
            updatedAt: now
          };
          await storageService.saveActivity(newAct as any);

        } else if (cat === 'ristorante') {
          const newRist = {
            id: generateId('rist'),
            nome: editData.title,
            data: editData.dateStart || '',
            date: editData.dateStart || '',
            dayId: editData.dateStart ? `day_${editData.dateStart}` : 'day_1',
            indirizzo: editData.location || '',
            budget: editData.cost || '',
            orario: editData.time || '',
            nota: editData.notes || '',
            attachments: att ? [att] : [],
            createdAt: now,
            updatedAt: now
          };
          await storageService.saveRistorante(newRist as any);

        } else if (cat === 'shopping') {
          const newShop = {
            id: generateId('shop'),
            nome: editData.title,
            data: editData.dateStart || '',
            date: editData.dateStart || '',
            dayId: editData.dateStart ? `day_${editData.dateStart}` : 'day_1',
            indirizzo: editData.location || '',
            budget: editData.cost || '',
            cost: editData.cost || '',
            orario: editData.time || '',
            sottocategoria: editData.sottocategoria || 'Altro',
            nota: editData.notes || '',
            attachments: att ? [att] : [],
            createdAt: now,
            updatedAt: now
          };
          await storageService.saveShopping(newShop as any);

        } else {
          throw new Error(`Tipologia '${cat}' non supportata per la creazione.`);
        }
      }
      
      ensureOpen();
      onSaved?.(cat as any);
      if (activeQueueId) {
        setImportQueue(queue => queue.map(item => item.id === activeQueueId ? { ...item, status: 'approved' } : item));
        setActiveQueueId(null);
        setExistingData(null);
        setEditData({});
        setStep('queue');
      } else {
        setStep('done');
        setTimeout(() => { if (canContinue()) closeSmart(); }, 1800);
      }
    } catch (err) {
      if (!canContinue()) return;
      console.error('Errore salvataggio:', err);
      setErrorMsg(err instanceof Error ? err.message : 'Errore salvataggio.');
      setStep('review');
    } finally {
      if (canContinue()) saveInFlightRef.current = false;
    }
  };

  // Direct approval is deliberately create-only. Any candidate match must go
  // through the explicit single-record review instead of a blind batch merge.
  const saveEntityDirectly = async (entity: ExtractedEntity, att?: TransportAttachment | null): Promise<boolean> => {
    ensureOpen();
    if (!hasImportIdentity(entity)) return false;
    const matches = await findExistingForEntity(entity);
    ensureOpen();
    if (matches.length) return false;
    const now = Date.now();
    const attachments = att ? [att] : [];
    const common = { createdAt:now,updatedAt:now,attachments };
    switch (entity.type) {
      case 'tappa': {
        const t = entity as ExtractedTappa;
        const time = t.orario || t.time;
        await storageService.addTappa({
          titolo:t.titolo,data:t.data,date:t.data,dayId:`day_${t.data}`,orario:time || undefined,time:time || undefined,
          timeStatus:time?'confermato':'non_specificato',indirizzo:t.indirizzo || undefined,
          mapsUrl:t.mapsUrl || (t.indirizzo?.startsWith('http')?t.indirizzo:undefined),
          sottocategoria:t.sottocategoria || 'Tappa',nota:t.nota,attachments,
        });
        break;
      }
      case 'attivita': {
        const act = entity;
        await storageService.saveActivity({
          ...common,id:generateId('attivita'),dayId:`day_${act.date}`,date:act.date,title:act.title,
          location:act.location || '',cost:act.cost || '',time:act.time || '',
          orarioRitrovo:(act.orarioRitrovo || '').trim() || undefined,platform:(act.platform || '').trim() || undefined,
          openingHours:(act.openingTime || act.closingTime)?buildOpeningHoursFromTimes(act.openingTime || '',act.closingTime || '',undefined,act.date,'verified'):undefined,
          timeStatus:act.time?'confermato':'non_specificato',qrCode:act.bookingCode || '',category:'visita',
          status:'prenotato',notes:act.notes || ''
        } as any);
        break;
      }
      case 'alloggio': {
        const a = entity;
        await storageService.saveAccommodation({
          ...common,id:generateId('alloggio'),name:a.name,location:a.location || '',checkIn:a.checkIn,
          checkOut:a.checkOut || a.checkIn,checkInTime:a.checkInTime || '',address:a.address || a.location || '',
          cost:a.cost || '',bookingCode:a.bookingCode || '',notes:a.notes || '',status:'prenotato'
        } as any);
        break;
      }
      case 'ristorante': {
        const r = entity;
        await storageService.saveRistorante({
          ...common,id:generateId('rist'),nome:r.name,data:r.date,date:r.date,dayId:`day_${r.date}`,
          indirizzo:r.location || '',budget:r.cost || '',orario:r.time || '',timeStatus:r.time?'confermato':'non_specificato',
          nota:r.notes || ''
        } as any);
        break;
      }
      case 'trasporto': {
        const tr = entity;
        await storageService.saveTransport({
          ...common,id:generateId('trasporto'),type:tr.tipoTrasporto || 'volo',carrier:tr.carrier || '',
          date:tr.date,arrivalDate:tr.arrivalDate || tr.date,departureLocation:tr.departureLocation,
          arrivalLocation:tr.arrivalLocation,cost:tr.cost || '',departureTime:tr.departureTime || '',
          arrivalTime:tr.arrivalTime || '',layover:tr.layover || undefined,bookingCode:tr.bookingCode || '',
          notes:tr.notes || '',status:'prenotato'
        } as any);
        break;
      }
      case 'shopping': {
        const item = entity;
        await storageService.saveShopping({
          ...common,id:generateId('shop'),nome:item.nome,data:item.data,date:item.data,dayId:`day_${item.data}`,
          indirizzo:item.indirizzo || '',budget:item.budget || '',cost:item.budget || '',orario:item.orario || '',
          sottocategoria:item.sottocategoria || 'Altro',nota:item.nota || ''
        } as any);
        break;
      }
      default: throw new Error('Tipologia non supportata.');
    }
    ensureOpen();
    return true;
  };

  const handleReviewQueueItem = async (item: ImportQueueItem) => {
    if (!canContinue() || saveInFlightRef.current || item.status !== 'pending') return;
    saveInFlightRef.current = true;setIsBulkSaving(true);setErrorMsg('');
    try { await prepareReviewForEntity(item.entity,item.attachment,item.id); }
    catch (err) { if (canContinue()) setErrorMsg(err instanceof Error ? err.message : 'Revisione non disponibile.'); }
    finally { if (canContinue()) {saveInFlightRef.current=false;setIsBulkSaving(false);} }
  };
  const handleApproveSingle = async (queueItem: ImportQueueItem) => {
    if (!canContinue() || saveInFlightRef.current || queueItem.status !== 'pending') return;
    saveInFlightRef.current = true;setIsBulkSaving(true);setErrorMsg('');setSuccessMsg('');
    try {
      const saved = await saveEntityDirectly(queueItem.entity, queueItem.attachment);
      ensureOpen();
      if (saved) setImportQueue(queue => queue.map(i => i.id === queueItem.id ? { ...i, status: 'approved' } : i));
      else await prepareReviewForEntity(queueItem.entity, queueItem.attachment, queueItem.id);
    } catch (err: any) {
      if (canContinue()) setErrorMsg(err?.message || 'Errore durante il salvataggio.');
    } finally {
      if (canContinue()) { saveInFlightRef.current = false;setIsBulkSaving(false); }
    }
  };

  const handleApproveAllPending = async () => {
    if (!canContinue() || saveInFlightRef.current) return;
    saveInFlightRef.current = true;setIsBulkSaving(true);setErrorMsg('');setSuccessMsg('');
    let count = 0;let review = 0;
    try {
      const pending = importQueue.filter(i => i.status === 'pending');
      for (const item of pending) {
        ensureOpen();
        const saved = await saveEntityDirectly(item.entity, item.attachment);
        ensureOpen();
        if (saved) {
          count++;
          setImportQueue(queue => queue.map(i => i.id === item.id ? { ...i,status:'approved' } : i));
        } else review++;
      }
      setSuccessMsg(`${count} ${count===1?'voce salvata':'voci salvate'}. ${review ? review + ' da verificare singolarmente (possibile duplicato o dati mancanti).' : 'Le voci saltate restano escluse.'}`);
    } catch (err: any) {
      if (canContinue()) setErrorMsg(`${count} voci salvate. ${err?.message || 'Salvataggio interrotto.'} Riprova per le voci ancora in attesa.`);
    } finally {
      if (canContinue()) { saveInFlightRef.current = false;setIsBulkSaving(false); }
    }
  };

  const entityLabel: Record<string, string> = {
    alloggio: '🏨 Alloggio',
    tappa: '📍 Tappa',
    trasporto: '🚆/✈️ Trasporto',
    attivita: '🎫 Attività',
    ristorante: '🍝 Ristorante',
    shopping: '🛍️ Shopping / Spesa',
    sconosciuto: '❓ Sconosciuto',
  };

  const isInputStep = step === 'input' || (step === 'extracting' && inputMode === 'chat');
  const sheetOverlayStyle: React.CSSProperties | undefined = viewportBox
    ? { top: `${viewportBox.offsetTop}px`, height: `${viewportBox.height}px`, bottom: 'auto', paddingBottom: '0.35rem' }
    : undefined;
  const sheetPanelStyle: React.CSSProperties | undefined = viewportBox
    ? { maxHeight: `${Math.max(240, viewportBox.height - 12)}px` }
    : undefined;

  const modalContent = (
    <>
      {/* Hidden file input per 'Allega prenotazione' (supporta selezione multipla di PDF e screenshot) */}
      <input
        type="file"
        multiple
        ref={fileInputRef}
        onChange={handleFileSelect}
        accept={`${IMAGE_OR_PDF_FILE_ACCEPT},.eml,message/rfc822`}
        className="hidden"
      />

      {/* Backdrop */}
      <div
        className="fixed inset-0 z-[80] bg-slate-900/40 backdrop-blur-xs"
        onClick={step === 'extracting' || step === 'saving' || isBulkSaving ? undefined : closeSmart}
      />

      {/* Sheet Light */}
      <div
        className="app-sheet-overlay fixed inset-0 z-[90] flex items-end sm:items-center justify-center pointer-events-none"
        style={sheetOverlayStyle}
      >
        <div
          style={sheetPanelStyle}
          className={`app-sheet-panel pointer-events-auto w-full max-w-lg mx-auto bg-white border border-slate-200/90 sm:rounded-3xl rounded-t-3xl shadow-2xl flex flex-col ${isInputStep ? 'overflow-hidden' : 'overflow-y-auto'} pt-4 px-4 sm:pt-6 sm:px-6 [@media(max-height:640px)]:pt-3 animate-slide-up text-slate-800`}
        >

          {/* ─── Header HouniAI Light ─── */}
          <div className="flex items-center justify-between mb-3 [@media(max-height:640px)]:mb-1.5 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 [@media(max-height:520px)]:w-8 [@media(max-height:520px)]:h-8 shrink-0 rounded-2xl bg-[#FF6B5F] text-white flex items-center justify-center shadow-md shadow-[#FF6B5F]/20">
                <TrailAi size={22} active />
              </div>
              <div className="min-w-0">
                <h2 className="text-[#172033] font-extrabold text-lg [@media(max-height:520px)]:text-base leading-tight truncate break-words font-brand-title">HouniAI</h2>
                <p className="text-slate-500 text-xs mt-0.5 truncate break-words font-brand-body [@media(max-height:520px)]:hidden">L'assistente di viaggio per il tuo itinerario</p>
              </div>
            </div>
            {step !== 'extracting' && step !== 'saving' && !isBulkSaving && (
              <button
                type="button"
                onClick={closeSmart}
                aria-label="Chiudi HouniAI"
                className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-500 hover:bg-slate-200 hover:text-[#172033] transition-colors cursor-pointer shrink-0"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>

          {/* ─── Indicatore Quote HouniAI con Countdown ─── */}
          {(() => {
            let quotaStatusText = '';
            let dotColor = 'bg-emerald-500';

            if (minuteCountdown > 0) {
              quotaStatusText = `Troppe richieste · Riprova tra ${minuteCountdown}s`;
              dotColor = 'bg-amber-500 animate-pulse';
            } else if (quotaState.isSharedLimitReached) {
              quotaStatusText = `Disponibilità globale condivisa esaurita · Reset tra ${countdownStr}`;
              dotColor = 'bg-amber-500';
            } else if (quotaState.remainingToday === 0) {
              quotaStatusText = `Quota personale esaurita (0/${quotaState.maxDaily}) · Ripristino tra ${countdownStr}`;
              dotColor = 'bg-amber-500';
            } else {
              quotaStatusText = `${quotaState.remainingToday} richieste disponibili · Ripristino tra ${countdownStr}`;
              dotColor = 'bg-emerald-500';
            }

            return (
              <div className="flex items-center justify-between px-3 py-1.5 [@media(max-height:520px)]:py-1 rounded-xl bg-slate-50 border border-slate-200/80 text-xs mb-3 [@media(max-height:640px)]:mb-1.5 shadow-2xs shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${dotColor}`} />
                  <span className="font-semibold text-slate-700 truncate">
                    {quotaStatusText}
                  </span>
                </div>
                <span
                  className="text-[10px] text-slate-400 font-medium shrink-0 ml-2 cursor-help"
                  title={`Reset a mezzanotte UTC (ore ${formatLocalResetTime(quotaState.resetAtUtc)} locali). Limite personale: ${quotaState.maxDaily}/giorno.`}
                >
                  Reset ore {formatLocalResetTime(quotaState.resetAtUtc)}
                </span>
              </div>
            );
          })()}

          {/* ─── Step: GMAIL LOADING ─── */}
          {step === 'gmailLoading' && (
            <div className="py-12 flex flex-col items-center justify-center text-center">
              <div className="w-12 h-12 border-4 border-slate-200 border-t-[#FF6B5F] rounded-full animate-spin mb-4" />
              <h3 className="text-[#172033] font-bold mb-2">Ricerca in Gmail...</h3>
              <p className="text-slate-500 text-sm">Cerco email di viaggio tra le date selezionate.</p>
            </div>
          )}

          {/* ─── Step: INPUT ─── */}
          {(step === 'input' || (step === 'extracting' && inputMode === 'chat')) && (
            <div className="flex-1 min-h-0 flex flex-col gap-2.5 sm:gap-3 sm:min-h-[min(56dvh,480px)] [@media(max-height:640px)]:min-h-0 [@media(max-height:640px)]:gap-1.5">
              <div className="flex gap-2 p-1 bg-[#F8F7F3] rounded-xl shrink-0 border border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setInputMode('import')}
                  className={`flex-1 py-2 [@media(max-height:520px)]:py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${inputMode === 'import' ? 'bg-[#172033] text-white shadow-xs' : 'text-slate-600 hover:text-[#172033]'}`}
                >
                  Importa Prenotazioni
                </button>
                <button
                  type="button"
                  onClick={() => setInputMode('chat')}
                  disabled={!EXTERNAL_AI_ENABLED}
                  className={`flex-1 py-2 [@media(max-height:520px)]:py-1.5 text-xs font-bold rounded-lg transition-all ${EXTERNAL_AI_ENABLED ? 'cursor-pointer' : 'cursor-not-allowed opacity-45'} ${inputMode === 'chat' ? 'bg-[#172033] text-white shadow-xs' : 'text-slate-600 hover:text-[#172033]'}`}
                >
                  {EXTERNAL_AI_ENABLED ? 'Chiedi al Concierge' : 'Concierge non attivo'}
                </button>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto pr-0.5 space-y-2.5 [@media(max-height:640px)]:space-y-2 custom-scrollbar overscroll-contain">
              {inputMode === 'chat' && (
                <div id="chat-scroll-container" className="overflow-y-auto space-y-4 pr-1 custom-scrollbar min-h-[84px] sm:min-h-[160px] [@media(max-height:640px)]:min-h-[60px] max-h-[380px]">
                  {chatMessages.length === 0 && (
                     <div className="text-center text-slate-500 text-sm py-10">
                       Chiedi consigli al tuo Concierge di viaggio...
                     </div>
                  )}
                  {chatMessages.map((msg, i) => (
                    <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                      {msg.role === 'ai' && (
                        <div className="w-8 h-8 shrink-0 rounded-full bg-[#FF6B5F] text-white flex items-center justify-center text-sm mr-2 mt-1 shadow-xs">
                          <TrailAi size={16} active />
                        </div>
                      )}
                      <div className={`max-w-[85%] px-4 py-2.5 rounded-2xl whitespace-pre-wrap break-words text-sm ${
                        msg.role === 'user' 
                          ? 'bg-[#FF6B5F] text-white rounded-br-sm shadow-xs' 
                          : 'bg-[#F8F7F3] text-slate-800 rounded-tl-sm border border-slate-200/90 shadow-2xs'
                      }`}>
                        {msg.role === 'ai' ? renderMessage(msg.text) : msg.text}
                        
                        {msg.suggestions && msg.suggestions.length > 0 && (
                          <div className="mt-3 space-y-2">
                            {msg.suggestions.map((s: any, idx: number) => (
                              <div key={idx} className="bg-white p-2.5 rounded-xl border border-slate-200">
                                <div className="flex justify-between items-center mb-1">
                                  <span className="font-bold text-[#172033]">{s.title || s.name || s.nome}</span>
                                </div>
                                {(s.location || s.indirizzo) && <div className="text-xs text-slate-500 mb-2">📍 {s.location || s.indirizzo}</div>}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPickerDate(s.date || s.checkIn || defaultSuggestionDate());
                                    setPickerTime(s.time || s.departureTime || '');
                                    setPendingSuggestion(s);
                                  }}
                                  className="w-full py-1.5 rounded-lg bg-[#FF6B5F]/10 text-[#FF6B5F] text-xs font-bold hover:bg-[#FF6B5F]/20 transition cursor-pointer"
                                >
                                  + Aggiungi all'itinerario
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                  {step === 'extracting' && inputMode === 'chat' && (
                    <div className="flex justify-start">
                       <div className="w-8 h-8 shrink-0 rounded-full bg-[#FF6B5F]/20 border border-[#FF6B5F]/30 flex items-center justify-center text-sm mr-2 animate-pulse text-[#FF6B5F]">✨</div>
                       <div className="bg-[#F8F7F3] px-4 py-2.5 rounded-2xl rounded-tl-sm text-slate-600 text-sm italic border border-slate-200">Sto analizzando...</div>
                    </div>
                  )}
                </div>
              )}

              {/* Box Allegati Caricati (uno o più PDF / screenshot) */}
              {attachedFiles.length > 0 && (
                <div className="space-y-1.5 max-h-36 overflow-y-auto pr-0.5 shrink-0 custom-scrollbar">
                  {attachedFiles.map((fileItem, idx) => (
                    <div key={`${fileItem.name}_${idx}`} className="p-2.5 bg-[#F8F7F3] border border-slate-200 rounded-2xl flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-xl bg-[#FF6B5F]/15 text-[#FF6B5F] flex items-center justify-center text-base shrink-0">
                          {fileItem.type === 'pdf' ? '📄' : '🖼️'}
                        </div>
                        <div className="min-w-0">
                          <p className="text-[#172033] text-xs font-bold truncate">{fileItem.name}</p>
                          <p className="text-slate-500 text-[10px]">{formatFileSize(fileItem.size)} • Pronto per analisi</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {fileItem.type === 'pdf' && (
                          <button
                            type="button"
                            onClick={() => openAttachmentInNewTab(fileItem.dataUrl, fileItem.name)}
                            className="px-2 py-1 text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 bg-indigo-50 rounded-lg transition"
                            title="Anteprima PDF"
                          >
                            Apri ↗
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setAttachedFiles(prev => prev.filter((_, i) => i !== idx))}
                          className="w-7 h-7 rounded-lg bg-rose-50 text-rose-600 hover:bg-rose-100 flex items-center justify-center text-xs font-bold transition cursor-pointer"
                          title="Rimuovi allegato"
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Avviso Privacy AI Compatto ed Espandibile */}
              <div className="rounded-xl border border-slate-200/80 bg-[#F8F7F3] p-2.5 text-[11px] text-slate-600 shrink-0">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-slate-500 text-xs shrink-0">🔒</span>
                    <span className="font-semibold text-[#172033] truncate">Privacy AI: invio solo dopo conferma</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowPrivacyDetails(!showPrivacyDetails)}
                    className="text-[10px] font-bold text-[#FF6B5F] hover:underline shrink-0 cursor-pointer flex items-center gap-0.5"
                    aria-expanded={showPrivacyDetails}
                  >
                    <span>{showPrivacyDetails ? 'Meno info' : 'Come sono protetti i dati?'}</span>
                    <span className={`text-[9px] transition-transform ${showPrivacyDetails ? 'rotate-180' : ''}`}>▾</span>
                  </button>
                </div>
                {showPrivacyDetails && (
                  <p className="mt-2 pt-2 border-t border-slate-200 text-[10px] leading-relaxed text-slate-500 animate-fade-in">
                    HouniAI usa modelli ospitati direttamente da Cloudflare. Cloudflare dichiara zero conservazione per l’inferenza standard e nessun uso dei contenuti per addestrare modelli. Nessun file viene inviato automaticamente; puoi sempre continuare manualmente.
                  </p>
                )}
              </div>

              

              {/* Area Input Testo */}
              <div className="relative">
                <textarea
                  ref={textAreaRef}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onFocus={(e) => e.currentTarget.scrollIntoView({ block: 'nearest', behavior: 'smooth' })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && inputMode === 'chat') {
                      e.preventDefault();
                      handleExtract();
                    }
                  }}
                  placeholder={
                    inputMode === 'import'
                      ? attachedFile 
                        ? "File disponibile solo sul dispositivo. Consulta i dati e inseriscili nelle schede manuali."
                        : "Puoi consultare qui testo, PDF o immagini senza inviarli a servizi AI esterni."
                      : "Scrivi un messaggio o chiedi un consiglio al Concierge..."
                  }
                  className={`w-full p-3.5 sm:p-4 bg-[#F8F7F3] border border-slate-200 text-[#172033] text-sm resize-none focus:outline-none focus:border-[#FF6B5F] focus:ring-1 focus:ring-[#FF6B5F]/30 placeholder:text-slate-400 ${inputMode === 'chat' ? 'h-20 [@media(max-height:640px)]:h-16 rounded-2xl pr-14' : 'h-24 sm:h-32 [@media(max-height:640px)]:h-20 rounded-2xl leading-relaxed'}`}
                />
                {inputMode === 'chat' && (
                  <button
                    onClick={handleExtract}
                    disabled={!EXTERNAL_AI_ENABLED || isProcessingFile || step==='extracting' || (!text.trim() && !attachedFile)}
                    className="absolute right-3 top-3 bottom-3 w-10 h-10 rounded-xl bg-[#FF6B5F] text-white flex items-center justify-center hover:bg-[#e85c50] disabled:opacity-50 transition cursor-pointer shadow-md"
                    title="Invia messaggio"
                  >
                    <svg className="w-5 h-5 ml-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8"/></svg>
                  </button>
                )}
              </div>
              {inputMode === 'import' && step === 'input' && <DayPlanImportPanel key={openScope.tripId} text={text} onText={setText} scope={openScope} />}
              </div>

              {/* Pulsanti Azione fissi in basso dentro il foglio anche con tastiera aperta */}
              <div className="flex flex-wrap sm:flex-nowrap gap-2 shrink-0 pt-2 [@media(max-height:640px)]:pt-1.5 border-t border-slate-100/80 bg-white">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isProcessingFile}
                  className="flex-1 sm:flex-none px-4 py-3 [@media(max-height:640px)]:py-2 rounded-xl font-bold bg-[#F8F7F3] hover:bg-slate-100 border border-slate-200 text-[#172033] text-xs flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer shadow-2xs hover:border-slate-300"
                  title="Carica documento PDF, biglietto o screenshot di prenotazione"
                >
                  <svg className="w-4 h-4 text-[#FF6B5F] shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
                  </svg>
                  <span className="truncate">{attachedFiles.length > 0 ? `+ Aggiungi file (${attachedFiles.length})` : '📎 Allega prenotazione'}</span>
                </button>

                {inputMode === 'import' && (
                  <button
                    type="button"
                    onClick={handleExtract}
                    disabled={!EXTERNAL_AI_ENABLED || isProcessingFile || (!text.trim() && attachedFiles.length === 0)}
                    className="flex-1 py-3 [@media(max-height:640px)]:py-2 px-4 rounded-xl font-bold bg-[#FF6B5F] text-white shadow-md shadow-rose-500/20 hover:bg-[#e85c50] active:scale-[0.98] transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2 text-sm"
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M13 10V3L4 14h7v7l9-11h-7z" />
                    </svg>
                    <span>{EXTERNAL_AI_ENABLED ? 'Estrai Dati con AI' : 'AI non disponibile'}</span>
                  </button>
                )}
                {!EXTERNAL_AI_ENABLED && (
                  <button
                    type="button"
                    onClick={closeSmart}
                    className="flex-1 rounded-xl border border-slate-300 px-4 py-3 [@media(max-height:640px)]:py-2 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
                  >
                    Inserisci manualmente
                  </button>
                )}
              </div>
            </div>
          )}

          {/* ─── Step: EXTRACTING ─── */}
          {step === 'extracting' && inputMode === 'import' && (
            <div className="flex flex-col items-center justify-center py-12 gap-4">
              <div className="relative w-16 h-16">
                <div className="absolute inset-0 rounded-full border-4 border-slate-200 border-t-[#FF6B5F] animate-spin" />
                <div className="absolute inset-3 rounded-full bg-slate-100 flex items-center justify-center text-xl text-[#FF6B5F]">✨</div>
              </div>
              <div className="text-center">
                <p className="font-bold text-[#172033] text-sm">L'AI sta analizzando la prenotazione...</p>
                <p className="text-xs text-slate-500 mt-1">
                  {attachedFiles.length > 1
                    ? `Lettura di ${attachedFiles.length} file (${attachedFiles.map(f => f.name).join(', ')})`
                    : attachedFile
                      ? `Lettura del file "${attachedFile.name}"`
                      : 'Strutturazione campi in corso'}
                </p>
              </div>
            </div>
          )}

          {/* ─── Step: QUEUE (revisione individuale o multipla con approvazione verificata) ─── */}
          {step === 'queue' && importQueue.length > 0 && (
            <div className="space-y-4">
              <div className="p-3 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 rounded-xl">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <p className="text-sm font-bold text-indigo-900 dark:text-indigo-200">
                      Trovate {importQueue.length} voci distinte
                    </p>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                      Salva le nuove voci insieme. Le prenotazioni già presenti richiedono una conferma singola.
                    </p>
                  </div>
                  {importQueue.some(i => i.status === 'pending') && (
                    <button
                      type="button"
                      disabled={isBulkSaving}
                      onClick={handleApproveAllPending}
                      className="px-3 py-1.5 rounded-lg bg-[#FF6B5F] hover:bg-[#e85c50] text-white text-xs font-bold transition shadow-xs cursor-pointer disabled:opacity-50"
                    >
                      {isBulkSaving ? 'Salvataggio...' : `✓ Salva nuove (${importQueue.filter(i => i.status === 'pending').length})`}
                    </button>
                  )}
                </div>
              </div>

              {errorMsg && <p role="alert" className="text-xs text-rose-700 font-semibold">{errorMsg}</p>}
              {successMsg && (
                <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-xl text-xs font-bold text-emerald-800 dark:text-emerald-200">
                  {successMsg}
                </div>
              )}

              <div className="space-y-2 max-h-[50vh] overflow-y-auto custom-scrollbar">
                {importQueue.map((queueItem) => {
                  const booking: any = queueItem.entity;
                  const statusLabel = queueItem.status === 'approved' ? 'Salvata' : queueItem.status === 'skipped' ? 'Saltata' : 'Da verificare';
                  const orarioDisplay = booking.orario || booking.time || booking.departureTime || booking.checkInTime;

                  return (
                  <div key={queueItem.id} className="p-3.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl transition flex items-center justify-between gap-3 shadow-2xs">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-semibold px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase">
                          {booking.type}
                        </span>
                        {orarioDisplay && (
                          <span className="text-xs font-mono font-bold px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-950/50 text-[#FF6B5F] border border-rose-200/60 dark:border-rose-900/40">
                            ⏰ {orarioDisplay}
                          </span>
                        )}
                        <h4 className="text-sm font-bold text-[#172033] dark:text-white truncate">
                          {booking.name || booking.title || booking.titolo || `${booking.departureLocation} -> ${booking.arrivalLocation}`}
                        </h4>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 truncate">
                        {booking.date || booking.checkIn || booking.data || 'Data da verificare'}
                        {booking.indirizzo ? ` · ${booking.indirizzo}` : ''}
                        {' · '}
                        <span className={queueItem.status === 'approved' ? 'text-emerald-600 font-bold' : queueItem.status === 'skipped' ? 'text-slate-400' : 'text-amber-600 font-semibold'}>
                          {statusLabel}
                        </span>
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-1.5 items-center">
                      {queueItem.status !== 'approved' && (
                        <>
                          <button
                            type="button"
                            disabled={isBulkSaving || queueItem.status !== 'pending'}
                            onClick={() => handleApproveSingle(queueItem)}
                            className="rounded-lg bg-emerald-600 hover:bg-emerald-700 px-2.5 py-1.5 text-[11px] font-bold text-white transition cursor-pointer"
                            title="Approva e salva questa voce"
                          >
                            ✓ Approva
                          </button>
                          <button
                            type="button"
                            disabled={isBulkSaving || queueItem.status !== 'pending'}
                            onClick={() => void handleReviewQueueItem(queueItem)}
                            className="rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 px-2 py-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200 transition cursor-pointer"
                          >
                            Modifica
                          </button>
                          <button
                            type="button"
                            disabled={isBulkSaving}
                            onClick={() => setImportQueue(queue => queue.map(item => item.id === queueItem.id ? { ...item, status: item.status === 'skipped' ? 'pending' : 'skipped' } : item))}
                            className="rounded-lg border border-slate-200 dark:border-slate-800 px-2 py-1.5 text-[11px] font-bold text-slate-400 hover:text-slate-600"
                          >
                            {queueItem.status === 'skipped' ? 'Ripristina' : 'Salta'}
                          </button>
                        </>
                      )}
                      {queueItem.status === 'approved' && (
                        <span className="px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                          ✓ Salvata
                        </span>
                      )}
                    </div>
                  </div>
                );})}
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => { setStep('input'); setSuccessMsg(''); }}
                  className="py-2 px-3 rounded-xl text-xs font-semibold border border-slate-200 text-slate-600 hover:bg-slate-50 transition cursor-pointer"
                >
                  ← Torna al testo
                </button>
                {importQueue.every(i => i.status === 'approved') && (
                  <button
                    type="button"
                    onClick={closeSmart}
                    className="py-2 px-4 rounded-xl text-xs font-bold bg-[#172033] dark:bg-white dark:text-[#172033] text-white transition cursor-pointer"
                  >
                    Fatto, chiudi ➔
                  </button>
                )}
              </div>
            </div>
          )}

          {/* ─── Step: REVIEW (Scheda di riepilogo modificabile) ─── */}
          {step === 'review' && editData && editData.category !== 'info' && (
            <div className="space-y-4">
              {errorMsg && <p role="alert" className="text-xs text-rose-700 font-semibold">{errorMsg}</p>}
              {reviewConflict ? <p role="alert" className="text-xs font-semibold text-amber-800">Più record corrispondono: per non sovrascrivere una prenotazione, modifica quella corretta nell’itinerario.</p> : existingData ? (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl mb-2">
                   <div className="flex items-start gap-2 text-amber-800">
                     <span className="text-lg">⚠️</span>
                     <div>
                       <p className="font-bold text-sm">Prenotazione già presente!</p>
                       <p className="text-xs mt-0.5 text-amber-700">
                         Trovato "{existingData.title || existingData.nome || existingData.name || existingData.titolo || [existingData.departureLocation,existingData.arrivalLocation].filter(Boolean).join(" → ")}" in questa data / codice. Puoi integrare i dati mancanti e allegare il documento senza duplicare.
                       </p>
                       <label className="mt-2 flex cursor-pointer items-start gap-2 text-xs font-semibold text-amber-900">
                         <input
                           type="checkbox"
                           checked={duplicateConfirmed}
                           onChange={(event) => setDuplicateConfirmed(event.target.checked)}
                           className="mt-0.5"
                         />
                         <span>Confermo di aggiornare questo record esistente invece di crearne uno nuovo.</span>
                       </label>
                     </div>
                   </div>
                </div>
              ) : (
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl mb-2">
                   <div className="flex items-center gap-2 text-emerald-800">
                     <span className="text-lg">✨</span>
                     <p className="font-bold text-sm">Dati estratti con successo</p>
                   </div>
                   <p className="text-xs text-slate-600 mt-1">Verifica e completa i campi prima di salvare nel tuo itinerario.</p>
                </div>
              )}

              {/* Box allegato associato alla prenotazione */}
              {editData.attachmentToSave && (
                <div className="p-2.5 bg-[#F8F7F3] border border-slate-200 rounded-xl flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span>📎</span>
                    <span className="text-[#172033] font-medium truncate">{editData.attachmentToSave.name}</span>
                    <span className="text-slate-500">({formatFileSize(editData.attachmentToSave.size)})</span>
                  </div>
                  {editData.attachmentToSave.type === 'pdf' && (
                    <button
                      type="button"
                      onClick={() => openAttachmentInNewTab(editData.attachmentToSave.dataUrl, editData.attachmentToSave.name)}
                      className="text-indigo-600 hover:text-indigo-800 font-semibold shrink-0 cursor-pointer"
                    >
                      Apri ↗
                    </button>
                  )}
                </div>
              )}

              <div className="flex flex-col gap-3">
                <div>
                  <label className="text-xs font-semibold text-slate-600 mb-1 block">Tipologia Prenotazione</label>
                  <select 
                    value={editData.category} 
                    onChange={(e) => setEditData({...editData, category: e.target.value})}
                    className="w-full bg-[#F8F7F3] text-[#172033] border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-[#FF6B5F]"
                  >
                    {Object.keys(entityLabel).filter(k => k !== 'sconosciuto').map(k => (
                      <option key={k} value={k}>{entityLabel[k]}</option>
                    ))}
                  </select>
                </div>

                {editData.category === 'trasporto' && (
                  <div>
                    <label className="text-xs font-semibold text-slate-600 mb-1 block">Mezzo di Trasporto</label>
                    <select
                      value={editData.tipoTrasporto || 'volo'}
                      onChange={(e) => setEditData({...editData, tipoTrasporto: e.target.value})}
                      className="w-full bg-[#F8F7F3] text-[#172033] border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-[#FF6B5F]"
                    >
                      <option value="volo">✈️ Volo</option>
                      <option value="treno">🚆 Treno</option>
                      <option value="traghetto">⛴️ Traghetto</option>
                      <option value="auto">🚗 Noleggio Auto</option>
                      <option value="camper">🚐 Camper</option>
                      <option value="transfer">🚐 Transfer</option>
                      <option value="taxi">🚕 Taxi</option>
                    </select>
                  </div>
                )}

                {editData.category === 'shopping' && (
                  <div>
                    <label className="text-xs font-semibold text-slate-600 mb-1 block">Sottocategoria Spesa</label>
                    <select
                      value={editData.sottocategoria || 'Altro'}
                      onChange={(e) => setEditData({...editData, sottocategoria: e.target.value})}
                      className="w-full bg-[#F8F7F3] text-[#172033] border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-[#FF6B5F]"
                    >
                      <option value="Souvenir">Souvenir & Artigianato</option>
                      <option value="Abbigliamento">Abbigliamento & Attrezzatura</option>
                      <option value="Alimentari">Alimentari & Supermercato</option>
                      <option value="Carburante">Carburante</option>
                      <option value="Altro">Altro</option>
                    </select>
                  </div>
                )}

                {editData.category === 'tappa' && (
                  <div>
                    <label className="text-xs font-semibold text-slate-600 mb-1 block">Categoria Sosta</label>
                    <select
                      value={editData.sottocategoria === 'Sosta fotografica' ? 'Spot fotografico' : (editData.sottocategoria || 'Tappa')}
                      onChange={(e) => setEditData({...editData, sottocategoria: e.target.value})}
                      className="w-full bg-[#F8F7F3] text-[#172033] border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-[#FF6B5F]"
                    >
                      <option value="Tappa">📍 Tappa</option>
                      <option value="Sosta panoramica">⛰️ Sosta panoramica</option>
                      <option value="Spot fotografico">📸 Spot fotografico</option>
                      <option value="Sosta tecnica">☕ Sosta tecnica / Pausa</option>
                    </select>
                  </div>
                )}

                <div className="overflow-y-auto max-h-[45vh] pr-1 pb-2 custom-scrollbar space-y-3 min-w-0">
                  {editData.category === 'trasporto' && editData.layover?.airport && (
                    <div className="p-2.5 bg-indigo-50 border border-indigo-200 rounded-xl text-xs text-indigo-900 flex items-center gap-2">
                      <span>🔄</span>
                      <span><strong>Scalo previsto:</strong> {editData.layover.airport} {editData.layover.duration ? `(${editData.layover.duration})` : ''}</span>
                    </div>
                  )}

                  <div className="min-w-0">
                    <label className="text-xs font-semibold text-slate-600 mb-1 block truncate">Fornitore / Nome / Titolo</label>
                    <input 
                      type="text" 
                      value={editData.title || ''} 
                      onChange={(e) => setEditData({...editData, title: e.target.value})}
                      placeholder="es. Emirates, Hotel Franz Josef, Tour Milford Sound"
                      className="w-full bg-[#F8F7F3] text-[#172033] border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-[#FF6B5F]"
                    />
                  </div>
                  
                  <div className="min-w-0">
                    <label className="text-xs font-semibold text-slate-600 mb-1 block truncate">
                      {editData.category === 'trasporto' ? 'Da -> A (Partenza -> Arrivo)' : 'Luogo / Indirizzo'}
                    </label>
                    <input
                      type="text"
                      value={editData.location || ''}
                      onChange={(e) => setEditData({...editData, location: e.target.value})}
                      placeholder={editData.category === 'trasporto' ? 'DXB -> AKL' : 'Indirizzo o città'}
                      className="w-full bg-[#F8F7F3] text-[#172033] border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-[#FF6B5F]"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
                    <div>
                      <label className="text-xs font-semibold text-slate-600 mb-1 block">
                        {editData.category === 'alloggio' ? 'Check-in' : 'Data Inizio'}
                      </label>
                      <input 
                        type="date" 
                        value={editData.dateStart || ''} 
                        onChange={(e) => setEditData({...editData, dateStart: e.target.value})}
                        className="w-full bg-[#F8F7F3] text-[#172033] border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-[#FF6B5F] [color-scheme:light]"
                      />
                    </div>
                    {editData.category !== 'alloggio' && (
                      <div>
                        <label className="text-xs font-semibold text-slate-600 mb-1 block">
                          {editData.category === 'tappa' ? 'Orario sosta (opzionale)' : 'Orario (Partenza / Inizio)'}
                        </label>
                        <TimePickerInput value={editData.time || ''} onChange={(time) => setEditData({...editData, time})} ariaLabel="Orario partenza o inizio" />
                      </div>
                    )}
                    {editData.category === 'trasporto' && (
                      <div>
                        <label className="text-xs font-semibold text-slate-600 mb-1 block">Orario Arrivo (opzionale)</label>
                        <TimePickerInput value={editData.arrivalTime || ''} onChange={(arrivalTime) => setEditData({...editData, arrivalTime})} ariaLabel="Orario arrivo" />
                      </div>
                    )}
                    {['alloggio', 'trasporto'].includes(editData.category) && (
                      <div>
                        <label className="text-xs font-semibold text-slate-600 mb-1 block">
                          {editData.category === 'alloggio' ? 'Check-out' : 'Data Arrivo / Fine'}
                        </label>
                        <input 
                          type="date" 
                          value={editData.dateEnd || ''} 
                          onChange={(e) => setEditData({...editData, dateEnd: e.target.value})}
                          className="w-full bg-[#F8F7F3] text-[#172033] border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-[#FF6B5F] [color-scheme:light]"
                        />
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
                    <div>
                      <label className="text-xs font-semibold text-slate-600 mb-1 block">Codice Prenotazione (PNR)</label>
                      <input 
                        type="text" 
                        value={editData.bookingCode || ''} 
                        onChange={(e) => setEditData({...editData, bookingCode: e.target.value})}
                        placeholder="es. 6X8Y2A o numero biglietto"
                        className="w-full bg-[#F8F7F3] text-[#172033] border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-[#FF6B5F] font-mono"
                      />
                    </div>

                    {editData.category !== 'tappa' && (
                      <div>
                        <label className="text-xs font-semibold text-slate-600 mb-1 block">Prezzo (valuta indicata)</label>
                        <input 
                          type="text" 
                          value={editData.cost || ''} 
                          onChange={(e) => setEditData({...editData, cost: e.target.value})}
                          placeholder="es. 150 EUR o 200 AUD"
                          className="w-full bg-[#F8F7F3] text-[#172033] border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-[#FF6B5F]"
                        />
                      </div>
                    )}
                  </div>

                  {editData.category === 'attivita' && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 min-w-0">
                      <div>
                        <label className="text-xs font-semibold text-slate-600 mb-1 block">Piattaforma di prenotazione</label>
                        <BookingPlatformInput
                          type="text"
                          value={editData.platform || ''}
                          onValueChange={(platform) => setEditData({ ...editData, platform })}
                          className="w-full bg-[#F8F7F3] text-[#172033] border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-[#FF6B5F]"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-semibold text-slate-600 mb-1 block">Orario di apertura</label>
                        <TimePickerInput
                          value={editData.openingTime || ''}
                          onChange={(openingTime) => setEditData({ ...editData, openingTime })}
                          ariaLabel="Orario di apertura"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-semibold text-slate-600 mb-1 block">Orario di chiusura</label>
                        <TimePickerInput
                          value={editData.closingTime || ''}
                          onChange={(closingTime) => setEditData({ ...editData, closingTime })}
                          ariaLabel="Orario di chiusura"
                        />
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="text-xs font-semibold text-slate-600 mb-1 block">🧭 Note per il Copilota</label>
                    <textarea 
                      value={editData.noteCopilota || editData.notes || ''} 
                      onChange={(e) => setEditData({...editData, notes: e.target.value, noteCopilota: e.target.value})}
                      placeholder="Istruzioni check-in, accesso, indicazioni o promemoria per il copilota..."
                      className="w-full bg-[#F8F7F3] text-[#172033] border border-slate-200 rounded-xl px-3 py-2 text-sm min-h-[70px] resize-none focus:outline-none focus:border-[#FF6B5F]"
                    />
                  </div>
                </div>
              </div>

              <div className="flex gap-3 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => activeQueueId ? setStep('queue') : setStep('input')}
                  className="flex-1 py-3 px-5 rounded-xl text-sm font-medium border border-slate-200 text-slate-600 hover:bg-slate-50 active:scale-[0.98] transition cursor-pointer"
                >
                  {activeQueueId ? '← Torna alla lista' : '← Annulla'}
                </button>
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={reviewConflict || Boolean(existingData && !duplicateConfirmed)}
                  className="flex-[2] py-3 px-6 rounded-xl text-sm font-semibold bg-[#FF6B5F] text-white shadow-md shadow-rose-500/20 hover:opacity-95 active:scale-[0.98] transition flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {existingData ? '✅ Approva aggiornamento' : '✅ Approva e salva'}
                </button>
              </div>
            </div>
          )}

          {/* ─── Step: SAVING ─── */}
          {step === 'saving' && (
            <div className="flex flex-col items-center justify-center py-10 gap-4">
              <div className="relative w-14 h-14">
                <div className="absolute inset-0 rounded-full border-4 border-slate-200 border-t-emerald-500 animate-spin" />
              </div>
              <p className="font-bold text-[#172033] text-sm">Salvataggio prenotazione in corso...</p>
            </div>
          )}

          {/* ─── Step: DONE ─── */}
          {step === 'done' && (
            <div className="flex flex-col items-center justify-center py-10 gap-3 animate-fade-in">
              <div className="w-16 h-16 rounded-full bg-emerald-50 flex items-center justify-center text-4xl shadow-sm border border-emerald-200 text-emerald-600">✅</div>
              <div className="text-center">
                <p className="font-extrabold text-[#172033] text-base">Prenotazione salvata con successo!</p>
                <p className="text-xs text-slate-500 mt-1">L'itinerario e gli allegati sono stati sincronizzati.</p>
              </div>
            </div>
          )}

          {/* ─── Step: ERROR ─── */}
          {step === 'error' && (
            <div className="space-y-4">
              <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl">
                <div className="flex items-start gap-2.5">
                  <span className="text-xl mt-0.5">⚠️</span>
                  <div className="flex-1">
                    <p className="text-sm font-bold text-rose-800">{inputMode === 'chat' ? 'Concierge non raggiungibile' : 'Estrazione non riuscita'}</p>
                    <p className="text-xs text-rose-700 mt-1 leading-relaxed">{errorMsg}</p>
                    
                    <p className="text-[11px] text-rose-700 mt-3 pt-3 border-t border-rose-200">
                      Il testo e gli allegati restano pronti: puoi riprovare senza reinserirli.
                    </p>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => { setStep('input'); setErrorMsg(''); }}
                className="w-full py-3 rounded-xl text-sm font-medium border border-slate-200 text-slate-700 hover:bg-slate-50 active:scale-[0.98] transition cursor-pointer"
              >
                ← Riprova
              </button>
            </div>
          )}

        </div>
      </div>

      {/* Mini-Modal Quando vuoi andare? */}
      {showCloudflareConsent && (
        <div className="app-modal-overlay fixed inset-0 z-[1000000] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm">
          <div role="dialog" aria-modal="true" aria-labelledby="cloudflare-ai-consent-title" className="app-modal-panel overflow-y-auto w-full max-w-md rounded-3xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-700 dark:bg-slate-900">
            <h3 id="cloudflare-ai-consent-title" className="text-lg font-extrabold text-slate-900 dark:text-white">Prima di usare HouniAI</h3>
            <div className="mt-3 space-y-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              <p>Il testo o l’immagine scelti saranno inviati a Cloudflare Workers AI solo dopo questa conferma.</p>
              <p>Cloudflare dichiara zero conservazione per l’inferenza standard e nessun addestramento sui contenuti. Può conservare metadati operativi senza il contenuto.</p>
              <p>I PDF testuali vengono letti sul dispositivo e viene inviato soltanto il testo estratto. Non inviare documenti d’identità, dati bancari o contenuti non necessari.</p>
              <p>Nessuna scheda viene salvata finché non la approvi singolarmente.</p>
            </div>
            <div className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button type="button" onClick={() => setShowCloudflareConsent(false)} className="rounded-xl border border-slate-300 px-4 py-3 text-xs font-bold text-slate-700 dark:border-slate-600 dark:text-slate-200">Continua manualmente</button>
              <button type="button" onClick={() => {
                grantCloudflareAiConsent();
                setShowCloudflareConsent(false);
                void handleExtract();
              }} className="rounded-xl bg-[#FF6B5F] px-4 py-3 text-xs font-bold text-white">Ho capito, invia</button>
            </div>
          </div>
        </div>
      )}

      {pendingSuggestion && (
        <div className="app-modal-overlay fixed inset-0 z-[1000000] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm">
          <div className="app-modal-panel overflow-y-auto bg-white dark:bg-[#1E293B] rounded-3xl p-6 w-full max-w-sm shadow-2xl border border-slate-200 dark:border-slate-700 animate-scale-up">
            <h3 className="text-lg font-bold text-slate-900 dark:text-white mb-4 text-center">Quando vuoi andare?</h3>
            
            <div className="space-y-4">
              <div>
                <label className="text-xs font-semibold text-slate-500 dark:text-slate-400 block mb-1.5">Data</label>
                <input 
                  type="date"
                  value={pickerDate}
                  onChange={(e) => setPickerDate(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:border-[#FF6B5F] [color-scheme:light_dark]"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-500 dark:text-slate-400 block mb-1.5">Orario (opzionale)</label>
                <TimePickerInput value={pickerTime} onChange={setPickerTime} ariaLabel="Orario suggerimento" />
              </div>
            </div>

            <div className="flex gap-2 mt-6">
              <button
                onClick={() => setPendingSuggestion(null)}
                className="flex-1 py-2.5 rounded-xl font-bold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 transition"
              >
                Annulla
              </button>
              <button
                onClick={() => {
                  setExistingData(null);
                  setReviewConflict(false);
                  setDuplicateConfirmed(false);
                  setAttachedFile(null);
                  setEditData({
                    category: pendingSuggestion.category || (pendingSuggestion.name ? 'ristorante' : 'attivita'),
                    title: pendingSuggestion.title || pendingSuggestion.name || pendingSuggestion.nome || '',
                    location: pendingSuggestion.location || pendingSuggestion.indirizzo || '',
                    dateStart: pickerDate,
                    time: pickerTime,
                    cost: pendingSuggestion.cost || pendingSuggestion.budget || '',
                    notes: pendingSuggestion.notes || pendingSuggestion.nota || ''
                  });
                  setPendingSuggestion(null);
                  setStep('review');
                }}
                className="flex-1 py-2.5 rounded-xl font-bold text-white bg-[#FF6B5F] hover:bg-[#e85c50] shadow-md shadow-rose-500/20 transition"
              >
                Conferma
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
}
