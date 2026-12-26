import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { TRIP_DAYS, type TripDayItem, generateTripDays, calculateEarliestTripDate } from '../../utils/tripDates';
import { useHorizontalScrollCue } from '../../hooks/useHorizontalScrollCue';
import { useCenteredDayChip, useDockedDayStrip } from '../../hooks/useDockedDayStrip';
import { DayCalendarChip, DayCalendarDatePicker } from './DayCalendarChip';

interface DayPickerStripProps {
  selectedDate: string | 'tutte';
  onSelectDate: (date: string | 'tutte') => void;
  tripDays?: TripDayItem[];
  days?: TripDayItem[];
  itemCounts?: Record<string, number>;
  totalCount?: number;
}

export default function DayPickerStrip({ selectedDate, onSelectDate, tripDays, days, itemCounts, totalCount }: DayPickerStripProps) {
  const dynamicDays = tripDays || days || (itemCounts ? generateTripDays(calculateEarliestTripDate(Object.keys(itemCounts))) : TRIP_DAYS);
  const signature = dynamicDays.map(day => day.dateStr).join('|');
  const { dayStripRef, dayStripAnchorRef, dayStripHost, calendarContainerRef, selectedDayBtnRef } = useDockedDayStrip();
  useCenteredDayChip(selectedDate, signature, calendarContainerRef, selectedDayBtnRef);
  const { canScrollLeft, canScrollRight, scrollByDirection } = useHorizontalScrollCue(calendarContainerRef, `${signature}:${selectedDate}`);
  const picker = (attached: boolean) => <DayCalendarDatePicker attached={attached}
    date={selectedDate === 'tutte' ? '' : selectedDate} days={dynamicDays} onChange={onSelectDate} />;
  return <>
    <div ref={dayStripAnchorRef} className="oggi-day-strip-anchor mb-3" />
    {createPortal(<section ref={dayStripRef} data-testid="category-day-calendar" aria-label="Giorni del viaggio"
      data-swipe-navigation="ignore" className="oggi-sticky-day-strip flex min-w-0 items-center gap-0.5">
      <button type="button" aria-label="Scorri giorni indietro" disabled={!canScrollLeft} onClick={() => scrollByDirection('left', 260)}
        className="hidden size-11 shrink-0 place-items-center rounded-xl text-slate-700 disabled:opacity-30 md:grid dark:text-slate-200"><ChevronLeft size={18} /></button>
      <div ref={calendarContainerRef} data-testid="category-day-track" className="relative flex min-w-0 flex-1 gap-2 overflow-x-auto no-scrollbar py-1 px-0.5 snap-x">
        <DayCalendarChip selected={selectedDate === 'tutte'} chipRef={selectedDate === 'tutte' ? selectedDayBtnRef : undefined}
          count={totalCount} onSelect={() => onSelectDate('tutte')} picker={selectedDate === 'tutte' && dynamicDays.length ? picker(true) : undefined} />
        {dynamicDays.map(day => <DayCalendarChip key={day.dateStr} day={day} selected={selectedDate === day.dateStr}
          chipRef={selectedDate === day.dateStr ? selectedDayBtnRef : undefined} count={itemCounts ? itemCounts[day.dateStr] || 0 : undefined}
          onSelect={() => onSelectDate(day.dateStr)} picker={selectedDate === day.dateStr ? picker(true) : undefined} />)}
        {selectedDate !== 'tutte' && !dynamicDays.some(day => day.dateStr === selectedDate) && picker(false)}
      </div>
      <button type="button" aria-label="Scorri giorni avanti" disabled={!canScrollRight} onClick={() => scrollByDirection('right', 260)}
        className="hidden size-11 shrink-0 place-items-center rounded-xl text-slate-700 disabled:opacity-30 md:grid dark:text-slate-200"><ChevronRight size={18} /></button>
    </section>, dayStripHost)}
  </>;
}
