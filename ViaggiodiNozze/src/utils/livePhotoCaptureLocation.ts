import { KNOWN_COORDINATES } from './geoCoordinatesHelper';
import type { Coordinate, Tappa } from '../types';

export type PhotoLocationCandidate = { label: string; coords: Coordinate; maxKm: number };
const namedPlaces: Record<string,string> = {
  auckland:'Auckland', rotorua:'Rotorua', taupo:'Taupō', wellington:'Wellington',
  picton:'Picton', kaiteriteri:'Kaiteriteri', punakaiki:'Punakaiki', franz_josef:'Franz Josef', fox_glacier:'Fox Glacier',
  wanaka:'Wānaka', queenstown:'Queenstown', milford_sound:'Milford Sound', te_anau:'Te Anau', lake_tekapo:'Lake Tekapo',
  christchurch:'Christchurch', kaikoura:'Kaikōura', waitomo:'Waitomo', matamata:'Matamata', hokitika:'Hokitika',
  haast:'Haast', arrowtown:'Arrowtown', glenorchy:'Glenorchy', dunedin:'Dunedin', akaroa:'Akaroa',
  adelaide:'Adelaide', penneshaw:'Penneshaw', kingscote:'Kingscote', melbourne:'Melbourne', sydney:'Sydney',
  wirrina_cove:'Wirrina Cove', cape_jervis:'Cape Jervis', torquay:'Torquay', anglesea:'Anglesea', lorne:'Lorne',
  kennett_river:'Kennett River', apollo_bay:'Apollo Bay', princetown:'Princetown', port_campbell:'Port Campbell',
  twelve_apostles:'Twelve Apostles', tidal_river:'Tidal River', lakes_entrance:'Lakes Entrance', orbost:'Orbost', eden:'Eden',
  central_tilba:'Central Tilba', jervis_bay:'Jervis Bay', manly:'Manly', katoomba:'Katoomba', st_kilda:'St Kilda',
  manila:'Manila', boracay:'Boracay', caticlan:'Caticlan', el_nido:'El Nido', coron:'Coron', cebu:'Cebu',
  panglao:'Panglao', milano:'Milano', roma:'Roma', mutianyu:'Mutianyu',
};
const publicPlaces:PhotoLocationCandidate[] = Object.entries(namedPlaces).flatMap(([key,label]) =>
  KNOWN_COORDINATES[key] ? [{label,coords:KNOWN_COORDINATES[key],maxKm:6}] : []);

function validCoords(point:Coordinate | undefined): point is Coordinate {
  return !!point && Number.isFinite(point.lat) && Number.isFinite(point.lng) && Math.abs(point.lat)<=90 &&
    Math.abs(point.lng)<=180 && (point.lat!==0 || point.lng!==0);
}
function distanceKm(a:Coordinate,b:Coordinate) {
  const rad=Math.PI/180, x=(b.lat-a.lat)*rad, y=(b.lng-a.lng)*rad;
  const h=Math.sin(x/2)**2 + Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin(y/2)**2;
  return 12742*Math.asin(Math.sqrt(Math.min(1,h)));
}
export function localCapturePlace(point:Coordinate,tappe:readonly Tappa[]=[]):string {
  if (!validCoords(point)) return '';
  const saved = tappe.flatMap(tappa=>validCoords(tappa.coordinate) && tappa.titolo?.trim()
    ? [{label:tappa.titolo.trim().slice(0,120),coords:tappa.coordinate,maxKm:.55}] : []);
  let match='', nearest=Infinity;
  for (const candidate of [...saved,...publicPlaces]) {
    const distance=distanceKm(point,candidate.coords);
    if (distance<=candidate.maxKm && distance<nearest) {nearest=distance;match=candidate.label;}
  }
  return match;
}

// Work only on the chosen original, not the current phone position. Never send
// EXIF coordinates to a geocoder or copy them onto the public LIVE record.
export async function suggestPhotoCapturePlace(file:File,tappe:readonly Tappa[]=[]):Promise<string> {
  try {
    const { default:exifr } = await import('exifr');
    const gps=await exifr.gps(file);
    return gps ? localCapturePlace({lat:gps.latitude,lng:gps.longitude},tappe) : '';
  } catch { return ''; }
}
