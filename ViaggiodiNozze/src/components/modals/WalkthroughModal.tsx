import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';

export type GuideDestination = 'viaggio' | 'aggiungi' | 'live' | 'documenti' | 'copilota';
interface WalkthroughModalProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigate: (destination: GuideDestination) => void;
  onFeedback?: () => void;
}

const steps = [
  { title: 'Domani alle 8. Ma dove?', text: 'Apri Viaggio: tappe, orari e biglietti nello stesso giorno. Basta caccia al tesoro tra le chat.', target: 'oggi', desktop: 'itinerario', destination: 'viaggio', action: 'Mostra Viaggio' },
  { title: 'Una prenotazione, mille screenshot.', text: 'Da Aggiungi inserisci una tappa, un volo o una spesa. Puoi allegare il biglietto direttamente alla scheda.', target: 'categorie', desktop: 'tappe', destination: 'aggiungi', action: 'Mostra Aggiungi' },
  { title: 'Sei arrivato? E adesso dove sei?', text: 'Da Altro apri LIVE e condividi solo quello che vuoi. A casa seguono il viaggio senza interrogatorio telefonico.', target: 'altro', desktop: 'live', destination: 'live', action: 'Mostra LIVE' },
  { title: 'Il PDF fantasma.', text: 'Trova i documenti in Altro. Salva quelli che ti servono prima di restare senza internet.', target: 'altro', desktop: 'documenti', destination: 'documenti', action: 'Mostra Documenti' },
  { title: 'E chi tiene tutte le prenotazioni?', text: 'Invita chi viaggia con te da Altro. Il copilota ti aiuta a organizzare senza scambiarsi mille versioni del programma.', target: 'altro', desktop: 'gestione', destination: 'copilota', action: 'Mostra Copiloti' },
] as const;

