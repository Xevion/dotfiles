/** The line of advice under the limits. */

import { elapsedActiveHoursBetween } from './cycle.ts';
import { clock, hourLabel } from './format.ts';
import { pictureFor, weeklyPace } from './limitview.ts';
import { averageRate, correction, forecast, plannedResetNote, tolerance } from './pace.ts';
import type { Picture } from './picture.ts';
import { usageWeight } from './promo.ts';
import type { TableNote } from './table.ts';
import type { DisplayWindow } from './windows.ts';

/** Advice for the weekly limit: a correction when off plan, else where this pace ends up. */
export function weeklyNotes(windows: DisplayWindow[], picture: Picture | null, now: number): TableNote[] {
  const w = windows.find(x => x.scope === 'weekly');
  const p = w ? pictureFor(w, picture) : null;
  if (!w || !p || w.resetsAt === null) return [];

  const percent = p.estimate.weekly;
  const rate = averageRate(percent, p.weekStart, p.baseline.weekly, now);
  if (rate === null) return [];

  const start = new Date(p.weekStart);
  const reset = new Date(p.plannedResetAt ?? p.resetAt);
  const { diff, budgetRate } = weeklyPace(percent, w.resetsAt, now, p.baseline.weekly, p.plannedResetAt);
  const { exhaustAt, landing } = forecast(percent, rate, new Date(now), reset);
  const exhaustLabel = exhaustAt ? hourLabel(exhaustAt.getTime()) : null;
  const allowed = tolerance(elapsedActiveHoursBetween(start, new Date(now)) / elapsedActiveHoursBetween(start, reset));

  if (p.plannedResetAt !== null) {
    const { text, behind } = plannedResetNote({
      weekly: percent,
      delta: diff,
      tolerance: allowed,
      landing,
      exhaustLabel,
      resetLabel: clock(p.plannedResetAt),
      due: now >= p.plannedResetAt,
    });
    return [{ text, tone: behind ? 'warn' : 'dim' }];
  }

  const rateNow = rate * usageWeight(now);
  const line = correction({
    delta: diff,
    tolerance: allowed,
    budgetRate,
    avgRate: rateNow,
    exhaustLabel,
    opusShare: p.opusShare,
    slackHours: rateNow > 0 ? -diff / rateNow : 0,
  });
  if (line) return [{ text: line, tone: 'warn' }];
  return [{ text: exhaustLabel ? `at this pace: out ${exhaustLabel}` : `at this pace: ends the week at ${landing.toFixed(0)}%`, tone: 'dim' }];
}
