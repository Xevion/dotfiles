import type { OAuthUsageResponse, UsageData } from './api.ts';
import { elapsedActiveHoursBetween } from './cycle.ts';
import { options } from './options.ts';
import { correction, forecast, plannedResetNote, resetNote, tolerance } from './pace.ts';
import type { Picture } from './picture.ts';
import { clock } from './planview.ts';
import { limitHoursBetween, usageWeight } from './promo.ts';
import { buildPaceRow, buildWindowRow, calculate5HourPace, calculate7DayPace, pictureFor, type TableRow } from './rows.ts';
import { usageTableLines, type TableNote } from './table.ts';
import { DETAIL_HEX, ERROR_HEX, PALETTE } from './theme.ts';
import { creditRows, heldResets, parseCredits, parseResetGrants, resetRows, type ExtraRow, type WebUsageResponse } from './web.ts';
import { buildDisplayWindows, type DisplayWindow } from './windows.ts';

/**
 * Format and display legacy (--legacy) usage output — the two windows the old
 * POST /v1/messages header probe can see, weekly first.
 */
export function legacyLines(usage: UsageData): string[] {
  const fiveHourPace = calculate5HourPace(usage.five_hour.utilization, usage.five_hour.reset);
  const sevenDayPace = calculate7DayPace(usage.seven_day.utilization * 100, usage.seven_day.reset);

  return usageTableLines([
    buildPaceRow('Weekly (7d)', usage.seven_day.utilization * 100, sevenDayPace, usage.seven_day.reset),
    buildPaceRow('Hourly (5h)', usage.five_hour.utilization * 100, fiveHourPace, usage.five_hour.reset),
  ]);
}

// An average taken over less than this many waking hours says little about the week.
export const FORECAST_MIN_HOURS = 8;

export function hourLabel(at: Date): string {
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][at.getDay()];
  return `${day} ${at.toLocaleTimeString('en-US', { hour: 'numeric', hour12: true })}`;
}

/** Advice for the weekly limit: a correction when off plan, else where this pace ends up. */
export function weeklyNotes(windows: DisplayWindow[], picture: Picture | null): TableNote[] {
  const w = windows.find(x => x.scope === 'weekly');
  const p = w ? pictureFor(w, picture) : null;
  if (!w || !p || w.resetTimestamp === null) return [];

  const now = new Date();
  const reset = new Date(p.plannedResetAt ?? p.resetAt);
  const start = new Date(p.weekStart);
  const percent = p.estimate.weekly;
  const pace = calculate7DayPace(percent, w.resetTimestamp, p.baseline.weekly, p.plannedResetAt);
  const sinceStart = elapsedActiveHoursBetween(p.baseline.weekly ? new Date(p.baseline.weekly.ts) : start, now);
  if (sinceStart < FORECAST_MIN_HOURS) return [];

  // The average so far may mix rates, so it is taken per limit hour and scaled to now.
  const since = p.baseline.weekly?.ts ?? p.weekStart;
  const limitHours = limitHoursBetween(since, now.getTime());
  const rate = limitHours > 0 ? (percent - (p.baseline.weekly?.percent ?? 0)) / limitHours : 0;
  const f = forecast(percent, rate, now, reset);
  const rateNow = rate * usageWeight(now.getTime());
  const exhaustLabel = f.exhaustAt ? hourLabel(f.exhaustAt) : null;
  const allowed = tolerance(elapsedActiveHoursBetween(start, now) / elapsedActiveHoursBetween(start, reset));
  if (p.plannedResetAt !== null) {
    const { text, behind } = plannedResetNote({
      weekly: percent,
      delta: pace.diff,
      tolerance: allowed,
      landing: f.landing,
      exhaustLabel,
      resetLabel: clock(p.plannedResetAt),
      due: now >= reset,
    });
    return [{ text, tone: behind ? 'warn' : 'dim' }];
  }
  const line = correction({
    delta: pace.diff,
    tolerance: allowed,
    budgetRate: pace.budgetRate,
    avgRate: rateNow,
    exhaustLabel,
    opusShare: p.opusShare,
    slackHours: rateNow > 0 ? -pace.diff / rateNow : 0,
  });
  if (line) return [{ text: line, tone: 'warn' }];
  return [{ text: exhaustLabel ? `at this pace: out ${exhaustLabel}` : `at this pace: ends the week at ${f.landing.toFixed(0)}%`, tone: 'dim' }];
}

