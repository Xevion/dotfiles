/** Everything the display and the hook derive from the event log, gathered in one read. */

import { elapsedActiveHoursBetween, getCycleStart } from './cycle.ts';
import {
  calibrate,
  DEFAULT_RATES,
  estimator,
  FABLE_SHARE_OF_WEEKLY,
  isFable,
  latestReset,
  observationOf,
  priceUsd,
  type Estimate,
  type Observation,
  type Rates,
  type Spend,
} from './estimate.ts';
import { heldResets } from './grants.ts';
import { asNumber, asObject, parseObject } from './json.ts';
import { averageRate, type Baseline } from './pace.ts';
import { plannedReset, type Demand } from './plan.ts';
import { usageWeight } from './promo.ts';
import { savedPlan, storedGrants } from './savedplan.ts';
import type { Reading, Store, UsageRow } from './store.ts';
import { DAY_MS, WEEK_MS } from './time.ts';

const CALIBRATION_WEEKS = 5;

export interface Picture {
  weekStart: number;
  resetAt: number;
  /** When the saved plan resets the limits, which is then what to use them up by. */
  plannedResetAt: number | null;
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
  const at = obs.findLast(o => o.resetsAt !== null)?.resetsAt ?? null;
  if (at === null || at > now) return at;
  return at + Math.ceil((now - at + 1) / WEEK_MS) * WEEK_MS;
}

export interface Week {
  obs: Observation[];
  weekStart: number;
  resetAt: number;
}

/** The week holding `now` with the readings from `since` on, or null when none names its reset. */
export function weekAt(store: Store, now: number, since: number = now - WEEK_MS - DAY_MS): Week | null {
  const obs = observationsFrom(store.readings(since));
  const resetAt = currentReset(obs, now);
  return resetAt === null ? null : { obs, weekStart: resetAt - WEEK_MS, resetAt };
}

/** Where a reset spent this week left a limit, or null when none was. */
export function baselineOf(obs: Observation[], weekStart: number): Baseline | null {
  const reset = latestReset(obs, weekStart);
  return reset ? { ts: reset.ts, percent: reset.precise ? reset.after : Math.max(0, reset.after - 0.5) } : null;
}

/** Logged usage as dollars that count against the limits. */
export function spendOf(rows: UsageRow[]): Spend[] {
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
  const perHour = averageRate(current.weekly, weekStart, baseline.weekly, now);
  if (perHour !== null && perHour > 0) {
    const spent = current.weekly - (baseline.weekly?.percent ?? 0);
    const fable = Math.max(0, current.fable - (baseline.fable?.percent ?? 0)) * FABLE_SHARE_OF_WEEKLY;
    return { perHour, fableShare: Math.min(1, fable / spent), basis: 'week' };
  }
  if (!typical || typical.weekly <= 0) return null;
  return {
    perHour: typical.weekly / elapsedActiveHoursBetween(new Date(weekStart - WEEK_MS), new Date(weekStart)),
    fableShare: Math.min(1, (typical.fable * FABLE_SHARE_OF_WEEKLY) / typical.weekly),
    basis: 'typical',
  };
}

function pictureOf(store: Store, now: number, { obs, weekStart, resetAt }: Week, rows: UsageRow[], { rates, typical }: Fit): Picture {
  const spend = spendOf(rows);
  const fableObs = obs.filter(o => o.fable !== null).map(o => ({ ...o, weekly: o.fable as number }));
  const baseline = { weekly: baselineOf(obs, weekStart), fable: baselineOf(fableObs, weekStart) };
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

  const estimateAt = estimator(obs, spend, rates, weekStart);
  const current = estimateAt(now);
  const dayTs = Math.max(getCycleStart(new Date(now)).getTime(), weekStart, baseline.weekly?.ts ?? 0);
  return {
    weekStart,
    resetAt,
    plannedResetAt: plannedResetAt(store, resetAt, now),
    estimate: current,
    dayStart: { ts: dayTs, estimate: estimateAt(dayTs) },
    baseline,
    shown: shown && shown.ts >= weekStart ? shown : null,
    spentSinceShown: sinceShown,
    opusShare: week > 0 ? opus / week : 0,
    demand: demandOf(current, baseline, weekStart, now, typical),
    typical,
  };
}

/** The picture at `now` from this week alone, at the rates last fitted. Cheap enough for the hook. */
export function loadPicture(store: Store, now: number, fit: Fit = storedFit(store)): Picture | null {
  const week = weekAt(store, now);
  return week && pictureOf(store, now, week, store.usageRows(week.weekStart), fit);
}

/** The picture at `now` with the rates fitted to the last weeks, which are then kept for loadPicture. */
export function fitPicture(store: Store, now: number): Picture | null {
  const since = now - CALIBRATION_WEEKS * WEEK_MS;
  const week = weekAt(store, now, since);
  if (!week) return null;
  const rows = store.usageRows(since);
  const rates = calibrate(week.obs, spendOf(rows));
  const fit = { rates, typical: typicalWeek(rows, rates, week.weekStart) };
  store.recordSnapshot('rates', JSON.stringify({ ...rates, typical: fit.typical }), now);
  return pictureOf(store, now, week, rows, fit);
}

/** What a full read works out for the callers that only read the current week. */
export interface Fit {
  rates: Rates;
  typical: TypicalWeek | null;
}

/** The last fit, or the default rates before there was one. */
export function storedFit(store: Store): Fit {
  const body = parseObject(store.latestSnapshot('rates')?.body);
  const nonFable = asNumber(body?.nonFable) ?? 0;
  const fable = asNumber(body?.fable) ?? 0;
  const typical = asObject(body?.typical);
  const typicalWeekly = asNumber(typical?.weekly) ?? 0;
  const typicalFable = asNumber(typical?.fable);
  return {
    rates: nonFable > 0 && fable > 0 ? { nonFable, fable } : DEFAULT_RATES,
    typical: typicalWeekly > 0 && typicalFable !== null && typicalFable >= 0 ? { weekly: typicalWeekly, fable: typicalFable } : null,
  };
}
