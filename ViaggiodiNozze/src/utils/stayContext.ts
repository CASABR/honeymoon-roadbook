import type { Alloggio } from '../types';
/** A continuing overnight stay is not a new check-in. Also handle explicitly split nightly cards. */
export function isContinuingStay(stay: Pick<Alloggio, 'checkIn' | 'checkOut' | 'name'>, date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < stay.checkIn || date >= stay.checkOut) return false;
  if (date > stay.checkIn) return true;
  const night = /\(Notte\s+(\d+)\s*\/\s*(\d+)\)\s*$/i.exec(stay.name);
  return Boolean(night && Number(night[1]) > 1 && Number(night[1]) <= Number(night[2]));
}