export interface DynamicOptions {
  extras?: ExtraRow[];
  picture?: Picture | null;
  status?: string;
}

/**
 * Lines for a response from the dynamic /api/oauth/usage endpoint. Every window is
 * rendered independently, so a parse failure or unexpected shape on one window degrades
 * to an error row for that window rather than taking down the whole display.
 */
export function dynamicLines(raw: OAuthUsageResponse, { extras = [], picture = null, status = '' }: DynamicOptions = {}): string[] {
  let windows: DisplayWindow[];
  try {
    windows = buildDisplayWindows(raw);
  } catch (error) {
    return [
      PALETTE.header('Usage:'),
      `  ${PALETTE.error('Failed to interpret /api/oauth/usage response')}`,
      `  ${PALETTE.detail(error instanceof Error ? error.message : 'unknown error')}`,
      ...(options.verbose ? [PALETTE.detail(JSON.stringify(raw, null, 2))] : []),
    ];
  }

  if (windows.length === 0) {
    return [
      PALETTE.header('Usage:'),
      `  ${PALETTE.error('No recognizable usage windows in response')}`,
      `  ${PALETTE.detail('run with -v to inspect the raw payload')}`,
    ];
  }

  const rows: TableRow[] = windows.map(w => {
    try {
      return buildWindowRow(w, picture);
    } catch (error) {
      return {
        label: w.label,
        expectedStr: '', deltaStr: '', deltaColor: DETAIL_HEX,
        currentStr: '?', currentColor: DETAIL_HEX, hasEquation: false, todayStr: '',
        detailStr: `failed to render (${error instanceof Error ? error.message : 'unknown error'})`,
        detailColor: ERROR_HEX,
        resetRelative: '', resetContext: '', resetColor: DETAIL_HEX,
      };
    }
  });

  let notes: TableNote[] = [];
  try {
    notes = weeklyNotes(windows, picture);
  } catch {
    // Advice is optional; the table stands without it.
  }
  return usageTableLines(rows, { extras, notes, status });
}

export function ago(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)}h ago`;
  return `${Math.round(minutes / 1440)}d ago`;
}

export const WEEK_MS = 7 * 24 * 3600 * 1000;

/**
 * Rows for what only the web endpoint reports (promotional credit, limit resets), from
 * a stored or fresh response body. `staleMs` marks a body that could not be refreshed.
 */
export function webRows(
  body: string | null | undefined,
  picture: Picture | null,
  staleMs: number | null = null,
  limits: OAuthUsageResponse | null = null,
): ExtraRow[] {
  let web: WebUsageResponse | null = null;
  try {
    web = body ? (JSON.parse(body) as WebUsageResponse) : null;
  } catch {
    web = null;
  }
  const now = new Date();
  const stale = (rows: ExtraRow[]) => {
    if (staleMs !== null) for (const row of rows) row.until = `${row.until} (as of ${ago(staleMs)})`.trimStart();
    return rows;
  };

  const credits = web ? stale(creditRows(parseCredits(web), now)) : [];
  const fresh = limits ? parseResetGrants(limits as WebUsageResponse) : null;
  const grants = fresh ?? (web ? parseResetGrants(web) : null) ?? [];

  const full = heldResets(grants, 'full', now.getTime());
  const fable = heldResets(grants, 'fable', now.getTime());
  const notes: { full?: string; fable?: string | null } = {};
  if (full && picture) notes.full = `weekly and Fable, ${Math.round(picture.estimate.weekly)} pts back now`;
  if (fable && full) notes.fable = 'Fable only, keep for later';
  else if (fable && picture) {
    const weeksLeft = fable.expiresAt === null ? Infinity : Math.ceil((fable.expiresAt - now.getTime()) / WEEK_MS);
    notes.fable = resetNote({ weekly: picture.estimate.weekly, fable: picture.estimate.fable, resetsLeft: fable.left, weeksLeft });
  }
  const resets = resetRows(grants, now, notes);
  return [...credits, ...(fresh ? resets : stale(resets))];
}
