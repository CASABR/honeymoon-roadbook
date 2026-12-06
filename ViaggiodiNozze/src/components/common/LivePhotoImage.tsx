import { useEffect, useState, type ImgHTMLAttributes } from 'react';

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'onLoad' | 'onError'> & { src: string };
const RETRY_DELAYS = [1500, 3000, 6000];

function RetryableImage({ src, ...props }: Props) {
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
      if (url.protocol === 'https:' && !url.search && /^\/v1\/live-photos\/[\w-]+\/[a-f0-9]{48}$/.test(url.pathname)) {
        url.searchParams.set('retry', String(revision));
        source = url.toString();
      }
    } catch {}
  }
  return <img key={revision} {...props} src={source} onError={() => setFailed(true)} onLoad={() => setFailed(false)}
    style={failed ? { ...props.style, visibility: 'hidden' } : props.style} />;
}

export default function LivePhotoImage(props: Props) {
  return <RetryableImage key={props.src} {...props} />;
}
