/** Everything the display and the hook derive from the event log, gathered in one read. */

import type { Trace } from './chart.ts';
import { elapsedActiveHoursBetween, getCycleStart } from './cycle.ts';
import {
  calibrate,
  estimate,
  isFable,
  latestReset,
  observationOf,
  priceUsd,
  type Estimate,
  type Observation,
  type Rates,
  type Spend,
} from './estimate.ts';
import { forecast, type Baseline } from './pace.ts';
import type { Reading, Store } from './store.ts';

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const CALIBRATION_WEEKS = 5;

export interface Picture {
  weekStart: number;
  resetAt: number;
  rates: Rates;
  estimate: Estimate;
  /** The estimate when today began: the later of the day's start, the week's, and a spent reset. */
  dayStart: { ts: number; estimate: Estimate };
  /** Set per limit when a reset was spent on it this week. */
  baseline: { weekly: Baseline | null; fable: Baseline | null };
  /** The latest reading of the limits from any source, and the dollars logged since. */
  shown: Observation | null;
  spentSinceShown: number;
  /** Opus's share of this week's priced spend, 0 to 1. */
  opusShare: number;
}

/** A reading held from firstSeen to lastSeen is two observations of the same value. */
export function observationsFrom(readings: Reading[]): Observation[] {
  const obs: Observation[] = [];
  for (const r of readings) {
    const o = observationOf(r.source, r.body);
    if (!o) continue;
    obs.push({ ts: r.firstSeen, ...o });
    if (r.lastSeen > r.firstSeen) obs.push({ ts: r.lastSeen, ...o });
  }
  return obs.sort((a, b) => a.ts - b.ts);
}

/** The reset that ends the week holding `now`, from the newest reading that names one. */
export function currentReset(obs: Observation[], now: number): number | null {
  for (let i = obs.length - 1; i >= 0; i--) {
    const at = obs[i].resetsAt;
    if (at === null) continue;
    return at > now ? at : at + Math.ceil((now - at + 1) / WEEK_MS) * WEEK_MS;
  }
  return null;
}

function baselineOf(obs: Observation[], weekStart: number): Baseline | null {
  const reset = latestReset(obs, weekStart);
  return reset ? { ts: reset.ts, percent: reset.precise ? reset.after : Math.max(0, reset.after - 0.5) } : null;
}

/**
 * Builds the picture at `now`. With `rates` given only the current week is read, which
 * keeps the hook cheap; without them the last weeks are read and the rates fitted.
 */
export function loadPicture(store: Store, now: number, rates?: Rates): Picture | null {
  const horizon = now - (rates ? WEEK_MS + DAY_MS : CALIBRATION_WEEKS * WEEK_MS);
  const obs = observationsFrom(store.readings(horizon));
  const resetAt = currentReset(obs, now);
  if (resetAt === null) return null;
  const weekStart = resetAt - WEEK_MS;

  const rows = store.usageRows(rates ? weekStart : horizon);
  const spend: Spend[] = rows.map(r => ({ ts: r.ts, usd: priceUsd(r), fable: isFable(r.model) }));
  const fitted = rates ?? calibrate(obs, spend);

  const fableObs = obs.filter(o => o.fable !== null).map(o => ({ ...o, weekly: o.fable as number }));
  const baseline = { weekly: baselineOf(obs, weekStart), fable: baselineOf(fableObs, weekStart) };

  const dayTs = Math.max(getCycleStart(new Date(now)).getTime(), weekStart, baseline.weekly?.ts ?? 0);
  const shown = obs.at(-1) ?? null;

  let week = 0;
  let opus = 0;
  let sinceShown = 0;
  rows.forEach((r, i) => {
    if (r.ts < weekStart) return;
    week += spend[i].usd;
    if (r.model.includes('opus')) opus += spend[i].usd;
    if (shown && r.ts > shown.ts) sinceShown += spend[i].usd;
  });

  return {
    weekStart,
    resetAt,
    rates: fitted,
    estimate: estimate(obs, spend, fitted, weekStart, now),
    dayStart: { ts: dayTs, estimate: estimate(obs, spend, fitted, weekStart, dayTs) },
    baseline,
    shown: shown && shown.ts >= weekStart ? shown : null,
    spentSinceShown: sinceShown,
    opusShare: week > 0 ? opus / week : 0,
  };
}

const TRACE_SAMPLES = 168;
// Below this many waking hours the pace so far says too little to project.
const FORECAST_MIN_HOURS = 8;

/** The estimate sampled across the week so far, with where it is heading. */
export function loadTrace(store: Store, now: number, rates: Rates): Trace | null {
  const obs = observationsFrom(store.readings(now - WEEK_MS - DAY_MS));
  const resetAt = currentReset(obs, now);
  if (resetAt === null) return null;
  const weekStart = resetAt - WEEK_MS;
  const spend: Spend[] = store.usageRows(weekStart).map(r => ({ ts: r.ts, usd: priceUsd(r), fable: isFable(r.model) }));
  const baseline = baselineOf(obs, weekStart);

  const step = WEEK_MS / TRACE_SAMPLES;
  const times: number[] = [];
  for (let t = weekStart; t < now; t += step) times.push(t);
  times.push(now);
  let floor = 0;
  const points = times.map(t => {
    // Usage only falls when a reset is spent, so earlier samples bound later ones.
    if (baseline && t >= baseline.ts && t - step < baseline.ts) floor = 0;
    floor = Math.max(floor, estimate(obs, spend, rates, weekStart, t).weekly);
    return { t, percent: floor };
  });

  const from = baseline ?? { ts: weekStart, percent: 0 };
  const hours = elapsedActiveHoursBetween(new Date(from.ts), new Date(now));
  const current = points[points.length - 1].percent;
  const ahead = hours >= FORECAST_MIN_HOURS ? forecast(current, (current - from.percent) / hours, new Date(now), new Date(resetAt)) : null;
  return {
    weekStart,
    resetAt,
    now,
    points,
    baseline,
    forecast: ahead && { landing: ahead.landing, exhaustAt: ahead.exhaustAt?.getTime() ?? null },
  };
}

/** The rates last fitted by a full read, for callers that only read the current week. */
export function storedRates(store: Store): Rates | undefined {
  const body = store.latestSnapshot('rates')?.body;
  if (!body) return undefined;
  try {
    const r = JSON.parse(body);
    return r.nonFable > 0 && r.fable > 0 ? { nonFable: r.nonFable, fable: r.fable } : undefined;
  } catch {
    return undefined;
  }
}
