import { elapsedActiveHoursBetween } from './cycle.ts';
import { dailyEnvelope, expectedPercent, type Baseline } from './pace.ts';
import type { Picture } from './picture.ts';
import { DETAIL_HEX, WARN_HEX, getColorForPercentage, getDiffColor, getResetColor } from './theme.ts';
import type { DisplayWindow } from './windows.ts';

// Below this much time left until reset, a %/hour budget rate is too noisy to be
// useful (small denominator blows up the rate) — suppress it instead of showing it.
export const BUDGET_SUPPRESS_THRESHOLD_HOURS = 0.5;

export interface PaceResult {
  diff: number;
  status: string;
  /** %/hour still available between now and reset to land exactly at 100% */
  budgetRate: number;
  /** %/hour used on average since the period started */
  avgRate: number;
  /** Hours left until the reset aimed for (the denominator behind budgetRate) */
  remainingHours: number;
}

/**
 * Get status message based on pace difference
 */
export function getPaceStatus(diffPct: number): string {
  if (diffPct > 15) return 'high usage rate';
  if (diffPct > 5) return 'slightly elevated';
  if (diffPct >= -5) return 'on track';
  if (diffPct >= -15) return 'comfortable margin';
  return 'well under limit';
}

/**
 * Calculate pace for 5-hour period (linear usage)
 */
export function calculate5HourPace(utilization: number, resetTimestamp: number): PaceResult {
  const now = Date.now() / 1000;
  const secondsRemaining = resetTimestamp - now;
  const totalSeconds = 5 * 3600;
  const secondsElapsed = totalSeconds - secondsRemaining;

  const expectedUtil = secondsElapsed / totalSeconds;
  const diff = (utilization - expectedUtil) * 100;

  const pctUsed = utilization * 100;
  const hoursRemaining = secondsRemaining / 3600;
  const hoursElapsed = secondsElapsed / 3600;

  return {
    diff,
    status: getPaceStatus(diff),
    budgetRate: hoursRemaining > 0 ? (100 - pctUsed) / hoursRemaining : 0,
    avgRate: hoursElapsed > 0 ? pctUsed / hoursElapsed : 0,
    remainingHours: hoursRemaining,
  };
}

/**
 * Pace for the 7-day period over waking hours (9 AM to 2 AM). A baseline, left by a
 * limit reset spent this week, restarts both the plan and the average from that point.
 * A planned reset is when to be at 100 instead of the end of the period.
 */
export function calculate7DayPace(
  percent: number,
  resetTimestamp: number,
  baseline: Baseline | null = null,
  plannedResetAt: number | null = null,
): PaceResult {
  const now = new Date();
  const resetDate = new Date(resetTimestamp * 1000);
  const periodStart = new Date(resetDate.getTime() - 7 * 24 * 3600 * 1000);

  const elapsed = elapsedActiveHoursBetween(baseline ? new Date(baseline.ts) : periodStart, now);
  const target = plannedResetAt === null ? resetDate : new Date(plannedResetAt);
  const remainingActive = elapsedActiveHoursBetween(now, target);
  const diff = percent - expectedPercent(periodStart, target, now, baseline);

  return {
    diff,
    status: getPaceStatus(diff),
    budgetRate: remainingActive > 0 ? (100 - percent) / remainingActive : 0,
    avgRate: elapsed > 0 ? (percent - (baseline?.percent ?? 0)) / elapsed : 0,
    remainingHours: remainingActive,
  };
}

/**
 * Split a reset timestamp into the two pieces that get styled differently: the
 * countdown ("4h 43m" — the number people actually act on) and the surrounding
 * context ("7:09 PM today" — useful, but secondary). Kept separate rather than one
 * formatted string so callers can color them apart instead of the whole thing reading
 * as one indistinguishable block of text.
 */
