import { isTaskTappa } from './taskTappa';
import type { Giorno, Attivita, Tappa, Alloggio, Trasporto, Coordinate } from '../types';
import { lookupKnownCoordinate } from './geoCoordinatesHelper.ts';

export interface PlannedLocationInfo {
  title: string;
  city?: string;
  locationName: string;
  coords?: Coordinate;
  confidence: 'high' | 'approximate' | 'low' | 'none';
  explanation: string;
}

export interface InProgressTransportInfo {
  type: string;
  carrier?: string;
  code?: string;
  departureLocation: string;
  arrivalLocation: string;
  departureTime?: string;
  arrivalTime?: string;
  message: string;
}

export interface LiveTimelineEvent {
  type: 'activity' | 'transport' | 'tappa' | 'accommodation' | 'none';
  title: string;
  subtitle?: string;
  timeRange?: string;
  locationName: string;
  coords?: Coordinate;
  isTransportInProgress?: boolean;
  transportDetails?: InProgressTransportInfo;
  confidence: 'high' | 'approximate' | 'low' | 'none';
  reasoning: string;
}

export interface NextTimelineEvent {
  title: string;
  time: string;
  date?: string;
  locationName: string;
  coords?: Coordinate;
}

export interface LocationComparison {
  distanceKm: number;
  label: string;
  status: 'coincident' | 'nearby' | 'different';
}

export interface LiveIntelligenceState {
  tripStatus: 'pre_trip' | 'in_trip' | 'post_trip' | 'unknown';
  currentEvent: LiveTimelineEvent | null;
  nextEvent: NextTimelineEvent | null;
  plannedLocation: PlannedLocationInfo | null;
  comparison: LocationComparison | null;
  activeDateStr: string;
}

export interface DeriveIntelligenceParams {
  giorni: Giorno[];
  attivita: Attivita[];
  tappe: Tappa[];
  alloggi: Alloggio[];
  trasporti: Trasporto[];
  currentDateTime: Date;
  tripStartDate?: string; // YYYY-MM-DD
  tripEndDate?: string;   // YYYY-MM-DD
  realGpsCoords?: Coordinate | null;
  gpsAccuracyMeters?: number;
  isExternalGuest?: boolean;
  timeZone?: string;
}

/**
 * Calcola la distanza in linea d'aria tra due coordinate usando la formula di Haversine (km).
 */
export function calculateCrowFliesDistanceKm(coord1: Coordinate, coord2: Coordinate): number {
  const R = 6371; // Raggio medio terrestre in km
  const lat1Rad = (coord1.lat * Math.PI) / 180;
  const lat2Rad = (coord2.lat * Math.PI) / 180;
  const dLatRad = ((coord2.lat - coord1.lat) * Math.PI) / 180;
  const dLngRad = ((coord2.lng - coord1.lng) * Math.PI) / 180;

  const a =
    Math.sin(dLatRad / 2) * Math.sin(dLatRad / 2) +
    Math.cos(lat1Rad) * Math.cos(lat2Rad) * Math.sin(dLngRad / 2) * Math.sin(dLngRad / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 10) / 10;
}

/**
 * Converte data e orario (HH:mm) in un oggetto Date normalizzato.
 */
function parseDateTime(dateStr: string, timeStr?: string): Date | null {
  if (!dateStr) return null;
  const time = timeStr && /^\d{1,2}:\d{2}$/.test(timeStr.trim()) ? timeStr.trim() : '00:00';
  const [hours, minutes] = time.split(':').map(Number);
  const [year, month, day] = dateStr.split('-').map(Number);
  const d = new Date(Date.UTC(year, month - 1, day, hours, minutes, 0, 0));
  if (isNaN(d.getTime())) return null;
  return d;
}

/**
 * Helper per formattare una data ISO 'YYYY-MM-DD' partendo da un oggetto Date locale.
 */
function toDateStr(d: Date, timeZone?: string): string {
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).formatToParts(d);
      const year = parts.find(part => part.type === 'year')?.value;
      const month = parts.find(part => part.type === 'month')?.value;
      const day = parts.find(part => part.type === 'day')?.value;
      if (year && month && day) return `${year}-${month}-${day}`;
    } catch {
      // Fallback al fuso del dispositivo se la timezone non è riconosciuta.
    }
  }
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function toWallClockMs(d: Date, timeZone?: string): number {
  const localWallClock = () => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds());
  if (!timeZone) return localWallClock();
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(d);
    const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(part => part.type === type)?.value || 0);
    return Date.UTC(value('year'), value('month') - 1, value('day'), value('hour'), value('minute'), value('second'));
  } catch {
    return localWallClock();
  }
}

