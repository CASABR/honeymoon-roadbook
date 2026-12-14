import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { dataUrlToBlob } from './fileAttachment';

export async function verifyOfflinePdf(dataUrl: string): Promise<void> {
  const [{ getDocument, GlobalWorkerOptions }, bytes] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'), dataUrlToBlob(dataUrl).arrayBuffer(),
  ]);
  GlobalWorkerOptions.workerSrc = workerUrl;
  const loading = getDocument({ data: new Uint8Array(bytes), stopAtErrors: true, useWorkerFetch: false, useWasm: false });
  try {
    const pdf = await loading.promise;
    await (await pdf.getPage(1)).getOperatorList();
  } finally {
    await loading.destroy().catch(() => {});
  }
}
