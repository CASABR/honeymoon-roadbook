import { useEffect, type RefObject } from 'react';

/** Fit the mobile LIVE workspace above the app's existing navigation, not a second page scroll. */
export function useLivePhoneViewport(frame: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const node = frame.current;
    if (!node) return;
    const shell = node.closest<HTMLElement>('.app-safe-shell') ?? node;
    const footer = shell.querySelector<HTMLElement>('.app-bottom-nav');
    const syncFooter = () => {
      if (footer) shell.style.setProperty('--live-app-nav-height', Math.ceil(footer.getBoundingClientRect().height) + 'px');
    };
    const observer = footer && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncFooter) : null;
    if (footer) observer?.observe(footer, { box: 'border-box' });

    const viewport = window.visualViewport;
    const syncKeyboard = () => {
      const active = document.activeElement;
      const editing = active && node.contains(active) && active.matches('input:not([type=file]), textarea, [contenteditable=true]');
      if (editing && viewport && viewport.scale === 1 && window.innerHeight - viewport.height > 100) {
        shell.style.setProperty('--live-available-height', Math.floor(viewport.height) + 'px');
        shell.dataset.liveKeyboard = 'true';
      } else {
        shell.style.removeProperty('--live-available-height');
        delete shell.dataset.liveKeyboard;
      }
    };
    let active = true;
    const syncAfterBlur = () => queueMicrotask(() => { if (active) syncKeyboard(); });
    syncFooter();
    syncKeyboard();
    window.addEventListener('resize', syncFooter);
    window.addEventListener('resize', syncKeyboard);
    node.addEventListener('focusin', syncKeyboard);
    node.addEventListener('focusout', syncAfterBlur);
    viewport?.addEventListener('resize', syncKeyboard);
    return () => {
      active = false;
      observer?.disconnect();
      window.removeEventListener('resize', syncFooter);
      window.removeEventListener('resize', syncKeyboard);
      node.removeEventListener('focusin', syncKeyboard);
      node.removeEventListener('focusout', syncAfterBlur);
      viewport?.removeEventListener('resize', syncKeyboard);
      shell.style.removeProperty('--live-available-height');
      shell.style.removeProperty('--live-app-nav-height');
      delete shell.dataset.liveKeyboard;
    };
  }, [frame]);
}
