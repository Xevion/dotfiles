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
import { FABLE_SHARE_OF_WEEKLY, plannedReset, type Demand } from './plan.ts';
import { savedPlan, storedGrants } from './planstate.ts';
import { limitHoursBetween, usageWeight } from './promo.ts';
import type { Reading, Store, UsageRow } from './store.ts';
import { heldResets } from './web.ts';

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const CALIBRATION_WEEKS = 5;
// Below this many waking hours the week so far says too little about the rest of it.
const DEMAND_MIN_HOURS = 8;

export interface Picture {
  weekStart: number;
  resetAt: number;
  /** When the saved plan resets the limits, which is then what to use them up by. */
  plannedResetAt: number | null;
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
  /** How fast usage moves the limits at the usual rate; null with too little to judge by. */
  demand: Demand | null;
  typical: TypicalWeek | null;
}

/** The median of the last full weeks, at the usual rate. */
export interface TypicalWeek {
  /** Points of the weekly limit. */
  weekly: number;
  /** Percent of the Fable limit. */
  fable: number;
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

/** Logged usage as dollars that count against the limits. */
function spendOf(rows: UsageRow[]): Spend[] {
  return rows.map(r => ({ ts: r.ts, usd: priceUsd(r) * usageWeight(r.ts), fable: isFable(r.model) }));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Weeks of unlogged usage are left out rather than counted as idle. */
function typicalWeek(rows: UsageRow[], rates: Rates, weekStart: number): TypicalWeek | null {
  const weeks = Array.from({ length: CALIBRATION_WEEKS - 1 }, () => ({ weekly: 0, fable: 0 }));
  for (const r of rows) {
    const week = weeks[Math.ceil((weekStart - r.ts) / WEEK_MS) - 1];
    if (!week) continue;
    const fable = isFable(r.model);
    const points = priceUsd(r) * (fable ? rates.fable : rates.nonFable);
    week.weekly += points;
    if (fable) week.fable += points / FABLE_SHARE_OF_WEEKLY;
  }
  const used = weeks.filter(w => w.weekly > 0);
  if (used.length === 0) return null;
  return { weekly: median(used.map(w => w.weekly)), fable: median(used.map(w => w.fable)) };
}

function plannedResetAt(store: Store, resetAt: number, now: number): number | null {
  const grants = storedGrants(store);
  const plan = savedPlan(store, grants, now);
  return plan && plannedReset(plan.strategy, heldResets(grants, 'full', now), resetAt);
}

function demandOf(current: Estimate, baseline: Picture['baseline'], weekStart: number, now: number, typical: TypicalWeek | null): Demand | null {
  const from = baseline.weekly ?? { ts: weekStart, percent: 0 };
  const hours = limitHoursBetween(from.ts, now);
  const spent = current.weekly - from.percent;
  if (elapsedActiveHoursBetween(new Date(from.ts), new Date(now)) >= DEMAND_MIN_HOURS && spent > 0) {
    const fable = Math.max(0, current.fable - (baseline.fable?.percent ?? 0)) * FABLE_SHARE_OF_WEEKLY;
    return { perHour: spent / hours, fableShare: Math.min(1, fable / spent), basis: 'week' };
  }
  if (!typical || typical.weekly <= 0) return null;
  return {
    perHour: typical.weekly / elapsedActiveHoursBetween(new Date(weekStart - WEEK_MS), new Date(weekStart)),
    fableShare: Math.min(1, (typical.fable * FABLE_SHARE_OF_WEEKLY) / typical.weekly),
    basis: 'typical',
  };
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
  const spend = spendOf(rows);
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

  const current = estimate(obs, spend, fitted, weekStart, now);
  const typical = rates ? storedTypical(store) : typicalWeek(rows, fitted, weekStart);
  return {
    weekStart,
    resetAt,
    plannedResetAt: plannedResetAt(store, resetAt, now),
    rates: fitted,
    estimate: current,
    dayStart: { ts: dayTs, estimate: estimate(obs, spend, fitted, weekStart, dayTs) },
    baseline,
    shown: shown && shown.ts >= weekStart ? shown : null,
    spentSinceShown: sinceShown,
    opusShare: week > 0 ? opus / week : 0,
    demand: demandOf(current, baseline, weekStart, now, typical),
    typical,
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
  const spend = spendOf(store.usageRows(weekStart));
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
  const hours = limitHoursBetween(from.ts, now);
  const current = points[points.length - 1].percent;
  const ahead = elapsedActiveHoursBetween(new Date(from.ts), new Date(now)) >= FORECAST_MIN_HOURS ? forecast(current, (current - from.percent) / hours, new Date(now), new Date(resetAt)) : null;
  return {
    weekStart,
    resetAt,
    now,
    points,
    baseline,
    forecast: ahead && { landing: ahead.landing, exhaustAt: ahead.exhaustAt?.getTime() ?? null },
  };
}

/** Keeps what a full read worked out, for callers that only read the current week. */
export function storeFit(store: Store, picture: Picture, now: number): void {
  store.recordSnapshot('rates', JSON.stringify({ ...picture.rates, typical: picture.typical }), now);
}

function storedTypical(store: Store): TypicalWeek | null {
  try {
    const t = JSON.parse(store.latestSnapshot('rates')?.body ?? 'null')?.typical;
    return t && t.weekly > 0 && t.fable >= 0 ? { weekly: t.weekly, fable: t.fable } : null;
  } catch {
    return null;
  }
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
