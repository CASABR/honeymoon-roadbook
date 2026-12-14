import GoogleMapsIcon from '../icons/GoogleMapsIcon';
import React, { useState, useEffect, useRef } from 'react';
import type { RouteInfo, RouteProfile, Coordinate } from '../../types';
import { getRoute, saveManualRoute } from '../../services/routingService';
import { openMapLink } from '../../utils/mapsHelper';

export type SegmentTravelMode = 'driving' | 'walking' | 'transit';

interface RouteBadgeProps {
  routeId?: string;
  from: string;
  to: string;
  fromCoord?: Coordinate;
  toCoord?: Coordinate;
  defaultProfile?: RouteProfile;
  className?: string;
  isFlight?: boolean;
  canEdit?: boolean;
  onDistanceCalculated?: (distanceKm: number) => void;
}

export default function RouteBadge({
  routeId,
  from,
  to,
  fromCoord,
  toCoord,
  defaultProfile = 'driving-car',
  className = '',
  isFlight = false,
  canEdit = true,
  onDistanceCalculated
}: RouteBadgeProps) {
  // Chiave univoca specifica per singola tratta
  const fromToKey = `${from}_${to}`.toLowerCase().replace(/[^a-z0-9]/g, '_');
  const storageKey = `route_mode_${routeId || fromToKey}`;

  const [mode, setMode] = useState<SegmentTravelMode>(() => {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(storageKey) as SegmentTravelMode;
      if (saved === 'driving' || saved === 'walking' || saved === 'transit') {
        return saved;
      }
    }
    return defaultProfile === 'foot-walking' ? 'walking' : 'driving';
  });

  const [route, setRoute] = useState<RouteInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [manualDistance, setManualDistance] = useState('');
  const [manualDuration, setManualDuration] = useState('');

  const fromLat = fromCoord?.lat;
  const fromLng = fromCoord?.lng;
  const toLat = toCoord?.lat;
  const toLng = toCoord?.lng;
  const routeKey = `${from}|${to}|${mode}|${fromLat ?? ''},${fromLng ?? ''}|${toLat ?? ''},${toLng ?? ''}`;
  const loadedKeyRef = useRef<string | null>(null);
  const onDistanceCalculatedRef = useRef(onDistanceCalculated);
  onDistanceCalculatedRef.current = onDistanceCalculated;

  const updateMode = (newMode: SegmentTravelMode) => {
    setMode(newMode);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(storageKey, newMode);
    }
  };

  useEffect(() => {
    let mounted = true;
    if (loadedKeyRef.current === routeKey) return;

    async function loadRoute() {
      if (!from || !to) return;
      setLoading(true);
      setRoute(null);
      try {
        const orsProfile: RouteProfile = mode === 'walking' ? 'foot-walking' : 'driving-car';
        const resolvedFromCoord = typeof fromLat === 'number' && typeof fromLng === 'number' ? { lat: fromLat, lng: fromLng } : undefined;
        const resolvedToCoord = typeof toLat === 'number' && typeof toLng === 'number' ? { lat: toLat, lng: toLng } : undefined;
        const info = await getRoute(from, to, orsProfile, resolvedFromCoord, resolvedToCoord);

        if (mounted && info) {
          loadedKeyRef.current = routeKey;
          if (mode === 'transit' && !info.formattedDistance.toLowerCase().includes('verificare')) {
            if (info.manualOverride) {
              setRoute(info);
            } else {
              // Stima per trasporto pubblico: basata su distanza e tempo medio mezzi
              const baseMinutes = info.durationSeconds ? Math.round(info.durationSeconds / 60) : Math.round(info.distanceKm * 1.5);
              const transitMinutes = Math.round(baseMinutes * 1.35);
              const hours = Math.floor(transitMinutes / 60);
              const mins = transitMinutes % 60;
              const formattedDuration = '~' + (hours > 0 ? `${hours}h ${mins > 0 ? `${mins}m` : ''}`.trim() : `${mins}m`);
              setRoute({
                ...info,
                formattedDuration
              });
            }
          } else {
            setRoute(info);
          }

          if (info.distanceKm > 0 && onDistanceCalculatedRef.current) {
            onDistanceCalculatedRef.current(info.distanceKm);
          }
          if (info.manualOverride) {
            setManualDistance(info.formattedDistance);
            setManualDuration(info.formattedDuration);
          }
        }
      } catch (err) {
        console.error('Error loading route:', err);
      } finally {
        if (mounted) setLoading(false);
      }
    }

    loadRoute();

    return () => {
      mounted = false;
    };
  }, [from, to, mode, fromLat, fromLng, toLat, toLng, routeKey]);

  const isExplicitFlight = isFlight || (route?.formattedDistance || '').toLowerCase().includes('aereo') || (route?.formattedDistance || '').toLowerCase().includes('transoceanic') || (route?.formattedDuration || '').toLowerCase().includes('volo');
  const isUnverified = Boolean(
    route && (
      (route.formattedDistance || '').toLowerCase().includes('verificare') ||
      (route.formattedDuration || '').toLowerCase().includes('verificare') ||
      (!isExplicitFlight && route.distanceKm > 1000)
    )
  );
  const isTransoceanic = route && isExplicitFlight && route.distanceKm > 250;

  const handleOpenMaps = (e: React.MouseEvent) => {
    e.stopPropagation();
    const queryOrigin = fromCoord ? `${fromCoord.lat},${fromCoord.lng}` : encodeURIComponent(from);
    const queryDest = toCoord ? `${toCoord.lat},${toCoord.lng}` : encodeURIComponent(to);
    
    // Se la tratta non è verificata o le coordinate sono incoerenti, apri la ricerca della destinazione invece di indicazioni assurde
    if (isUnverified) {
      const searchUrl = `https://www.google.com/maps/search/?api=1&query=${queryDest}`;
      openMapLink(searchUrl);
      return;
    }

    const travelModeParam = mode === 'transit' ? 'transit' : mode === 'walking' ? 'walking' : 'driving';
    const mapsUrl = `https://www.google.com/maps/dir/?api=1&origin=${queryOrigin}&destination=${queryDest}&travelmode=${travelModeParam}`;
    openMapLink(mapsUrl);
  };

  const handleSaveManual = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const km = parseFloat(manualDistance.replace(/[^\d.]/g, '')) || 0;
    const duration = manualDuration.trim() || '0m';

    const orsProfile: RouteProfile = mode === 'walking' ? 'foot-walking' : 'driving-car';
    const saved = await saveManualRoute(from, to, orsProfile, km, duration);
    setRoute(saved);
    if (km > 0 && onDistanceCalculated) {
      onDistanceCalculated(km);
    }
    setIsEditing(false);
  };

  if (!from || !to || String(from || '').trim().toLowerCase() === String(to || '').trim().toLowerCase()) {
    return null;
  }

  if (isEditing && canEdit) {
    return (
      <div
        onClick={e => e.stopPropagation()}
        className={`flex flex-wrap items-center gap-1.5 p-2 bg-slate-900 text-white rounded-2xl shadow-lg border border-slate-700 text-xs ${className}`}
      >
        <span className="text-[10px] text-slate-300 font-medium">Modifica manuale:</span>
        <input
          type="text"
          placeholder="es. 120 km"
          value={manualDistance}
          onChange={e => setManualDistance(e.target.value)}
          className="w-20 px-2 py-1 bg-slate-800 border border-slate-600 rounded-lg text-xs text-white placeholder:text-slate-400 focus:outline-none focus:border-amber-400"
        />
        <input
          type="text"
          placeholder="es. 1h 40m"
          value={manualDuration}
          onChange={e => setManualDuration(e.target.value)}
          className="w-20 px-2 py-1 bg-slate-800 border border-slate-600 rounded-lg text-xs text-white placeholder:text-slate-400 focus:outline-none focus:border-amber-400"
        />
        <button
          type="button"
          onClick={handleSaveManual}
          className="px-2.5 py-1 bg-amber-500 hover:bg-amber-400 active:scale-95 text-slate-950 font-bold rounded-lg text-xs cursor-pointer transition-all"
        >
          Salva
        </button>
        <button
          type="button"
          onClick={() => setIsEditing(false)}
          className="px-2 py-1 text-slate-400 hover:text-white text-xs cursor-pointer"
        >
          Annulla
        </button>
      </div>
    );
  }

  if (loading) {
    return (
      <div className={`inline-flex items-center min-h-[34px] gap-1.5 px-2.5 py-1 rounded-2xl bg-slate-100/90 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200/80 dark:border-slate-700 text-[11px] font-medium animate-pulse ${className}`}>
        <span>{mode === 'driving' ? '🚗' : mode === 'walking' ? '🚶' : '🚆'}</span>
        <span>Calcolo percorso...</span>
      </div>
    );
  }

  if (isUnverified) {
    return (
      <div
        className={`flex items-center justify-between flex-nowrap gap-2 py-1 px-3 rounded-2xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/50 text-xs shadow-2xs ${className}`}
      >
        <div className="flex items-center gap-1.5 text-amber-900 dark:text-amber-200 font-bold text-[11px] truncate">
          <span>⚠️</span>
          <span>Posizione o percorso da verificare</span>
        </div>
        <button
          type="button"
          onClick={handleOpenMaps}
          title="Verifica destinazione su Google Maps"
          className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white dark:bg-slate-800 hover:bg-amber-100 dark:hover:bg-slate-700 text-amber-800 dark:text-amber-200 border border-amber-300 dark:border-amber-700 text-[10px] font-semibold transition-all cursor-pointer active:scale-95"
        >
          <GoogleMapsIcon className="w-3.5 h-3.5 shrink-0" /><span>Verifica Maps ↗</span>
        </button>
      </div>
    );
  }

  if (isTransoceanic) {
    return (
      <div
        className={`flex items-center justify-between flex-nowrap gap-2 py-1 px-3 rounded-2xl bg-sky-50/80 dark:bg-sky-950/30 border border-sky-200/80 dark:border-sky-800/50 text-xs shadow-2xs ${className}`}
      >
        <div className="flex items-center gap-1.5 text-sky-900 dark:text-sky-200 font-bold text-[11px] truncate">
          <span>✈️</span>
          <span>Tratta transoceanica / aerea</span>
        </div>
        <button
          type="button"
          onClick={handleOpenMaps}
          title="Apri indicazioni Google Maps"
          className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white dark:bg-slate-800 hover:bg-sky-100 dark:hover:bg-slate-700 text-sky-800 dark:text-sky-200 border border-sky-300 dark:border-sky-700 text-[10px] font-semibold transition-all cursor-pointer active:scale-95"
        >
          <GoogleMapsIcon className="w-3.5 h-3.5 shrink-0" /><span>Apri Maps ↗</span>
        </button>
      </div>
    );
  }

  return (
    <div
      className={`@container flex h-[34px] w-full max-w-[23rem] min-w-0 items-center gap-1 rounded-2xl border border-slate-200/90 bg-white/95 px-1.5 text-xs shadow-2xs dark:border-slate-800 dark:bg-slate-900/90 ${className}`}
    >
      {/* 3 pulsanti pillola indipendenti: [🚗 Auto] [🚶 Piedi] [🚆 Mezzi] */}
      <div className="inline-flex items-center rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 shrink-0">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (mode !== 'driving') updateMode('driving');
          }}
          className={`grid h-7 w-6 place-items-center rounded-lg text-[11px] font-semibold transition-all cursor-pointer ${
            mode === 'driving'
              ? 'bg-slate-900 text-white shadow-2xs font-bold dark:bg-slate-700'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
          title="Calcola percorso in auto"
          aria-label="Calcola percorso in auto" aria-pressed={mode === 'driving'}
        >
          <span>🚗</span>
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (mode !== 'walking') updateMode('walking');
          }}
          className={`grid h-7 w-6 place-items-center rounded-lg text-[11px] font-semibold transition-all cursor-pointer ${
            mode === 'walking'
              ? 'bg-slate-900 text-white shadow-2xs font-bold dark:bg-slate-700'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
          title="Calcola percorso a piedi"
          aria-label="Calcola percorso a piedi" aria-pressed={mode === 'walking'}
        >
          <span>🚶</span>
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (mode !== 'transit') updateMode('transit');
          }}
          className={`grid h-7 w-6 place-items-center rounded-lg text-[11px] font-semibold transition-all cursor-pointer ${
            mode === 'transit'
              ? 'bg-slate-900 text-white shadow-2xs font-bold dark:bg-slate-700'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
          title="Calcola percorso con mezzi pubblici (treno/bus)"
          aria-label="Calcola percorso con mezzi pubblici (treno/bus)" aria-pressed={mode === 'transit'}
        >
          <span>🚆</span>
        </button>
      </div>

      {/* Valore distanza e durata calcolati */}
      <div className="flex min-w-0 flex-1 items-center justify-center gap-1 overflow-hidden whitespace-nowrap px-0.5 text-[11px] font-medium text-slate-700 dark:text-slate-300">
        {loading ? (
          <span className="text-slate-400 animate-pulse">Calcolo...</span>
        ) : (
          <>
            <span className="truncate font-bold text-slate-900 dark:text-slate-100" title={route?.formattedDistance}>
              {route?.formattedDistance || '— km'}
            </span>
            <span className="text-slate-300 dark:text-slate-600">•</span>
            <span className="shrink-0 text-amber-700 dark:text-amber-400 font-semibold" title={route?.formattedDuration}>
              {route?.formattedDuration || '—'}
            </span>
          </>
        )}
      </div>

      {/* Sezione destra: Pulsante rotta + modifica */}
      <div className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          onClick={handleOpenMaps}
          title="Apri percorso esatto in Google Maps"
          aria-label="Apri rotta in Google Maps"
          className="inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-lg bg-sky-50 px-1.5 dark:bg-sky-950/40 hover:bg-sky-100 dark:hover:bg-sky-900/60 text-sky-800 dark:text-sky-300 border border-sky-200 dark:border-sky-800 text-[10px] font-semibold transition-all cursor-pointer active:scale-95"
        >
          <svg aria-hidden="true" className="h-4 w-4 text-sky-600 dark:text-sky-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
          <span className="hidden whitespace-nowrap @[300px]:inline">Apri rotta</span>
        </button>

        {/* Tasto modifica manuale */}
        {canEdit && <button
          type="button"
          onClick={e => {
            e.stopPropagation();
            setManualDistance(route?.formattedDistance || '');
            setManualDuration(route?.formattedDuration || '');
            setIsEditing(true);
          }}
          className="grid h-8 w-8 place-items-center text-slate-400 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer text-xs"
          title="Modifica km o tempo manualmente" aria-label="Modifica km o tempo manualmente"
        >
          <span aria-hidden="true">✏️</span>
        </button>}
      </div>
    </div>
  );
}
