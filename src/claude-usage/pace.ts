import {
  ACTIVE_HOURS_PER_DAY,
  activeHoursInPartialCycle,
  elapsedActiveHoursBetween,
  getCycleStart,
  offsetInCycle,
  SLEEP_HOURS_PER_DAY,
} from './cycle.ts';

const HOUR_MS = 3_600_000;

/** The moment `hours` of waking time after `from`; sleep is skipped. */
export function addActiveHours(from: Date, hours: number): Date {
  if (hours <= 0) return new Date(from);
  let cycle = getCycleStart(from);
  let left = hours + activeHoursInPartialCycle(offsetInCycle(from));
  while (left > ACTIVE_HOURS_PER_DAY) {
    left -= ACTIVE_HOURS_PER_DAY;
    cycle = new Date(cycle.getFullYear(), cycle.getMonth(), cycle.getDate() + 1, cycle.getHours());
  }
  return new Date(cycle.getTime() + (SLEEP_HOURS_PER_DAY + left) * HOUR_MS);
}

export interface Baseline {
  ts: number;
  percent: number;
}

/**
 * Where an even spend over waking hours would stand at `now`. A baseline is the point a
 * spent limit reset left behind: the plan restarts there and still ends the week at 100,
 * so a deliberate mid-week reset does not read as being behind.
 */
export function expectedPercent(periodStart: Date, reset: Date, now: Date, baseline: Baseline | null = null): number {
  const from = baseline ? new Date(baseline.ts) : periodStart;
  const floor = baseline ? baseline.percent : 0;
  const total = elapsedActiveHoursBetween(from, reset);
  if (total <= 0) return 100;
  const done = Math.min(total, Math.max(0, elapsedActiveHoursBetween(from, now)));
  return floor + (100 - floor) * (done / total);
}

export interface Envelope {
  allowance: number;
  used: number;
}

/**
 * Today's share of what was left when the day began, by waking hours, so the target
 * holds still all day. `dayStart` may be later than the cycle start: a week or a spent
 * reset that began mid-day starts the day there.
 */
export function dailyEnvelope(atDayStart: number, current: number, dayStart: Date, reset: Date): Envelope {
  const cycle = getCycleStart(dayStart);
  const nextCycle = new Date(cycle.getFullYear(), cycle.getMonth(), cycle.getDate() + 1, cycle.getHours());
  const dayEnd = nextCycle.getTime() < reset.getTime() ? nextCycle : reset;
  const hoursLeft = elapsedActiveHoursBetween(dayStart, reset);
  const share = hoursLeft > 0 ? elapsedActiveHoursBetween(dayStart, dayEnd) / hoursLeft : 1;
  return { allowance: Math.max(0, 100 - atDayStart) * share, used: current - atDayStart };
}

const TOLERANCE_EARLY = 10;
const TOLERANCE_LATE = 3;

/** How far from the plan still counts as on plan: wide early in the week, narrow late. */
export function tolerance(fractionElapsed: number): number {
  const f = Math.min(1, Math.max(0, fractionElapsed));
  return TOLERANCE_EARLY + (TOLERANCE_LATE - TOLERANCE_EARLY) * f;
}

export interface Forecast {
  /** When the limit is hit at this rate, or null when the reset comes first. */
  exhaustAt: Date | null;
  /** The percent the week ends on at this rate, capped at 100. */
  landing: number;
}

export function forecast(current: number, ratePerActiveHour: number, now: Date, reset: Date): Forecast {
  const hoursLeft = Math.max(0, elapsedActiveHoursBetween(now, reset));
  const landing = Math.min(100, current + ratePerActiveHour * hoursLeft);
  if (ratePerActiveHour <= 0 || current >= 100) return { exhaustAt: current >= 100 ? new Date(now) : null, landing };
  const hoursToLimit = (100 - current) / ratePerActiveHour;
  return { exhaustAt: hoursToLimit < hoursLeft ? addActiveHours(now, hoursToLimit) : null, landing };
}

const FETCH_MIN_AGE_MS = 3 * 60_000;
const FETCH_MAX_AGE_MS = 30 * 60_000;
const NEAR_LIMIT = 95;

export interface FetchInput {
  /** Since the last reading of the limits from any source. */
  ageMs: number;
  /** The whole percent that reading showed, or null when there has never been one. */
  shown: number | null;
  estimate: number;
  /** Dollars logged since that reading. */
  spentSince: number;
}

