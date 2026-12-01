import { useState } from 'react';
import { splitLongLiveText } from '../../utils/liveDayPlan';

export default function ExpandableLiveText({ text, limit = 160, className = '' }: {text:string;limit?:number;className?:string}) {
  const [expanded,setExpanded] = useState(false);
  const {preview,truncated} = splitLongLiveText(text,limit);
  return <div className={className}>
    <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{expanded || !truncated ? text : preview+'…'}</p>
    {truncated && <button type="button" aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)} className="mt-1 min-h-9 text-xs font-bold underline underline-offset-2">{expanded?'Mostra meno':'Leggi tutto'}</button>}
  </div>;
}
