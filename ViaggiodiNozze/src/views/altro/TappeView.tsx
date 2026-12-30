import { countryForRecordedLocation, compareRecordedCountries } from '../../utils/transportGeography';
import { getTripConfig } from '../../utils/tripConfig';
import { isTaskTappa } from '../../utils/taskTappa';
import { routeDistanceSummary, routeSegmentKey } from '../../utils/routeDistanceSummary';
import { CarFront } from 'lucide-react';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import type { Attivita, Tappa, RouteInfo } from '../../types';
import { storageService } from '../../storage/storageService';
import TappaForm from '../../components/forms/TappaForm';
import AttivitaForm from '../../components/forms/AttivitaForm';
import AttivitaCard from '../../components/cards/AttivitaCard';
import { isPhotoSpotActivity, legacyPhotoSpotToTappa } from '../../utils/activityType';
import Modal from '../../components/common/Modal';
import ConfirmDialog from '../../components/common/ConfirmDialog';
import EmptyState from '../../components/EmptyState';
import CategoryMark from '../../components/common/CategoryMark';
import TimeCollisionModal, { type TimeCollision } from '../../components/modals/TimeCollisionModal';
import {
  extractTimeInterval,
  areIntervalsOverlapping,
  getCollisionPairKey,
  getPairSignature,
  isCollisionDismissedOrResolved,
  persistCollisionDecision
} from '../../utils/overlapDetection';
import type { TimelineItem } from '../../types';
import { prepareDuplicateItem } from '../../utils/cardDuplication';

import DayPickerStrip from '../../components/common/DayPickerStrip';
import RouteBadge from '../../components/common/RouteBadge';
import SwipeToDelete from '../../components/common/SwipeToDelete';
import TappaCard from '../../components/cards/TappaCard';
import { useDeviceRole } from '../../utils/useDeviceRole';
import { getTripDateRange, formatDate, type TripDayItem } from '../../utils/tripDates';

interface TappeViewProps {
  onBack?: () => void;
}

