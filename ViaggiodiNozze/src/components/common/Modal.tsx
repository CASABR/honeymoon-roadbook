import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useVisualViewportBox } from '../../hooks/useVisualViewportBox';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  accentVariant?: 'amber' | 'purple' | 'sky' | 'indigo' | 'rose' | 'emerald';
  centered?: boolean;
  dismissOnBackdrop?: boolean;
}

export default function Modal({ isOpen, onClose, title, children, footer, accentVariant = 'amber', centered = false, dismissOnBackdrop = true }: ModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const viewportBox = useVisualViewportBox(isOpen);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;

    // Blocca lo scroll sia sul body che su container interni con preservazione esatta della coordinata
    const previousOverflow = document.body.style.overflow;
    const previousPosition = document.body.style.position;
    const previousTop = document.body.style.top;
    const previousWidth = document.body.style.width;
    const scrollY = window.scrollY || window.pageYOffset || 0;

    // Se esiste un container scrollabile principale interno ad App.tsx
    const mainScrollEl = document.querySelector<HTMLElement>('[data-main-scroll-container], .h-screen.overflow-y-auto');
    const mainScrollTop = mainScrollEl ? mainScrollEl.scrollTop : 0;

    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.style.overflow = 'hidden';

    // Focus solo sul container modale e solo con preventScroll: true
    const focusTimer = window.setTimeout(() => {
      if (modalRef.current && !modalRef.current.contains(document.activeElement)) {
        modalRef.current.focus({ preventScroll: true });
      }
    }, 0);

    const handleKeyDown = (event: KeyboardEvent) => {
      const openDialogs = document.querySelectorAll('[data-hounigo-modal="true"]');
      const topDialog = openDialogs.item(openDialogs.length - 1);
      if (topDialog && modalRef.current !== topDialog) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !modalRef.current) return;
      const focusable = Array.from(modalRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
      )).filter((element) => element.offsetParent !== null);
      if (focusable.length === 0) {
        event.preventDefault();
        modalRef.current.focus({ preventScroll: true });
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = previousOverflow;
      document.body.style.position = previousPosition;
      document.body.style.top = previousTop;
      document.body.style.width = previousWidth;
      if (scrollY > 0) window.scrollTo(0, scrollY);
      if (mainScrollEl && mainScrollTop > 0) mainScrollEl.scrollTop = mainScrollTop;

      window.removeEventListener('keydown', handleKeyDown);
      if (previousFocusRef.current && document.contains(previousFocusRef.current)) {
        previousFocusRef.current.focus({ preventScroll: true });
      }
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const accentBorder = {
    amber: 'border-amber-200',
    purple: 'border-purple-200',
    sky: 'border-sky-200',
    indigo: 'border-indigo-200',
    rose: 'border-rose-200',
    emerald: 'border-emerald-200'
  }[accentVariant];

  const handleBodyFocusCapture = (event: React.FocusEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (!target.matches('input, textarea, select')) return;
    window.requestAnimationFrame(() => {
      target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  };

  const overlayViewportStyle: React.CSSProperties | undefined = viewportBox
    ? ({ '--modal-viewport-top': `${viewportBox.offsetTop}px`, '--modal-viewport-height': `${viewportBox.height}px` } as React.CSSProperties)
    : undefined;

  const modalNode = (
    <div 
        className={`modal-backdrop-layer fixed inset-0 z-[99999] flex justify-center bg-slate-900/65 backdrop-blur-sm${centered ? ' modal-backdrop-layer--centered' : ''}`}
        style={overlayViewportStyle}
        data-visual-viewport={viewportBox ? 'active' : undefined}
    >
      {/* Click outside to close */}
      <div 
        style={{ position: 'fixed', inset: 0, cursor: dismissOnBackdrop ? 'pointer' : undefined }}
        onClick={dismissOnBackdrop ? onClose : undefined}
        aria-hidden="true" 
      />

      {/* Modal / Sheet Container */}
      <div
        ref={modalRef}
        role="dialog"
        data-hounigo-modal="true"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`modal-sheet-container relative z-[100000] max-w-lg flex flex-col overflow-hidden ${centered ? 'w-full border rounded-2xl' : 'w-full border-t sm:border rounded-t-3xl sm:rounded-2xl'} ${accentBorder} text-[#172033] dark:text-slate-100 dark:bg-[#1E293B] dark:border-slate-700 max-h-[88dvh] sm:my-auto`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* iOS Drag Handle Pill on Mobile */}
        <div className={`w-full justify-center pt-2.5 pb-1 sm:hidden shrink-0 ${centered ? 'hidden' : 'flex'}`}>
          <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" />
        </div>

        {/* Header */}
        <div className="modal-sheet-header flex items-center justify-between px-6 py-4 border-b border-[#e5e3dd] dark:border-slate-800 bg-[#fffdfa]/95 dark:bg-[#1E293B]/95 backdrop-blur sticky top-0 z-20 shrink-0 min-w-0">
          <h2 id={titleId} className="hounigo-title text-lg dark:text-slate-100 truncate break-words min-w-0 mr-3">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 rounded-full flex items-center justify-center text-slate-400 hover:text-[#172033] dark:hover:text-slate-200 hover:bg-[#f1eee7] dark:hover:bg-slate-800 transition-all cursor-pointer shrink-0"
            aria-label="Chiudi"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Scrollable Body con safe area scrolling */}
        <div 
          className="modal-sheet-body space-y-4"
          onFocusCapture={handleBodyFocusCapture}
          style={{
            flex: '1 1 auto',
            minHeight: 0,
            overflowY: 'auto',
            WebkitOverflowScrolling: 'touch',
          }}
        >
          {children}
        </div>

        {footer && (
          <div className="modal-sheet-footer shrink-0 px-6 py-3 border-t border-[#e5e3dd] dark:border-slate-800 bg-[#fffdfa]/95 dark:bg-[#1E293B]/95">
            {footer}
          </div>
        )}
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalNode, document.body);
  }

  return modalNode;
}
