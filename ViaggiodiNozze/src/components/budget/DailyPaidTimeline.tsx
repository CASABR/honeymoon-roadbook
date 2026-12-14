import { ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { buildDailyPaidTimeline, positivePaidCents, type DailyPaidRow } from '../../utils/dailyPaidTimeline';

interface DailyPaidTimelineProps {
  rows: readonly DailyPaidRow[];
  formatMoney?: (eur: number) => string;
  onSelectRow?: (row: DailyPaidRow) => void;
}

const dayFormat = new Intl.DateTimeFormat('it-IT', {
  weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
});
const euroFormat = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
const labelDay = (day: string) => dayFormat.format(new Date(`${day}T00:00:00Z`));
const formatEuro = (eur: number) => euroFormat.format(eur);

function nearestScrollSurface(element: HTMLElement): Element | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const overflowY = window.getComputedStyle(parent).overflowY;
    if (/^(auto|scroll|overlay)$/.test(overflowY) && parent.scrollHeight > parent.clientHeight + 1) return parent;
  }
  return document.scrollingElement;
}

export default function DailyPaidTimeline({
  rows,
  formatMoney = formatEuro,
  onSelectRow,
}: DailyPaidTimelineProps) {
  const model = useMemo(() => buildDailyPaidTimeline(rows), [rows]);
  const datedRef = useRef<HTMLDivElement>(null);
  const stickyRef = useRef<HTMLDivElement>(null);
  const [visibleDay, setVisibleDay] = useState<string>();

  useEffect(() => {
    const dated = datedRef.current;
    const sticky = stickyRef.current;
    if (!dated || !sticky) return;
    const groups = Array.from(dated.querySelectorAll<HTMLElement>('[data-paid-day]'));
    if (!groups.length) return;
    let frame: number | undefined;

    const measure = () => {
      frame = undefined;
      // Find the first group still visible immediately under the sticky bar.
      // Groups are stacked in DOM order and their bottom positions are sorted.
      const line = sticky.getBoundingClientRect().bottom + 1;
      const scroller = nearestScrollSurface(dated);
      // A short final group cannot always reach the sticky bar without blank
      // space below it. At the end of the scroller, still let it become active.
      if (scroller && scroller.scrollTop > 0 && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 2) {
        const last = groups[groups.length - 1];
        const viewportBottom = scroller === document.scrollingElement ? window.innerHeight : scroller.getBoundingClientRect().bottom;
        if (last.getBoundingClientRect().top < viewportBottom && last.getBoundingClientRect().bottom > line) {
          setVisibleDay(last.dataset.paidDay);
          return;
        }
      }
      let low = 0;
      let high = groups.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (groups[mid].getBoundingClientRect().bottom > line) high = mid;
        else low = mid + 1;
      }
      setVisibleDay(groups[Math.min(low, groups.length - 1)].dataset.paidDay);
    };
    const schedule = () => {
      if (frame === undefined) frame = requestAnimationFrame(measure);
    };

    schedule();
    // Capture scroll from whichever parent owns it, not just window. This
    // also works inside the budget's existing overflow container and a sheet.
    document.addEventListener('scroll', schedule, { passive: true, capture: true });
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(schedule);
    resize?.observe(dated);
    resize?.observe(sticky);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      resize?.disconnect();
      document.removeEventListener('scroll', schedule, true);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [model.groups]);

  const selected = model.groups.find(group => group.day === visibleDay) ?? model.groups[0];

  const money = (amount: number, estimated?: boolean) => (
    <>
      {estimated && <><span aria-hidden="true">≈ </span><span className="sr-only">Stima: </span></>}
      {formatMoney(amount)}
    </>
  );

  const renderRows = (entries: readonly DailyPaidRow[]) => (
    <ul className="m-0 list-none divide-y divide-slate-100 p-0 dark:divide-slate-800">
      {entries.map((row, index) => {
        const content = (
          <>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold text-slate-900 dark:text-slate-100">{row.title}</span>
              {(row.categoryLabel || row.originalAmountLabel) && (
                <small className="block truncate text-xs text-slate-500 dark:text-slate-400">
                  {[row.categoryLabel, row.originalAmountLabel].filter(Boolean).join(' · ')}
                </small>
              )}
            </span>
            <span className="shrink-0 whitespace-nowrap text-right font-semibold tabular-nums text-slate-800 dark:text-slate-100">
              {money(positivePaidCents(row.paidAmount) / 100, row.estimated)}
            </span>
          </>
        );
        const className = 'flex w-full items-center gap-3 px-3 py-2 text-left text-sm';
        return <li key={`${row.id}:${index}`}>
          {onSelectRow && row.editable !== false
            ? <button type="button" className={`${className} min-h-11 hover:bg-slate-50 dark:hover:bg-slate-900`} aria-label={`Modifica spesa: ${row.title}`} onClick={() => onSelectRow(row)}>{content}<ChevronRight aria-hidden="true" size={14} className="shrink-0 text-slate-500" /></button>
            : <div className={className}>{content}</div>}
        </li>;
      })}
    </ul>
  );

  if (!selected && !model.undated.rows.length) {
    return <p className="px-3 py-4 text-sm text-slate-500 dark:text-slate-400">Nessun pagamento registrato.</p>;
  }

  return (
    <section aria-label="Pagamenti per giorno" className="min-w-0 space-y-4">
      {selected && (
        <div ref={datedRef} className="relative space-y-3">
          <div ref={stickyRef} data-testid="daily-paid-progress" data-day={selected.day}
            className="sticky top-0 z-10 flex min-w-0 items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm shadow-sm dark:border-slate-700 dark:bg-slate-950">
            <div className="min-w-0 leading-tight">
              <span className="block text-xs font-semibold text-slate-500 dark:text-slate-400">Pagato fino al</span>
              <time className="block truncate font-semibold text-slate-800 dark:text-slate-100" dateTime={selected.day}>{labelDay(selected.day)}</time>
            </div>
            <strong className="shrink-0 whitespace-nowrap text-right text-base tabular-nums text-slate-900 dark:text-white" data-testid="daily-paid-progress-amount">
              {money(selected.cumulativeCents / 100, selected.cumulativeHasEstimated)}
            </strong>
          </div>
          {model.groups.map(group => (
            <section key={group.day} data-paid-day={group.day} className="min-w-0">
              <h3 className="flex items-center justify-between gap-2 px-3 py-1 text-xs font-semibold text-slate-500 dark:text-slate-400">
                <time dateTime={group.day}>{labelDay(group.day)}</time>
                <span className="shrink-0 whitespace-nowrap tabular-nums text-slate-700 dark:text-slate-200">
                  {money(group.paidCents / 100, group.hasEstimated)}
                </span>
              </h3>
              <div className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950">{renderRows(group.rows)}</div>
            </section>
          ))}
        </div>
      )}
      {model.undated.rows.length > 0 && (
        <section data-testid="daily-paid-undated" className="min-w-0">
          <h3 className="flex items-center justify-between gap-2 px-3 py-1 text-xs font-semibold text-slate-500 dark:text-slate-400">
            <span>Senza data di pagamento</span>
            <span className="shrink-0 whitespace-nowrap tabular-nums text-slate-700 dark:text-slate-200">
              {money(model.undated.paidCents / 100, model.undated.hasEstimated)}
            </span>
          </h3>
          <p className="px-3 pb-1 text-xs text-slate-500 dark:text-slate-400">Non inclusi nel progressivo giornaliero.</p>
          <div className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950">{renderRows(model.undated.rows)}</div>
        </section>
      )}
      {(model.groups[0]?.cumulativeHasEstimated || model.undated.hasEstimated) && (
        <p className="px-3 text-xs text-slate-500 dark:text-slate-400">≈ Importi con cambio stimato.</p>
      )}
    </section>
  );
}
