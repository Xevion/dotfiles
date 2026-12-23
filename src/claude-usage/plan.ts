/** What each way of spending the held limit resets would do to the rest of the week. */

import { elapsedActiveHoursBetween } from './cycle.ts';
import { FABLE_SHARE_OF_WEEKLY } from './estimate.ts';
import { limitHoursBetween } from './promo.ts';
import { DAY_MS, HOUR_MS, WEEK_MS } from './time.ts';

export const STRATEGIES = ['hold', 'now', 'fable-first', 'skip'] as const;
export type Strategy = (typeof STRATEGIES)[number];

export const STRATEGY_LABELS: Record<Strategy, string> = {
  hold: 'Hold for the limit',
  now: 'Reset now',
  'fable-first': 'Fable reset first',
  skip: 'Skip it',
};

/** Usage expected from here on, in points of the weekly limit at the usual rate. */
export interface Demand {
  perHour: number;
  /** The part of those points spent on Fable, 0 to 1. */
  fableShare: number;
  /** Whether it was measured on this week or on the weeks before it. */
  basis: 'week' | 'typical';
}

export interface FullReset {
  id: string;
  expiresAt: number | null;
}

export interface PlanInput {
  now: number;
  resetAt: number;
  weekly: number;
  /** Percent of the Fable limit. */
  fable: number;
  demand: Demand;
  full: FullReset | null;
  fableResets: number;
}

export type ResetKind = 'full' | 'fable';

export interface Fire {
  ts: number;
  kind: ResetKind;
  /** Weekly points given back. */
  returned: number;
}

export interface Outcome {
  strategy: Strategy;
  fires: Fire[];
  /** The weekly percent when the week ends. */
  landing: number;
  /** Weekly points spent between now and then. */
  used: number;
  /** Waking hours with the weekly limit reached and no reset to spend. */
  lockedHours: number;
  /** When Fable runs out for the week with no reset left for it in this plan. */
  fableOutAt: number | null;
  path: { t: number; percent: number }[];
}

// A reset is spent by hand on claude.ai, so the plan keeps clear of the expiry itself.
const HOLD_MARGIN_MS = 2 * HOUR_MS;
const STEP_MS = HOUR_MS / 4;
const FULL = 100 - 1e-6;

/** The latest moment a held full reset should be spent. */
export function holdUntil(full: FullReset, resetAt: number): number {
  return Math.min(full.expiresAt ?? resetAt, resetAt) - HOLD_MARGIN_MS;
}

/** When a plan has the weekly limit used up and reset, or null when it runs to the end of the week. */
export function plannedReset(strategy: Strategy, full: FullReset | null, resetAt: number): number | null {
  return full && (strategy === 'hold' || strategy === 'fable-first') ? holdUntil(full, resetAt) : null;
}

/** The strategies that mean something for what is held. */
export function availableStrategies(full: FullReset | null, fableResets: number): Strategy[] {
  const needs: Record<Strategy, boolean> = {
    hold: full !== null,
    now: full !== null,
    'fable-first': fableResets > 0,
    skip: full !== null || fableResets > 0,
  };
  return STRATEGIES.filter(s => needs[s]);
}

export function simulate(strategy: Strategy, input: PlanInput): Outcome {
  const { now, resetAt, demand, full } = input;
  let { weekly, fable } = input;
  let fullLeft = full !== null && strategy !== 'skip';
  let fableLeft = strategy === 'fable-first' && input.fableResets > 0;
  let used = 0;
  let lockedHours = 0;
  let fableOutAt: number | null = null;
  const fires: Fire[] = [];
  const path = [{ t: now, percent: weekly }];

  const fire = (ts: number, kind: ResetKind) => {
    const returned = kind === 'full' ? weekly : Math.min(weekly, fable * FABLE_SHARE_OF_WEEKLY);
    fires.push({ ts, kind, returned });
    weekly -= returned;
    fable = 0;
    fableOutAt = null;
    path.push({ t: ts, percent: weekly });
  };

  const target = full ? holdUntil(full, resetAt) : resetAt;
  let end = now;
  for (let t = now; t < resetAt; t = end) {
    if (fullLeft && full && (strategy === 'now' || weekly >= FULL || t >= target)) {
      fire(t, 'full');
      fullLeft = false;
    } else if (fableLeft && fable >= FULL) {
      fire(t, 'fable');
      fableLeft = false;
    }

    end = Math.min(t + STEP_MS, t < target ? target : resetAt, resetAt);
    const wanted = demand.perHour * limitHoursBetween(t, end);
    const got = Math.min(wanted, Math.max(0, 100 - weekly));
    // Work Fable has no room for is taken to move to another model.
    fable = Math.min(100, fable + (got * demand.fableShare) / FABLE_SHARE_OF_WEEKLY);
    if (fable >= FULL && fableOutAt === null) fableOutAt = end;
    weekly += got;
    used += got;
    if (wanted > 0) lockedHours += elapsedActiveHoursBetween(new Date(t), new Date(end)) * (1 - got / wanted);
    path.push({ t: end, percent: weekly });
  }
  return { strategy, fires, landing: weekly, used, lockedHours, fableOutAt, path };
}

