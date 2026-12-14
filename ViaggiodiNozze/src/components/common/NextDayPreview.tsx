import { ArrowRight } from 'lucide-react';
import type { ReactNode } from 'react';
import type { TimelineItem } from '../../types';
import { getNextDayPreview } from '../../utils/nextDayPreview';

const dayLabel = new Intl.DateTimeFormat('it-IT', {
  weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC',
});

interface Props {
  date: string;
  isTomorrow: boolean;
  items: readonly TimelineItem[];
  loading: boolean;
  fallbackTitle?: string;
  onOpen: () => void;
  children?: ReactNode;
}

export default function NextDayPreview({ date, isTomorrow, items, loading, fallbackTitle, onOpen, children }: Props) {
  const title = isTomorrow ? 'Domani' : 'Giorno dopo';
  const rows = loading ? [] : getNextDayPreview(items);
  const formattedDay = dayLabel.format(new Date(`${date}T12:00:00Z`));

  return (
    <section data-testid="next-day-preview" aria-label={`Anteprima: ${title.toLowerCase()}`}
      className="min-w-0 rounded-2xl border border-[#f4d5c3] bg-[#fff4ec] text-[#432820] dark:border-[#5e3b30] dark:bg-[#30231e] dark:text-[#ffede2]">
      <button type="button" aria-label={`Apri programma: ${formattedDay}`}
        onClick={onOpen}
        className="block w-full min-w-0 rounded-2xl px-3 py-2.5 text-left transition-colors hover:bg-[#ffecdF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#aa4e2d] dark:hover:bg-[#3b2922]">
        <span className="flex min-w-0 items-center justify-between gap-2">
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
            <strong className="text-sm font-bold">{title}</strong>
            <time dateTime={date} className="whitespace-nowrap text-xs font-medium text-[#80533f] dark:text-[#dfbda9]">· {formattedDay}</time>
          </span>
          <span className="inline-flex shrink-0 items-center gap-1 text-xs font-bold text-[#8b4024] dark:text-[#ffc4a2]">
            Apri <ArrowRight size={15} aria-hidden="true" />
          </span>
        </span>

        {rows.length > 0 ? (
          <span data-testid="next-day-rows" className="relative mt-1.5 block min-w-0">
            {rows.length === 2 && <span aria-hidden="true" className="absolute bottom-3 left-[3px] top-3 w-px bg-[#e2b8a2] dark:bg-[#9e715b]" />}
            {rows.map((row, index) => (
              <span key={row.id} data-testid="next-day-row" className="relative grid min-h-6 min-w-0 grid-cols-[8px_3.6rem_minmax(0,1fr)] items-center gap-1.5 text-xs">
                <span aria-hidden="true" className={`size-2 rounded-full border border-[#a45738] dark:border-[#efab87] ${index === 0 ? 'bg-[#a45738] dark:bg-[#efab87]' : 'bg-[#fff4ec] dark:bg-[#30231e]'}`} />
                <span className="whitespace-nowrap font-semibold tabular-nums text-[#80533f] dark:text-[#dfbda9]">
                  {row.time ? <time dateTime={row.time}>{row.approximate ? '≈ ' : ''}{row.time}</time> : (index === 0 ? 'Prima' : 'In vista')}
                </span>
                <span className="truncate font-semibold">{row.title}</span>
              </span>
            ))}
          </span>
        ) : (
          <span className="mt-1.5 block truncate text-xs text-[#80533f] dark:text-[#dfbda9]">
            {loading ? 'Caricamento anteprima…' : fallbackTitle || 'Niente in programma.'}
          </span>
        )}
      </button>
      {children}
    </section>
  );
}
