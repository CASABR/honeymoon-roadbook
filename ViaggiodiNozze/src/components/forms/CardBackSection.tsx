import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

type Props={title:string;icon:typeof ChevronDown;tone?:'itinerary'|'finance'|'technical'|'notes';collapsible?:boolean;status?:string;testId?:string;children:ReactNode};

/** Keep fields mounted when collapsed: closing a section never resets the draft. */
export default function CardBackSection({title,icon:Icon,tone='technical',collapsible=false,status,testId,children}:Props){
  const heading=<span className="card-back-section-title"><Icon aria-hidden="true" size={17}/>{title}</span>;
  if(collapsible) return <details onInvalidCapture={event=>{event.currentTarget.open=true;}} data-testid={testId} className={'card-back-section card-back-section-'+tone+' card-back-collapsible'}>
    <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-2">
      {heading}<span className="ml-auto shrink-0 text-[11px] font-semibold">{status}</span><ChevronDown size={16} aria-hidden="true" className="card-back-chevron shrink-0"/>
    </summary>
    <div className="card-back-content space-y-3">{children}</div>
  </details>;
  return <section data-testid={testId} className={'card-back-section card-back-section-'+tone+' space-y-2'}>
    <h3>{heading}</h3>{children}
  </section>;
}
