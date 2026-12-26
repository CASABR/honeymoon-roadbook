import { ArrowRight, BedDouble, ChevronLeft, ChevronRight, Compass, MapPin, ShoppingBag, TrainFront, Utensils } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { TimelineItem } from '../../types';
import { getNextDayPreview } from '../../utils/nextDayPreview';

const dayLabel = new Intl.DateTimeFormat('it-IT', {
  weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC',
});

const categories = {
  tappa: { icon: MapPin, label: 'Tappa' },
  attivita: { icon: Compass, label: 'Attività' },
  trasporto: { icon: TrainFront, label: 'Trasporto' },
  ristorante: { icon: Utensils, label: 'Ristoro' },
  alloggio: { icon: BedDouble, label: 'Alloggio' },
  shopping: { icon: ShoppingBag, label: 'Shopping' },
};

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
  const track = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ previous: false, next: false });
  const updateEdges = () => {
    const el = track.current;
    if (!el) return;
    const previous = el.scrollLeft > 2;
    const next = el.scrollLeft < el.scrollWidth - el.clientWidth - 2;
    setEdges(old => old.previous === previous && old.next === next ? old : { previous, next });
  };
  useLayoutEffect(() => {
    const el = track.current;
    if (!el) return;
    el.scrollLeft = 0;
    updateEdges();
    const observer = new ResizeObserver(updateEdges);
    observer.observe(el);
    return () => observer.disconnect();
  }, [date, rows.length]);
  const move = (direction: number) => {
    const el = track.current;
    if (!el) return;
    const width = el.querySelector('button')?.getBoundingClientRect().width || el.clientWidth;
    el.scrollBy({ left: direction * (width + 8), behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  };

  return (
    <section data-testid="next-day-preview" aria-label={`Anteprima: ${title.toLowerCase()}`}
      className="min-w-0 overflow-hidden rounded-2xl border border-[#f4d5c3] bg-[#fff4ec] text-[#432820] dark:border-[#5e3b30] dark:bg-[#30231e] dark:text-[#ffede2]">
      <div className="flex min-h-11 items-center gap-1 px-3">
        <h2 className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 leading-tight">
          <strong className="text-sm font-bold">{title}</strong>
          <time dateTime={date} className="whitespace-nowrap text-xs font-medium text-[#80533f] dark:text-[#dfbda9]">· {formattedDay}</time>
        </h2>
        {(edges.previous || edges.next) && <div className="hidden items-center sm:flex" data-swipe-navigation="ignore">
          <button type="button" aria-label="Anteprima precedente" disabled={!edges.previous} onClick={() => move(-1)} className="grid size-11 place-items-center rounded-lg disabled:opacity-30"><ChevronLeft size={17} /></button>
          <button type="button" aria-label="Anteprima successiva" disabled={!edges.next} onClick={() => move(1)} className="grid size-11 place-items-center rounded-lg disabled:opacity-30"><ChevronRight size={17} /></button>
        </div>}
        <button type="button" aria-label={`Apri programma: ${formattedDay}`} onClick={onOpen}
          className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg px-1 text-xs font-bold text-[#8b4024] focus-visible:outline-2 focus-visible:outline-[#aa4e2d] dark:text-[#ffc4a2]">
          Apri <ArrowRight size={15} aria-hidden="true" />
        </button>
      </div>
      {rows.length > 0 ? (
        <div ref={track} data-testid="next-day-rows" data-carousel="next-day" data-swipe-navigation="ignore"
          role="group" aria-label="Anteprima scorrevole del programma"
          onScroll={updateEdges}
          className="flex min-w-0 snap-x snap-proximity gap-2 overflow-x-auto overscroll-x-contain px-3 pb-2 [scroll-padding-inline:12px] [scrollbar-width:thin]">
          {rows.map(row => {
            const { icon: Icon, label } = categories[row.type];
            return <button key={row.id} type="button" data-testid="next-day-row" onClick={onOpen}
              className="flex min-h-[60px] min-w-0 shrink-0 basis-[44%] snap-start flex-col justify-center gap-1 rounded-xl border border-[#ead4c6] bg-white/80 px-2.5 py-1.5 text-left hover:bg-white focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[#aa4e2d] sm:basis-[172px] dark:border-[#684c3e] dark:bg-[#433027] dark:hover:bg-[#50392c]">
              <span className="flex min-w-0 items-center gap-1 text-[10px] font-semibold text-[#80533f] dark:text-[#dfbda9]">
                <Icon size={13} className="shrink-0" aria-hidden="true" />
                <span className="truncate">{label}</span>
                <span className="ml-auto shrink-0 whitespace-nowrap tabular-nums">
                  {row.time ? <time dateTime={row.time}>{row.approximate ? '≈ ' : ''}{row.time}</time> : 'Orario libero'}
                </span>
              </span>
              <span className="line-clamp-2 text-xs font-bold leading-tight">{row.title}</span>
            </button>;
          })}
        </div>
      ) : (
        <p role={loading ? 'status' : undefined} className="px-3 pb-2 text-xs text-[#80533f] dark:text-[#dfbda9]">
          {loading ? 'Caricamento anteprima…' : fallbackTitle || 'Niente in programma.'}
        </p>
      )}
      {children && <div className="px-2 pb-2">{children}</div>}
    </section>
  );
}
