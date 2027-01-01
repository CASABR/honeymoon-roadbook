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

// Only generic centres in the offline catalogue. Keep locality and country
// separate: a Sydney in Canada is not the Australian Sydney.
type AreaCountry = 'NZ'|'AU'|'PH'|'IT'|'CN'|'OTHER';
const groups:Record<Exclude<AreaCountry,'OTHER'>,string> = {
  NZ:'auckland rotorua taupo wellington picton kaiteriteri punakaiki franz_josef fox_glacier wanaka queenstown milford_sound te_anau lake_tekapo mount_cook christchurch kaikoura waitomo matamata hokitika haast arrowtown glenorchy moeraki dunedin akaroa hanmer_springs tirau putaruru national_park otira arthurs_pass rakaia marokopa trentham upper_hutt cardrona fairlie eglinton_valley te_anau_downs',
  AU:'adelaide kangaroo_island penneshaw kingscote melbourne sydney barossa yarra blue_mountains katoomba wirrina_cove cape_jervis vivonne_bay baudin_beach karatta stawell marleston tullamarine torquay anglesea lorne kennett_river apollo_bay princetown port_campbell st_kilda wilsons_promontory lakes_entrance orbost eden narooma central_tilba jervis_bay hyams_beach manly banksmeadow yarram huskisson tathra coburg greenwich yanakie',
  PH:'manila boracay caticlan el_nido coron busuanga cebu bohol panglao siargao pasay',
  IT:'milano roma',
  CN:'pechino',
};
const countryByKey = new Map<string,AreaCountry>();
for(const [country,keys] of Object.entries(groups))for(const key of keys.split(' '))countryByKey.set(key,country as AreaCountry);
const ambiguousWithoutContext = new Set(['trentham','cardrona','fairlie','tathra','coburg','greenwich','national_park','eden']);
const countryNames: [AreaCountry,RegExp][] = [
  ['NZ',/\b(new zealand|nuova zelanda)\b/],
  ['AU',/\b(australia)\b/],
  ['PH',/\b(philippines|filippine|pilipinas)\b/],
  ['IT',/\b(italy|italia)\b/],
  ['CN',/\b(china|cina)\b/],
  ['OTHER',/\b(canada|united states|stati uniti|usa|united kingdom|regno unito|england|inghilterra|scotland|scozia|wales|galles|ireland|irlanda|france|francia|germany|germania|spain|spagna|portugal|portogallo|india|japan|giappone|indonesia|malaysia|vietnam|thailand|thailandia|singapore|taiwan|south africa|sudafrica|brazil|brasile|mexico|messico|argentina|chile|peru|russia|netherlands|paesi bassi|belgium|belgio|switzerland|svizzera|austria|greece|grecia|turkey|turchia|poland|polonia|czechia|croatia|croazia|denmark|danimarca|sweden|svezia|norway|norvegia|finland|finlandia|iceland|islanda)\b/],
];
const regionNames:[AreaCountry,RegExp][] = [
  ['NZ',/\b(upper hutt|otago|southland)\b/],
  ['AU',/\b(new south wales|nsw|queensland|tasmania|south australia|western australia|northern territory)\b/],
  ['PH',/\b(palawan|visayas|aklan|metro manila)\b/],
  ['OTHER',/\b(nova scotia|ontario|quebec|british columbia|alberta|florida|texas|georgia|california|new york|oregon|colorado|virginia|illinois|ohio|pennsylvania|arizona|new jersey)\b/],
];
// Use the browser's localized region names for other countries without
// downloading a larger gazetteer. Exact segments only, with offline fallback.
let exactCountryLabels:Map<string,AreaCountry>|undefined;
function explicitCountryLabel(text:string):AreaCountry|null {
  if(!exactCountryLabels){
    exactCountryLabels=new Map();
    try{
      const locales=['en','it'].map(locale=>new Intl.DisplayNames([locale],{type:'region',fallback:'none'}));
      const supported:Record<string,AreaCountry>={NZ:'NZ',AU:'AU',PH:'PH',IT:'IT',CN:'CN'};
      for(let a=65;a<=90;a++)for(let b=65;b<=90;b++){
        const code=String.fromCharCode(a,b);
        for(const names of locales){
          const label=names.of(code);
          if(label&&label!==code)exactCountryLabels.set(normalizeStudioPlace(label),supported[code]||'OTHER');
        }
      }
    }catch{/* Older browsers still have the common names and region checks. */}
  }
  return exactCountryLabels.get(normalizeStudioPlace(text))||null;
}
function countryContext(text:string|undefined,hint?:string):AreaCountry|null {
  const normalized=normalizeStudioPlace(text);
  // Explicit country takes precedence over a default time zone or a
  // similarly named town/state. Do not count the town itself as evidence.
  const explicitText=normalized.replace(/\bnew south wales\b/g,'nsw');
  const segments=String(text||'').split(/[,;]/).map(normalizeStudioPlace);
  const explicit=countryNames.filter(([,pattern])=>pattern.test(explicitText)).map(([country])=>country);
  for(const part of segments){const exact=explicitCountryLabel(part);if(exact)explicit.push(exact);}
  if(explicit.includes('OTHER'))return 'OTHER';
  if(new Set(explicit).size>1)return 'OTHER';
  if(explicit.length)return explicit[0];
  const short:Record<string,AreaCountry>={nz:'NZ',au:'AU',ph:'PH',it:'IT',cn:'CN',us:'OTHER',uk:'OTHER',ca:'OTHER'};
  for(const part of segments.slice(1).reverse())if(short[part])return short[part];
  const tail=normalized.match(/ ([a-z]{2})$/)?.[1];
  if(tail&&short[tail])return short[tail];
  const region=regionNames.find(([,pattern])=>pattern.test(normalized));
  if(region)return region[0];
  const zone=String(hint||'').trim().toLowerCase();
  if(zone==='pacific/auckland'||zone==='pacific/chatham')return 'NZ';
  if(zone.startsWith('australia/'))return 'AU';
  if(zone==='asia/manila')return 'PH';
  if(zone==='europe/rome')return 'IT';
  if(zone==='asia/shanghai'||zone==='asia/urumqi')return 'CN';
  if(zone.includes('/')&&!zone.startsWith('etc/'))return 'OTHER';
  return null;
}
const distanceKm=(a:Coordinate,b:Coordinate)=>Math.hypot((a.lat-b.lat)*111,(a.lng-b.lng)*111*Math.cos(b.lat*Math.PI/180));
const bounds:Record<Exclude<AreaCountry,'OTHER'>, [number,number,number,number]> = {
  NZ:[-49,-32,164,180],AU:[-45,-9,111,155],PH:[4,22,115,129],IT:[34,48,5,20],CN:[17,54,73,136],
};
// Exact peer matching is useful, but two trips can use identical town names.
// Use explicit context only to reject an implausible reuse (not to guess).
export function studioPeerMatchesContext(p:Coordinate,text:string|undefined,hint?:string,contextText?:string):boolean {
  const country=countryContext(contextText||text,hint);
  if(!country)return true;
  if(country!=='OTHER'){
    const [south,north,west,east]=bounds[country];
    const chatham=country==='NZ'&&p.lat>=-45&&p.lat<=-42&&p.lng>=-178&&p.lng<=-175;
    if(!chatham&&(p.lat<south||p.lat>north||p.lng<west||p.lng>east))return false;
  }
  return !byLength.some(key=>coords[key]&&countryByKey.get(key)!==country&&(matches(text||'',key)||Object.entries(aliases).some(([alias,target])=>target===key&&matches(text||'',alias)))&&distanceKm(coords[key],p)<80);
}
function isCountryOrRegion(text:string){
  const normalized=normalizeStudioPlace(text);
  return Boolean(explicitCountryLabel(normalized))||/^(nz|au|ph|it|cn|us|uk|ca)$/.test(normalized)||countryNames.some(([,pattern])=>pattern.test(normalized))||regionNames.some(([,pattern])=>pattern.test(normalized));
}

