export const STORY_WIDTH = 1080;
export const STORY_HEIGHT = 1920;

export function hounigoStoryLink(): string {
  const url = new URL(import.meta.env.BASE_URL || '/', window.location.origin);
  url.searchParams.set('inizia', 'viaggio');
  return url.href;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = src;
  return image.decode().then(() => image);
}

export type StoryCrop = { x: number; y: number };
export const CENTER_STORY_CROP: StoryCrop = { x: 0.5, y: 0.5 };
export function clampStoryCrop(value: number) {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5;
}
export async function renderStoryPostcard(photo: Blob, title: string, crop = CENTER_STORY_CROP): Promise<Blob> {
  const source = URL.createObjectURL(photo);
  const canvas = document.createElement('canvas');
  try {
    const image = await loadImage(source);
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 64_000_000) {
      throw new Error('Foto troppo grande da preparare sul telefono.');
    }
    const logo = await loadImage(`${import.meta.env.BASE_URL || '/'}images/brand/hounigo-logo-on-light.png`).catch(() => null);
    canvas.width = STORY_WIDTH;
    canvas.height = STORY_HEIGHT;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Non sono riuscito a preparare la cartolina.');

    ctx.fillStyle = '#fff6e9';
    ctx.fillRect(0, 0, STORY_WIDTH, STORY_HEIGHT);
    ctx.fillStyle = '#172033';
    ctx.font = '700 31px system-ui, sans-serif';
    ctx.fillText('CARTOLINA DAL VIAGGIO', 76, 254);
    ctx.fillStyle = '#ff6b5f';
    ctx.fillRect(76, 279, 64, 7);

    const w = 928, h = 990;
    const scale = Math.max(w / image.naturalWidth, h / image.naturalHeight);
    const sw = w / scale, sh = h / scale;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(76, 321, w, h, 22);
    ctx.clip();
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, (image.naturalWidth - sw) * clampStoryCrop(crop.x), (image.naturalHeight - sh) * clampStoryCrop(crop.y), sw, sh, 76, 321, w, h);
    ctx.restore();

    const label = title.trim().replace(/\s+/gu, ' ') || 'Saluti dal viaggio';
    ctx.fillStyle = '#172033';
    let size = 72;
    do { ctx.font = `800 ${size}px system-ui, sans-serif`; size -= 2; }
    while (ctx.measureText(label).width > w && size >= 42);
    const chars = Array.from(label);
    while (chars.length > 1 && ctx.measureText(chars.join('') + '…').width > w) chars.pop();
    const fitted = ctx.measureText(label).width <= w ? label : chars.join('') + '…';
    ctx.fillText(fitted, 76, 1435);

    // Stay clear of Instagram's header/footer and leave space on the right for the link sticker.
    ctx.strokeStyle = '#dccdb5';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(76, 1491); ctx.lineTo(1004, 1491); ctx.stroke();
    if (logo) ctx.drawImage(logo, 56, 1510, 248, 107);
    else {
      ctx.font = '800 48px system-ui, sans-serif';
      ctx.fillText('HouniGo', 76, 1581);
    }
    ctx.font = '600 23px system-ui, sans-serif';
    ctx.fillText('Crea il tuo viaggio', 76, 1640);

    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      blob => blob ? resolve(blob) : reject(new Error('Esportazione non riuscita.')),
      'image/jpeg', 0.9,
    ));
  } finally {
    URL.revokeObjectURL(source);
    canvas.width = canvas.height = 0;
  }
}
