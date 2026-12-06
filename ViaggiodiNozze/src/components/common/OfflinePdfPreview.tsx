import { useEffect, useRef, useState } from 'react';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { dataUrlToBlob } from '../../utils/fileAttachment';

export default function OfflinePdfPreview({ dataUrl, title }: { dataUrl: string; title: string }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [renderedPage, setRenderedPage] = useState(0);
  const [failed, setFailed] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let cancelled = false;
    let loading: PDFDocumentLoadingTask | undefined;
    void (async () => {
      try {
        const [pdfjs, bytes] = await Promise.all([
          import('pdfjs-dist/legacy/build/pdf.mjs'),
          dataUrlToBlob(dataUrl).arrayBuffer()
        ]);
        if (cancelled) return;
        pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
        loading = pdfjs.getDocument({
          data: new Uint8Array(bytes),
          useSystemFonts: true,
          useWorkerFetch: false,
          useWasm: false,
        });
        const doc = await loading.promise;
        if (!cancelled) setPdf(doc);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => { cancelled = true; void loading?.destroy().catch(() => {}); };
  }, [dataUrl]);

  useEffect(() => {
    if (!pdf || !canvasRef.current) return;
    let cancelled = false;
    let render: RenderTask | undefined;
    const canvas = canvasRef.current;
    void (async () => {
      try {
        const pdfPage = await pdf.getPage(page);
        if (cancelled) return;
        const base = pdfPage.getViewport({ scale: 1 });
        const maxWidth = Math.min(1200, Math.max(640, window.innerWidth * 2));
        const viewport = pdfPage.getViewport({ scale: Math.min(maxWidth / base.width, 1800 / base.height) });
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        render = pdfPage.render({canvas, viewport});
        await render.promise;
        if (!cancelled) setRenderedPage(page);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => { cancelled = true; render?.cancel(); };
  }, [pdf, page]);

  if (failed) return <p role="alert" className="px-4 text-center text-sm text-white">Anteprima non disponibile. Usa «Apri in nuova scheda» o «Scarica» per aprire il PDF salvato.</p>;

  return (
    <div className="flex h-full w-full min-w-0 flex-col items-center gap-2">
      {pdf && (
        <div className="flex items-center justify-center gap-3 text-xs font-semibold text-white">
          <button type="button" className="min-h-10 rounded-lg bg-white/10 px-3 disabled:opacity-40" disabled={page <= 1} onClick={() => setPage(current => current - 1)}>Pagina precedente</button>
          <span aria-live="polite">{page} / {pdf.numPages}</span>
          <button type="button" className="min-h-10 rounded-lg bg-white/10 px-3 disabled:opacity-40" disabled={page >= pdf.numPages} onClick={() => setPage(current => current + 1)}>Pagina successiva</button>
        </div>
      )}
      {renderedPage !== page && <span role="status" className="text-sm text-white">Apertura PDF…</span>}
      <div className="min-h-0 flex-1 w-full overflow-auto">
        <canvas
          ref={canvasRef}
          data-testid="offline-pdf-canvas"
          data-rendered-page={renderedPage}
          aria-label={title + ', pagina ' + page}
          className="mx-auto block h-auto max-w-full rounded bg-white"
          style={{visibility: renderedPage === page ? 'visible' : 'hidden'}}
        />
      </div>
    </div>
  );
}
