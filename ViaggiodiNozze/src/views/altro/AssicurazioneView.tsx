import { useState, useEffect, useCallback, useRef } from 'react';
import type { TravelDocument } from '../../types';
import { storageService } from '../../storage/storageService';
import DocumentValidityModal from '../../components/modals/DocumentValidityModal';
import { getTripConfig } from '../../utils/tripConfig';
import { getActiveTripId } from '../../storage/indexedDB';
import { useDocumentWorkspaceKey } from '../../utils/useDocumentWorkspaceKey';
import { openAttachmentInNewTab } from '../../utils/fileAttachment';
import { openDriveUrlSafely } from '../../services/googlePickerService';

interface AssicurazioneViewProps {
  onBack: () => void;
}

export default function AssicurazioneView(props: AssicurazioneViewProps) {
  const scope = useDocumentWorkspaceKey();
  return <ScopedAssicurazioneView key={scope.key} {...props} scope={scope} />;
}

function ScopedAssicurazioneView({ onBack, scope }: AssicurazioneViewProps & { scope: ReturnType<typeof useDocumentWorkspaceKey> }) {
  const [doc, setDoc] = useState<TravelDocument | null>(null);
  const [loading, setLoading] = useState(true);
  const [editingDoc, setEditingDoc] = useState<TravelDocument | null>(null);
  const { canEdit, canSeePrivateInfo } = scope;
  const editingExisting = useRef(false);
  const activeTripId = getTripConfig()?.id;
  const [copiedPolicy, setCopiedPolicy] = useState(false);
  const [expandedAccordion, setExpandedAccordion] = useState<string | null>(null);
  const isLegacyTrip = activeTripId === '0000' && canSeePrivateInfo;
  const policyNumber = doc?.policyNumber || (doc as any)?.bookingCode || '';
  const policyStatus = doc?.status?.trim() || 'Da verificare';
  const policyValid = ['valido', 'valida', 'attiva', 'attivo', 'approvato', 'approvata'].includes(policyStatus.toLowerCase());
  const assistanceText = doc?.assistancePhones?.trim() || '';
  const assistanceTel = /^\+?[\d ()-]+$/.test(assistanceText) ? assistanceText.replace(/[^+\d]/g, '') : '';
  const editDocument = () => {
    if (!canEdit || !activeTripId || getActiveTripId() !== activeTripId) return;
    editingExisting.current = Boolean(doc);
    setEditingDoc(doc || { id: 'doc_assicurazione', category: 'assicurazione', title: 'Assicurazione di viaggio', status: 'In attesa', attachments: [], updatedAt: new Date().toISOString() });
  };
  
  const loadDoc = useCallback(async () => {
    try {
      setLoading(true);
      if (!canSeePrivateInfo || !activeTripId || getActiveTripId() !== activeTripId) { setDoc(null); return; }
      const loaded = await storageService.getDocuments();
      if (getActiveTripId() !== activeTripId) return;
      let found = loaded.find(d => 
        d.id === 'doc_assicurazione' || 
        d.category === 'assicurazione' || 
        d.category?.toLowerCase() === 'polizza' ||
        (d.title && (d.title.toLowerCase().includes('assicura') || d.title.toLowerCase().includes('polizza')))
      ) || null;
      if (!found && isLegacyTrip) {
        found = (await storageService.getDocumentById('doc_assicurazione')) || null;
      }
      if (getActiveTripId() === activeTripId) setDoc(found);
    } catch (err) {
      console.error('Errore caricamento assicurazione:', err);
    } finally {
      setLoading(false);
    }
  }, [isLegacyTrip, activeTripId, canSeePrivateInfo]);

  useEffect(() => {
    setEditingDoc(null);
    setDoc(null);
  }, [activeTripId]);

  useEffect(() => {
    loadDoc();
    const handleDataMutated = () => {
      loadDoc();
    };
    window.addEventListener('roadbook_data_mutated', handleDataMutated);
    return () => window.removeEventListener('roadbook_data_mutated', handleDataMutated);
  }, [loadDoc]);

  const handleSaveDocument = async (updated: TravelDocument) => {
    try {
      if (!canEdit || !activeTripId || getActiveTripId() !== activeTripId) throw Error('Viaggio cambiato. Riapri la scheda.');
      if (editingExisting.current && editingDoc) await storageService.updateDocumentFromDraft(editingDoc, updated);
      else await storageService.saveDocument(updated);
      setEditingDoc(null);
      await loadDoc();
    } catch (err) {
      console.error('Errore salvataggio assicurazione:', err);
      throw err;
    }
  };

  const toggleAccordion = (id: string) => {
    setExpandedAccordion(prev => (prev === id ? null : id));
  };

  return (
    <div className="flex flex-col h-full animate-fade-in pb-12">
      <header className="flex items-center gap-3 mb-5 px-1">
        <button
          onClick={onBack}
          className="w-8 h-8 flex items-center justify-center rounded-full bg-slate-200/70 hover:bg-slate-200 text-slate-700 transition-colors cursor-pointer"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M15 19l-7-7 7-7" />
          </svg>
        </button>
        <div>
          <h1 className="text-xl font-black text-slate-900 tracking-tight flex items-center gap-2">
            <span>🛡️</span> Assicurazione &amp; SOS
          </h1>
          <p className="text-[11px] text-slate-500 font-medium">
            Polizza, contatti e procedure di emergenza
          </p>
        </div>
      </header>

      {loading ? (
        <div className="flex-1 flex items-center justify-center min-h-[200px]">
          <div className="w-6 h-6 border-2 border-indigo-400 border-t-transparent rounded-full animate-spin" />
        </div>
      ) : !canSeePrivateInfo || !doc ? (
        <div className="px-1">
          <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center shadow-sm">
            <div className="text-3xl mb-3">🛡️</div>
            <h2 className="text-lg font-black text-slate-900">Nessuna assicurazione salvata</h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-500">Aggiungi i dati della polizza, i contatti di assistenza e gli allegati che ti servono durante il viaggio.</p>
            <button
              type="button"
              onClick={editDocument} disabled={!canEdit || !canSeePrivateInfo}
              className="mt-5 rounded-xl bg-[#FF6B5F] px-4 py-3 text-sm font-bold text-white"
            >
              Aggiungi assicurazione
            </button>
          </div>
        </div>
      ) : (
        <div className="px-1 space-y-4">
          {/* ─── SEZIONE 1: ASSICURAZIONE ─────────────────────────────────── */}
          <div className="flex items-center gap-2 mb-2">
            <div className="flex-1 h-px bg-slate-200" />
            <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-400 px-1">🛡️ Assicurazione</span>
            <div className="flex-1 h-px bg-slate-200" />
          </div>

          {/* Card Polizza Primaria */}
          <div className="bg-white rounded-3xl p-5 shadow-sm border border-slate-200/90 relative overflow-hidden">
            <div className="flex justify-between items-start gap-2 mb-3">
              <div className="min-w-0">
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-indigo-700 bg-indigo-50 px-2.5 py-0.5 rounded-full border border-indigo-100">
                  {doc?.company || (doc as any)?.carrier || 'Compagnia da aggiungere'}
                </span>
                <h2 className="text-lg font-black text-slate-900 mt-1.5 leading-snug">
                  {doc?.title || 'Polizza Assicurativa Viaggio'}
                </h2>
                
                {/* Numero Polizza in evidenza con tasto "Copia" */}
                <div className="flex items-center gap-2 mt-2 flex-wrap">
                  <div className="inline-flex items-center gap-2 bg-slate-100 px-3 py-1 rounded-xl border border-slate-200">
                    <span className="text-[11px] font-bold text-slate-500 uppercase">N°:</span>
                    <span className="font-mono text-xs font-black text-slate-900">
                      {policyNumber || 'Numero da aggiungere'}
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        const num = policyNumber;
                        if (!num) return;
                        try {
                          await navigator.clipboard.writeText(num);
                          setCopiedPolicy(true);
                          setTimeout(() => setCopiedPolicy(false), 2000);
                        } catch {}
                      }}
                      className="ml-1 text-[11px] font-bold text-indigo-700 hover:text-indigo-900 transition-colors cursor-pointer"
                      title="Copia numero polizza"
                    >
                      {copiedPolicy ? '✓ Copiato!' : '📋 Copia'}
                    </button>
                  </div>
                  <span className={`inline-flex items-center text-[10px] font-bold px-2 py-0.5 rounded-full border ${policyValid ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-slate-100 text-slate-700 border-slate-200'}`}>
                    {policyStatus}
                  </span>
                  {doc?.attachments && doc.attachments.length > 0 && (
                    <span className="inline-flex items-center text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                      📎 {doc.attachments.length} {doc.attachments.length === 1 ? 'allegato' : 'allegati'}
                    </span>
                  )}
                </div>
              </div>

              <button 
                onClick={editDocument} disabled={!canEdit || !canSeePrivateInfo}
                className="text-xs text-slate-600 font-bold bg-slate-100 hover:bg-slate-200 active:scale-95 px-3 py-1.5 rounded-xl border border-slate-200 transition-all cursor-pointer shrink-0"
              >
                Modifica
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5 pt-3.5 border-t border-slate-100 text-xs">
              <div className="bg-slate-50/80 p-3 rounded-2xl border border-slate-100">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Validità</span>
                <span className="font-bold text-slate-800 text-[11px] block mt-0.5 truncate" title={doc?.validity}>
                  {doc?.validity || 'Da aggiungere'}
                </span>
              </div>
              <div className="bg-slate-50/80 p-3 rounded-2xl border border-slate-100">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Copertura / Dettagli</span>
                <span className="font-bold text-slate-800 text-[11px] block mt-0.5 truncate" title={doc?.description}>
                  {doc?.coverage || doc?.description || 'Da aggiungere'}
                </span>
              </div>
            </div>

            {doc?.attachments && doc.attachments.length > 0 && (
              <div className="pt-3 mt-3 border-t border-slate-100 space-y-1.5">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Allegati Polizza (Disponibili Offline)</span>
                <div className="flex flex-wrap gap-2">
                  {doc.attachments.map((att) => (
                    <button
                      key={att.id}
                      type="button"
                      onClick={() => openAttachmentInNewTab(att.dataUrl, att.name || 'polizza.pdf')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-xs font-bold cursor-pointer transition-colors"
                    >
                      <span>{att.type === 'pdf' ? '📄' : '🖼️'}</span>
                      <span className="truncate max-w-[180px]">{att.name || 'Apri allegato'}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {doc?.driveUrl && (
              <div className="pt-3 mt-3 border-t border-slate-100 space-y-1.5">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Documento Google Drive</span>
                <button
                  type="button"
                  onClick={() => openDriveUrlSafely(doc.driveUrl!)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-200 text-xs font-bold cursor-pointer transition-colors"
                >
                  <span>📁</span>
                  <span className="truncate max-w-[220px]">Apri polizza su Google Drive ↗</span>
                </button>
              </div>
            )}
          </div>

          {/* ─── SEZIONE 2: EMERGENZE & SOS ──────────────────────────────── */}
          {!isLegacyTrip && (
            <div className="rounded-2xl bg-slate-50 p-3 text-xs leading-relaxed text-slate-600 space-y-3">
              <h3 className="font-bold text-slate-900">Assistenza e contatti utili</h3>
              <p className="whitespace-pre-wrap break-words">{assistanceText || 'Nessun numero di assistenza salvato.'}</p>
              {assistanceTel && <a className="font-bold text-indigo-700 underline" href={`tel:${assistanceTel}`}>Chiama assistenza</a>}
              {doc.usefulContacts && <p className="whitespace-pre-wrap break-words">{doc.usefulContacts}</p>}
              {doc.notes && <p className="whitespace-pre-wrap break-words">{doc.notes}</p>}
              <p>In caso di pericolo, contatta i soccorsi locali. Inserisci i numeri verificati per la tua destinazione nei contatti utili.</p>
            </div>
          )}

          {isLegacyTrip && <>
          <div className="flex items-center gap-2 mt-4 mb-2">
            <div className="flex-1 h-px bg-slate-200" />
            <span className="text-[10px] font-extrabold uppercase tracking-widest text-rose-500 px-1">🚨 Emergenze & SOS</span>
            <div className="flex-1 h-px bg-slate-200" />
          </div>

          {/* Contatti rapidi e numeri di emergenza */}
          <div className="space-y-2.5">
            <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider px-1">
              Chiamata Rapida di Emergenza (Un Tap)
            </h3>

            {/* 1. Pulsantone Centrale Operativa Assistenza Assicurazione */}
            {doc?.assistancePhones?.trim() ? (
              <a
                href={`tel:${doc.assistancePhones.trim().replace(/\s+/g, '')}`}
                className="w-full flex items-center justify-between p-4 bg-gradient-to-r from-rose-600 to-red-600 hover:from-rose-700 hover:to-red-700 text-white rounded-3xl shadow-md shadow-rose-600/20 transition-all active:scale-[0.98] cursor-pointer"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <span className="w-11 h-11 rounded-2xl bg-white/20 flex items-center justify-center text-xl shrink-0 border border-white/20">
                    📞
                  </span>
                  <div className="min-w-0 text-left">
                    <p className="text-[10px] font-bold text-rose-200 uppercase tracking-wider">
                      ASSICURAZIONE DI VIAGGIO
                    </p>
                    <h4 className="text-sm font-extrabold text-white leading-tight truncate">
                      Centrale Operativa Assistenza
                    </h4>
                    <p className="font-mono text-xs font-bold text-rose-100 mt-0.5">
                      {doc.assistancePhones.trim()}
                    </p>
                  </div>
                </div>
                <span className="px-3 py-1.5 rounded-xl bg-white text-rose-700 font-extrabold text-xs shadow-xs shrink-0 ml-2">
                  Chiama
                </span>
              </a>
            ) : (
              <button
                type="button"
                onClick={editDocument} disabled={!canEdit || !canSeePrivateInfo}
                className="w-full flex items-center justify-between p-4 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-3xl border border-dashed border-slate-300 transition-all cursor-pointer text-left"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <span className="w-11 h-11 rounded-2xl bg-white flex items-center justify-center text-xl shrink-0 border border-slate-200">
                    📞
                  </span>
                  <div className="min-w-0">
                    <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">
                      ASSISTENZA DELLA POLIZZA
                    </p>
                    <h4 className="text-xs font-extrabold text-slate-800 leading-tight">
                      Numero assistenza non ancora inserito
                    </h4>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Tocca per aggiungere il recapito reale della polizza
                    </p>
                  </div>
                </div>
                <span className="px-3 py-1.5 rounded-xl bg-white text-slate-700 font-extrabold text-xs border border-slate-200 shrink-0 ml-2">
                  Configura
                </span>
              </button>
            )}

            {/* 2. Pulsantone Emergenza Sanitaria Locale */}
            <div className="w-full bg-slate-900 text-white rounded-3xl p-4 shadow-sm border border-slate-800 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-lg">🚑</span>
                  <div>
                    <h4 className="text-xs font-bold text-white uppercase tracking-wider">
                      Emergenza Sanitaria & Urgenze Locali
                    </h4>
                    <p className="text-[10px] text-slate-400">Polizia, Ambulanza, Vigili del Fuoco</p>
                  </div>
                </div>
                <span className="text-[9px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/30 px-2 py-0.5 rounded-full">
                  SOS LOCALE
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <a
                  href="tel:111"
                  className="flex flex-col items-center justify-center p-2.5 rounded-2xl bg-white/10 hover:bg-white/15 transition-all text-center border border-white/10 active:scale-95"
                >
                  <span className="text-base">🇳🇿</span>
                  <span className="text-[10px] font-bold text-slate-300 mt-0.5">NZ</span>
                  <span className="font-mono text-sm font-black text-rose-400">111</span>
                </a>

                <a
                  href="tel:000"
                  className="flex flex-col items-center justify-center p-2.5 rounded-2xl bg-white/10 hover:bg-white/15 transition-all text-center border border-white/10 active:scale-95"
                >
                  <span className="text-base">🇦🇺</span>
                  <span className="text-[10px] font-bold text-slate-300 mt-0.5">AU</span>
                  <span className="font-mono text-sm font-black text-rose-400">000</span>
                </a>

                <a
                  href="tel:911"
                  className="flex flex-col items-center justify-center p-2.5 rounded-2xl bg-white/10 hover:bg-white/15 transition-all text-center border border-white/10 active:scale-95"
                >
                  <span className="text-base">🇵🇭</span>
                  <span className="text-[10px] font-bold text-slate-300 mt-0.5">PH</span>
                  <span className="font-mono text-sm font-black text-rose-400">911</span>
                </a>
              </div>
            </div>
          </div>

          {/* Box Accordion Casistiche ("Cosa fare in caso di...") */}
          <div className="bg-white rounded-3xl p-5 shadow-sm border border-slate-200/90 space-y-3 mt-4">
            <div className="pb-2 border-b border-slate-100">
              <h3 className="text-sm font-extrabold text-slate-900 leading-tight">
                Cosa fare in caso di...
              </h3>
              <p className="text-[11px] text-slate-500 font-medium mt-0.5">
                Schede operative immediate per ogni imprevisto
              </p>
            </div>

            <details className="group rounded-2xl border border-slate-200 bg-slate-50">
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2.5 px-3.5 py-3 text-xs font-bold text-slate-900 hover:bg-slate-100 [&::-webkit-details-marker]:hidden">
                <span aria-hidden="true" className="text-base">🦘</span>
                <span className="flex-1">Canguro: attacco, ferite o incidente in auto</span>
                <span aria-hidden="true" className="text-slate-500 transition-transform group-open:rotate-180">▼</span>
              </summary>
              <div className="space-y-3 border-t border-slate-200 bg-white px-3.5 py-3 text-xs leading-relaxed text-slate-800">
                <p className="font-bold">Australia · Emergenze persone: <a className="underline" href="tel:000">000</a></p>
                <p><strong>Se vi minaccia o attacca.</strong> Non correte né fissatelo. Abbassatevi e arretrate lentamente verso un riparo. Se attacca, rannicchiatevi a terra, proteggete testa e collo con le braccia e restate fermi finché si allontana. <a className="underline" href="https://www.qld.gov.au/environment/plants-animals/animals/living-with/kangaroos">Guida fauna</a></p>
                <p><strong>Graffi, morsi o calci.</strong> Sciacquate i graffi lievi con acqua pulita e copriteli. Per un morso che rompe la pelle o un taglio profondo, fatevi visitare subito anche per il tetano. Per sangue abbondante o che non si ferma, premete con un panno pulito e chiamate <a className="underline" href="tel:000">000</a>. Chiamate il 000 anche per svenimento o difficoltà a respirare. <a className="underline" href="https://www.healthdirect.gov.au/accidents-and-injuries/wounds-cuts-and-grazes">Primo soccorso</a></p>
                <p><strong>Se lo investite.</strong> Frenate senza sterzare di colpo e fermatevi fuori carreggiata appena è sicuro, con le quattro frecce. Prima controllate le persone. Non avvicinatevi all’animale né controllate da soli il marsupio. Su Kangaroo Island chiamate <a className="whitespace-nowrap font-bold underline" href="tel:1300549453">1300 549 453</a> e date strada e posizione. <a className="underline" href="https://www.kiwildlifenetwork.com/emergencycare">Soccorso fauna dell’isola</a></p>
                <p><strong>Danni al veicolo.</strong> Fotografateli solo al sicuro e avvisate il noleggiatore; per Europcar usate il numero di assistenza sul contratto o sulle chiavi. Se vedete perdite o spie, o ruote, sterzo o visibilità sono compromessi, non ripartite. <a className="underline" href="https://www.police.sa.gov.au/your-safety/road-safety/report-a-crash">Quando segnalare l’incidente in South Australia</a></p>
              </div>
            </details>

            {/* Accordion 1: Ospedale */}
            <div className="border border-slate-200 rounded-2xl overflow-hidden transition-all">
              <button
                type="button"
                onClick={() => toggleAccordion('ospedale')}
                className="w-full flex items-center justify-between p-3.5 bg-slate-50 hover:bg-slate-100 text-left transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2.5">
                  <span className="text-base">🏥</span>
                  <span className="text-xs font-bold text-slate-900">
                    Emergenza Sanitaria / Ricovero Ospedaliero
                  </span>
                </div>
                <span className="text-slate-400 text-xs font-bold ml-2">
                  {expandedAccordion === 'ospedale' ? '▲' : '▼'}
                </span>
              </button>
              {expandedAccordion === 'ospedale' && (
                <div className="p-3.5 bg-rose-50/50 border-t border-rose-100 text-xs text-rose-950 space-y-2 leading-relaxed">
                  <p>
                    <strong>1. Telefona prima alla Centrale Operativa Assistenza</strong> comunicando il numero di polizza <span className="font-mono font-bold">{policyNumber}</span>. Chiedi se occorre un'autorizzazione e quali spese sono coperte.
                  </p>
                  <p>
                    <strong>2. In caso di pericolo di vita imminente</strong>, chiama direttamente i soccorsi locali e avvisa la centrale H24 non appena possibile.
                  </p>
                  <p>
                    <strong>3. Conserva cartelle cliniche</strong>, prescrizioni e quietanze di qualsiasi farmaco o ticket.
                  </p>
                </div>
              )}
            </div>

            {/* Accordion 2: Smarrimento Bagaglio (PIR) */}
            <div className="border border-slate-200 rounded-2xl overflow-hidden transition-all">
              <button
                type="button"
                onClick={() => toggleAccordion('bagaglio')}
                className="w-full flex items-center justify-between p-3.5 bg-slate-50 hover:bg-slate-100 text-left transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2.5">
                  <span className="text-base">🧳</span>
                  <span className="text-xs font-bold text-slate-900">
                    Smarrimento o Ritardo Bagaglio (Modulo PIR)
                  </span>
                </div>
                <span className="text-slate-400 text-xs font-bold ml-2">
                  {expandedAccordion === 'bagaglio' ? '▲' : '▼'}
                </span>
              </button>
              {expandedAccordion === 'bagaglio' && (
                <div className="p-3.5 bg-amber-50/50 border-t border-amber-100 text-xs text-amber-950 space-y-2 leading-relaxed">
                  <p>
                    <strong>1. Compila subito il modulo PIR</strong> al banco Lost & Found in aeroporto prima di superare i varchi doganali.
                  </p>
                  <p>
                    <strong>2. Conserva il tagliando di imbarco bagaglio (Baggage Claim Tag)</strong> attaccato al biglietto.
                  </p>
                  <p>
                    <strong>3. Acquisti di prima necessità:</strong> conserva ogni scontrino per richiedere il rimborso.
                  </p>
                </div>
              )}
            </div>

            {/* Accordion 3: Smarrimento Passaporto */}
            <div className="border border-slate-200 rounded-2xl overflow-hidden transition-all">
              <button
                type="button"
                onClick={() => toggleAccordion('passaporto')}
                className="w-full flex items-center justify-between p-3.5 bg-slate-50 hover:bg-slate-100 text-left transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2.5">
                  <span className="text-base">🛂</span>
                  <span className="text-xs font-bold text-slate-900">
                    Smarrimento Passaporto & Consolati
                  </span>
                </div>
                <span className="text-slate-400 text-xs font-bold ml-2">
                  {expandedAccordion === 'passaporto' ? '▲' : '▼'}
                </span>
              </button>
              {expandedAccordion === 'passaporto' && (
                <div className="p-3.5 bg-indigo-50/50 border-t border-indigo-100 text-xs text-indigo-950 space-y-2.5 leading-relaxed">
                  <p>
                    <strong>1. Fai subito denuncia</strong> presso il posto di polizia locale e richiedi copia del verbale.
                  </p>
                  <p>
                    <strong>2. Contatta la sede diplomatica competente</strong> per il rilascio di un ETD (Emergency Travel Document). Inserisci qui sotto i numeri di emergenza della tua Ambasciata locale:
                  </p>
                  <div className="space-y-2 pt-1 font-medium text-[11px] text-indigo-900">
                    <div className="p-2.5 rounded-xl bg-white/80 border border-indigo-150">
                      <p className="font-bold text-slate-900">Ambasciata / Consolato &amp; Unità di Crisi Farnesina</p>
                      <p className="text-slate-600">
                        {doc?.usefulContacts?.trim() || 'Unità di Crisi Farnesina (attiva H24 per cittadini italiani all’estero)'}
                      </p>
                      <p className="font-mono text-indigo-700 font-bold mt-0.5">
                        Tel: <a href="tel:+3906491115" className="underline">+39 06 491115</a>
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
          </>}
        </div>
      )}

      {editingDoc && canEdit && canSeePrivateInfo && (
        <DocumentValidityModal
          isOpen={true}
          onClose={() => setEditingDoc(null)}
          document={editingDoc}
          onSave={handleSaveDocument}
        />
      )}
    </div>
  );
}
