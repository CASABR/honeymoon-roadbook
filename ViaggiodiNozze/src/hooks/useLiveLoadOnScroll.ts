import { useEffect, useRef } from 'react';

/** Reveals one batch only after a real downward gesture reaches the list's end. */
export function useLiveLoadOnScroll(enabled: boolean, scope: string, load: () => void) {
  const marker = useRef<HTMLDivElement>(null);
  const action = useRef(load);
  useEffect(() => { action.current = load; }, [load]);
  useEffect(() => {
    if (!enabled) return;
    let start: { x: number; y: number } | null = null;
    let frame = 0;
    let armedUntil = 0;
    let lastWheel = -Infinity;
    let consumed = false;

    const check = () => {
      frame = 0;
      if (consumed || performance.now() > armedUntil || document.visibilityState === 'hidden') return;
      const rect = marker.current?.getBoundingClientRect();
      if (!rect || rect.top > (window.visualViewport?.height ?? window.innerHeight) - 48 || rect.bottom < 0) return;
      if (document.querySelector('[aria-modal="true"], dialog[open]')) return;
      consumed = true;
      action.current();
    };
    const deferCheck = () => { if (!frame) frame = requestAnimationFrame(check); };
    const arm = () => { armedUntil = performance.now() + 900; deferCheck(); };
    const touchStart = (event: TouchEvent) => {
      const touch = event.touches.length === 1 ? event.touches[0] : null;
      start = touch ? { x: touch.clientX, y: touch.clientY } : null;
      consumed = false;
      armedUntil = 0;
    };
    const touchProgress = (event: TouchEvent) => {
      const touch = event.touches[0] ?? event.changedTouches[0];
      if (!touch || !start || event.touches.length > 1) return;
      const dy = start.y - touch.clientY;
      if (dy >= 24 && dy > Math.abs(start.x - touch.clientX)) arm();
    };
    const touchEnd = (event: TouchEvent) => { touchProgress(event); start = null; };
    const touchCancel = () => { start = null; armedUntil = 0; };
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.deltaY <= Math.abs(event.deltaX)) return;
      const now = performance.now();
      if (now - lastWheel > 220) consumed = false;
      lastWheel = now;
      arm();
    };
    const scroll = () => { if (!consumed && performance.now() <= armedUntil) deferCheck(); };
    const options = { passive: true, capture: true } as const;
    window.addEventListener('touchstart', touchStart, options);
    window.addEventListener('touchmove', touchProgress, options);
    window.addEventListener('touchend', touchEnd, options);
    window.addEventListener('touchcancel', touchCancel, options);
    window.addEventListener('wheel', wheel, options);
    window.addEventListener('scroll', scroll, options);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('touchstart', touchStart, true);
      window.removeEventListener('touchmove', touchProgress, true);
      window.removeEventListener('touchend', touchEnd, true);
      window.removeEventListener('touchcancel', touchCancel, true);
      window.removeEventListener('wheel', wheel, true);
      window.removeEventListener('scroll', scroll, true);
    };
  }, [enabled, scope]);
  return marker;
}
