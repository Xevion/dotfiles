import { DAY_MS } from './time.ts';

// Active hours model: 9 AM to 2 AM active, 2 AM to 9 AM sleep
export const SLEEP_START_HOUR = 2;
export const WAKE_HOUR = 9;
export const SLEEP_HOURS_PER_DAY = WAKE_HOUR - SLEEP_START_HOUR;
export const ACTIVE_HOURS_PER_DAY = 24 - SLEEP_HOURS_PER_DAY;

/**
 * Compute the offset (in fractional hours) into the current day-cycle.
 * A "cycle" runs from SLEEP_START_HOUR (2 AM) to the next SLEEP_START_HOUR.
 * Offset 0 = exactly 2:00 AM, offset 7 = 9:00 AM, offset 24 = next 2:00 AM.
 */
export function offsetInCycle(t: Date): number {
  const hours = t.getHours() + t.getMinutes() / 60 + t.getSeconds() / 3600;
  if (hours >= SLEEP_START_HOUR) return hours - SLEEP_START_HOUR;
  return hours + (24 - SLEEP_START_HOUR);
}

/** Compute the start of the current day-cycle (the most recent 2:00 AM). */
export function getCycleStart(t: Date): Date {
  const result = new Date(t);
  if (t.getHours() < SLEEP_START_HOUR) result.setDate(result.getDate() - 1);
  result.setHours(SLEEP_START_HOUR, 0, 0, 0);
  return result;
}

/**
 * Compute active hours within a partial cycle given the offset from cycle start.
 * Sleep occupies offsets [0, SLEEP_HOURS_PER_DAY), active occupies [SLEEP_HOURS_PER_DAY, 24).
 * Returns a value in [0, ACTIVE_HOURS_PER_DAY].
 */
export function activeHoursInPartialCycle(offsetHours: number): number {
  if (offsetHours <= SLEEP_HOURS_PER_DAY) return 0;
  return Math.min(offsetHours - SLEEP_HOURS_PER_DAY, ACTIVE_HOURS_PER_DAY);
}

/**
 * Compute total elapsed active hours between two timestamps.
 * Uses a cycle-based model (2 AM to 2 AM) that is continuous and monotonically
 * increasing. During sleep hours (2 AM - 9 AM), the value is flat.
 * During active hours (9 AM - 2 AM), it increases linearly.
 */
export function elapsedActiveHoursBetween(start: Date, end: Date): number {
  const completeCycles = cycleDaysBetween(start, end);
  const startActiveInCycle = activeHoursInPartialCycle(offsetInCycle(start));
  const endActiveInCycle = activeHoursInPartialCycle(offsetInCycle(end));
  return completeCycles * ACTIVE_HOURS_PER_DAY + endActiveInCycle - startActiveInCycle;
}

/** Whole day-cycles from the one holding `start` to the one holding `end`. */
export function cycleDaysBetween(start: Date, end: Date): number {
  return Math.round((getCycleStart(end).getTime() - getCycleStart(start).getTime()) / DAY_MS);
}
