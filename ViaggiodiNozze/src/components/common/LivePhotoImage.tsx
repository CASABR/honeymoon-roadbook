import { LIVE_PHOTO_ORIGIN } from '../../services/liveStorageService';
import { useEffect, useRef, useState, type ImgHTMLAttributes } from 'react';

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'onLoad' | 'onError'> & { src: string; deferUntilVisible?: boolean; preview?: boolean; revealOnLoad?: boolean };
const RETRY_DELAYS = [1500, 3000, 6000];

function RetryableImage({ src, deferUntilVisible, preview: _preview, revealOnLoad, ...props }: Props) {
  const img = useRef<HTMLImageElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const canRequest = !deferUntilVisible || nearViewport || typeof IntersectionObserver === 'undefined';
  useEffect(() => {
    const node = img.current;
    if (canRequest || !node) return;
    const panel = node.closest('.live-tab-panel');
    const root = panel && getComputedStyle(panel).overflowY === 'auto' ? panel : null;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      setNearViewport(true);
    }, { root, rootMargin: '100px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [canRequest]);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!failed) return;
    const wake = () => {
      if (!navigator.onLine || document.visibilityState === 'hidden') return;
      setAttempt(0);
      setRevision(n => n + 1);
      setFailed(false);
    };
    window.addEventListener('online', wake);
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    const timer = navigator.onLine && attempt < RETRY_DELAYS.length ? setTimeout(() => {
      setAttempt(n => n + 1);
      setRevision(n => n + 1);
      setFailed(false);
    }, RETRY_DELAYS[attempt]) : undefined;
    return () => {
      clearTimeout(timer);
      window.removeEventListener('online', wake);
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [failed, attempt]);

  let source = src;
  if (revision > 0) {
    // Retry public LIVE images at the same endpoint without reusing a stale failed response.
    try {
      const url = new URL(src);
      if (url.protocol === 'https:' && (!url.search || url.search === '?preview=1') && /^\/v1\/live-photos\/[\w-]+\/[a-f0-9]{48}$/.test(url.pathname)) {
        url.searchParams.set('retry', String(revision));
        source = url.toString();
      }
    } catch {}
  }
  return <img key={revision} ref={img} {...props} src={canRequest ? source : undefined}
    onError={() => { if (canRequest) setFailed(true); }} onLoad={event => {
      setFailed(false);
      if(revealOnLoad)event.currentTarget.dataset.hounigoPhotoReveal='true';
    }}
    style={failed ? { ...props.style, visibility: 'hidden' } : props.style} />;
}

export default function LivePhotoImage(props: Props) {
  let src = props.src;
  if (props.preview) {
    try {
      const url = new URL(src);
      if (url.origin === LIVE_PHOTO_ORIGIN && !url.search && !url.hash &&
          /^\/v1\/live-photos\/[\w-]+\/[a-f0-9]{48}$/.test(url.pathname)) {
        url.searchParams.set('preview', '1');
        src = url.toString();
      }
    } catch { /* Pending local and older photo URLs remain untouched. */ }
  }
  return <RetryableImage key={src} {...props} src={src} />;
}
