import { useState } from 'react';
import { MapPin, Route, Ticket } from 'lucide-react';
import type { Attivita } from '../../types';
import { isTrekkingActivity, isPhotoSpotActivity } from '../../utils/activityType';
import { hasReliableGeoDestination, isGoogleMapsUrl, resolveEntityMapUrl } from '../../utils/mapsHelper';
import AttivitaTicketsModal from '../modals/AttivitaTicketsModal';

const actionClass = 'inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 text-sm font-bold text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100';

export default function ActivityQuickActions({ activity, canSeeTickets, compact = false, onOpenTicketEditor }: { activity: Attivita; canSeeTickets: boolean; compact?: boolean; onOpenTicketEditor?: () => void }) {
  const [ticketsOpen, setTicketsOpen] = useState(false);
  if (isPhotoSpotActivity(activity)) return null;
  const tickets = (activity.attachments || []).filter(file => file.purpose !== 'photo' && file.dataUrl?.trim());
  const hasTickets = canSeeTickets && (Boolean(onOpenTicketEditor || activity.qrCode?.trim()) || tickets.length > 0);
  const mapLink = hasReliableGeoDestination(activity) || isGoogleMapsUrl(activity.link) ? resolveEntityMapUrl(activity) : '';
  const link = activity.link?.trim();
  const trail = isTrekkingActivity(activity) && link && /^https?:\/\//i.test(link) && link !== mapLink ? link : '';
  if (!hasTickets && !mapLink && !trail) return null;

  const actionStyle = compact ? "activity-editor-shortcut" : actionClass;
  return (
    <section aria-label="Apri al volo" data-testid="activity-quick-actions" className={compact ? "activity-editor-fast-links" : "space-y-1.5 rounded-xl border border-slate-200/80 bg-slate-50/70 p-2 dark:border-slate-700 dark:bg-slate-900/40"}>
      {!compact && <h3 className="text-sm font-extrabold text-slate-800 dark:text-slate-100">Apri al volo</h3>}
      <div className={compact ? "activity-editor-fast-links" : "flex flex-wrap gap-1.5"}>
        {hasTickets && <button type="button" className={actionStyle} onClick={onOpenTicketEditor ?? (() => setTicketsOpen(true))}>
          <Ticket size={16} aria-hidden="true" /> Biglietti e QR
        </button>}
        {mapLink && <a className={actionStyle} href={mapLink} target="_blank" rel="noopener noreferrer">
          <MapPin size={16} aria-hidden="true" /> Indicazioni
        </a>}
        {trail && <a className={actionStyle} href={trail} target="_blank" rel="noopener noreferrer">
          <Route size={16} aria-hidden="true" /> Traccia
        </a>}
      </div>
      {hasTickets && ticketsOpen && <AttivitaTicketsModal
        isOpen onClose={() => setTicketsOpen(false)} activity={{...activity, attachments:tickets}} readOnly
      />}
    </section>
  );
}
