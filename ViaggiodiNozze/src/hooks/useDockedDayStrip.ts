import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

export function useDockedDayStrip(rootRef?: RefObject<HTMLElement | null>) {
  const dayStripRef = useRef<HTMLElement>(null);
  const dayStripAnchorRef = useRef<HTMLDivElement>(null);
  // One stable portal host, moved between the itinerary and the toolbar slot.
  // The actual calendar DOM (including horizontal scroll) is never duplicated.
  const [dayStripHost] = useState(() => {
    const host = document.createElement('div');
    host.className = 'oggi-calendar-host';
    return host;
  });
  const calendarContainerRef = useRef<HTMLDivElement>(null);
  const selectedDayBtnRef = useRef<HTMLDivElement>(null);
  // Mobile WebKit may calculate different sticky offsets for two elements in
  // different scroll contexts (notably after the viewport/safe area changes).
  // Dock the one calendar into the existing sticky header instead: top:100%
  // follows the header itself and cannot leave a strip floating over a card.
  useLayoutEffect(() => {
    const root = rootRef?.current ?? dayStripAnchorRef.current?.parentElement;
    const strip = dayStripRef.current;
    const anchor = dayStripAnchorRef.current;
    if (!root || !strip || !anchor) return;
    const category = !rootRef;
    const shell = root.closest('[data-main-scroll-container]');
    const header = shell?.querySelector<HTMLElement>(':scope > .app-mobile-header');
    const slot = header?.querySelector<HTMLElement>('[data-viaggio-calendar-slot]');
    anchor.appendChild(dayStripHost);
    let frame = 0;
    const setProperty = (el: HTMLElement, name: string, value: string) => {
      if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
    };
    const moveTo = (destination: HTMLElement) => {
      if (dayStripHost.parentElement === destination) return;
      const scroller = calendarContainerRef.current;
      const left = scroller?.scrollLeft ?? 0;
      const focused = document.activeElement instanceof HTMLElement && dayStripHost.contains(document.activeElement)
        ? document.activeElement : null;
      destination.appendChild(dayStripHost);
      if (scroller) scroller.scrollLeft = left;
      focused?.focus({ preventScroll: true });
    };
    const sync = () => {
      frame = 0;
      const headerRect = header?.getBoundingClientRect();
      const mobile = Boolean(slot && headerRect && headerRect.height > 0);
      const mode = mobile ? 'header' : 'desktop';
      if (anchor.dataset.calendarMode !== mode) anchor.dataset.calendarMode = mode;
      const anchorRect = anchor.getBoundingClientRect();
      const stripHeight = strip.getBoundingClientRect().height;
      const headerHeight = mobile ? headerRect!.height : 0;
      setProperty(root, '--oggi-shell-header-height', `${headerHeight}px`);
      setProperty(root, '--oggi-day-strip-height', `${stripHeight}px`);
      // The unsticky placeholder is the threshold, never a floating strip's rect.
      if (mobile && anchorRect.top <= headerRect!.bottom + 0.5) {
        setProperty(anchor, 'height', `${stripHeight}px`);
        setProperty(slot!, 'left', `${anchorRect.left - headerRect!.left}px`);
        setProperty(slot!, 'width', `${anchorRect.width}px`);
        moveTo(slot!);
        // Wrapping/resizing can alter calendar height after docking.
        const dockHeight = strip.getBoundingClientRect().height;
        setProperty(anchor, 'height', `${dockHeight}px`);
        setProperty(root, '--oggi-day-strip-height', `${dockHeight}px`);
        if (category) {
          root.dataset.categoryCalendarDocked = 'true';
          setProperty(root, '--category-calendar-top', `${headerRect!.bottom + dockHeight}px`);
        }
      } else {
        moveTo(anchor);
        anchor.style.removeProperty('height');
        if (category && !mobile) {
          root.dataset.categoryCalendarDocked = 'true';
          setProperty(root, '--category-calendar-top', `${stripHeight}px`);
        } else if (category) {
          delete root.dataset.categoryCalendarDocked;
          root.style.removeProperty('--category-calendar-top');
        }
        if (slot) {
          slot.style.removeProperty('left');
          slot.style.removeProperty('width');
        }
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(sync);
    };
    sync();
    const observer = new ResizeObserver(schedule);
    observer.observe(strip);
    observer.observe(anchor);
    observer.observe(root);
    if (header) observer.observe(header);
    window.addEventListener('scroll', schedule, { passive: true });
    shell?.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('pageshow', schedule);
    document.addEventListener('visibilitychange', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('scroll', schedule);
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      shell?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('pageshow', schedule);
      document.removeEventListener('visibilitychange', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('scroll', schedule);
      dayStripHost.remove();
      if (category) {
        delete root.dataset.categoryCalendarDocked;
        root.style.removeProperty('--category-calendar-top');
      }
      slot?.style.removeProperty('left');
      slot?.style.removeProperty('width');
    };
  }, [dayStripHost, rootRef]);

  return { dayStripRef, dayStripAnchorRef, dayStripHost, calendarContainerRef, selectedDayBtnRef };
}

export function useCenteredDayChip(selectedDate: string, tripDaysSignature: string, calendarContainerRef: RefObject<HTMLDivElement | null>, selectedDayBtnRef: RefObject<HTMLDivElement | null>) {
  // The chosen date must already be visible when the itinerary first paints,
  // even late in a long trip. A delayed smooth scroll can be interrupted when
  // the calendar host moves; it must never move the vertical document.
  useLayoutEffect(() => {
    const center = () => {
      const container = calendarContainerRef.current;
      const btn = selectedDayBtnRef.current;
      if (!container || !btn || container.clientWidth === 0) return;
      const viewport = container.getBoundingClientRect();
      const chip = btn.getBoundingClientRect();
      const targetLeft = container.scrollLeft + chip.left - viewport.left - (viewport.width - chip.width) / 2;
      container.scrollTo({ left: Math.max(0, targetLeft), behavior: 'instant' });
    };
    center();
    // One post-layout pass handles reparenting/initial font metrics on WebKit.
    const frame = requestAnimationFrame(center);
    return () => cancelAnimationFrame(frame);
  }, [selectedDate, tripDaysSignature, calendarContainerRef, selectedDayBtnRef]);

}
