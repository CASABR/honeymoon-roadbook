import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

interface WalkthroughModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const steps = [
  { icon: '📍', title: 'Viaggio', text: 'Apri un giorno e tocca Aggiungi per inserire la prima tappa.' },
  { icon: '🤝', title: 'Copilota', text: 'Invita chi organizza con te da Altro → Partecipanti & Copiloti.' },
  { icon: '📷', title: 'LIVE', text: 'Scegli cosa condividere con chi vi segue da casa.' },
];

export default function WalkthroughModal({ isOpen, onClose }: WalkthroughModalProps) {
  const panel = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = panel.current;
    if (!isOpen || !dialog) return;
    const previousOverflow = document.body.style.overflow;
    dialog.showModal();
    document.body.style.overflow = 'hidden';
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
    };
  }, [isOpen]);

  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <dialog
      ref={panel}
      aria-labelledby="hounigo-guide-title"
      aria-describedby="hounigo-guide-intro"
      onCancel={event => { event.preventDefault(); onClose(); }}
      className="m-auto max-h-[85dvh] w-[calc(100%_-_2rem)] max-w-sm overflow-y-auto rounded-3xl border border-slate-200 bg-white p-5 text-[#172033] shadow-2xl backdrop:bg-slate-950/55 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
    >
      <div className="mb-1 flex items-center justify-between gap-2">
        <p className="text-xs font-bold uppercase tracking-wider text-[#98372f] dark:text-[#FF9F95]">Guida rapida</p>
        <button type="button" onClick={onClose} aria-label="Chiudi guida"
          className="grid size-11 shrink-0 place-items-center rounded-xl text-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800">×</button>
      </div>
      <h2 id="hounigo-guide-title" className="text-xl font-black tracking-tight">Il tuo viaggio, in un posto solo</h2>
      <p id="hounigo-guide-intro" className="mt-1 text-sm leading-snug text-slate-600 dark:text-slate-300">
        Tappe, orari e biglietti. Senza cercare tutto nella chat di famiglia.
      </p>
      <ul className="my-4 divide-y divide-slate-200 dark:divide-slate-700">
        {steps.map(({ icon, title, text }) => (
          <li key={title} className="flex items-start gap-2.5 py-2 text-sm leading-snug">
            <span aria-hidden="true">{icon}</span>
            <span><strong>{title}.</strong> {text}</span>
          </li>
        ))}
      </ul>
      <button type="button" onClick={onClose}
        className="min-h-12 w-full rounded-xl bg-[#172033] px-4 font-bold text-white hover:bg-slate-800 dark:bg-white dark:text-slate-900">Torna al viaggio</button>
    </dialog>,
    document.body,
  );
}
