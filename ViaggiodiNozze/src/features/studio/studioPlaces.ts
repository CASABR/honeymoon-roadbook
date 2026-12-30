import type { Coordinate } from '../../types';
import { KNOWN_COORDINATES } from '../../utils/geoCoordinatesHelper';

// Public geographic areas, not accommodation addresses or trip records.
// General area centres from public geographic sources (see Studio documentation).
// A centre is indicative, never evidence that the traveller visited the point.
const extra: Record<string, Coordinate> = {
  trentham: {lat:-41.13418,lng:175.04028},
  upper_hutt: {lat:-41.13333,lng:175.05},
  cardrona: {lat:-44.87836,lng:168.99008},
  fairlie: {lat:-44.09833,lng:170.82917},
  yarram: {lat:-38.56479,lng:146.67557},
  huskisson: {lat:-35.04184,lng:150.67133},
  eglinton_valley: {lat:-45.06208,lng:167.99373},
  te_anau_downs: {lat:-45.19246,lng:167.82823},
  tathra: {lat:-36.7285,lng:149.985},
  coburg: {lat:-37.74498,lng:144.96433},
  greenwich: {lat:-33.83001,lng:151.18556},
  yanakie: {lat:-38.81251,lng:146.20766},
  pasay: {lat:14.53748,lng:121.00144},
  tpe: {lat:25.0777,lng:121.233002},
  eni: {lat:11.202399,lng:119.416087},
  mph: {lat:11.9245,lng:121.954002},
};
const localityNames = 'auckland rotorua taupo wellington picton kaiteriteri punakaiki franz_josef fox_glacier wanaka queenstown milford_sound te_anau lake_tekapo mount_cook christchurch kaikoura adelaide kangaroo_island penneshaw kingscote melbourne sydney manila boracay caticlan el_nido coron busuanga cebu bohol panglao siargao pechino milano roma waitomo matamata hokitika haast arrowtown glenorchy moeraki dunedin akaroa hanmer_springs tirau putaruru national_park otira arthurs_pass rakaia marokopa barossa yarra blue_mountains katoomba wirrina_cove cape_jervis vivonne_bay baudin_beach karatta stawell marleston tullamarine torquay anglesea lorne kennett_river apollo_bay princetown port_campbell st_kilda wilsons_promontory lakes_entrance orbost eden narooma central_tilba jervis_bay hyams_beach manly banksmeadow trentham upper_hutt cardrona fairlie yarram huskisson eglinton_valley te_anau_downs tathra coburg greenwich yanakie pasay'.split(' ');
const airportNames = 'akl wlg zqn chc adl mel syd mnl mph eni usu ceb tag iaq pek mxp fco tpe'.split(' ');
const coords = {...KNOWN_COORDINATES,...extra};
export const normalizeStudioPlace=(v:string|undefined)=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const pretty=(key:string)=>key.replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
const byLength = [...localityNames].sort((a,b)=>b.length-a.length);
const aliases:Record<string,string>={milan:'milano',rome:'roma',beijing:'pechino',tekapo:'lake_tekapo'};
const matches=(s:string,key:string)=>(' '+normalizeStudioPlace(s)+' ').includes(' '+normalizeStudioPlace(key)+' ');

// Prefer locality segments, not a street called Sydney Road or Wellington Street.
export function studioArea(text:string|undefined,hint?:string): {label:string;coordinate:Coordinate}|null {
  const combined=normalizeStudioPlace((text||'')+' '+(hint||''));
  const country= /\b(new zealand|pacific auckland|upper hutt|southland|otago|canterbury)\b/.test(combined)?'NZ':/\b(australia|new south wales|victoria|australian|nsw|vic|melbourne|sydney)\b/.test(combined)?'AU':/\b(united kingdom|england|scotland|usa|united states|canada)\b/.test(combined)?'OTHER':null;
  const localCountry:Record<string,string>={trentham:'NZ',upper_hutt:'NZ',cardrona:'NZ',fairlie:'NZ',eglinton_valley:'NZ',te_anau_downs:'NZ',yarram:'AU',huskisson:'AU',tathra:'AU',coburg:'AU',greenwich:'AU',yanakie:'AU'};
  const parts=String(text||'').split(/[,;]/).map(s=>s.trim()).filter(Boolean);
  for(const part of [...parts].reverse()){
    if(/\b(street|road|avenue|highway|via|viale|drive|lane| boulevard|strada)\b/i.test(part))continue;
    const hit=byLength.find(key=>matches(part,key));
    const alias=Object.keys(aliases).find(key=>matches(part,key));
    const key=hit|| (alias?aliases[alias]:null);
    if(key&&coords[key]&&(!localCountry[key]||country===localCountry[key]||(country===null&& !['trentham','cardrona','fairlie','tathra','coburg','greenwich'].includes(key))))return {label:pretty(key),coordinate:coords[key]};
  }
  return null;
}
export function studioAirport(iata:string|undefined,location:string|undefined):Coordinate|null{
  const explicit=normalizeStudioPlace(iata);
  if(airportNames.includes(explicit))return coords[explicit]||null;
  // Embedded code only in uppercase/bracketed form, not arbitrary address tokens.
  const hit=airportNames.find(key=>new RegExp('(?:^|[^A-Z])'+key.toUpperCase()+'(?:$|[^A-Z])').test(location||''));
  return hit?coords[hit]||null:null;
}
// A clean city name can be rendered; an unrecognized street remains a private
// editor-only detail until the traveller supplies a city. Avoid postal codes.
export function studioSafeLabel(text:string|undefined, coordinate?:Coordinate|null):string{
  if(!text)return '';
  const known=studioArea(text);if(known)return known.label;
  if(coordinate&&Number.isFinite(coordinate.lat)&&Number.isFinite(coordinate.lng)){
    // Existing geographic position may substantiate a locality present in an address.
    const distance=(p:Coordinate)=>Math.hypot((p.lat-coordinate.lat)*111,(p.lng-coordinate.lng)*111*Math.cos(coordinate.lat*Math.PI/180));
    const nearby=byLength.filter(k=>coords[k]&&distance(coords[k])<15).sort((a,b)=>distance(coords[a])-distance(coords[b]));
    const corroborated=nearby.find(k=>matches(text,k));
    if(corroborated)return pretty(corroborated);
    // No address-derived label: select only a very nearby generic place.
    if(nearby.length&&distance(coords[nearby[0]])<6)return pretty(nearby[0]);
  }
  const parts=text.split(/[,;]/).map(s=>s.trim()).filter(Boolean);
  const plausible=parts.filter(p=>/^[\p{L}][\p{L}\p{M} .’'\-]{1,54}$/u.test(p)&&!/\b(hotel|motel|hostel|lodge|campground|street|road|avenue|drive|via|viale|resort|apartment|airport|terminal|station|booking)\b/i.test(p)&&! /^(new zealand|australia|philippines|italy|italia|china|taiwan|united states|united kingdom)$/i.test(p));
  if(parts.length===1)return plausible[0]||'';
  // For addresses without a known city prefer a clean locality segment but
  // never use the first building/street fragment.
  return plausible.filter(p=>p!==parts[0])[0]||'';
}
