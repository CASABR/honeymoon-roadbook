/** Booking references identify reservations, not individual flight segments.
 * Never merge merely because a PNR repeats, or a title is a substring. */
export const normalizeImportField = (value: unknown): string =>
  String(value ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');

type Row = Record<string, any>;
const equal = (a: unknown, b: unknown) => Boolean(normalizeImportField(a)) && normalizeImportField(a) === normalizeImportField(b);
const compatible = (a: unknown, b: unknown) => !normalizeImportField(a) || !normalizeImportField(b) || equal(a,b);
const dateOf = (type: string, row: Row) => type === 'alloggio' ? row.checkIn : row.date || row.data;
const timeOf = (type: string, row: Row) => type === 'trasporto' ? row.departureTime :
  type === 'alloggio' ? row.checkInTime : row.time || row.orario;
const titleOf = (type: string,row: Row) => type === 'trasporto'
  ? normalizeImportField(row.departureLocation) + ' → ' + normalizeImportField(row.arrivalLocation)
  : row.name || row.title || row.titolo || row.nome;
const codeOf = (row: Row) => { const code = String(row.bookingCode || row.qrCode || '').trim();return code.length <= 128 && !/^(data:|https?:)/i.test(code) ? code : ''; };

export function importEntityDedupKey(entity: Row): string {
  const type = String(entity.type || '');
  return JSON.stringify([type, normalizeImportField(codeOf(entity)), normalizeImportField(dateOf(type,entity)),
    normalizeImportField(titleOf(type,entity)),normalizeImportField(timeOf(type,entity)),normalizeImportField(entity.arrivalDate)]);
}
export function hasImportIdentity(entity: Row): boolean {
  const type = String(entity.type || '');
  const date = String(dateOf(type,entity) || '');
  if (!['alloggio','attivita','tappa','trasporto','ristorante','shopping'].includes(type) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const timestamp = Date.parse(date+'T00:00:00Z');
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0,10) !== date) return false;
  return type === 'trasporto' ? !!normalizeImportField(entity.departureLocation) && !!normalizeImportField(entity.arrivalLocation)
    : !!normalizeImportField(titleOf(type,entity));
}

export function matchingImportRecords<T extends Row>(entity: Row, rows: T[]): T[] {
  if (!hasImportIdentity(entity)) return [];
  const type = String(entity.type);
  return rows.filter(row => {
    if (!equal(dateOf(type,entity),dateOf(type,row)) || !compatible(codeOf(entity),codeOf(row))) return false;
    if (type === 'trasporto') {
      return equal(entity.departureLocation,row.departureLocation) && equal(entity.arrivalLocation,row.arrivalLocation) &&
        compatible(entity.tipoTrasporto,row.type) && compatible(timeOf(type,entity), timeOf(type,row));
    }
    // Some supplied reservation times can be check-in estimates. Date and
    // exact name are still required, plus time when both sides have one.
    return equal(titleOf(type,entity),titleOf(type,row)) &&
      (type === 'alloggio' || compatible(timeOf(type,entity),timeOf(type,row)));
  });
}
