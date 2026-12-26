import { CalendarDays } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import type { TripDayItem } from '../../utils/tripDates';

export function DayCalendarDatePicker({ attached = false, date, days, onChange }: {
  attached?: boolean;
  date: string;
  days: readonly TripDayItem[];
  onChange: (date: string) => void;
}) {
  return <label title="Scegli data dal calendario"
    className={`relative min-h-11 w-11 shrink-0 grid place-items-center cursor-pointer overflow-hidden focus-within:ring-2 focus-within:ring-inset focus-within:ring-[#FF6B5F] ${
      attached
        ? 'rounded-r-2xl before:absolute before:left-0 before:top-2 before:bottom-2 before:w-px before:bg-white/20 dark:before:bg-slate-200'
        : 'rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
    }`}>
    <input type="date" value={date} min={days[0]?.dateStr} max={days[days.length - 1]?.dateStr}
      onChange={e => { if (e.target.value) onChange(e.target.value); }}
      className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10" aria-label="Scegli data dal calendario" />
    <CalendarDays className="h-5 w-5 shrink-0 pointer-events-none" aria-hidden="true" />
  </label>;
}

export function DayCalendarChip({ day, selected, chipRef, onSelect, title, count, picker }: {
  day?: TripDayItem;
  selected: boolean;
  chipRef?: Ref<HTMLDivElement>;
  onSelect: () => void;
  title?: string;
  count?: number;
  picker?: ReactNode;
}) {
  // A missing day is the category-only all-items filter, not a calendar date.
  return <div ref={chipRef} data-selected-day-chip={selected && day ? true : undefined}
    className={`snap-start shrink-0 flex min-h-11 items-stretch rounded-2xl transition-colors duration-200 ${
      selected
        ? 'bg-[#172033] text-white dark:bg-white dark:text-[#172033] font-bold shadow-xs'
        : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200/80 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 hover:bg-slate-50/80 dark:hover:bg-slate-800/80'
    }`}>
    <button type="button" onClick={onSelect} title={title || (day && count !== undefined ? `${count} elementi` : undefined)}
      aria-current={day && selected ? 'date' : undefined} aria-pressed={!day ? selected : undefined}
      aria-label={day && count !== undefined ? `${day.dayNameShort} ${day.dayOfMonth} ${day.monthShort}, ${count} elementi` : !day ? `Tutti${count === undefined ? '' : `, ${count} elementi`}` : undefined}
      className="relative shrink-0 flex flex-col items-center justify-center w-14 min-h-[42px] py-1 rounded-2xl cursor-pointer">
      <span className={`text-[11px] uppercase tracking-tight ${selected ? 'text-slate-300 dark:text-slate-600' : 'text-slate-600 dark:text-slate-400'}`}>
        {day?.dayNameShort || 'Tutti'}
      </span>
      <span className="text-base font-extrabold my-0.5 leading-none">
        {day ? <>{day.dayOfMonth} <span className="text-[10px] font-medium">{day.monthShort}</span></> : count ?? '∞'}
      </span>
      {day && Boolean(count) && <span aria-hidden="true" className={`absolute top-1.5 right-1.5 size-1.5 rounded-full ${selected ? 'bg-amber-300 dark:bg-amber-600' : 'bg-amber-600 dark:bg-amber-400'}`} />}
    </button>
    {picker}
  </div>;
}
