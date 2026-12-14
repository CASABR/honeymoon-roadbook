export interface DailyPaidRow {
  id: string;
  title: string;
  editable?: boolean;
  /** Amount actually recorded as paid, in EUR (not the planned/remaining cost). */
  paidAmount: number;
  /** Local payment calendar date, YYYY-MM-DD. Never infer from itinerary dates. */
  paymentDay?: string;
  estimated?: boolean;
  originalAmountLabel?: string;
  categoryLabel?: string;
}

export interface DailyPaidGroup {
  day: string;
  rows: readonly DailyPaidRow[];
  paidCents: number;
  cumulativeCents: number;
  hasEstimated: boolean;
  cumulativeHasEstimated: boolean;
}

export interface DailyPaidTimelineModel {
  groups: DailyPaidGroup[];
  datedPaidCents: number;
  undated: {
    rows: readonly DailyPaidRow[];
    paidCents: number;
    hasEstimated: boolean;
  };
}

function paymentDayOrUndefined(value?: string): string | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : undefined;
}

export function positivePaidCents(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  // Round each ledger amount once before adding it, including half-cent values
  // whose decimal representation becomes a fractional binary ULP.
  const scaled = amount * 100;
  const cents = Math.round(scaled + Number.EPSILON * scaled);
  return Number.isSafeInteger(cents) && cents > 0 ? cents : 0;
}

export function buildDailyPaidTimeline(rows: readonly DailyPaidRow[]): DailyPaidTimelineModel {
  type Bucket = { rows: DailyPaidRow[]; paidCents: number; hasEstimated: boolean };
  const buckets = new Map<string, Bucket>();
  const undated: Bucket = { rows: [], paidCents: 0, hasEstimated: false };

  for (const row of rows) {
    const cents = positivePaidCents(row.paidAmount);
    if (!cents) continue;
    const day = paymentDayOrUndefined(row.paymentDay);
    const bucket = day ? (buckets.get(day) ?? { rows: [], paidCents: 0, hasEstimated: false }) : undated;
    bucket.rows.push(row);
    bucket.paidCents += cents;
    bucket.hasEstimated ||= Boolean(row.estimated);
    if (day && !buckets.has(day)) buckets.set(day, bucket);
  }

  let cumulativeCents = 0;
  let cumulativeHasEstimated = false;
  const groups = [...buckets.keys()].sort().map(day => {
    const bucket = buckets.get(day)!;
    cumulativeCents += bucket.paidCents;
    cumulativeHasEstimated ||= bucket.hasEstimated;
    return { day, ...bucket, cumulativeCents, cumulativeHasEstimated };
  }).reverse();

  return { groups, datedPaidCents: cumulativeCents, undated };
}
