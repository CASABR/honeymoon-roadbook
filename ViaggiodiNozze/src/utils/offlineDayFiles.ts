import type { TimelineItem, TransportAttachment, TravelDocument } from '../types';
import { attachmentAvailability, remoteAttachmentUrl } from './fileAttachment';

export type DayAttachment = TransportAttachment & { isChunked?: boolean; totalChunks?: number };
export interface OfflineDayFile {
  key: string;
  title: string;
  attachment?: DayAttachment;
  link?: string;
}

export function canFetchOfflineAttachment(file?: DayAttachment): file is DayAttachment {
  return Boolean(file?.isChunked && /^[A-Za-z0-9_.-]{1,128}$/.test(file.id)
    && Number.isInteger(file.totalChunks) && file.totalChunks! > 0 && file.totalChunks! <= 12);
}

export function collectOfflineDayFiles(timeline: Pick<TimelineItem, 'type' | 'title' | 'originalData'>[], documents: TravelDocument[]): OfflineDayFile[] {
  const sources = new Map<string, { title: string; data: { id: string; attachments?: DayAttachment[]; ticketUrl?: string } }>();
  for (const item of timeline) {
    const data = item.originalData;
    if (!data?.id || ['annullato', 'annullata', 'cancelled'].includes(data.status || data.stato)) continue;
    const key = item.type + ':' + data.id;
    if (!sources.has(key)) sources.set(key, { title: item.title, data });
  }
  for (const doc of documents) {
    const linked = sources.get(doc.linkedEntityType + ':' + doc.linkedEntityId);
    if (!linked || !doc.id) continue;
    sources.set('documento:' + doc.id, { title: doc.title || linked.title, data: { ...doc, ticketUrl: doc.driveUrl } });
  }
  const results: OfflineDayFile[] = [];
  for (const [source, { title, data }] of sources) {
    const links = new Set<string>();
    const inline = new Set<string>();
    for (const file of Array.isArray(data.attachments) ? data.attachments : []) {
      if (!file?.id || file.purpose === 'photo' || (file.type !== 'pdf' && file.type !== 'image')) continue;
      const link = remoteAttachmentUrl(file.dataUrl);
      if (link && links.has(link)) continue;
      if (link) links.add(link);
      if (attachmentAvailability(file.dataUrl) === 'offline') inline.add(file.dataUrl);
      results.push({ key: JSON.stringify([source, file.id, file.createdAt, file.size, file.totalChunks, link]),
        title, attachment: file, link });
    }
    const raw = typeof data.ticketUrl === 'string' ? data.ticketUrl.trim() : '';
    const link = remoteAttachmentUrl(raw);
    if (link && !links.has(link)) results.push({ key: JSON.stringify([source, 'link', link]), title, link });
    if (attachmentAvailability(raw) === 'offline' && !inline.has(raw)) {
      const type = raw.startsWith('data:image/') ? 'image' : 'pdf';
      results.push({ key: JSON.stringify([source, 'ticket']), title, attachment: {
        id: source + ':ticket', name: type === 'pdf' ? 'Biglietto salvato.pdf' : 'Biglietto salvato', type,
        dataUrl: raw, size: Math.floor(raw.length * 0.75), createdAt: '',
      } });
    }
  }
  return results;
}