/** Whether a background reading is worth a request: only when it should show something new. */
export function shouldFetch({ ageMs, shown, estimate, spentSince }: FetchInput): boolean {
  if (shown === null) return true;
  if (ageMs < FETCH_MIN_AGE_MS || spentSince <= 0) return false;
  if (estimate > shown) return true;
  if (shown >= NEAR_LIMIT) return true;
  return ageMs >= FETCH_MAX_AGE_MS;
}

const FABLE_SHARE_OF_WEEKLY = 0.5;
const RESET_WORTH_NAMING = 25;
const RESET_WORTH_NAMING_ABUNDANT = 10;
// Below this the Fable limit has barely been touched and a reset is not on the table.
const FABLE_IN_USE = 10;
// Past this share of the remaining week, getting more out of a reset means using Fable for nearly everything.
const FABLE_SHARE_TOO_MUCH = 0.7;

export interface ResetInput {
  weekly: number;
  fable: number;
  resetsLeft: number;
  /** Weekly windows left before the held resets expire. */
  weeksLeft: number;
}

/**
 * What spending a Fable reset would give back. A reset returns the weekly points Fable
 * used, so its ceiling this week is set by how far Fable can still climb before the
 * weekly limit ends the week, and reaching that ceiling costs Fable-heavy usage.
 */
export function resetNote({ weekly, fable, resetsLeft, weeksLeft }: ResetInput): string | null {
  if (resetsLeft <= 0) return null;
  const returned = Math.min(weekly, fable * FABLE_SHARE_OF_WEEKLY);
  const room = Math.max(0, 100 - weekly);
  const reachable = Math.min(100, fable + room / FABLE_SHARE_OF_WEEKLY);
  const most = reachable * FABLE_SHARE_OF_WEEKLY;
  const fableShare = room > 0 ? ((reachable - fable) * FABLE_SHARE_OF_WEEKLY) / room : 0;
  const abundant = resetsLeft >= weeksLeft;
  const worth = abundant ? RESET_WORTH_NAMING_ABUNDANT : RESET_WORTH_NAMING;
  const pct = (n: number) => Math.round(n * 100) + '%';

  if (returned < worth) {
    if (fable < FABLE_IN_USE) return null;
    if (most < worth) return `not worth one this week: at most ${Math.round(most)} pts back`;
    return `returns ${Math.round(returned)} pts now, ${Math.round(most)} only if ${pct(fableShare)} of the rest is Fable`;
  }

  const head = `now returns ${Math.round(returned)} pts (${Math.round(weekly)}% -> ${Math.round(weekly - returned)}%)`;
  if (fable >= 99) return `${head}, full value`;
  if (abundant) return `${head}, use one each week or lose it`;
  if (fableShare > FABLE_SHARE_TOO_MUCH) return `${head}, more only by spending the rest on Fable`;
  return `${head}, up to ${Math.round(most)} if ${pct(fableShare)} of the rest is Fable`;
}

const OPUS_SHARE_WORTH_NAMING = 0.4;
// Sonnet costs half of Opus per token.
const SONNET_COST_OF_OPUS = 0.5;

export interface CorrectionInput {
  /** Estimate minus plan, in points. */
  delta: number;
  tolerance: number;
  budgetRate: number;
  avgRate: number;
  /** When the limit runs out at the current pace, already formatted; null when it does not. */
  exhaustLabel: string | null;
  /** Opus's share of this week's priced spend, 0 to 1. */
  opusShare: number;
  /** Active hours of average use the slack is worth, when behind. */
  slackHours: number;
}

/** One line on how to get back to the plan, or null while inside the tolerance. */
export function correction(c: CorrectionInput): string | null {
  if (Math.abs(c.delta) <= c.tolerance) return null;
  if (c.delta < 0) {
    return `${(-c.delta).toFixed(1)} of slack, about ${Math.round(c.slackHours)} active hours at your average`;
  }

  const parts: string[] = [];
  if (c.exhaustLabel) parts.push(`out ${c.exhaustLabel} at this pace`);
  if (c.avgRate > 0 && c.budgetRate < c.avgRate) {
    parts.push(`${Math.round((c.budgetRate / c.avgRate) * 100)}% of your average lasts the week`);
  }
  if (c.opusShare >= OPUS_SHARE_WORTH_NAMING) {
    const stretch = 1 / (1 - c.opusShare * 0.5 * (1 - SONNET_COST_OF_OPUS));
    parts.push(`Opus is ${Math.round(c.opusShare * 100)}% of spend, half of it on Sonnet stretches the rest ${stretch.toFixed(2)}x`);
  }
  return `${c.delta.toFixed(1)} ahead${parts.length ? ': ' + parts.join('; ') : ''}`;
}