export default function TappeView({ onBack }: TappeViewProps) {
  const legacyCountryGrouping = getTripConfig()?.id === '0000';
  const { canEdit } = useDeviceRole();
  const [tripDays, setTripDays] = useState<TripDayItem[]>([]);
  const [tappe, setTappe] = useState<Tappa[]>([]);
  const [legacySpots, setLegacySpots] = useState<Attivita[]>([]);
  const [selectedDate, setSelectedDate] = useState<string | 'tutte'>('tutte');
  const [resolvedRoutes, setResolvedRoutes] = useState<Record<string, RouteInfo | null>>({});
  const [loading, setLoading] = useState(true);

  // Modali Form
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTappa, setEditingTappa] = useState<Tappa | null>(null);
  const [duplicateTappa, setDuplicateTappa] = useState<Tappa | null>(null);
  const [editingLegacySpot, setEditingLegacySpot] = useState<Attivita | null>(null);

  // Dialog eliminazione
  const [deleteTarget, setDeleteTarget] = useState<Tappa | null>(null);

  // Modale collisione / duplicati
  const [activeCollision, setActiveCollision] = useState<TimeCollision | null>(null);

  const loadData = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);

      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Timeout caricamento dati (1.5s)')), 1500)
      );

      const dataPromise = Promise.all([
        storageService.getTappe(),
        getTripDateRange(),
        storageService.getActivities()
      ]);

      const [loadedTappe, range, activities] = await Promise.race([dataPromise, timeoutPromise]) as [Tappa[], any, Attivita[]];

      setTappe(loadedTappe || []);
      setLegacySpots(activities.filter(isPhotoSpotActivity));
      if (range) setTripDays(range.tripDays);
      // Keep the user's selected day when a sync or edit reloads the list.

    } catch (err) {
      console.error('Errore nel caricamento delle tappe:', err);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData(false);
  }, [loadData]);

  useEffect(() => {
    const handleDataMutated = (e: Event) => {
      const customEvent = e as CustomEvent;
      if (customEvent.detail?.entityType === 'tappa' && customEvent.detail?.entityId && customEvent.detail?.patch) {
        setTappe(prev => prev.map(t => t.id === customEvent.detail.entityId ? { ...t, ...customEvent.detail.patch } : t));
        return;
      }
      loadData(true);
    };
    window.addEventListener('roadbook_data_mutated', handleDataMutated);
    return () => window.removeEventListener('roadbook_data_mutated', handleDataMutated);
  }, [loadData]);

  // Rilevamento automatico di tappe duplicate/sovrapposte in ordine cronologico
  useEffect(() => {
    if (tappe.length < 2) {
      setActiveCollision(null);
      return;
    }

    // Ordina cronologicamente
    const sorted = [...tappe].sort((a, b) => {
      const dateA = a.data || '';
      const dateB = b.data || '';
      if (dateA !== dateB) return dateA.localeCompare(dateB);
      const timeA = a.orario || '00:00';
      const timeB = b.orario || '00:00';
      return timeA.localeCompare(timeB);
    });

    let nextCollision: TimeCollision | null = null;
    for (let i = 0; i < sorted.length; i++) {
      const tA = sorted[i];
      const intA = extractTimeInterval(tA, 'tappa');

      for (let j = i + 1; j < sorted.length; j++) {
        const tB = sorted[j];
        if (tA.id === tB.id) continue;

        const intB = extractTimeInterval(tB, 'tappa');

        if (areIntervalsOverlapping(intA, intB)) {
          const pairKey = getCollisionPairKey(tA.id, tB.id, 'tappa');
          const sig = getPairSignature(intA.signature, intB.signature);
          const isDismissed = isCollisionDismissedOrResolved(tA.id, tB.id, sig, 'tappa');

          if (!isDismissed) {
            const toTimelineItem = (t: Tappa): TimelineItem => ({
              id: t.id,
              type: 'tappa',
              time: t.orario || 'Orario non specificato',
              title: t.titolo,
              location: t.indirizzo || 'Luogo non specificato',
              categoryOrType: t.sottocategoria || 'Tappa Itinerario',
              completed: t.completed,
              originalData: t
            });

            const displayTime = tA.orario === tB.orario
              ? `${intA.date}${tA.orario ? ' alle ' + tA.orario : ''}`
              : `${intA.date} (${tA.orario || 'N/D'} vs ${tB.orario || 'N/D'})`;

            nextCollision = {
              id: pairKey,
              time: displayTime,
              itemA: toTimelineItem(tA),
              itemB: toTimelineItem(tB)
            };
            break;
          }
        }
      }
      if (nextCollision) break;
    }

    setActiveCollision(nextCollision);
  }, [tappe]);

  const handleOpenAdd = () => {
    setEditingLegacySpot(null);
    setEditingTappa(null);
    setIsModalOpen(true);
  };

  const handleOpenEdit = (tappa: Tappa) => {
    const legacy = legacySpotByViewId.get(tappa.id) || null;
    setEditingLegacySpot(legacy);
    setEditingTappa(legacy ? null : tappa);
    setIsModalOpen(true);
  };

  const handleDuplicateTappa = (tappa: Tappa) => {
    setEditingLegacySpot(null);
    const pseudoItem: TimelineItem = {
      id: tappa.id,
      type: 'tappa',
      title: tappa.titolo,
      time: tappa.orario || '',
      location: tappa.indirizzo || '',
      categoryOrType: tappa.sottocategoria || 'Tappa',
      originalData: tappa
    };
    const prepared = prepareDuplicateItem(pseudoItem);
    setDuplicateTappa(prepared.data);
    setEditingTappa(prepared.data);
    setIsModalOpen(true);
  };

  const handleSave = async (data: Omit<Tappa, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }, afterSave?: () => Promise<boolean>) => {
    if (editingTappa && editingTappa !== duplicateTappa) {
      await storageService.updateTappa(editingTappa.id, data, editingTappa);
    } else if (editingTappa && editingTappa === duplicateTappa) {
      await storageService.saveTappa({...data,id:editingTappa.id,createdAt:editingTappa.createdAt,updatedAt:Date.now()});
    } else {
      await storageService.addTappa(data);
    }
    if (afterSave && !await afterSave()) return;
    setIsModalOpen(false);
    setEditingTappa(null);
    await loadData();
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const legacy = legacySpotByViewId.get(deleteTarget.id);
    if (legacy) await storageService.deleteActivity(legacy.id);
    else await storageService.deleteTappa(deleteTarget.id);
    setDeleteTarget(null);
    await loadData();
  };

  const legacySpotByViewId = useMemo(() => {
    const usedIds = new Set(tappe.map(tappa => tappa.id));
    const result = new Map<string, Attivita>();
    for (const legacy of legacySpots) {
      let id = `legacy-spot:${legacy.id}`;
      while (usedIds.has(id)) id = `legacy-spot:${id}`;
      usedIds.add(id);
      result.set(id, legacy);
    }
    return result;
  }, [legacySpots, tappe]);

  const filteredTappe = useMemo(() => {
    const combined = [...tappe, ...Array.from(legacySpotByViewId, ([id, source]) =>
      ({ ...legacyPhotoSpotToTappa(source), id }))];
    return selectedDate === 'tutte' ? combined : combined.filter(t => t.data === selectedDate);
  }, [tappe, selectedDate, legacySpotByViewId]);

  const detectTappaCountry = (t: Tappa): string => {
    if (!legacyCountryGrouping) return countryForRecordedLocation(t.indirizzo);
    const text = `${t.titolo || ''} ${t.indirizzo || ''} ${t.nota || ''} ${t.noteCopilota || ''}`.toLowerCase();
    if (/(sydney|melbourne|kangaroo island|adelaide|cairns|brisbane|apollo bay|port campbell|grampians|phillip island|australia|\bau\b|tullamarine|lorne|torquay|jervis|gerringong|werri|nsw|huskisson)/.test(text)) return '🇦🇺 Australia';
    if (/(auckland|rotorua|queenstown|christchurch|wellington|lake tekapo|franz josef|punakaiki|kaikoura|coromandel|waitomo|nuova zelanda|\bnz\b|hobbiton|te puia|milford|haast)/.test(text)) return '🇳🇿 Nuova Zelanda';
    if (/(manila|coron|el nido|boracay|cebu|bohol|panglao|siargao|filippine|\bph\b)/.test(text)) return '🇵🇭 Filippine';
    if (/(italia|roma|milano|italy|\bit\b)/.test(text)) return '🇮🇹 Italia';
    return '🌍 Altro';
  };

  const macroOrder = ['🇮🇹 Italia', '🇳🇿 Nuova Zelanda', '🇦🇺 Australia', '🇵🇭 Filippine', '🌍 Altro'];

  const groupedTappeByCountry = useMemo(() => {
    const countryMap: Record<string, Record<string, Tappa[]>> = {};

    filteredTappe.forEach(t => {
      const c = detectTappaCountry(t);
      const d = t.data || 'Senza Data';
      if (!countryMap[c]) countryMap[c] = {};
      if (!countryMap[c][d]) countryMap[c][d] = [];
      countryMap[c][d].push(t);
    });

    const sortedCountries = Object.keys(countryMap).sort((a, b) => {
      if (!legacyCountryGrouping) return compareRecordedCountries(a, b);
      const idxA = macroOrder.indexOf(a);
      const idxB = macroOrder.indexOf(b);
      return (idxA > -1 ? idxA : 99) - (idxB > -1 ? idxB : 99);
    });

    return sortedCountries.map(country => {
      const datesObj = countryMap[country];
      const sortedDates = Object.keys(datesObj).sort((a, b) => {
        if (a === 'Senza Data') return 1;
        if (b === 'Senza Data') return -1;
        return a.localeCompare(b);
      });
      return {
        country,
        dates: sortedDates.map(date => ({ date, items: [...datesObj[date]].sort((a,b) => (a.orario || '99:99').localeCompare(b.orario || '99:99')) }))
      };
    });
  }, [filteredTappe, legacyCountryGrouping]);

  const visibleRouteKeys = useMemo(() => groupedTappeByCountry.flatMap(({ dates }) => dates.flatMap(({ date, items }) => {
    if (date === 'Senza Data') return [];
    const physical = items.filter(t => !isTaskTappa(t));
    return physical.slice(0, -1).flatMap((t, i) => {
      const next = physical[i + 1];
      return t.titolo.trim().toLowerCase() === next.titolo.trim().toLowerCase() ? [] : [routeSegmentKey(t, next)];
    });
  })), [groupedTappeByCountry]);
  const distanceSummary = useMemo(() => routeDistanceSummary(visibleRouteKeys, resolvedRoutes), [visibleRouteKeys, resolvedRoutes]);

  return (
    <div className="flex flex-col min-h-full animate-fade-in pb-10">
      {/* Header */}
      <header className="hounigo-category-header flex items-center justify-between mb-5 px-1">
        <div className="flex items-center gap-3">
          {onBack && (
            <button
              onClick={onBack}
              className="w-8 h-8 flex items-center justify-center rounded-full bg-slate-200/60 hover:bg-slate-200 text-slate-700 transition-colors"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M15 19l-7-7 7-7" />
              </svg>
            </button>
          )}
          <div>
            <h1 className="hounigo-category-title text-xl font-extrabold text-slate-900 tracking-tight flex items-center gap-2">
            <CategoryMark category="tappe" /> Tappe
          </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Punti di passaggio, soste foto e riferimenti
            </p>
          </div>
        </div>

        {canEdit && (
          <button
            type="button"
            onClick={handleOpenAdd}
            className="hounigo-elevated-cta inline-flex items-center gap-1.5 min-h-[40px] px-3.5 bg-rose-600 hover:bg-rose-500 text-white font-semibold text-xs rounded-xl shadow-lg shadow-rose-600/20 transition-all cursor-pointer"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M12 4v16m8-8H4" />
            </svg>
            <span>Nuova Tappa</span>
          </button>
        )}
      </header>

      {/* Selettore DayPickerStrip standardizzato a scorrimento orizzontale */}
      <DayPickerStrip
        days={tripDays}
        selectedDate={selectedDate}
        onSelectDate={setSelectedDate}
        totalCount={tappe.length}
        itemCounts={tappe.reduce<Record<string, number>>((acc, t) => {
          if (t.data) {
            acc[t.data] = (acc[t.data] || 0) + 1;
          }
          return acc;
        }, {})}
      />

      {/* Only the current, actually resolved route segments; never sum the historical cache. */}
      {!loading && distanceSummary.total > 0 && (
        <div data-testid="tappe-distance-summary" className="mt-2 mb-2 px-3 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
          <CarFront size={17} className="shrink-0 text-slate-500" aria-hidden="true" />
          <div className="min-w-0">
            <span className="font-semibold">Distanza stimata tappe: </span>
            <strong>~{distanceSummary.total.toLocaleString('it-IT', { maximumFractionDigits: 1 })} km</strong>
            <span className="ml-1.5 text-slate-500 dark:text-slate-400">({distanceSummary.resolved}/{distanceSummary.expected} tratte)</span>
          </div>
        </div>
      )}

      {/* Contenuto principale */}
      {loading ? (
        <div className="flex-1 flex items-center justify-center min-h-[250px]">
          <div className="w-7 h-7 border-2 border-rose-500 border-t-transparent rounded-full animate-spin" />
        </div>
      ) : filteredTappe.length === 0 ? (
        selectedDate !== 'tutte' ? (
          <div className="p-8 rounded-3xl bg-white dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 text-center shadow-sm flex flex-col items-center justify-center gap-3">
            <CategoryMark category="tappe" large />
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Nessun elemento programmato per questo giorno
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-xs">
                Nessuna tappa di passaggio registrata per la data {selectedDate}.
              </p>
            </div>
            {canEdit && (
              <button
                type="button"
                onClick={handleOpenAdd}
                className="hounigo-elevated-cta mt-1 inline-flex items-center gap-1.5 px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs rounded-xl shadow-md shadow-rose-600/20 transition-all cursor-pointer"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M12 4v16m8-8H4" />
                </svg>
                <span>Nuova Tappa per questa data</span>
              </button>
            )}
          </div>
        ) : (
          <EmptyState
            categoryMark="tappe"
            title="Nessuna tappa registrata"
            description="Aggiungi punti di passaggio, soste foto o stazioni di rifornimento lungo il tuo percorso."
            actionLabel={canEdit ? "Nuova Tappa" : undefined}
            accentVariant="rose"
            onAction={canEdit ? handleOpenAdd : undefined}
            icon={
              <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
            }
          />
        )
      ) : (
        <div className="space-y-8">
          {groupedTappeByCountry.map(({ country, dates }) => (
            <div key={country} className="space-y-4">
              <div className="sticky app-sticky-subheader z-10 bg-slate-50/90 dark:bg-slate-900/90 backdrop-blur-xs py-1.5 px-2 rounded-lg border-b border-slate-200/60 dark:border-slate-800/60 flex items-center gap-2">
                <span className="text-sm font-bold text-slate-800 dark:text-slate-100 tracking-tight">
                  {country}
                </span>
                <span className="text-xs text-slate-400 font-medium">
                  ({dates.reduce((acc, d) => acc + d.items.length, 0)} {dates.reduce((acc, d) => acc + d.items.length, 0) === 1 ? 'tappa' : 'tappe'})
                </span>
              </div>

              <div className="space-y-6 pl-1 sm:pl-2">
                {dates.map(({ date, items: tappeGroup }) => (
                  <div key={date} className="space-y-3">
                    {selectedDate === 'tutte' && (
                      <h2 className="text-xs font-bold text-slate-400 uppercase tracking-wider px-1">
                        {date === 'Senza Data' ? 'Senza Data' : `Data: ${formatDate(date)}`}
                      </h2>
                    )}

                    <div className="space-y-2.5">
                      {tappeGroup.map((tappa, idx) => {
                        const legacy = legacySpotByViewId.get(tappa.id);
                        const nextTappa = isTaskTappa(tappa) || date === 'Senza Data' ? undefined : tappeGroup.slice(idx + 1).find(t => !isTaskTappa(t));

                        return (
                          <React.Fragment key={tappa.id}>
                            <SwipeToDelete disabled={!canEdit} onDelete={() => setDeleteTarget(tappa)}>
                              {legacy ? (
                                <AttivitaCard
                                  activity={legacy}
                                  onEdit={() => handleOpenEdit(tappa)}
                                  onDelete={() => setDeleteTarget(tappa)}
                                  onUpdate={() => loadData(true)}
                                />
                              ) : (
                                <TappaCard
                                  tappa={tappa}
                                  onEdit={() => handleOpenEdit(tappa)}
                                  onDelete={() => setDeleteTarget(tappa)}
                                  onDuplicate={canEdit ? () => handleDuplicateTappa(tappa) : undefined}
                                />
                              )}
                            </SwipeToDelete>

                            {/* RouteBadge tra questa tappa e la successiva con percorso tratteggiato */}
                            {nextTappa && (
                              <div className="flex flex-col items-center justify-center my-0.5 relative">
                                <div className="w-0.5 h-3 border-l-2 border-dashed border-slate-300 dark:border-slate-700" />
                                <div className="flex items-center justify-center w-full px-4">
                                  <div className="flex-1 border-t border-dashed border-slate-200 dark:border-slate-800 hidden sm:block" />
                                  <RouteBadge
                                    key={routeSegmentKey(tappa, nextTappa)}
                                    routeId={`tappa_${tappa.id}_${nextTappa.id}`}
                                    canEdit={canEdit}
                                    onRouteResolved={info => {
                                      const key = routeSegmentKey(tappa, nextTappa);
                                      setResolvedRoutes(prev => prev[key] === info ? prev : { ...prev, [key]: info });
                                    }}
                                    from={tappa.titolo}
                                    to={nextTappa.titolo}
                                    fromCoord={tappa.coordinate}
                                    toCoord={nextTappa.coordinate}
                                    className="scale-95 shadow-xs mx-2"
                                  />
                                  <div className="flex-1 border-t border-dashed border-slate-200 dark:border-slate-800 hidden sm:block" />
                                </div>
                                <div className="w-0.5 h-3 border-l-2 border-dashed border-slate-300 dark:border-slate-700" />
                              </div>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Modale Form Tappa */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingLegacySpot ? 'Modifica Spot fotografico' : editingTappa ? 'Modifica Tappa' : 'Nuova Tappa'}
        accentVariant="rose"
      >
        {editingLegacySpot ? (
          <AttivitaForm
            initialData={editingLegacySpot}
            onSave={async (patch, afterSave) => {
              const current = editingLegacySpot;
              const date = patch.date || current.date;
              await storageService.saveActivity({
                ...current, ...patch, id: current.id,
                dayId: date === current.date ? current.dayId : `day_${date}`
              }, true, current);
              if (afterSave && !await afterSave()) return;
              setIsModalOpen(false);
              setEditingLegacySpot(null);
              await loadData(true);
            }}
            onCancel={() => setIsModalOpen(false)}
          />
        ) : (
          <TappaForm
            initialData={editingTappa}
            onSave={handleSave}
            onCancel={() => setIsModalOpen(false)}
          />
        )}
      </Modal>

      {/* Dialog Conferma Eliminazione */}
      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        title="Conferma eliminazione"
        message={`Sei sicuro di voler eliminare la tappa "${deleteTarget?.titolo || ''}"?`}
        confirmLabel="Elimina definitivamente"
        cancelLabel="Annulla"
        isDestructive={true}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      {/* Popup Comparativo Tappe Duplicate / Sovrapposte */}
      <TimeCollisionModal
        collision={activeCollision}
        onKeepBoth={() => {
          if (activeCollision) {
            const rawA = activeCollision.itemA.originalData || activeCollision.itemA;
            const rawB = activeCollision.itemB.originalData || activeCollision.itemB;
            const intA = extractTimeInterval(rawA, 'tappa');
            const intB = extractTimeInterval(rawB, 'tappa');
            const sig = getPairSignature(intA.signature, intB.signature);
            persistCollisionDecision(activeCollision.itemA.id, activeCollision.itemB.id, 'keep', sig, 'tappa');
          }
          setActiveCollision(null);
        }}
        onDeleteItem={async (itemId) => {
          try {
            await storageService.deleteTappa(itemId);
            setTappe(prev => prev.filter(t => t.id !== itemId));
            if (activeCollision) {
              const rawA = activeCollision.itemA.originalData || activeCollision.itemA;
              const rawB = activeCollision.itemB.originalData || activeCollision.itemB;
              const intA = extractTimeInterval(rawA, 'tappa');
              const intB = extractTimeInterval(rawB, 'tappa');
              const sig = getPairSignature(intA.signature, intB.signature);
              persistCollisionDecision(activeCollision.itemA.id, activeCollision.itemB.id, 'resolved', sig, 'tappa');
            }
          } catch (e) {
            console.error('Errore durante eliminazione tappa duplicata:', e);
          } finally {
            setActiveCollision(null);
          }
        }}
        onDismiss={() => {
          if (activeCollision) {
            const rawA = activeCollision.itemA.originalData || activeCollision.itemA;
            const rawB = activeCollision.itemB.originalData || activeCollision.itemB;
            const intA = extractTimeInterval(rawA, 'tappa');
            const intB = extractTimeInterval(rawB, 'tappa');
            const sig = getPairSignature(intA.signature, intB.signature);
            persistCollisionDecision(activeCollision.itemA.id, activeCollision.itemB.id, 'dismissed', sig, 'tappa');
          }
          setActiveCollision(null);
        }}
      />
    </div>
  );
}
