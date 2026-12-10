import { dataUrlToBlob } from './fileAttachment';
export const MAX_COMPRESSED_LIVE_BYTES = 512000;
export const TARGET_UPLOAD_LIVE_BYTES = 307200;
export const MAX_UPLOAD_LIVE_EDGE = 1440;
export const MAX_LIVE_PREVIEW_BYTES = 61440;
export const MAX_LIVE_PREVIEW_EDGE = 720;
const PREVIEW_PACKET_OVERHEAD = 4;

/** Compare the encodings at display scale, including color, not just luminance. */
async function sufficientlySimilar(reference: Blob, candidate: Blob): Promise<boolean> {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  const sample = async (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    try {
      img.src = url;
      await img.decode();
      const scale = Math.min(1, 480 / Math.max(img.naturalWidth, img.naturalHeight));
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    } finally { img.removeAttribute('src'); URL.revokeObjectURL(url); }
  };
  try {
    const a = await sample(reference);
    const b = await sample(candidate);
    if (a.length !== b.length) return false;
    let squared = 0, visible = 0;
    for (let i = 0; i < a.length; i += 4) {
      const dr = a[i] - b[i], dg = a[i+1] - b[i+1], db = a[i+2] - b[i+2];
      squared += dr*dr + dg*dg + db*db;
      if (Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db)) > 12) visible++;
    }
    return squared / (a.length * 0.75) <= 5 && visible / (a.length / 4) <= 0.002;
  } catch { return false; }
  finally { canvas.width = 0; canvas.height = 0; }
}
/** Redraw pixels: original EXIF and GPS metadata are never copied. */
export async function compressLivePhoto(source: Blob | string, profile: 'identity' | 'upload' | 'preview' = 'identity'): Promise<Blob> {
  const blob = typeof source === 'string' ? dataUrlToBlob(source) : source;
  if (blob.size > 25 * 1024 * 1024) throw new Error('Foto troppo grande. Scegli un’immagine sotto 25 MB.');
  const url = URL.createObjectURL(blob);
  let decoded: HTMLImageElement | undefined;
  let canvas: HTMLCanvasElement | undefined;
  try {
    const image = decoded = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image(); img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Immagine non leggibile. Usa JPEG, WebP o un formato supportato dal telefono.'));
      img.src = url;
    });
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 64_000_000) throw new Error('Risoluzione della foto troppo elevata.');
    const workCanvas = canvas = document.createElement('canvas');
    // Keep the existing identity recipe for staged data URLs: changing their bytes changes post IDs.
    const wire = profile === 'upload';
    const preview = profile === 'preview';
    const targetBytes = preview ? MAX_LIVE_PREVIEW_BYTES : wire ? TARGET_UPLOAD_LIVE_BYTES : MAX_COMPRESSED_LIVE_BYTES;
    let longest = Math.min(preview ? MAX_LIVE_PREVIEW_EDGE : wire ? MAX_UPLOAD_LIVE_EDGE : 1600, Math.max(image.naturalWidth, image.naturalHeight));
    for (let scale = 0; scale < 4; scale++, longest = Math.round(longest * 0.75)) {
      const ratio = Math.min(1, longest / Math.max(image.naturalWidth, image.naturalHeight));
      workCanvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
      workCanvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
      const ctx = workCanvas.getContext('2d');
      if (!ctx) throw new Error('Compressione foto non disponibile.');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, workCanvas.width, workCanvas.height);
      ctx.drawImage(image, 0, 0, workCanvas.width, workCanvas.height);
      for (const quality of [0.86, 0.76, 0.64, 0.5]) {
        const result = await new Promise<Blob | null>(resolve => workCanvas.toBlob(resolve, 'image/jpeg', quality));
        if (result && result.type === 'image/jpeg' && result.size <= targetBytes) {
          // Preserve the current resolution and encoding by default. Only choose a slightly
          // lighter full-size encoding if it saves useful bytes without measurable artifacts.
          if (wire && quality === 0.86 && result.size >= 150_000) {
            const candidate = await new Promise<Blob | null>(resolve => workCanvas.toBlob(resolve, 'image/jpeg', 0.83));
            if (candidate?.type === 'image/jpeg' && candidate.size <= result.size * 0.94 &&
                await sufficientlySimilar(result, candidate)) return candidate;
          }
          return result;
        }
      }
    }
    // The target is an optimization, not a new rejection threshold.
    if (wire) return compressLivePhoto(source);
    throw new Error('Impossibile comprimere la foto sotto 500 KB. Scegli un’immagine più piccola.');
  } finally {
    // Explicitly release decoded pixels and the canvas backing store, including on failure.
    if (canvas) { canvas.width = 0; canvas.height = 0; }
    if (decoded) { decoded.onload = null; decoded.onerror = null; decoded.removeAttribute('src'); }
    URL.revokeObjectURL(url);
  }
}
export async function compressLivePhotoToDataUrl(source: Blob | string): Promise<string> {
  const blob = await compressLivePhoto(source);
  return new Promise((resolve, reject) => {
    const reader = new FileReader(); reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Impossibile conservare la foto locale.'));
    reader.readAsDataURL(blob);
  });
}

/** Full JPEG plus optional preview, generated from sanitized pixels. No extra upload. */
export async function prepareLivePhotoUpload(source: Blob | string): Promise<{ full: Blob; packet?: Blob }> {
  const full = await compressLivePhoto(source, 'upload');
  if (full.size < 24_000 || full.size >= MAX_COMPRESSED_LIVE_BYTES - PREVIEW_PACKET_OVERHEAD) return { full };
  try {
    const preview = await compressLivePhoto(full, 'preview');
    if (preview.size <= full.size * 0.7 && full.size + preview.size + PREVIEW_PACKET_OVERHEAD <= MAX_COMPRESSED_LIVE_BYTES) {
      const prefix = new ArrayBuffer(PREVIEW_PACKET_OVERHEAD);
      new DataView(prefix).setUint32(0, full.size);
      return { full, packet: new Blob([prefix, full, preview], { type: 'application/octet-stream' }) };
    }
  } catch { /* A preview must never prevent publishing the full image. */ }
  return { full };
}
