import { useState } from 'react';
import type { TransportAttachment } from '../../types';

type Atmosphere = 'stay' | 'explore' | 'food' | 'transport' | 'shopping';

/** Only deliberately identified, locally available photographs; never tickets, QR
 * images, remote URLs, or a location inferred from a user's private itinerary. */
export function cardAtmospherePhoto(attachments?: TransportAttachment[]): TransportAttachment | undefined {
  return attachments?.slice().reverse().find(photo => photo.purpose === 'photo' &&
    photo.type === 'image' && /^data:image\/(?:jpeg|png|webp|avif);base64,[A-Za-z0-9+/]{4}/i.test(photo.dataUrl || ''));
}

export default function CardAtmosphere({ kind, attachments }: { kind: Atmosphere; attachments?: TransportAttachment[] }) {
  const photo = cardAtmospherePhoto(attachments);
  return <AtmosphereImage key={photo?.id || kind} kind={kind} photo={photo?.dataUrl} />;
}

function AtmosphereImage({ kind, photo }: { kind: Atmosphere; photo?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className={`hounigo-card-atmosphere hounigo-atmosphere-${kind}`} aria-hidden="true"
      data-card-atmosphere={photo && !failed ? 'photo' : 'illustration'}>
      {photo && !failed && <img src={photo} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />}
    </span>
  );
}
