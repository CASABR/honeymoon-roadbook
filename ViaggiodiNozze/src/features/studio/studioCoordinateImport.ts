import type { Coordinate } from '../../types';
import { validStudioCoordinate, type StudioStop } from './studioModel';

// Match the exact date and source label from Studio's copied list. No fuzzy
// match, external lookup, private identifier, or cross-trip persistence.
export const STUDIO_COORDINATE_SETTING = 'studio_coordinate_overrides_v1';

const key = (date:string,name:string,rowId='') => date.trim()+'\u0000'+name.trim().normalize('NFC').replace(/\s+/g,' ').toLocaleLowerCase('it')+'\u0000'+rowId;
export function studioCoordinateImport(text:string,rows:StudioStop[]) {
  const entries=new Map<string,Coordinate>();
  const conflicts=new Set<string>();
  const indicativeKeys=new Set<string>();
  let invalid=0;
  const lines=text.split(/\r?\n/).filter(l=>l.trim());
  if(lines.length>360||text.length>48000)return {patches:new Map<string,Coordinate>(),indicative:new Set<string>(),invalid:lines.length,unmatched:0,conflicts:0,already:0};
  for(const line of lines){
    const parts=line.split('·').map(x=>x.trim());
    const coords=parts[2]?.match(/^([+-]?\d+(?:\.\d+)?)\s*[,;]\s*([+-]?\d+(?:\.\d+)?)$/);
    const coordinate=coords?{lat:Number(coords[1]),lng:Number(coords[2])}:null;
    const rowId=parts[3]||'';
    const indicative=parts[4]==='indicativa';
    if(parts.length<3||parts.length>5||(parts.length>=4&&!/^(dep|arr|drop|lay|night|way|manual):[a-zA-Z0-9_-]{1,140}$/.test(rowId))||(parts.length===5&&!indicative)||!/^\d{4}-\d{2}-\d{2}$/.test(parts[0])||!parts[1]||!validStudioCoordinate(coordinate)){invalid++;continue;}
    const k=key(parts[0],parts[1],rowId);
    const old=entries.get(k);
    if(old&&(old.lat!==coordinate.lat||old.lng!==coordinate.lng)){entries.delete(k);conflicts.add(k);}
    if(!conflicts.has(k)){entries.set(k,coordinate);if(indicative)indicativeKeys.add(k);}
  }
  const patches=new Map<string,Coordinate>();
  const indicative=new Set<string>();
  const matched=new Set<string>();let already=0;
  for(const row of rows){
    const specific=key(row.date,row.place||row.label,row.id);
    if(conflicts.has(specific))continue;
    const k=entries.has(specific)?specific:key(row.date,row.place||row.label);
    const p=entries.get(k);
    if(!p)continue;
    matched.add(k);
    if(validStudioCoordinate(row.coordinate)){already++;continue;}
    patches.set(row.id,p);if(indicativeKeys.has(k))indicative.add(row.id);
  }
  return {patches,indicative,invalid,unmatched:entries.size-matched.size,conflicts:conflicts.size,already};
}

// The value is a private trip setting, supplied by a privileged trip editor.
export function applyStudioStoredCoordinates(value:unknown,rows:StudioStop[]) {
  const report=typeof value==='string'?studioCoordinateImport(value,rows):null;
  return {count:report?.patches.size||0,rows:rows.map(r=>{const coordinate=report?.patches.get(r.id);return coordinate&&!validStudioCoordinate(r.coordinate)?{...r,coordinate,coordinateSource:report?.indicative.has(r.id)?'zona' as const:'ricerca' as const}:r})};
}
