import { useEffect, useRef, useState } from 'react';

interface CardHeaderTimeBadgeProps {
  label?: string;
  status?: 'confermato' | 'indicativo';
  title?: string;
  onQuickEdit?: () => void;
  onConfirm?: () => Promise<void>;
}

/** Renders a date/time pill. Only an editable indicative hour is actionable. */
export default function CardHeaderTimeBadge({ label, status, title, onConfirm, onQuickEdit }: CardHeaderTimeBadgeProps) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error,setError] = useState('');
  const hold = useRef<{ timer: number; pointer: number; x: number; y: number } | null>(null);
  const skipPointerClick = useRef(false);

  const clearHold = () => {
    if (hold.current) window.clearTimeout(hold.current.timer);
    hold.current = null;
  };

  useEffect(() => clearHold, []);
  const openQuickEdit = () => {
    clearHold();
    skipPointerClick.current = true;
    onQuickEdit?.();
  };

  if (!label) return null;
  const isConfirmed = status === 'confermato';
  const className = `hounigo-ds-time-stamp ${isConfirmed ? 'hounigo-ds-time-stamp-confirmed text-[#E11D48] dark:text-[#FF6B5F] font-black border-[#E11D48]/40 bg-rose-50 dark:bg-rose-950/40' : ''}`;
  if (!isConfirmed && onConfirm) return (
    <span className="flex min-w-0 flex-col items-end gap-0.5">
      <button type="button" data-time-status={status || 'indicativo'} data-testid="confirm-card-time"
        aria-label={`Conferma orario: ${label}`} aria-busy={busy} aria-disabled={busy}
        className={className+' cursor-pointer active:scale-95'}
        style={onQuickEdit ? { touchAction: 'pan-y', WebkitTouchCallout: 'none', userSelect: 'none' } : undefined}
        title={onQuickEdit ? 'Tocca per confermare · tieni premuto per cambiare' : 'Tocca per rendere effettivo questo orario'}
        aria-description={onQuickEdit ? 'Tieni premuto o premi Maiusc e Invio per cambiare l’orario previsto.' : undefined}
        aria-keyshortcuts={onQuickEdit ? 'Shift+Enter' : undefined}
        onPointerDown={event=>{
          if (!onQuickEdit || pending.current || !event.isPrimary || event.button !== 0) return;
          clearHold();
          skipPointerClick.current = false;
          hold.current = {
            timer: window.setTimeout(openQuickEdit, 500),
            pointer: event.pointerId,
            x: event.clientX,
            y: event.clientY,
          };
        }}
        onPointerMove={event=>{
          const start = hold.current;
          if (!start || start.pointer !== event.pointerId) return;
          if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) {
            clearHold();
            skipPointerClick.current = true;
          }
        }}
        onPointerUp={clearHold}
        onPointerLeave={clearHold}
        onPointerCancel={clearHold}
        onContextMenu={event=>{
          if (!onQuickEdit) return;
          event.preventDefault();
          event.stopPropagation();
          if (!hold.current && !pending.current && event.button === 2) openQuickEdit();
        }}
        onKeyDown={event=>{
          if (!onQuickEdit || pending.current || event.key !== 'Enter' || !event.shiftKey || event.repeat) return;
          event.preventDefault();
          event.stopPropagation();
          openQuickEdit();
        }}
        onClick={async event=>{
          event.stopPropagation();
          if (pending.current || (event.detail > 0 && skipPointerClick.current)) return;
          pending.current=true;setBusy(true);setError('');
          try { await onConfirm(); }
          catch (err) { setError(err instanceof Error ? err.message : 'Orario non confermato. Riprova.'); }
          finally { pending.current=false;setBusy(false); }
        }}>
        <span>{busy ? 'Conferma…' : label}</span><span aria-hidden="true" className="ml-1 font-bold">✓</span>
      </button>
      {error && <span role="alert" className="text-[10px] text-rose-700 dark:text-rose-300">{error}</span>}
    </span>
  );
  return (
    <span data-time-status={status} className={className} title={title}>
      {isConfirmed && <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#E11D48] dark:bg-[#FF6B5F] shrink-0" aria-hidden="true" />}
      <span>{label}</span>
    </span>
  );
}
