import { useRef, useState } from 'react';

interface CardHeaderTimeBadgeProps {
  label?: string;
  status?: 'confermato' | 'indicativo';
  title?: string;
  onConfirm?: () => Promise<void>;
}

/** Renders a date/time pill. Only an editable indicative hour is actionable. */
export default function CardHeaderTimeBadge({ label, status, title, onConfirm }: CardHeaderTimeBadgeProps) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error,setError] = useState('');
  if (!label) return null;
  const isConfirmed = status === 'confermato';
  const className = `hounigo-ds-time-stamp ${isConfirmed ? 'hounigo-ds-time-stamp-confirmed text-[#E11D48] dark:text-[#FF6B5F] font-black border-[#E11D48]/40 bg-rose-50 dark:bg-rose-950/40' : ''}`;
  if (!isConfirmed && onConfirm) return (
    <span className="flex min-w-0 flex-col items-end gap-0.5">
      <button type="button" data-time-status={status || 'indicativo'} data-testid="confirm-card-time"
        aria-label={`Conferma orario: ${label}`} aria-busy={busy} aria-disabled={busy}
        className={className+' cursor-pointer active:scale-95'} title="Tocca per rendere effettivo questo orario"
        onClick={async event=>{
          event.stopPropagation();
          if (pending.current) return;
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
