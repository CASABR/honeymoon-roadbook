import React, { useState, useEffect, useRef, useLayoutEffect } from 'react';
import type { TravelDocument } from '../../types';
import Modal from '../common/Modal';
import AttachmentUploader from '../common/AttachmentUploader';
import { storageService, type TicketAttachmentScope } from '../../storage/storageService';

interface DocumentValidityModalProps {
  isOpen: boolean;
  onClose: () => void;
  document: TravelDocument | null;
  onSave: (updated: TravelDocument) => void | Promise<void>;
}

const DEFAULT_GENERAL_PRESETS = [
  'Valido per l\'intera durata del viaggio',
  'Valido 1 anno',
  'Valido 6 mesi',
  'Valido 10 anni',
  'Richiesta inviata - In attesa',
  'Da rinnovare / richiedere'
];

const STATUS_OPTIONS = [
  { value: 'Valido', label: '✓ Valido / Approvato', badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  { value: 'In attesa', label: '⏳ In attesa / Da verificare', badgeClass: 'bg-amber-50 text-amber-700 border-amber-200' },
  { value: 'Da richiedere', label: '📝 Da richiedere', badgeClass: 'bg-blue-50 text-blue-700 border-blue-200' },
  { value: 'In elaborazione', label: '🔄 In elaborazione', badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
  { value: 'In scadenza', label: '⚠️ In scadenza', badgeClass: 'bg-orange-50 text-orange-700 border-orange-200' },
  { value: 'Scaduto', label: '❌ Non valido / Scaduto', badgeClass: 'bg-rose-50 text-rose-700 border-rose-200' }
];

export default function DocumentValidityModal({
  isOpen,
  onClose,
  document,
  onSave
}: DocumentValidityModalProps) {
  const editScope = useRef<TicketAttachmentScope | null>(null);
  const attachmentBusy = useRef(false);
  const [readingAttachments, setReadingAttachments] = useState(false);
  const [visibleEdit, setVisibleEdit] = useState<TicketAttachmentScope | null>(null);
  useLayoutEffect(() => {
    attachmentBusy.current = false;
    setReadingAttachments(false);
    if (!isOpen || !document) { setVisibleEdit(null); return; }
    let edit: TicketAttachmentScope;
    try { edit = storageService.captureTicketAttachmentScope('documenti'); }
    catch { setVisibleEdit(null); return; }
    editScope.current = edit;
    setVisibleEdit(edit);
    const check = () => { if (!edit.isCurrent()) setVisibleEdit(null); };
    const events = ['trip_config_changed', 'houni_cloud_role_changed', 'houni_simulated_role_changed'];
    for (const event of events) window.addEventListener(event, check);
    return () => {
      for (const event of events) window.removeEventListener(event, check);
      edit.dispose();
      if (editScope.current === edit) editScope.current = null;
    };
  }, [isOpen, document]);
  const [status, setStatus] = useState('In attesa');
  const busyRef = useRef(false);
  const [saving,setSaving] = useState(false);
  const [saveError,setSaveError] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [validity, setValidity] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [attachments, setAttachments] = useState<TravelDocument['attachments']>([]);
  const [company, setCompany] = useState('');
  const [policyNumber, setPolicyNumber] = useState('');
  const [assistancePhones, setAssistancePhones] = useState('');
  const [usefulContacts, setUsefulContacts] = useState('');
  const [coverage, setCoverage] = useState('');
  const [notes, setNotes] = useState('');

  useEffect(() => {
    if (document) {
      setStatus(document.status === 'Da verificare' ? 'In attesa' : document.status || 'In attesa');
      setSaveError('');
      setTitle(document.title || '');
      setDescription(document.description || '');
      setValidity(document.validity || '');
      setExpiresAt(document.expiresAt || '');
      setAttachments(document.attachments || []);
      setCompany(document.company || '');
      setPolicyNumber(document.policyNumber || '');
      setAssistancePhones(document.assistancePhones || '');
      setUsefulContacts(document.usefulContacts || '');
      setCoverage(document.coverage || '');
      setNotes(document.notes || '');
    }
  }, [document]);

  if (!document || !visibleEdit) return null;

  const activeEdit = visibleEdit;
  const stillEditing = () => activeEdit === editScope.current && activeEdit?.isCurrent();
  const presets = DEFAULT_GENERAL_PRESETS;

  const handleSelectPreset = (presetText: string) => {
    setValidity(presetText);
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyRef.current || attachmentBusy.current || !editScope.current?.isCurrent()) return;
    busyRef.current = true;
    setSaving(true);
    setSaveError('');
    const updated: TravelDocument = {
      ...document,
      title: title.trim() || document.title,
      description: description.trim() || undefined,
      status: status.trim() || 'In attesa',
      validity: validity.trim() || undefined,
      expiresAt: expiresAt.trim() || undefined,
      company: company.trim() || undefined,
      policyNumber: policyNumber.trim() || undefined,
      assistancePhones: assistancePhones.trim() || undefined,
      usefulContacts: usefulContacts.trim() || undefined,
      coverage: coverage.trim() || undefined,
      notes: notes.trim() || undefined,
      attachments,
      updatedAt: new Date().toISOString()
    };
    try {
      await onSave(updated);
      onClose();
    } catch {
      setSaveError('Salvataggio non confermato. Riprova: le modifiche restano qui. Se il documento è cambiato altrove, chiudi e riapri.');
    } finally {
      busyRef.current = false;
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => { if (!busyRef.current) onClose(); }}
      title="Validità & Scadenza Documento"
      accentVariant="indigo"
    >
      <form onSubmit={handleFormSubmit} className="space-y-4">
        {/* Intestazione Documento */}
        <div className="p-3.5 rounded-2xl bg-indigo-50/70 border border-indigo-100 flex items-center gap-3">
          <span className="w-10 h-10 rounded-xl bg-white border border-indigo-200 flex items-center justify-center text-lg shrink-0 shadow-xs">
            {document.category === 'passaporto' ? '🛂' : document.category === 'visto' ? '✈️' : document.category === 'patente' ? '🪪' : '🛡️'}
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-xs font-bold text-slate-900 truncate">{document.title}</h3>
            <p className="text-[11px] text-slate-500 line-clamp-1">{document.description || 'Configura stato e durata'}</p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3">
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
            Titolo documento
            <input value={title} onChange={(event) => setTitle(event.target.value)} className="mt-1.5 w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-xs focus:outline-none focus:bg-white focus:border-indigo-500" />
          </label>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
            Descrizione
            <textarea rows={2} value={description} onChange={(event) => setDescription(event.target.value)} className="mt-1.5 w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-xs focus:outline-none focus:bg-white focus:border-indigo-500" />
          </label>
        </div>

        {document.category === 'assicurazione' && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                Compagnia
                <input value={company} onChange={(event) => setCompany(event.target.value)} className="mt-1.5 w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-xs focus:outline-none focus:bg-white focus:border-indigo-500" />
              </label>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                Numero polizza
                <input value={policyNumber} onChange={(event) => setPolicyNumber(event.target.value)} className="mt-1.5 w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-xs focus:outline-none focus:bg-white focus:border-indigo-500" />
              </label>
            </div>
            {[
              ['Numeri di assistenza', assistancePhones, setAssistancePhones],
              ['Contatti utili', usefulContacts, setUsefulContacts],
              ['Coperture', coverage, setCoverage],
              ['Note', notes, setNotes]
            ].map(([label, value, onChange]) => (
              <label key={label as string} className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                {label as string}
                <textarea rows={2} value={value as string} onChange={(event) => (onChange as React.Dispatch<React.SetStateAction<string>>)(event.target.value)} className="mt-1.5 w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-xs focus:outline-none focus:bg-white focus:border-indigo-500" />
              </label>
            ))}
          </div>
        )}

        {/* 1. SELEZIONE STATO DI VALIDITÀ */}
        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
            Stato del Documento
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {STATUS_OPTIONS.map((opt) => {
              const isSelected = status.toLowerCase() === opt.value.toLowerCase();
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setStatus(opt.value)}
                  className={`p-2 rounded-xl text-left border text-xs font-bold transition-all cursor-pointer ${
                    isSelected
                      ? `${opt.badgeClass} ring-2 ring-indigo-500 shadow-xs`
                      : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* 2. PRESET RAPIDI DI DURATA E VALIDITÀ */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
              Scegli da un Preset
            </label>
            <span className="text-[10px] text-slate-400">Tocca per inserire</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {presets.map((preset, idx) => {
              const isSelected = validity === preset;
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => handleSelectPreset(preset)}
                  className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border text-left transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                      : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200'
                  }`}
                >
                  {preset}
                </button>
              );
            })}
          </div>
        </div>

        {/* 3. SCRITTURA LIBERA VALIDITÀ / DURATA ("Poter scrivere io") */}
        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            Durata / Validità Personalizzata (Scrittura Libera)
          </label>
          <textarea
            rows={2}
            value={validity}
            onChange={(e) => setValidity(e.target.value)}
            placeholder="es. Valido fino alla data indicata sul documento…"
            className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-xs focus:outline-none focus:bg-white focus:border-indigo-500 transition-colors placeholder:text-slate-400 leading-relaxed"
          />
          <p className="text-[10px] text-slate-400 mt-1">
            Puoi selezionare un preset sopra oppure digitare qualsiasi informazione sulla validità o sul rinnovo.
          </p>
        </div>

        {/* 4. DATA DI SCADENZA ESATTA (OPZIONALE) */}
        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            Data Scadenza Esatta (Opzionale)
          </label>
          <input
            type="date"
            value={expiresAt}
            onChange={(e) => setExpiresAt(e.target.value)}
            className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-xs focus:outline-none focus:bg-white focus:border-indigo-500 transition-colors"
          />
        </div>

        {/* 5. UPLOAD DOCUMENTI (OFFLINE VAULT) */}
        <div className="pt-2">
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5 flex items-center justify-between">
            <span>File Allegati (Offline)</span>
            <span className="text-[10px] bg-indigo-100 text-indigo-700 px-1.5 py-0.5 rounded-md">Novità</span>
          </label>
          <AttachmentUploader
            key={JSON.stringify([document.id, document.updatedAt])}
            attachments={attachments}
            onChange={next => { if (stillEditing()) setAttachments(next); }}
            onBusyChange={busy => { if (stillEditing()) { attachmentBusy.current = busy; setReadingAttachments(busy); } }}
            maxSizeMB={5}
          />
        </div>

        {saveError && <p role="alert" className="text-xs text-rose-700">{saveError}</p>}
        {/* Pulsanti Azione */}
        <div className="flex items-center gap-2 pt-2 border-t border-slate-200">
          <button
            type="button"
            onClick={onClose} disabled={saving}
            className="flex-1 py-2.5 px-4 rounded-xl border border-slate-200 text-slate-700 font-semibold text-xs hover:bg-slate-100 transition-colors cursor-pointer"
          >
            Annulla
          </button>
          <button
            type="submit" disabled={saving || readingAttachments}
            className="flex-1 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white font-bold text-xs shadow-md shadow-indigo-600/20 transition-all cursor-pointer"
          >
            {saving ? 'Salvataggio…' : readingAttachments ? 'Lettura file…' : 'Salva Validità'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