const SAME_USE = 1;

/** The plan that gets the most use out of the week, then spares Fable resets, then ends it lowest. */
export function recommend(outcomes: Outcome[]): Strategy | null {
  const most = Math.max(...outcomes.map(o => o.used));
  const fableSpent = (o: Outcome) => o.fires.filter(f => f.kind === 'fable').length;
  const [best] = outcomes
    .filter(o => o.used >= most - SAME_USE)
    .sort((a, b) => fableSpent(a) - fableSpent(b) || a.landing - b.landing);
  return best?.strategy ?? null;
}

export interface SavedPlan {
  strategy: Strategy;
  note: string;
  savedAt: number;
  /** The full reset the plan is about, or null when none was held. */
  grantId: string | null;
}

// Room to go and spend it before being reminded of a plan to do so at once.
const NOW_GRACE_MS = 10 * 60_000;
const NEAR_FULL = 99;
const EXPIRY_NOTICE_MS = 3 * HOUR_MS;

export interface DueInput {
  now: number;
  resetAt: number;
  weekly: number;
  fable: number;
  full: FullReset | null;
  fableResets: number;
}

/** The reset a saved plan says to spend at this moment. */
export function dueReset(plan: SavedPlan, d: DueInput): ResetKind | null {
  if (plan.strategy === 'skip') return null;
  if (d.full) {
    if (plan.strategy === 'now') return d.now - plan.savedAt >= NOW_GRACE_MS ? 'full' : null;
    if (d.weekly >= NEAR_FULL || d.now >= holdUntil(d.full, d.resetAt)) return 'full';
  }
  if (plan.strategy === 'fable-first' && d.fableResets > 0 && d.fable >= NEAR_FULL) return 'fable';
  return null;
}

/** Whether a full reset is about to lapse without a plan to let it. */
export function expiring(plan: SavedPlan | null, full: FullReset | null, now: number): boolean {
  if (!full || full.expiresAt === null || plan?.strategy === 'skip') return false;
  return now < full.expiresAt && full.expiresAt - now <= EXPIRY_NOTICE_MS;
}

export interface FableSchedule {
  /** Starts of the weeks to spend one reset in each. */
  weeks: number[];
  /** Whether a usual week uses Fable up; if not, `weeks` are the last chances. */
  fills: boolean;
}

const FILLS_AT = 90;
// A week cut short by the expiry has no room to use Fable up.
const WEEK_WORTH_USING_MS = 3 * DAY_MS;

/**
 * Weeks to spend the held Fable resets in. A reset gives back what Fable used, so it
 * wants weeks at the usual rate where Fable runs out; the first of those leave slack
 * before the expiry. With no such weeks, the last ones before it are the backstop.
 */
export function fableSchedule(resets: number, expiresAt: number, resetAt: number, usualRateFrom: number, typicalFable: number): FableSchedule {
  const starts: number[] = [];
  for (let at = resetAt; at + WEEK_WORTH_USING_MS <= expiresAt; at += WEEK_MS) starts.push(at);
  const fills = typicalFable >= FILLS_AT;
  const usual = starts.filter(at => at >= usualRateFrom);
  const pool = usual.length >= resets ? usual : starts;
  return { weeks: resets <= 0 ? [] : fills ? pool.slice(0, resets) : pool.slice(-resets), fills };
}
