/** Periods when usage counts for less than usual against the limits. */

import { elapsedActiveHoursBetween } from './cycle.ts';

export interface Promo {
  from: number;
  to: number;
  /** What a unit of usage counts for while it runs. */
  factor: number;
}

export const PROMOS: readonly Promo[] = [
  { from: Date.parse('2026-12-21T19:00:00Z'), to: Date.parse('2027-01-04T00:00:00Z'), factor: 0.5 },
];

/** What usage at `ts` counts for against the limits, 1 at the usual rate. */
export function usageWeight(ts: number): number {
  return PROMOS.find(p => ts >= p.from && ts < p.to)?.factor ?? 1;
}

/** The promotion running at `ts`, when there is one. */
export function promoAt(ts: number): Promo | null {
  return PROMOS.find(p => ts >= p.from && ts < p.to) ?? null;
}

/**
 * Waking hours between two moments, each counted at the rate usage had then. Steady
 * work moves the limits in proportion to this, not to the plain hours.
 */
export function limitHoursBetween(from: number, to: number): number {
  if (to <= from) return 0;
  let hours = elapsedActiveHoursBetween(new Date(from), new Date(to));
  for (const p of PROMOS) {
    const start = Math.max(from, p.from);
    const end = Math.min(to, p.to);
    if (end > start) hours -= (1 - p.factor) * elapsedActiveHoursBetween(new Date(start), new Date(end));
  }
  return hours;
}

/** The first moment `hours` of limitHoursBetween after `from`, or null when `until` comes first. */
export function addLimitHours(from: number, hours: number, until: number): number | null {
  if (hours <= 0) return from;
  if (limitHoursBetween(from, until) < hours) return null;
  let low = from;
  let high = until;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (limitHoursBetween(from, mid) >= hours - 1e-9) high = mid;
    else low = mid;
  }
  return high;
}