export default function WalkthroughModal({ isOpen, onClose, onNavigate, onFeedback }: WalkthroughModalProps) {
  const panel = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(0);
  const [anchor, setAnchor] = useState<{x:number;y:number;top:number;left:number;right:number;width:number;height:number;bottom:number;side:boolean} | null>(null);
  const step = steps[index];
  const final = index === steps.length;
  useEffect(() => {
    const dialog = panel.current;
    if (!isOpen || !dialog) return;
    dialog.showModal();
    return () => { if (dialog.open) dialog.close(); };
  }, [isOpen]);
  useEffect(() => {
    if (!step || !isOpen) { setAnchor(null); return; }
    const position = () => {
      const match = Array.from(document.querySelectorAll<HTMLElement>(`[data-guide-target="${step.target}"],[data-guide-target="${step.desktop}"]`))
        .map(el => el.getBoundingClientRect())
        .find(r => r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight + 1);
      const side = Boolean(match && window.innerWidth >= 768 && match.left < window.innerWidth / 2 && window.innerWidth - match.right >= 380);
      const above = Boolean(match && match.top > window.innerHeight / 2);
      if (!match || (!above && !side) || window.innerHeight < 420) { setAnchor(null); return; }
      setAnchor({x:match.left + match.width/2,y:window.innerHeight - match.top,top:match.top,left:match.left,right:match.right,width:match.width,height:match.height,bottom:match.bottom,side});
    };
    position();
    window.addEventListener('resize',position);
    window.addEventListener('scroll',position,true);
    return () => { window.removeEventListener('resize',position); window.removeEventListener('scroll',position,true); };
  }, [step,isOpen]);
  if (!isOpen || typeof document === 'undefined') return null;
  const anchored = Boolean(anchor && step);
  const width = Math.min(window.innerWidth - 24, 360);
  const left = Math.max(12, Math.min(window.innerWidth-width-12,(anchor?.x || window.innerWidth/2)-width/2));
  const sideTop = anchor ? Math.max(12, Math.min(window.innerHeight-275, anchor.top + anchor.height/2 - 38)) : 12;
  const style = anchor?.side ? {position:'fixed',margin:0,left:anchor.right+12,right:'auto',top:sideTop,bottom:'auto',width,maxHeight:window.innerHeight-sideTop-12,'--guide-pointer':`${Math.max(14,Math.min(230,anchor.top+anchor.height/2-sideTop))}px`} as CSSProperties : anchored ? {position:'fixed',margin:0,left,right:'auto',top:'auto',bottom:anchor!.y+10,width,maxHeight:anchor!.top-22,'--guide-pointer':`${Math.max(14,Math.min(width-14,anchor!.x-left))}px`} as CSSProperties : undefined;
  return createPortal(
    <dialog ref={panel} aria-labelledby="hounigo-guide-title" aria-describedby="hounigo-guide-intro" aria-modal="true"
      onCancel={e=>{e.preventDefault();onClose();}}
      style={style} data-testid="hounigo-guide"
      className="m-auto max-h-[min(75dvh,28rem)] w-[calc(100%_-_1.5rem)] max-w-[360px] overflow-visible rounded-3xl border border-slate-200 bg-white p-4 text-[#172033] shadow-2xl backdrop:bg-slate-950/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
      {anchored && <span data-testid="guide-highlight" aria-hidden="true" className="pointer-events-none fixed rounded-2xl border-2 border-[#FF6B5F] ring-2 ring-white/90 shadow-[0_0_0_4px_rgba(255,107,95,.25)]" style={{left:anchor!.left-2,top:anchor!.top-2,width:anchor!.width+4,height:anchor!.height+4}} />}
      {anchored && <span data-testid="guide-pointer" aria-hidden="true" className={`absolute size-4 rotate-45 rounded-sm border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900 ${anchor!.side?' -left-2 border-b border-l':'-bottom-2 border-b border-r'}`} style={anchor!.side?{top:'calc(var(--guide-pointer) - 8px)'}:{left:'calc(var(--guide-pointer) - 8px)'}} />}
      <div className="relative max-h-[min(70dvh,25rem)] overflow-y-auto" style={anchored ? {maxHeight:anchor!.side?window.innerHeight-sideTop-46:anchor!.top-56} : undefined}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-bold uppercase tracking-wider text-[#98372f] dark:text-[#FF9F95]">{final ? 'Early bird' : index === 0 ? `Early bird · ${index+1}/${steps.length}` : `Guida · ${index+1}/${steps.length}`}</p>
        <button type="button" onClick={onClose} aria-label="Chiudi guida" className="grid size-11 shrink-0 place-items-center rounded-xl text-lg text-slate-600 dark:text-slate-300">×</button>
      </div>
      <h2 id="hounigo-guide-title" className="text-xl font-black tracking-tight">{final ? 'Buon viaggio!' : step?.title}</h2>
      <p id="hounigo-guide-intro" className="mt-2 text-sm leading-snug text-slate-600 dark:text-slate-300">{final ? 'La guida resta in Aiuto e informazioni. Qualcosa non torna? Diccelo: ci aiuti a migliorare davvero.' : step?.text}</p>
      {index === 0 && <div className="mt-2 text-xs leading-snug text-slate-600 dark:text-slate-300">
        <p>Sei tra i primi a bordo. Se qualcosa non torna, diccelo.</p>
        {onFeedback && <button type="button" className="min-h-11 font-bold underline underline-offset-2" onClick={()=>{onClose();onFeedback();}}>Segnala un problema</button>}
      </div>}
      {!final && <div className="mt-3 flex gap-1" role="progressbar" aria-label="Progresso guida" aria-valuemin={1} aria-valuemax={steps.length} aria-valuenow={index+1}>{steps.map((s,i)=><span key={s.title} className={`h-1.5 flex-1 rounded-full ${i<=index?'bg-[#FF6B5F]':'bg-slate-200 dark:bg-slate-700'}`}/>)}</div>}
      {final
        ? <div className="mt-4 grid gap-2">{onFeedback && <button type="button" className="min-h-11 rounded-xl border border-slate-300 px-3 text-sm font-bold text-[#172033] dark:border-slate-600 dark:text-white" onClick={()=>{onClose();onFeedback();}}>Segnala un problema</button>}<button type="button" onClick={()=>{onNavigate('viaggio');onClose();}} className="min-h-12 rounded-xl bg-[#172033] text-sm font-bold text-white dark:bg-white dark:text-slate-900">Torna al viaggio</button></div>
        : <div className="mt-4 grid gap-2"><button type="button" onClick={()=>onNavigate(step.destination)} className="min-h-12 rounded-xl bg-[#172033] px-3 text-sm font-bold text-white dark:bg-white dark:text-slate-900">{step.action}</button>
          <div className="flex items-center justify-between gap-1"><button type="button" className="min-h-11 px-2 text-xs font-semibold" onClick={()=>index===0?onClose():setIndex(i=>i-1)}>{index===0?'Salta':'Indietro'}</button><button type="button" className="min-h-11 rounded-lg bg-[#FFF0ED] px-4 font-bold text-[#98372f] text-sm dark:bg-slate-800 dark:text-[#FF9F95]" onClick={()=>setIndex(i=>i+1)}>Avanti →</button></div>
        </div>}
      </div>
    </dialog>,document.body
  );
}