export function formatResetTimeParts(resetTimestamp: number): { relative: string; context: string } {
  if (!resetTimestamp) return { relative: '', context: '' };

  const resetDate = new Date(resetTimestamp * 1000);
  const now = new Date();
  const diffMs = resetDate.getTime() - now.getTime();

  if (diffMs < 0) return { relative: 'overdue', context: '' };

  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffMins = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));

  const timeStr = resetDate.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  });

  const nowDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const resetDay = new Date(resetDate.getFullYear(), resetDate.getMonth(), resetDate.getDate());
  const dayDiff = Math.round((resetDay.getTime() - nowDay.getTime()) / (1000 * 60 * 60 * 24));

  let dateContext: string;
  if (dayDiff === 0) {
    dateContext = `${timeStr} today`;
  } else if (dayDiff === 1) {
    dateContext = `${timeStr} tomorrow`;
  } else if (dayDiff < 7) {
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    dateContext = `${dayNames[resetDate.getDay()]} ${timeStr}`;
  } else {
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const dayName = dayNames[resetDate.getDay()];
    dateContext = resetDate.getDay() === now.getDay() ? `next ${dayName} ${timeStr}` : `${dayName} ${timeStr}`;
  }

  let relativeTime: string;
  if (diffHours < 24) {
    relativeTime = `${diffHours}h ${diffMins}m`;
  } else {
    const diffDays = Math.floor(diffHours / 24);
    const remainingHours = diffHours % 24;
    relativeTime = `${diffDays}d ${remainingHours}h`;
  }

  return { relative: relativeTime, context: dateContext };
}

/**
 * One printable table row — every field pre-formatted as plain text plus its color.
 * The core numbers read as an equation: `expected + delta = current` (e.g.
 * "88.88% +6.12% = 95.00%"), so the delta sits right where it's earned — between the
 * plan and the actual number, not off in a separate word. `hasEquation` is false for
 * windows with no known period (unrecognized `limits[]` kind): there's nothing to
 * compute a plan against, so only `current` is shown.
 */
export interface TableRow {
  label: string;
  expectedStr: string; // '' when hasEquation is false
  deltaStr: string;    // signed, '' when hasEquation is false
  deltaColor: string;
  currentStr: string;
  currentColor: string;
  hasEquation: boolean;
  todayStr: string;    // today's spend against its share, '' when not estimated
  detailStr: string;   // budget rate when hasEquation, else a fallback note (severity / schema drift)
  detailColor: string;
  resetRelative: string;
  resetContext: string;
  resetColor: string;
}

export interface PaceRowOptions {
  /** The percent is a local estimate, not the number the server showed. */
  estimated?: boolean;
  /** Points left at the reset are lost, so being under pace is the side to warn about. */
  useUp?: boolean;
  today?: string;
}

export function buildPaceRow(label: string, percent: number, pace: PaceResult, resetTimestamp: number, opts: PaceRowOptions = {}): TableRow {
  const expectedPct = percent - pace.diff;
  const signedDelta = (pace.diff >= 0 ? '+' : '') + pace.diff.toFixed(2) + '%';
  const budgetStr = pace.remainingHours >= BUDGET_SUPPRESS_THRESHOLD_HOURS
    ? `budget ${pace.budgetRate.toFixed(2)}%/h (avg ${pace.avgRate.toFixed(2)}%/h)`
    : '';
  const { relative, context } = formatResetTimeParts(resetTimestamp);

  return {
    label,
    expectedStr: expectedPct.toFixed(2) + '%',
    deltaStr: signedDelta,
    deltaColor: getDiffColor(opts.useUp ? -pace.diff : pace.diff),
    currentStr: (opts.estimated ? '~' : '') + percent.toFixed(2) + '%',
    currentColor: getColorForPercentage(percent),
    hasEquation: true,
    todayStr: opts.today ?? '',
    detailStr: budgetStr,
    detailColor: DETAIL_HEX,
    resetRelative: relative,
    resetContext: context ? `(${context})` : '',
    resetColor: getResetColor(resetTimestamp),
  };
}

