import type { Coordinate } from '../../types';
import { validStudioCoordinate, type StudioStop } from './studioModel';

// Match the exact date and source label from Studio's copied list. No fuzzy
// match, external lookup, private identifier, or cross-trip persistence.
export const STUDIO_COORDINATE_SETTING = 'studio_coordinate_overrides_v1';

const key = (date:string,name:string) => date.trim()+'\u0000'+name.trim().normalize('NFC').replace(/\s+/g,' ').toLocaleLowerCase('it');
export function studioCoordinateImport(text:string,rows:StudioStop[]) {
  const entries=new Map<string,Coordinate>();
  const conflicts=new Set<string>();
  let invalid=0;
  const lines=text.split(/\r?\n/).filter(l=>l.trim());
  if(lines.length>360||text.length>48000)return {patches:new Map<string,Coordinate>(),invalid:lines.length,unmatched:0,conflicts:0,already:0};
  for(const line of lines){
    const parts=line.split('·').map(x=>x.trim());
    const coords=parts[2]?.match(/^([+-]?\d+(?:\.\d+)?)\s*[,;]\s*([+-]?\d+(?:\.\d+)?)$/);
    const coordinate=coords?{lat:Number(coords[1]),lng:Number(coords[2])}:null;
    if(parts.length!==3||!/^\d{4}-\d{2}-\d{2}$/.test(parts[0])||!parts[1]||!validStudioCoordinate(coordinate)){invalid++;continue;}
    const k=key(parts[0],parts[1]);
    const old=entries.get(k);
    if(old&&(old.lat!==coordinate.lat||old.lng!==coordinate.lng)){entries.delete(k);conflicts.add(k);}
    if(!conflicts.has(k))entries.set(k,coordinate);
  }
  const patches=new Map<string,Coordinate>();
  const matched=new Set<string>();let already=0;
  for(const row of rows){
    const k=key(row.date,row.place||row.label);
    const p=entries.get(k);
    if(!p)continue;
    matched.add(k);
    if(validStudioCoordinate(row.coordinate)){already++;continue;}
    patches.set(row.id,p);
  }
  return {patches,invalid,unmatched:entries.size-matched.size,conflicts:conflicts.size,already};
}

// The value is a private trip setting, supplied by a privileged trip editor.
export function applyStudioStoredCoordinates(value:unknown,rows:StudioStop[]) {
  const patches=typeof value==='string'?studioCoordinateImport(value,rows).patches:new Map<string,Coordinate>();
  return {count:patches.size,rows:rows.map(r=>{const coordinate=patches.get(r.id);return coordinate&&!validStudioCoordinate(r.coordinate)?{...r,coordinate,coordinateSource:'ricerca' as const}:r})};
}
