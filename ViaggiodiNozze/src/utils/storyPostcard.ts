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

    // Warm atlas-paper wall and a physical, white-framed postcard.
    const wall = ctx.createLinearGradient(0, 0, STORY_WIDTH, STORY_HEIGHT);
    wall.addColorStop(0, '#e4e9e4');
    wall.addColorStop(0.5, '#d6e0d9');
    wall.addColorStop(1, '#e8d9c2');
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, STORY_WIDTH, STORY_HEIGHT);

    // Low-contrast map grid and journey line are decorative, not location data.
    ctx.save();
    ctx.strokeStyle = '#62786c22';
    ctx.lineWidth = 2;
    for (let x = 26; x < STORY_WIDTH; x += 74) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, STORY_HEIGHT); ctx.stroke();
    }
    for (let y = 16; y < STORY_HEIGHT; y += 74) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(STORY_WIDTH, y); ctx.stroke();
    }
    ctx.strokeStyle = '#53716850';
    ctx.lineWidth = 4;
    ctx.setLineDash([12, 12]);
    ctx.beginPath(); ctx.moveTo(0, 244); ctx.bezierCurveTo(224, 120, 310, 278, 540, 192);
    ctx.bezierCurveTo(810, 85, 1000, 310, 1080, 218); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, 1700); ctx.bezierCurveTo(240, 1580, 540, 1800, 1080, 1595); ctx.stroke();
    ctx.restore();

    ctx.fillStyle = '#23372f';
    ctx.font = '700 31px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('CARTOLINA DAL VIAGGIO', 540, 263);
    ctx.textAlign = 'left';

    // The white card has generous lateral margins, a paper edge and cast shadow.
    ctx.save();
    ctx.shadowColor = '#21302b50'; ctx.shadowBlur = 34; ctx.shadowOffsetY = 17;
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.roundRect(70, 309, 940, 1260, 6); ctx.fill();
    ctx.restore();
    ctx.strokeStyle = '#d1d1cb'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.roundRect(70, 309, 940, 1260, 6); ctx.stroke();

    const photoX = 112, photoY = 352, w = 856, h = 924;
    const scale = Math.max(w / image.naturalWidth, h / image.naturalHeight);
    const sw = w / scale, sh = h / scale;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, (image.naturalWidth - sw) * clampStoryCrop(crop.x), (image.naturalHeight - sh) * clampStoryCrop(crop.y), sw, sh, photoX, photoY, w, h);

    // A red pushpin casts a small shadow and overlaps the top paper edge.
    ctx.save();
    ctx.strokeStyle = '#788079'; ctx.lineWidth = 8; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(538, 320); ctx.lineTo(530, 346); ctx.stroke();
    ctx.shadowColor = '#23372f60'; ctx.shadowBlur = 13; ctx.shadowOffsetY = 12;
    const pin = ctx.createRadialGradient(528, 304, 3, 540, 315, 30);
    pin.addColorStop(0, '#ffb2a1'); pin.addColorStop(0.38, '#ff7968'); pin.addColorStop(1, '#b93d39');
    ctx.fillStyle = pin; ctx.beginPath(); ctx.ellipse(540, 314, 29, 27, -0.22, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    const label = title.trim().replace(/\s+/gu, ' ') || 'Saluti dal viaggio';
    ctx.fillStyle = '#172033';
    let size = 68;
    do { ctx.font = `800 ${size}px system-ui, sans-serif`; size -= 2; }
    while (ctx.measureText(label).width > w && size >= 42);
    const chars = Array.from(label);
    while (chars.length > 1 && ctx.measureText(chars.join('') + '…').width > w) chars.pop();
    const fitted = ctx.measureText(label).width <= w ? label : chars.join('') + '…';
    ctx.fillText(fitted, photoX, 1371);

    ctx.strokeStyle = '#dce1dc'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(photoX, 1405); ctx.lineTo(photoX + w, 1405); ctx.stroke();
    if (logo) ctx.drawImage(logo, 88, 1417, 330, 142);
    else {
      ctx.fillStyle = '#172033'; ctx.font = '800 56px system-ui, sans-serif';
      ctx.fillText('HouniGo', photoX, 1500);
    }
    ctx.textAlign = 'right';
    ctx.fillStyle = '#496154';
    ctx.font = '600 27px system-ui, sans-serif';
    ctx.fillText('Il tuo prossimo viaggio?', photoX + w, 1462);
    ctx.fillStyle = '#172033';
    ctx.font = '800 33px system-ui, sans-serif';
    ctx.fillText('Scopri HouniGo', photoX + w, 1505);
    ctx.textAlign = 'left';

    // Keep an uncluttered band below the card for a real Instagram link sticker.
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      blob => blob ? resolve(blob) : reject(new Error('Esportazione non riuscita.')),
      'image/jpeg', 0.9,
    ));
  } finally {
    URL.revokeObjectURL(source);
    canvas.width = canvas.height = 0;
  }
}