/** The picture, when it describes the same week this window does. */
export function pictureFor(w: DisplayWindow, picture: Picture | null): Picture | null {
  if (!picture || !w.scope || w.resetTimestamp === null) return null;
  return Math.abs(picture.resetAt / 1000 - w.resetTimestamp) < 60 ? picture : null;
}

/** A limit as the overlay draws it. */
export interface WindowState {
  name: string;
  percent: number;
  /** Where an even pace would stand; null for a limit of unknown length. */
  pace: number | null;
  paceColor: string;
  /** "Mon 10:00 AM, in 6d 19h", or empty when unknown. */
  reset: string;
  today: string;
}

export function windowState(w: DisplayWindow, picture: Picture | null): WindowState {
  const row = buildWindowRow(w, picture);
  const percent = Number.parseFloat(row.currentStr.replace('~', ''));
  const p = pictureFor(w, picture);
  const { relative, context } = w.resetTimestamp === null ? { relative: '', context: '' } : formatResetTimeParts(w.resetTimestamp);
  return {
    name: w.scope === 'weekly' ? 'Weekly' : w.scope === 'fable' ? 'Fable' : w.label.replace(/ \(.*\)$/, ''),
    percent: p && w.scope ? p.estimate[w.scope] : percent,
    pace: row.hasEquation ? Number.parseFloat(row.expectedStr) : null,
    paceColor: row.deltaColor,
    reset: context ? `${context.replace(/^next /, '')}, in ${relative}` : relative,
    today: row.todayStr,
  };
}

/** Same as buildPaceRow, but for a DisplayWindow that may lack a known period or reset time. */
export function buildWindowRow(w: DisplayWindow, picture: Picture | null = null): TableRow {
  if (w.kind === '5h' && w.resetTimestamp !== null) {
    return buildPaceRow(w.label, w.percent, calculate5HourPace(w.percent / 100, w.resetTimestamp), w.resetTimestamp);
  }
  if (w.kind && w.resetTimestamp !== null) {
    const p = pictureFor(w, picture);
    if (!p || !w.scope) return buildPaceRow(w.label, w.percent, calculate7DayPace(w.percent, w.resetTimestamp), w.resetTimestamp);

    const percent = p.estimate[w.scope];
    const pace = calculate7DayPace(percent, w.resetTimestamp, p.baseline[w.scope], p.plannedResetAt);
    let today = '';
    if (w.scope === 'weekly') {
      const e = dailyEnvelope(p.dayStart.estimate.weekly, percent, new Date(p.dayStart.ts), new Date(p.plannedResetAt ?? p.resetAt));
      today = `today ${e.used.toFixed(1)} of ${e.allowance.toFixed(1)}`;
    }
    return buildPaceRow(w.label, percent, pace, w.resetTimestamp, { estimated: true, today, useUp: w.scope === 'weekly' && p.plannedResetAt !== null });
  }

  const detailStr = !w.known
    ? 'unrecognized — schema drift'
    : (w.severity && w.severity !== 'normal' ? w.severity : '');
  const detailColor = !w.known ? DETAIL_HEX : WARN_HEX;
  const currentStr = w.percent.toFixed(2) + '%';
  const currentColor = getColorForPercentage(w.percent);

  if (w.resetTimestamp !== null) {
    const { relative, context } = formatResetTimeParts(w.resetTimestamp);
    return {
      label: w.label, expectedStr: '', deltaStr: '', deltaColor: DETAIL_HEX,
      currentStr, currentColor, hasEquation: false, todayStr: '', detailStr, detailColor,
      resetRelative: relative,
      resetContext: context ? `(${context})` : '',
      resetColor: getResetColor(w.resetTimestamp),
    };
  }

  return {
    label: w.label, expectedStr: '', deltaStr: '', deltaColor: DETAIL_HEX,
    currentStr, currentColor, hasEquation: false, todayStr: '', detailStr, detailColor,
    resetRelative: 'no reset info', resetContext: '', resetColor: DETAIL_HEX,
  };
}
