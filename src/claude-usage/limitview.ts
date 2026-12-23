/** What the displays say about one limit, worked out once and drawn by each in its own way. */

import { elapsedActiveHoursBetween } from './cycle.ts';
import { dailyEnvelope, expectedPercent, type Baseline, type Envelope } from './pace.ts';
import type { Picture } from './picture.ts';
import { HOUR_MS, WEEK_MS } from './time.ts';
import type { DisplayWindow } from './windows.ts';

/** A limit against an even spend; hours are waking hours for a weekly limit. */
export interface Pace {
  /** Where an even spend would stand. */
  expected: number;
  /** Percent minus expected. */
  diff: number;
  /** %/hour still available to land on 100% at the reset aimed for */
  budgetRate: number;
  /** %/hour used on average since the period started */
  avgRate: number;
  /** Hours left until the reset aimed for */
  remainingHours: number;
}

function paceOf(percent: number, expected: number, spent: number, elapsedHours: number, remainingHours: number): Pace {
  return {
    expected,
    diff: percent - expected,
    budgetRate: remainingHours > 0 ? (100 - percent) / remainingHours : 0,
    avgRate: elapsedHours > 0 ? spent / elapsedHours : 0,
    remainingHours,
  };
}

const SESSION_HOURS = 5;

function sessionPace(percent: number, resetsAt: number, now: number): Pace {
  const remaining = (resetsAt - now) / HOUR_MS;
  const elapsed = SESSION_HOURS - remaining;
  return paceOf(percent, (elapsed / SESSION_HOURS) * 100, percent, elapsed, remaining);
}

/**
 * Pace of a weekly limit. A baseline, left by a limit reset spent this week, restarts
 * both the plan and the average from that point. A planned reset is when to be at 100
 * instead of the end of the week.
 */
export function weeklyPace(percent: number, resetsAt: number, now: number, baseline: Baseline | null = null, plannedResetAt: number | null = null): Pace {
  const at = new Date(now);
  const start = new Date(resetsAt - WEEK_MS);
  const target = new Date(plannedResetAt ?? resetsAt);
  return paceOf(
    percent,
    expectedPercent(start, target, at, baseline),
    percent - (baseline?.percent ?? 0),
    elapsedActiveHoursBetween(baseline ? new Date(baseline.ts) : start, at),
    elapsedActiveHoursBetween(at, target),
  );
}

const SAME_RESET_MS = 60_000;

/** The picture, when it describes the same week this window does. */
export function pictureFor(w: DisplayWindow, picture: Picture | null): Picture | null {
  if (!picture || !w.scope || w.resetsAt === null) return null;
  return Math.abs(picture.resetAt - w.resetsAt) < SAME_RESET_MS ? picture : null;
}

export interface LimitView {
  window: DisplayWindow;
  percent: number;
  /** The percent is a local estimate, not the number the server showed. */
  estimated: boolean;
  /** Null for a limit of unknown length or without a reset time. */
  pace: Pace | null;
  /** Points left at the reset are lost, so being under pace is the side to warn about. */
  useUp: boolean;
  /** Today's spend against its share of the week. */
  today: Envelope | null;
}

export function limitView(window: DisplayWindow, picture: Picture | null, now: number): LimitView {
  const { kind, scope, resetsAt } = window;
  const p = pictureFor(window, picture);
  const percent = p && scope ? p.estimate[scope] : window.percent;
  const view: LimitView = { window, percent, estimated: p !== null, pace: null, useUp: false, today: null };
  if (kind === null || resetsAt === null) return view;
  if (kind === '5h') return { ...view, pace: sessionPace(percent, resetsAt, now) };
  if (!p || !scope) return { ...view, pace: weeklyPace(percent, resetsAt, now) };

  view.pace = weeklyPace(percent, resetsAt, now, p.baseline[scope], p.plannedResetAt);
  if (scope === 'weekly') {
    view.useUp = p.plannedResetAt !== null;
    view.today = dailyEnvelope(p.dayStart.estimate.weekly, percent, new Date(p.dayStart.ts), new Date(p.plannedResetAt ?? p.resetAt));
  }
  return view;
}

/** "today 3.1 of 14.2", or empty when it is not estimated. */
export function todayText({ today }: LimitView): string {
  return today ? `today ${today.used.toFixed(1)} of ${today.allowance.toFixed(1)}` : '';
}

/** How the distance from the pace is colored. */
export function paceDiffForColor({ pace, useUp }: LimitView): number {
  return pace ? (useUp ? -pace.diff : pace.diff) : 0;
}
