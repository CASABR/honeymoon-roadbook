import { isPhotoSpotActivity } from '../utils/activityType';
import { isTaskTappa } from '../utils/taskTappa';
import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { MapContainer, TileLayer, Marker, Popup, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import { storageService } from '../storage/storageService';
import { lookupKnownCoordinate } from '../services/routingService';
import type { Coordinate } from '../types';
import { formatDateIT, normalizeDateToISO } from '../utils/tripDates';
import MapStageTrail, { type StageTrailPoints } from '../components/common/MapStageTrail';
import { getTripConfig } from '../utils/tripConfig';
import { groupNearbyPins } from '../utils/groupNearbyPins';

export type POICategory = 'tappa' | 'alloggio' | 'attivita' | 'ristorante';

export interface MapMarkerData {
  id: string;
  title: string;
  type: POICategory;
  coord: Coordinate;
  date?: string;
  time?: string;
  details?: string;
  originalItem?: any;
}

interface StageTrailSelection {
  id: number;
  targetId: string;
  points: StageTrailPoints;
}

function clockMinutes(time?: string) {
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(time?.trim() || '');
  if (!match || Number(match[1]) > 23) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function getStageTrail(target: MapMarkerData, markers: MapMarkerData[]): StageTrailPoints | null {
  const day = normalizeDateToISO(target.date);
  const targetTime = clockMinutes(target.time);
  if (target.type !== 'tappa' || !day || targetTime === null) return null;

  let previous: MapMarkerData | undefined;
  let previousTime = -1;
  let ambiguous = false;
  for (const candidate of markers) {
    if (candidate.type !== 'tappa' || candidate.id === target.id || normalizeDateToISO(candidate.date) !== day) continue;
    const time = clockMinutes(candidate.time);
    if (time === null || time >= targetTime || time < previousTime) continue;
    if (time === previousTime) {
      ambiguous = true;
      continue;
    }
    previousTime = time;
    previous = candidate;
    ambiguous = false;
  }
  if (!previous || ambiguous) return null;

  const start = previous.coord;
  const end = target.coord;
  if (![start.lat, end.lat, start.lng, end.lng].every(Number.isFinite)) return null;
  const longitudeDelta = ((start.lng - end.lng + 540) % 360) - 180;
  if (start.lat === end.lat && longitudeDelta === 0) return null;
  return [[start.lat, end.lng + longitudeDelta], [end.lat, end.lng]];
}

// Configurazione grafica e icone SVG inline per categoria
const CATEGORY_META: Record<POICategory, {
  label: string;
  badgeBg: string;
  badgeText: string;
  badgeBorder: string;
  markerBg: string;
  markerBorder: string;
  markerShadow: string;
  iconSvg: string;
}> = {
  tappa: {
    label: 'Tappa',
    badgeBg: 'bg-rose-50 dark:bg-rose-950/40',
    badgeText: 'text-rose-700 dark:text-rose-300',
    badgeBorder: 'border-rose-200 dark:border-rose-800/40',
    markerBg: '#F43F5E', // Rose 500
    markerBorder: '#BE123C', // Rose 700
    markerShadow: 'rgba(244, 63, 94, 0.45)',
    iconSvg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle></svg>`
  },
  alloggio: {
    label: 'Alloggio',
    badgeBg: 'bg-indigo-50 dark:bg-indigo-950/40',
    badgeText: 'text-indigo-700 dark:text-indigo-300',
    badgeBorder: 'border-indigo-200 dark:border-indigo-800/40',
    markerBg: '#6366F1', // Indigo 500
    markerBorder: '#4338CA', // Indigo 700
    markerShadow: 'rgba(99, 102, 241, 0.45)',
    iconSvg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21h18M3 7v14M21 7v14M6 11h4M6 15h4M14 11h4M14 15h4M9 3h6v4H9z"/></svg>`
  },
  attivita: {
    label: 'Attività',
    badgeBg: 'bg-amber-50 dark:bg-amber-950/40',
    badgeText: 'text-amber-700 dark:text-amber-300',
    badgeBorder: 'border-amber-200 dark:border-amber-800/40',
    markerBg: '#F59E0B', // Amber 500
    markerBorder: '#B45309', // Amber 700
    markerShadow: 'rgba(245, 158, 11, 0.45)',
    iconSvg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10h16v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V10z"/><path d="M9 10V6a3 3 0 0 1 6 0v4"/><circle cx="12" cy="15" r="1.5"/></svg>`
  },
  ristorante: {
    label: 'Ristorante',
    badgeBg: 'bg-emerald-50 dark:bg-emerald-950/40',
    badgeText: 'text-emerald-700 dark:text-emerald-300',
    badgeBorder: 'border-emerald-200 dark:border-emerald-800/40',
    markerBg: '#10B981', // Emerald 500
    markerBorder: '#047857', // Emerald 700
    markerShadow: 'rgba(16, 185, 129, 0.45)',
    iconSvg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 2v20M6 2v7a3 3 0 0 0 3 3h0a3 3 0 0 0 3-3V2M9 12v10"/></svg>`
  }
};

// Generatore icone Leaflet basate su L.divIcon per non dipendere da percorsi statici/PNG
const pinIconCache = new Map<string, L.DivIcon>();
function createPinIcon(type: POICategory, isSelected: boolean = false) {
  const key = `${type}:${isSelected}`;
  const cached = pinIconCache.get(key);
  if (cached) return cached;
  const meta = CATEGORY_META[type];
  const size = isSelected ? 32 : 27;
  const scale = 1;

  const html = `
    <div style="
      width: ${size}px;
      height: ${size}px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: ${meta.markerBg};
      border: ${isSelected ? '3px solid #FFFFFF' : `2.5px solid ${meta.markerBorder}`};
      border-radius: 50% 50% 50% 0;
      transform: rotate(-45deg) scale(${scale});
      box-shadow: 0 2px 6px rgba(23,32,51,.24);
      cursor: pointer;
      transition: transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1);
    ">
      <div style="transform: rotate(45deg); display: flex; align-items: center; justify-content: center;">
        ${meta.iconSvg}
      </div>
    </div>
  `;

  const icon = L.divIcon({
    html,
    className: 'leaflet-custom-poi-marker',
    iconSize: [size, size],
    iconAnchor: [size / 2, size],
    popupAnchor: [0, -size + 4]
  });
  pinIconCache.set(key, icon);
  return icon;
}

const groupIconCache = new Map<number, L.DivIcon>();
function createGroupIcon(count: number) {
  const cached = groupIconCache.get(count);
  if (cached) return cached;
  const icon = L.divIcon({ className: 'hounigo-pin-group',
    html: `<span aria-label="${count} luoghi">${count}</span>`,
    iconSize: [36, 36], iconAnchor: [18, 18] });
  groupIconCache.set(count, icon);
  return icon;
}

// Estrazione sicura di coordinate con Number() / parseFloat() rigorosi
function parseValidCoord(c: any): Coordinate | null {
  if (!c) return null;
  const lat = typeof c.lat === 'number' ? c.lat : parseFloat(String(c.lat));
  const lng = typeof c.lng === 'number' ? c.lng : parseFloat(String(c.lng));
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  return { lat: Number(lat), lng: Number(lng) };
}

// Generatore icona "Dove sono io" - Pallino blu pulsante stile Google/Apple Maps
function createUserLocationIcon() {
  const html = `
    <div style="position: relative; width: 24px; height: 24px; display: flex; align-items: center; justify-content: center;">
      <div style="position: absolute; width: 24px; height: 24px; border-radius: 50%; background: rgba(59, 130, 246, 0.35); animation: ping 1.5s cubic-bezier(0, 0, 0.2, 1) infinite;"></div>
      <div style="width: 14px; height: 14px; border-radius: 50%; background: #2563EB; border: 2.5px solid #FFFFFF; box-shadow: 0 2px 6px rgba(0,0,0,0.35); position: relative; z-index: 1;"></div>
    </div>
  `;
  return L.divIcon({
    html,
    className: 'leaflet-user-location-marker',
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    popupAnchor: [0, -14]
  });
}

interface MapViewport {
  center: L.LatLng;
  bounds: L.LatLngBounds;
  zoom: number;
}
const NEARBY_DISTANCE_METERS = 75_000;
const MAX_NEARBY_POINTS = 18;

function MapController({
  selectedMarker,
  stageTrail,
  gpsFocus,
  onViewportChange,
}: {
  selectedMarker: MapMarkerData | null;
  stageTrail: StageTrailSelection | null;
  gpsFocus: Coordinate | null;
  onViewportChange: (viewport: MapViewport) => void;
}) {
  const map = useMap();

  useEffect(() => {
    const reportViewport = () => onViewportChange({ center: map.getCenter(), bounds: map.getBounds(), zoom: map.getZoom() });
    map.on('moveend resize', reportViewport);
    reportViewport();
    return () => { map.off('moveend resize', reportViewport); };
  }, [map, onViewportChange]);

  useEffect(() => {
    if (!selectedMarker) return;
    if (stageTrail) {
      map.fitBounds(L.latLngBounds(stageTrail.points), { padding: [40, 65], maxZoom: 15, animate: false });
    } else {
      map.setView([selectedMarker.coord.lat, selectedMarker.coord.lng], Math.max(map.getZoom(), 13), { animate: false });
    }
  }, [selectedMarker, stageTrail, map]);

  useEffect(() => {
    if (!gpsFocus) return;
    map.closePopup();
    map.setView([gpsFocus.lat, gpsFocus.lng], 15, { animate: false });
  }, [gpsFocus, map]);

  return null;
}

export interface MappaViewProps {
  onNavigateTab?: (tab: any, categoria?: any) => void;
}

export default function MappaView({ onNavigateTab }: MappaViewProps = {}) {
  const tripConfig = getTripConfig();
  const tripId = tripConfig?.id || '0000';
  const GPS_PREF_KEY = `hounigo_map_gps_pref_${tripId}`;

  const [markers, setMarkers] = useState<MapMarkerData[]>([]);
  const [loading, setLoading] = useState(true);
  const [tilesIncomplete, setTilesIncomplete] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<POICategory | 'all'>('all');
  const [selectedMarkerId, setSelectedMarkerId] = useState<string | null>(null);
  const [popupRevision, setPopupRevision] = useState<number | null>(null);
  const popupSequence = useRef(0);
  const [stageTrail, setStageTrail] = useState<StageTrailSelection | null>(null);
  const stageTrailSequence = useRef(0);

  // Stato Geolocalizzazione "Dove sono io"
  const [userLocation, setUserLocation] = useState<Coordinate | null>(null);
  const [locationTimestamp, setLocationTimestamp] = useState<number | null>(null);
  const [isLocating, setIsLocating] = useState(false);
  const [gpsFocus, setGpsFocus] = useState<Coordinate | null>(null);
  const [viewport, setViewport] = useState<MapViewport | null>(null);
  const updateViewport = useCallback((next: MapViewport) => {
    setViewport(previous => previous?.zoom === next.zoom && previous.center.equals(next.center) && previous.bounds.equals(next.bounds) ? previous : next);
  }, []);
  const userLocationIcon = useMemo(createUserLocationIcon, []);
  const focusIntent = useRef(0);
  const [locationToast, setLocationToast] = useState<string | null>(null);
  const [isGpsPreferenceActive, setIsGpsPreferenceActive] = useState<boolean>(() => {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(GPS_PREF_KEY) === 'true';
  });


  const showToast = useCallback((msg: string) => {
    setLocationToast(msg);
    setTimeout(() => {
      setLocationToast(null);
    }, 3500);
  }, []);

  const requestPosition = useCallback((isManual = false) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      if (isManual) showToast("Geolocalizzazione non supportata dal tuo browser");
      return;
    }
    const requestIntent = ++focusIntent.current;
    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setIsLocating(false);
        const newCoord: Coordinate = {
          lat: position.coords.latitude,
          lng: position.coords.longitude
        };
        setUserLocation(newCoord);
        setLocationTimestamp(Date.now());
        // A late GPS fix updates the blue dot, not a newer pin selection.
        if (focusIntent.current !== requestIntent) return;
        setPopupRevision(null);
        setSelectedMarkerId(null);
        setStageTrail(null);
        setGpsFocus(newCoord);
        setIsGpsPreferenceActive(true);
        try { localStorage.setItem(GPS_PREF_KEY, 'true'); } catch {}
      },
      (error) => {
        setIsLocating(false);
        console.warn("Geolocalizzazione utente:", error);
        if (error.code === error.PERMISSION_DENIED) {
          setIsGpsPreferenceActive(false);
          try { localStorage.removeItem(GPS_PREF_KEY); } catch {}
          if (isManual) showToast("Permesso di localizzazione negato");
        } else if (error.code === error.TIMEOUT) {
          if (isManual) showToast("Rilevamento GPS scaduto per timeout");
        } else {
          if (isManual) showToast("Impossibile rilevare la posizione attuale");
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 10000
      }
    );
  }, [GPS_PREF_KEY, showToast]);

  const handleLocateMe = () => requestPosition(true);

  // Se l'utente ha la preferenza attiva per questo viaggio/dispositivo,
  // alla riapertura della mappa richiedi la posizione aggiornata e centrala automaticamente
  useEffect(() => {
    try {
      if (localStorage.getItem(GPS_PREF_KEY) === 'true') requestPosition(false);
    } catch { /* Browser storage can be blocked. */ }
  }, [GPS_PREF_KEY, requestPosition]);

  useEffect(() => {
    const loadData = async () => {
      try {
        setLoading(true);
        const [tappe, alloggi, ristoranti, attivita] = await Promise.all([
          storageService.getTappe(),
          storageService.getAccommodations(),
          storageService.getRistoranti(),
          storageService.getActivities()
        ]);

        const newMarkers: MapMarkerData[] = [];

        // 1. Tappe
        tappe.forEach((t) => {
          if (isTaskTappa(t)) return;
          const directCoord = parseValidCoord(t.coordinate);
          const coord = directCoord || lookupKnownCoordinate(t.indirizzo || t.titolo || '');
          if (coord) {
            newMarkers.push({
              id: `tappa_${t.id}`,
              title: t.titolo,
              type: 'tappa',
              coord,
              date: t.data || t.date,
              time: t.orario || (t as any).time,
              details: t.indirizzo || t.nota,
              originalItem: t
            });
          }
        });

        // 2. Alloggi
        alloggi.forEach((a) => {
          const directCoord = parseValidCoord(a.coordinate);
          const coord = directCoord || lookupKnownCoordinate(a.address || a.location || a.name || '');
          if (coord) {
            newMarkers.push({
              id: `alloggio_${a.id}`,
              title: a.name,
              type: 'alloggio',
              coord,
              date: a.checkIn,
              time: a.checkInTime ? `In: ${a.checkInTime}` : undefined,
              details: a.address || a.location,
              originalItem: a
            });
          }
        });

        // 3. Attività
        attivita.forEach((act) => {
          const directCoord = parseValidCoord(act.coordinate);
          const coord = directCoord || lookupKnownCoordinate(act.address || act.location || act.title || '');
          if (coord) {
            newMarkers.push({
              id: `attivita_${act.id}`,
              title: act.title,
              type: isPhotoSpotActivity(act) ? 'tappa' : 'attivita',
              coord,
              date: act.date,
              time: act.time || act.orarioInizio,
              details: act.address || act.location,
              originalItem: act
            });
          }
        });

        // 4. Ristoranti
        ristoranti.forEach((r) => {
          const directCoord = parseValidCoord(r.coordinate);
          const coord = directCoord || lookupKnownCoordinate(r.indirizzo || r.nome || '');
          if (coord) {
            newMarkers.push({
              id: `ristorante_${r.id}`,
              title: r.nome,
              type: 'ristorante',
              coord,
              date: r.data || r.date,
              time: r.orario,
              details: r.indirizzo,
              originalItem: r
            });
          }
        });

        setMarkers(newMarkers);
      } catch (err) {
        console.error('Errore caricamento dati per la mappa:', err);
      } finally {
        setLoading(false);
      }
    };

    loadData();
  }, []);

  // Filtro categoria
  const filteredMarkers = useMemo(() => {
    if (selectedCategory === 'all') return markers;
    return markers.filter((m) => m.type === selectedCategory);
  }, [markers, selectedCategory]);

  // Navigation is never inferred from the first entry in the itinerary.
  const explicitMarker = useMemo(() => {
    return filteredMarkers.find((m) => m.id === selectedMarkerId) || null;
  }, [filteredMarkers, selectedMarkerId]);
  const markerGroups = useMemo(() => {
    const zoom = viewport?.zoom ?? 13;
    return groupNearbyPins(filteredMarkers, marker => L.CRS.EPSG3857.latLngToPoint(L.latLng(marker.coord), zoom), 34);
  }, [filteredMarkers, viewport?.zoom]);
  const selectedMarker = explicitMarker && viewport?.bounds.contains(explicitMarker.coord) ? explicitMarker : null;
  const nearbyMarkers = useMemo(() => {
    if (!viewport) return [];
    return filteredMarkers
      .map(marker => ({ marker, distance: viewport.center.distanceTo(marker.coord) }))
      .filter(({ distance }) => distance <= NEARBY_DISTANCE_METERS)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, MAX_NEARBY_POINTS)
      .map(({ marker }) => marker);
  }, [filteredMarkers, viewport]);

  // Fit the loaded points before mounting the tile layer: no default zoom or
  // animated zoom transition just to request a second set of map images.
  const initialBounds = useMemo(() => L.latLngBounds(markers.map(m => [m.coord.lat, m.coord.lng])), [markers]);

  const activeStageTrail = stageTrail?.targetId === explicitMarker?.id ? stageTrail : null;

  const handleSelectMarker = (marker: MapMarkerData) => {
    ++focusIntent.current;
    setGpsFocus(null);
    setSelectedMarkerId(marker.id);
    const points = getStageTrail(marker, markers);
    setStageTrail(points ? { id: ++stageTrailSequence.current, targetId: marker.id, points } : null);
    setPopupRevision(++popupSequence.current);
  };
  const handleCategoryChange = (category: POICategory | 'all') => {
    setPopupRevision(null);
    setStageTrail(null);
    setSelectedCategory(category);
    setSelectedMarkerId(current => {
      const match = markers.find(marker => marker.id === current && (category === 'all' || marker.type === category));
      return match?.id ?? null;
    });
  };

  return (
    <div className="flex flex-col h-full animate-fade-in pb-16 space-y-3">
      {/* HEADER & FILTRI */}
      <header className="px-1 flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-extrabold text-slate-900 dark:text-white tracking-tight flex items-center gap-2">
              <span>Mappa Interattiva</span>
            </h1>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
              {filteredMarkers.length === 1 ? '1 tappa sulla mappa' : `${filteredMarkers.length} tappe sulla mappa`}
            </p>
          </div>
        </div>

        {/* Categorie filtri pillole */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-1">
          <button
            type="button"
            onClick={() => handleCategoryChange('all')}
            aria-pressed={selectedCategory === 'all'}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-all border ${
              selectedCategory === 'all'
                ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900 dark:border-white shadow-xs'
                : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50'
            }`}
          >
            Tutti ({markers.length})
          </button>
          {(Object.keys(CATEGORY_META) as POICategory[]).map((catKey) => {
            const meta = CATEGORY_META[catKey];
            const count = markers.filter((m) => m.type === catKey).length;
            const isSelected = selectedCategory === catKey;
            return (
              <button
                key={catKey}
                type="button"
                onClick={() => handleCategoryChange(catKey)}
                aria-pressed={isSelected}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-all border flex items-center gap-1.5 ${
                  isSelected
                    ? `${meta.badgeBg} ${meta.badgeText} ${meta.badgeBorder} shadow-xs font-bold ring-1 ring-current`
                    : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50'
                }`}
              >
                <span>{meta.label}</span>
                <span className="text-[10px] opacity-75">({count})</span>
              </button>
            );
          })}
        </div>
      </header>

      {/* CONTAINER MAPPA */}
      <div
        className="hounigo-interactive-map w-full rounded-2xl overflow-hidden shadow-sm border border-slate-200 dark:border-slate-700 relative bg-slate-100 dark:bg-slate-900"
        style={{ height: '52vh', minHeight: '340px' }}
      >
        {tilesIncomplete && markers.length > 0 && (
          <p role="status" className="pointer-events-none absolute bottom-7 left-2 right-2 z-10 rounded-lg bg-white/95 px-2.5 py-2 text-xs font-medium text-slate-800 shadow dark:bg-slate-900/95 dark:text-slate-100">
            Sfondo della mappa incompleto. Le tappe restano visibili.
          </p>
        )}
        {loading ? (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-50/80 dark:bg-slate-900/80 z-10 backdrop-blur-xs">
            <div className="flex flex-col items-center gap-2">
              <div className="w-7 h-7 border-3 border-indigo-500 border-t-transparent rounded-full animate-spin" />
              <span className="text-xs font-bold text-slate-500 dark:text-slate-400">Caricamento mappa e pin...</span>
            </div>
          </div>
        ) : markers.length === 0 ? (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center p-6 text-center bg-[#F8F7F3] dark:bg-slate-900">
            <div className="w-20 h-20 rounded-full bg-white dark:bg-slate-800 shadow-md border border-slate-200/80 dark:border-slate-700 flex items-center justify-center text-4xl mb-4 animate-bounce">
              🗺️
            </div>
            <h2 className="text-base font-extrabold text-[#172033] dark:text-white tracking-tight mb-1">
              Mappa vuota: nessun punto registrato
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs mb-5 leading-relaxed font-medium">
              Inizia a costruire il tuo itinerario. Aggiungi la tua prima tappa per vederla comparire sulla mappa interattiva.
            </p>
            <button
              type="button"
              onClick={() => {
                if (onNavigateTab) {
                  onNavigateTab('categorie', 'tappe');
                } else {
                  window.dispatchEvent(new CustomEvent('navigate_tab', { detail: { tab: 'categorie', categoria: 'tappe' } }));
                }
              }}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-[#FF6B5F] hover:bg-[#e0564a] text-white text-xs font-bold shadow-lg shadow-[#FF6B5F]/25 transition-all active:scale-95 cursor-pointer"
            >
              <span className="text-sm">+</span>
              <span>Aggiungi la prima tappa</span>
            </button>
          </div>
        ) : (
          <MapContainer
            key={tripId}
            bounds={initialBounds}
            boundsOptions={{ padding: [30, 30], maxZoom: 13, animate: false }}
            zoomAnimation={false}
            style={{ height: '100%', width: '100%', zIndex: 0 }}
          >
            <TileLayer
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              eventHandlers={{
                loading: () => setTilesIncomplete(false),
                tileerror: () => setTilesIncomplete(true),
              }}
            />
            <MapController
              selectedMarker={explicitMarker}
              stageTrail={activeStageTrail}
              gpsFocus={gpsFocus}
              onViewportChange={updateViewport}
            />

            {activeStageTrail && <MapStageTrail key={activeStageTrail.id} points={activeStageTrail.points} />}

            {/* Marker Posizione Attuale Utente (Pallino Blu Pulsante) */}
            {userLocation && (
              <Marker
                position={userLocation}
                icon={userLocationIcon}
              >
                <Popup className="custom-leaflet-popup">
                  <div className="p-1 text-center min-w-[120px]">
                    <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 inline-block mb-1">
                      📍 Tu sei qui
                    </span>
                    <p className="text-[11px] font-semibold text-slate-800">La tua posizione attuale</p>
                  </div>
                </Popup>
              </Marker>
            )}

            {markerGroups.map(group => {
              const m = group[0];
              if (group.length === 1) return (
                <Marker key={m.id} position={m.coord} title={m.title}
                  icon={createPinIcon(m.type, selectedMarker?.id === m.id)}
                  eventHandlers={{ click: () => handleSelectMarker(m) }} />
              );
              const count = group.length;
              const icon = createGroupIcon(count);
              return (
                <Marker key={group.map(item => item.id).join('|')} position={m.coord}
                  title={`${count} luoghi vicini`} icon={icon}>
                  <Popup className="custom-leaflet-popup">
                    <div className="min-w-[155px] max-w-[220px]">
                      <p className="text-xs font-bold">{count} luoghi vicini</p>
                      <div className="max-h-44 overflow-y-auto divide-y divide-slate-200">
                        {group.map(item => (
                          <button key={item.id} type="button" onClick={() => handleSelectMarker(item)}
                            className="w-full py-2 text-left text-xs font-medium text-slate-800">
                            <span className="block text-[10px] text-slate-500">{CATEGORY_META[item.type].label}</span>
                            {item.title}
                          </button>
                        ))}
                      </div>
                    </div>
                  </Popup>
                </Marker>
              );
            })}
            {explicitMarker && popupRevision !== null && (() => {
              const m = explicitMarker;
              const meta = CATEGORY_META[m.type];
              const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${m.coord.lat},${m.coord.lng}`;
              return (
                <Popup key={`map-popup-${popupRevision}`} position={m.coord} offset={[0, -38]} className="custom-leaflet-popup">
                <div className="p-1 min-w-[190px] max-w-[240px]">
                  <div className="flex items-center justify-between gap-1 mb-1.5">
                    <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${meta.badgeBg} ${meta.badgeText} border ${meta.badgeBorder}`}>
                      {meta.label}
                    </span>
                    {(m.time || m.date) && (
                      <span className="text-[10px] font-medium text-slate-400">
                        {m.time ? `${m.time}${m.date ? ` • ${formatDateIT(m.date)}` : ''}` : formatDateIT(m.date)}
                      </span>
                    )}
                  </div>
                  <h3 className="text-xs font-bold text-slate-900 leading-snug mb-1">
                    {m.title}
                  </h3>
                  {m.details && (
                    <p className="text-[11px] text-slate-600 leading-snug line-clamp-2 mb-2">
                      {m.details}
                    </p>
                  )}
                  <a
                    href={mapsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full flex items-center justify-center gap-1 py-1.5 px-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-[11px] font-semibold transition-colors mt-1"
                  >
                    <span>🗺️</span>
                    <span>Apri in Google Maps ↗</span>
                  </a>
                </div>
                </Popup>
              );
            })()}
          </MapContainer>
        )}

        {/* Badge Stato Posizione (Attuale vs Ultima nota) */}
        {userLocation && (
          <div className="absolute top-3 right-3 max-w-[calc(100%-65px)] z-[400] flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/95 dark:bg-slate-900/95 text-[11px] font-bold text-slate-700 dark:text-slate-200 shadow-md border border-slate-200/80 dark:border-slate-800 backdrop-blur-xs animate-fade-in pointer-events-none">
            <span className={`w-2 h-2 rounded-full shrink-0 ${locationTimestamp && (Date.now() - locationTimestamp < 60000) ? 'bg-blue-500 animate-pulse' : 'bg-slate-400'}`} />
            <span>
              {locationTimestamp && (Date.now() - locationTimestamp < 60000)
                ? 'Posizione GPS rilevata'
                : `Ultima nota (${Math.max(1, Math.round((Date.now() - (locationTimestamp || Date.now())) / 60000))} min fa)`}
            </span>
          </div>
        )}

        {activeStageTrail && (
          <span className="pointer-events-none absolute bottom-6 left-3 z-[400] rounded-full border border-orange-200 bg-white/95 px-2.5 py-1 text-[10px] font-bold text-[#9b332c] shadow-sm dark:border-orange-800 dark:bg-slate-900 dark:text-orange-200">
            Linea indicativa
          </span>
        )}

        {/* Pulsante Flottante "Torna alla mia posizione" */}
        <button
          type="button"
          onClick={handleLocateMe}
          disabled={isLocating}
          title="Torna alla mia posizione"
          aria-label="Torna alla mia posizione"
          className={`absolute bottom-4 right-4 z-[400] flex items-center gap-2 px-3.5 py-2.5 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-full shadow-lg border transition-all cursor-pointer active:scale-95 ${
            isGpsPreferenceActive
              ? 'border-blue-500/60 ring-2 ring-blue-500/20'
              : 'border-slate-200/90 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
          }`}
        >
          {isLocating ? (
            <div className="w-4 h-4 border-2 border-blue-600 border-t-transparent rounded-full animate-spin shrink-0" />
          ) : (
            <svg className="w-4 h-4 text-blue-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <circle cx="12" cy="12" r="4" strokeWidth="2.5" />
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M12 2v3m0 14v3M2 12h3m14 0h3" />
            </svg>
          )}
          <span className="text-xs font-bold text-slate-700 dark:text-slate-200 hidden sm:inline">
            La mia posizione
          </span>
        </button>

        {/* Toast Notifica Posizione Sobrio e non bloccante */}
        {locationToast && (
          <div className="absolute top-[4.5rem] left-1/2 transform -translate-x-1/2 z-[500] px-3.5 py-1.5 rounded-full bg-slate-900/90 text-white text-xs font-semibold shadow-md backdrop-blur-xs flex items-center gap-2 animate-fade-in pointer-events-none">
            <span>ℹ️</span>
            <span>{locationToast}</span>
          </div>
        )}
      </div>

      {/* CARD DETTAGLIO ELEMENTO SELEZIONATO */}
      {selectedMarker && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-3.5 shadow-sm hover:shadow-md transition-all duration-200">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap mb-1">
                <span className={`text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${CATEGORY_META[selectedMarker.type].badgeBg} ${CATEGORY_META[selectedMarker.type].badgeText} ${CATEGORY_META[selectedMarker.type].badgeBorder}`}>
                  {CATEGORY_META[selectedMarker.type].label}
                </span>
                {selectedMarker.date && (
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    📅 {formatDateIT(selectedMarker.date)}
                  </span>
                )}
                {selectedMarker.time && (
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    ⏰ {selectedMarker.time}
                  </span>
                )}
              </div>
              <h3 className="text-[15px] font-semibold text-slate-900 dark:text-white leading-snug truncate">
                {selectedMarker.title}
              </h3>
              {selectedMarker.details && (
                <p className="text-xs text-slate-600 dark:text-slate-300 font-medium truncate mt-1 flex items-center gap-1">
                  <span>📍</span>
                  <span className="truncate">{selectedMarker.details}</span>
                </p>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => handleSelectMarker(selectedMarker)}
                title="Centra marker sulla mappa"
                className="inline-flex items-center justify-center w-8 h-8 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 transition-colors"
              >
                🎯
              </button>
              <a
                href={`https://www.google.com/maps/search/?api=1&query=${selectedMarker.coord.lat},${selectedMarker.coord.lng}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/40 dark:hover:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300 border border-indigo-100 dark:border-indigo-800 text-xs font-semibold transition-colors"
              >
                <span>Naviga ↗</span>
              </a>
            </div>
          </div>
        </div>
      )}

      {/* LISTA ORIZZONTALE POI COMPATTA */}
      {nearbyMarkers.length > 0 ? (
        <div className="space-y-1">
          <div className="text-[11px] font-bold text-slate-400 uppercase tracking-wider px-1">
            Tappe nei dintorni
          </div>
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1">
            {nearbyMarkers.map((m) => {
              const isSelected = selectedMarker?.id === m.id;
              const meta = CATEGORY_META[m.type];
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => handleSelectMarker(m)}
                  className={`flex-shrink-0 max-w-[210px] text-left p-2.5 rounded-xl border transition-all ${
                    isSelected
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900 shadow-xs'
                      : 'bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-1.5 mb-0.5">
                    <span className={`text-[9px] font-bold px-1.5 py-0.2 rounded-md ${isSelected ? 'bg-white/20 text-white dark:bg-slate-900/20 dark:text-slate-900' : `${meta.badgeBg} ${meta.badgeText}`}`}>
                      {meta.label}
                    </span>
                    {m.date && (
                      <span className="text-[10px] opacity-75 truncate">
                        {m.date}
                      </span>
                    )}
                  </div>
                  <div className="text-xs font-semibold truncate leading-tight">
                    {m.title}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      ) : viewport && filteredMarkers.length > 0 ? (
        <p className="px-1 text-xs text-slate-500 dark:text-slate-400">
          Nessuna tappa nei dintorni. Tocca un pin o spostati sulla mappa.
        </p>
      ) : null}
    </div>
  );
}
