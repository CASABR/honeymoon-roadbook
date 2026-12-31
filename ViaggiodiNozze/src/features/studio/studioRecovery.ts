import type { PlaceSuggestion } from '../../services/photonService';
import { type StudioStop, validStudioCoordinate } from './studioModel';
import { normalizeStudioPlace, studioPeerMatchesContext } from './studioPlaces';

const tokens=(v:string|undefined)=>normalizeStudioPlace(v).split(' ').filter(Boolean);
const same=(a:string|undefined,b:string|undefined)=>!!a&&!!b&&normalizeStudioPlace(a)===normalizeStudioPlace(b);
const includesTokens=(hay:string|undefined,needle:string|undefined)=>{const h=new Set(tokens(hay));const n=tokens(needle);return n.length>0&&n.every(w=>h.has(w))};
const distance=(a:NonNullable<StudioStop['coordinate']>,b:NonNullable<StudioStop['coordinate']>)=>Math.hypot((a.lat-b.lat)*111,(a.lng-b.lng)*111*Math.cos(b.lat*Math.PI/180));

/** Only location fields, never booking details, GPS or whole itinerary. */
export function studioRecoveryQuery(row:StudioStop):string|null {
  const q=(row.place||row.label||'').trim();
  if(q.length<3||q.length>180||/[\r\n@]|https?:\/\/|\b(?:pnr|booking code|password|pin)\b/i.test(q)||/^(partenza|arrivo|riconsegna|pernottamento|nuova tappa)$/i.test(q))return null;
  if(validStudioCoordinate(row.coordinate)&&(row.coordinateSource!=='zona'||! /\b\d+\s+[\p{L}]/u.test(q)))return null;
  return q;
}

/** A remote answer is a suggestion until exact, geographically consistent and non-ambiguous. */
export function studioRecoveryMatch(row:StudioStop,query:string,results:PlaceSuggestion[]):PlaceSuggestion|null {
  const parts=query.split(/[,;]/).map(s=>s.trim()).filter(Boolean);
  const first=parts[0]||'';
  const address=/\d/.test(first)&&tokens(first).some(w=>/[a-z]/.test(w));
  const candidates=results.filter(s=>{
    if(!validStudioCoordinate(s.coordinate)||!studioPeerMatchesContext(s.coordinate,query))return false;
    if(validStudioCoordinate(row.coordinate)&&distance(row.coordinate,s.coordinate)>25)return false;
    const resultText=[s.address,s.city,s.country,s.subtitle,s.title,s.district,s.postcode].filter(Boolean).join(', ');
    const qualifiers=parts.slice(1).map(p=>p.replace(/\b\d{4,6}\b/g,'').trim()).filter(Boolean);
    if(qualifiers.some(p=>!includesTokens(resultText,p)))return false;
    if(address){
      if(!qualifiers.length&&!validStudioCoordinate(row.coordinate))return false;
      // A street number alone, city centre or different street is not an address match.
      const street=(s.address||'').split(',')[0];
      return includesTokens(street,first)&&tokens(first).filter(x=>/\d/.test(x)).every(n=>tokens(street).includes(n));
    }
    return (same(first,s.title)||(same(first,s.city)&&/^(city|town|village|locality|district|hamlet)$/i.test(s.category||'')))&&parts.length>1;
  });
  if(!candidates.length)return null;
  const best=candidates[0];
  // Multiple entries for the same building are OK; distant homonyms are not.
  if(candidates.some(s=>distance(s.coordinate!,best.coordinate!)>0.75))return null;
  return best;
}