/**
 * Funzione pura per ricavare lo stato d'intelligenza operativa del LIVE:
 * - Attività o trasporto in corso
 * - Prossima tappa / attività
 * - Posizione geografica programmata
 * - Confronto neutro con la posizione GPS reale
 */
export function deriveLiveIntelligence(params: DeriveIntelligenceParams): LiveIntelligenceState {
  const {
    giorni,
    attivita,
    tappe,
    trasporti,
    currentDateTime,
    tripStartDate,
    tripEndDate,
    realGpsCoords,
    gpsAccuracyMeters,
    isExternalGuest = false,
    timeZone
  } = params;

  const todayStr = toDateStr(currentDateTime, timeZone);

  // 1. Determina lo stato temporale del viaggio (pre_trip / in_trip / post_trip / unknown)
  // senza mai assumere 'in_trip' come fallback in assenza di date attendibili.
  const isIsoDate = (val?: string) => Boolean(val && /^\d{4}-\d{2}-\d{2}$/.test(val));
  let effectiveStartDate = isIsoDate(tripStartDate) ? tripStartDate : undefined;
  let effectiveEndDate = isIsoDate(tripEndDate) ? tripEndDate : undefined;
  if (!isExternalGuest && !effectiveStartDate && giorni.length > 0) {
    const sorted = [...giorni].filter(g => isIsoDate(g.date)).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    if (sorted[0]?.date) effectiveStartDate = sorted[0].date;
  }
  if (!isExternalGuest && !effectiveEndDate && giorni.length > 0) {
    const sorted = [...giorni].filter(g => isIsoDate(g.date)).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    if (sorted[sorted.length - 1]?.date) effectiveEndDate = sorted[sorted.length - 1].date;
  }

  let tripStatus: 'pre_trip' | 'in_trip' | 'post_trip' | 'unknown' = 'unknown';
  if (effectiveStartDate) {
    if (todayStr < effectiveStartDate) {
      tripStatus = 'pre_trip';
    } else if (effectiveEndDate && todayStr > effectiveEndDate) {
      tripStatus = 'post_trip';
    } else {
      tripStatus = 'in_trip';
    }
  }

  // PRIVACY OSPITI: se la richiesta proviene da un ospite esterno,
  // lo stato temporale rispetta le date ma l'itinerario privato non viene divulgato.
  if (isExternalGuest) {
    return {
      tripStatus,
      currentEvent: null,
      nextEvent: null,
      plannedLocation: null,
      comparison: null,
      activeDateStr: todayStr
    };
  }

  if (tripStatus === 'unknown') {
    return {
      tripStatus: 'unknown',
      currentEvent: null,
      nextEvent: null,
      plannedLocation: null,
      comparison: null,
      activeDateStr: todayStr
    };
  }

  // Se il viaggio non è ancora iniziato o è terminato, non inventiamo una posizione prevista attuale
  if (tripStatus === 'pre_trip') {
    const firstTransport = [...trasporti].sort((a, b) => a.date.localeCompare(b.date))[0];
    const firstDay = [...giorni].sort((a, b) => (a.date || '').localeCompare(b.date || ''))[0];

    const nextEvent: NextTimelineEvent | null = firstTransport
      ? {
          title: `Partenza: ${firstTransport.carrier || firstTransport.type}`,
          time: firstTransport.departureTime || 'In giornata',
          date: firstTransport.date,
          locationName: firstTransport.departureLocation,
          coords: firstTransport.coordinate || lookupKnownCoordinate(firstTransport.departureLocation) || undefined
        }
      : firstDay
        ? {
            title: firstDay.title || 'Inizio viaggio',
            time: 'Giorno 1',
            date: firstDay.date,
            locationName: firstDay.location || 'Destinazione',
            coords: lookupKnownCoordinate(firstDay.location || '') || undefined
          }
        : null;

    return {
      tripStatus: 'pre_trip',
      currentEvent: null,
      nextEvent,
      plannedLocation: {
        title: 'In attesa della partenza',
        locationName: 'Viaggio programmato non ancora iniziato',
        confidence: 'none',
        explanation: 'Il viaggio non è ancora iniziato. La posizione prevista sarà attiva a partire dalla data di partenza.'
      },
      comparison: null,
      activeDateStr: todayStr
    };
  }

  if (tripStatus === 'post_trip') {
    return {
      tripStatus: 'post_trip',
      currentEvent: null,
      nextEvent: null,
      plannedLocation: {
        title: 'Viaggio concluso',
        locationName: 'Itinerario completato',
        confidence: 'none',
        explanation: 'Il viaggio si è concluso. Nessuna posizione prevista attiva.'
      },
      comparison: null,
      activeDateStr: todayStr
    };
  }

  // 2. Viaggio in corso: analizza gli eventi temporali per la data odierna e contigue
  const nowMs = toWallClockMs(currentDateTime, timeZone);

  // 2.A Controllo Trasporti in corso (Voli, Treni, Traghetti, Transfer)
  // Per i trasporti in corso: NON considerare l'arrivo come posizione in cui dovremmo già essere!
  let currentTransportEvent: LiveTimelineEvent | null = null;
  for (const tr of trasporti) {
    const depDate = parseDateTime(tr.date, tr.departureTime);
    if (!depDate) continue;

    const arrDateStr = tr.arrivalDate || tr.dropoffDate || tr.date;
    const arrDate = parseDateTime(arrDateStr, tr.arrivalTime || tr.dropoffTime || tr.departureTime);

    if (depDate && arrDate) {
      const depMs = depDate.getTime();
      const arrMs = arrDate.getTime();

      if (nowMs >= depMs && nowMs <= arrMs) {
        const typeLabel = tr.type === 'volo' ? 'Volo' : tr.type === 'treno' ? 'Treno' : tr.type === 'traghetto' ? 'Traghetto' : tr.type === 'auto' || tr.type === 'camper' ? 'Trasferimento' : 'Spostamento';
        currentTransportEvent = {
          type: 'transport',
          title: `${typeLabel} in corso: ${tr.carrier || tr.type}`,
          subtitle: `${tr.departureLocation} → ${tr.arrivalLocation || tr.dropoffLocation}`,
          timeRange: `${tr.departureTime || ''} – ${tr.arrivalTime || tr.dropoffTime || ''}`,
          locationName: `In transito da ${tr.departureLocation} a ${tr.arrivalLocation || tr.dropoffLocation}`,
          coords: undefined, // NON inventare coordinate in volo o in mare
          isTransportInProgress: true,
          transportDetails: {
            type: tr.type,
            carrier: tr.carrier,
            code: undefined, // Mai esporre PNR o codici riservati nel LIVE pubblico
            departureLocation: tr.departureLocation,
            arrivalLocation: tr.arrivalLocation || tr.dropoffLocation || '',
            departureTime: tr.departureTime,
            arrivalTime: tr.arrivalTime || tr.dropoffTime,
            message: `${typeLabel} in corso da ${tr.departureLocation} verso ${tr.arrivalLocation || tr.dropoffLocation}`
          },
          confidence: 'high',
          reasoning: `Orario attuale compreso tra la partenza (${tr.departureTime || 'N/D'}) e l'arrivo previsto (${tr.arrivalTime || tr.dropoffTime || 'N/D'}).`
        };
        break;
      }
    }
  }

  // 2.B Se non c'è un trasporto in corso, cerca tra le Attività programmate
  let currentActivityEvent: LiveTimelineEvent | null = null;
  const yesterdayStr = new Date(nowMs - 24 * 3600 * 1000).toISOString().slice(0, 10);
  const candidateActivities = attivita.filter(a => !a.cancellation && (a.date === todayStr || a.date === yesterdayStr || (a.endDate && a.endDate >= todayStr)));

  for (const act of candidateActivities) {
    const actDateStr = act.date || todayStr;
    const actTime = act.time || act.orarioInizio;
    if (!actTime) continue;
    const start = parseDateTime(actDateStr, actTime);
    if (!start) continue;

    // Stima durata attività (default 90 min)
    let durationMin = 90;
    if (act.duration) {
      const match = act.duration.match(/(\d+)/);
      if (match) durationMin = parseInt(match[1], 10);
      if (act.duration.includes('h') || act.duration.includes('ora') || act.duration.includes('ore')) {
        durationMin = durationMin * 60;
      }
    } else if (act.hikingDurationMinutes) {
      durationMin = act.hikingDurationMinutes;
    }

    const end = new Date(start.getTime() + durationMin * 60_000);

    if (nowMs >= start.getTime() && nowMs <= end.getTime()) {
      const coords = act.coordinate || (act.location ? lookupKnownCoordinate(act.location) : undefined);
      currentActivityEvent = {
        type: 'activity',
        title: act.title,
        subtitle: act.location || undefined,
        timeRange: `${actTime} (${durationMin}m)`,
        locationName: act.location || act.title,
        coords: coords || undefined,
        confidence: coords ? 'high' : 'approximate',
        reasoning: `Attività programmata in corso (${actTime}).`
      };
      break;
    }
  }

  // 2.C Controllo Tappa del giorno come fallback di contesto
  // A database's insertion order is not the itinerary's chronological order.
  const todayStops = tappe.filter(t => !isTaskTappa(t) && (t.data || t.date) === todayStr);
  const timedStops = todayStops
    .filter(t => /^\d{1,2}:\d{2}$/.test(t.orario || t.time || ''))
    .map(t => ({ t, ms: parseDateTime(todayStr, t.orario || t.time)?.getTime() ?? Infinity }))
    .sort((a, b) => a.ms - b.ms || (a.t.order ?? 0) - (b.t.order ?? 0));
  const currentDayTappa = timedStops.filter(t => t.ms <= nowMs).at(-1)?.t
    || timedStops[0]?.t
    || [...todayStops].sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.id.localeCompare(b.id))[0];

  // L'alloggio non viene usato automaticamente come posizione attuale.
  const currentEvent: LiveTimelineEvent | null =
    currentTransportEvent ||
    currentActivityEvent ||
    (currentDayTappa
      ? {
          type: 'tappa',
          title: currentDayTappa.titolo,
          subtitle: undefined,
          locationName: currentDayTappa.titolo,
          coords: currentDayTappa.coordinate || lookupKnownCoordinate(currentDayTappa.titolo) || undefined,
          confidence: 'approximate',
          reasoning: 'Tappa programmata per la giornata odierna.'
        }
      : null);

  // 3. Calcolo Posizione Programmata (Planned Location)
  let plannedLocation: PlannedLocationInfo | null = null;
  if (currentEvent) {
    if (currentEvent.isTransportInProgress) {
      plannedLocation = {
        title: currentEvent.title,
        locationName: currentEvent.locationName,
        coords: undefined, // Non proiettiamo coordinate arbitrarie durante il trasporto
        confidence: 'none',
        explanation: currentEvent.reasoning
      };
    } else if (currentEvent.coords) {
      plannedLocation = {
        title: currentEvent.title,
        city: currentEvent.subtitle,
        locationName: currentEvent.locationName,
        coords: currentEvent.coords,
        confidence: currentEvent.confidence,
        explanation: currentEvent.reasoning
      };
    } else {
      plannedLocation = {
        title: currentEvent.title,
        locationName: currentEvent.locationName,
        coords: undefined,
        confidence: 'approximate',
        explanation: `${currentEvent.reasoning} Coordinate non disponibili per ${currentEvent.locationName}.`
      };
    }
  }

  // A scheduled city is a coarse itinerary fallback, not a live fix or an exact venue.
  // Never project a point during a transport, or use guest/private data outside this internal branch.
  if (!plannedLocation?.coords && !currentEvent?.isTransportInProgress) {
    const dayLocation = giorni.find(g => g.date === todayStr)?.location;
    const dayCoords = dayLocation ? lookupKnownCoordinate(dayLocation) : null;
    if (dayCoords && dayLocation) {
      plannedLocation = {
        title: dayLocation,
        locationName: dayLocation,
        coords: dayCoords,
        confidence: 'approximate',
        explanation: 'Posizione indicativa della località programmata per oggi; non è il GPS né la posizione esatta della tappa.'
      };
    }
  }

  // 4. Calcolo Prossima Attività / Tappa (Next Event)
  let nextEvent: NextTimelineEvent | null = null;

  // Raccoglie tutti gli eventi futuri
  const futureCandidates: { date: string; time: string; title: string; location: string; coords?: Coordinate; ms: number }[] = [];

  // Attività future
  for (const act of attivita) {
    const actDate = act.date;
    const actTime = act.time || act.orarioInizio;
    if (!actTime || !actDate) continue;
    const dt = parseDateTime(actDate, actTime);
    if (dt && dt.getTime() > nowMs) {
      futureCandidates.push({
        date: actDate,
        time: actTime,
        title: act.title,
        location: act.location || act.title,
        coords: act.coordinate || (act.location ? lookupKnownCoordinate(act.location) : undefined) || undefined,
        ms: dt.getTime()
      });
    }
  }

  // Trasporti futuri
  for (const tr of trasporti) {
    if (!tr.date) continue;
    const dt = parseDateTime(tr.date, tr.departureTime);
    if (dt && dt.getTime() > nowMs) {
      futureCandidates.push({
        date: tr.date,
        time: tr.departureTime || 'Orario da def.',
        title: `${tr.type === 'volo' ? 'Volo' : tr.type === 'treno' ? 'Treno' : 'Trasporto'}: ${tr.carrier || tr.departureLocation}`,
        location: tr.departureLocation,
        coords: tr.coordinate || lookupKnownCoordinate(tr.departureLocation) || undefined,
        ms: dt.getTime()
      });
    }
  }

  // Timed stops compete chronologically with activities and transfers, including today.
  for (const tp of tappe) {
    if (isTaskTappa(tp)) continue;
    const tpDate = tp.data || tp.date;
    const tpTime = tp.orario || tp.time;
    if (!tpDate || !tpTime || !/^\d{1,2}:\d{2}$/.test(tpTime)) continue;
    const dt = parseDateTime(tpDate, tpTime);
    if (dt && dt.getTime() > nowMs) {
      futureCandidates.push({
        date: tpDate, time: tpTime, title: tp.titolo, location: tp.titolo,
        coords: tp.coordinate || lookupKnownCoordinate(tp.titolo) || undefined, ms: dt.getTime()
      });
    }
  }

  // Preserve a day-level fallback without inventing an appointment time.
  if (!futureCandidates.length) {
    for (const tp of tappe) {
      const date = tp.data || tp.date;
      if (!isTaskTappa(tp) && date && date > todayStr && !tp.orario && !tp.time) {
        futureCandidates.push({ date, time: 'Orario da definire', title: tp.titolo, location: tp.titolo,
          coords: tp.coordinate || lookupKnownCoordinate(tp.titolo) || undefined, ms: parseDateTime(date)?.getTime() || 0 });
      }
    }
  }

  futureCandidates.sort((a, b) => a.ms - b.ms);
  if (futureCandidates.length > 0) {
    const firstFuture = futureCandidates[0];
    nextEvent = {
      title: firstFuture.title,
      time: firstFuture.time,
      date: firstFuture.date,
      locationName: firstFuture.location,
      coords: firstFuture.coords
    };
  }

  // 5. Confronto Geografico tra Posizione GPS Reale e Posizione Programmata
  let comparison: LocationComparison | null = null;
  if (realGpsCoords && plannedLocation?.coords) {
    const dist = calculateCrowFliesDistanceKm(realGpsCoords, plannedLocation.coords);
    const thresholdCoincidentKm = Math.max(0.5, ((gpsAccuracyMeters || 50) * 2) / 1000);

    if (dist <= thresholdCoincidentKm) {
      comparison = {
        distanceKm: dist,
        label: 'Posizione in linea con il programma',
        status: 'coincident'
      };
    } else if (dist <= 5) {
      comparison = {
        distanceKm: dist,
        label: `Nelle vicinanze del luogo previsto (~${dist} km)`,
        status: 'nearby'
      };
    } else {
      comparison = {
        distanceKm: dist,
        label: `Posizione prevista a circa ${Math.round(dist)} km in linea d'aria`,
        status: 'different'
      };
    }
  }

  return {
    tripStatus,
    currentEvent,
    nextEvent,
    plannedLocation,
    comparison,
    activeDateStr: todayStr
  };
}