// Prefer locality segments, not a street called Sydney Road or Wellington Street.
export function studioArea(text:string|undefined,hint?:string,contextText?:string): {label:string;coordinate:Coordinate}|null {
  const country=countryContext(contextText||text,hint);
  const parts=String(text||'').split(/[,;]/).map(s=>s.trim()).filter(Boolean);
  for(const part of [...parts].reverse()){
    if(/\b(street|road|avenue|highway|via|viale|drive|lane| boulevard|strada)\b/i.test(part))continue;
    const hit=byLength.find(key=>matches(part,key));
    const alias=Object.keys(aliases).find(key=>matches(part,key));
    const key=hit|| (alias?aliases[alias]:null);
    if(key&&coords[key]&&countryByKey.has(key)&&(country?countryByKey.get(key)===country:!ambiguousWithoutContext.has(key)))return {label:pretty(key),coordinate:coords[key]};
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
  const known=studioArea(text);if(known&&(!coordinate||distanceKm(known.coordinate,coordinate)<80))return known.label;
  if(coordinate&&Number.isFinite(coordinate.lat)&&Number.isFinite(coordinate.lng)){
    // Existing geographic position may substantiate a locality present in an address.
    const distance=(p:Coordinate)=>distanceKm(p,coordinate);
    const nearby=byLength.filter(k=>coords[k]&&distance(coords[k])<15).sort((a,b)=>distance(coords[a])-distance(coords[b]));
    const corroborated=nearby.find(k=>matches(text,k));
    if(corroborated)return pretty(corroborated);
    // No address-derived label: select only a very nearby generic place.
    if(nearby.length&&distance(coords[nearby[0]])<6)return pretty(nearby[0]);
  }
  const parts=text.split(/[,;]/).map(s=>s.trim()).filter(Boolean);
  const plausible=parts.filter(p=>/^[\p{L}][\p{L}\p{M} .’'\-]{1,54}$/u.test(p)&&!/\b(hotel|motel|hostel|lodge|campground|street|road|avenue|drive|via|viale|resort|apartment|airport|terminal|station|booking|villa|cottage|guesthouse|guest house|holiday park|cabin|farm|inn|bungalow|bnb)\b/i.test(p)&&!isCountryOrRegion(p));
  if(parts.length===1)return plausible[0]||'';
  // Prefer the locality after the street/building; a two-part City, Country
  // is also valid, after excluding property and country/region labels.
  return plausible.filter(p=>p!==parts[0])[0]||plausible[0]||'';
}

// Generic tourist regions, using public geography and the real stop's location.
// Recognized resort/park areas are editorial labels, not new coordinates.
const storyAreas:[string[],string,Coordinate,number][] = [
  [['yanakie','wilsons promontory','wilson promontory'],'Wilsons Promontory',{lat:-38.81251,lng:146.20766},38],
  [['katoomba','blue mountains'],'Blue Mountains',{lat:-33.712,lng:150.311},50],
  [['port campbell','princetown','apollo bay','lorne','torquay','kennett river','anglesea'],'Great Ocean Road',{lat:-38.65,lng:143.4},115],
  [['wirrina cove','cape jervis'],'Fleurieu Peninsula',{lat:-35.61,lng:138.2},55],
  [['kingscote','karatta','vivonne bay','baudin beach','penneshaw','kangaroo island'],'Kangaroo Island',{lat:-35.82,lng:137.25},100],
  [['otira','arthurs pass','arthur s pass'],"Arthur’s Pass",{lat:-42.954,lng:171.565},28],
  [['eglinton valley','te anau downs','te anau'],'Fiordland',{lat:-45.16,lng:167.86},55],
  [['fairlie'],'Mackenzie Country',{lat:-44.09833,lng:170.82917},30],
  [['cardrona'],'Cardrona Valley',{lat:-44.87836,lng:168.99008},20],
  [['huskisson','hyams beach','jervis bay'],'Jervis Bay',{lat:-35.04184,lng:150.67133},30],
  [['greenwich','st leonards'],'Sydney',{lat:-33.865,lng:151.206},25],
  [['coburg','tullamarine'],'Melbourne',{lat:-37.814,lng:144.963},30],
  [['pasay'],'Manila',{lat:14.53748,lng:121.00144},20],
  [['mactan','lapu lapu'],'Cebu',{lat:10.3002,lng:123.9619},35],
  [['tao beach farm','tao philippines island camps','isole remote linapacan culion'],'Tao Beach Farm',{lat:11.33584,lng:119.54607},8],
];
export function studioStoryLabel(place:string|undefined,fallback:string,coordinate?:Coordinate|null):string{
  if(!coordinate||!Number.isFinite(coordinate.lat)||!Number.isFinite(coordinate.lng))return fallback;
  const text=[place,fallback].filter(Boolean).join(' ');
  for(const [keys,title,centre,radius] of storyAreas)if(keys.some(k=>matches(text,k))&&distanceKm(centre,coordinate)<=radius)return title;
  return fallback;
}
