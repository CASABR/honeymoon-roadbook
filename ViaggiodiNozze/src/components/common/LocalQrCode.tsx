import { useEffect, useState } from 'react';

export default function LocalQrCode({ code, size, className }: { code: string; size: number; className?: string }) {
  const [image, setImage] = useState<{ code: string; url?: string }>();
  useEffect(() => {
    let active = true;
    void import('qrcode').then(module =>
      module.default.toDataURL(code, { width: size, margin: 4, errorCorrectionLevel: 'M' }),
    ).then(url => {
      if (active) setImage({ code, url });
    }).catch(() => {
      if (active) setImage({ code });
    });
    return () => { active = false; };
  }, [code, size]);
  return image?.code === code && image.url
    ? <img src={image.url} alt="Codice QR" className={className} />
    : <span className="p-1 text-xs text-slate-600" role="status">{image?.code === code ? 'QR non disponibile' : 'Preparazione QR…'}</span>;
}
