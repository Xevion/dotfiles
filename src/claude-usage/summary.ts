/** The overlay's text: the limits as bars, what is held, and the saved plan. */

import chalk from 'chalk';
import stringWidth from 'string-width';
import { weeklyNotes } from './advice.ts';
import type { OAuthUsageResponse } from './api.ts';
import type { ExtraRow } from './extras.ts';
import { resetParts } from './format.ts';
import { limitView, paceDiffForColor, todayText, type LimitView } from './limitview.ts';
import type { Picture } from './picture.ts';
import { STRATEGY_LABELS } from './plan.ts';
import type { PlanState } from './planstate.ts';
import { savedLine } from './planview.ts';
import { noteText } from './table.ts';
import { PALETTE, getColorForPercentage, getDiffColor } from './theme.ts';
import { buildDisplayWindows, type DisplayWindow } from './windows.ts';

const { label, detail: dim } = PALETTE;
const TRACK_HEX = '#2B313B';
const TICK_HEX = '#C7CCD4';

const LABEL_COLS = 14;
const PERCENT_COLS = 8;
const DELTA_COLS = 18;
const MIN_BAR_COLS = 10;

const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));

/** A bar of `cols` cells in eighths, with a tick where an even pace would stand. */
export function bar(percent: number, pace: number | null, cols: number): string {
  const eighths = Math.round((clamp(percent, 100) / 100) * cols * 8);
  const tick = pace === null ? -1 : Math.min(cols - 1, Math.floor((clamp(pace, 100) / 100) * cols));
  const fill = getColorForPercentage(percent);
  let out = '';
  for (let c = 0; c < cols; c++) {
    const filled = clamp(eighths - c * 8, 8);
    if (c === tick) out += chalk.hex(filled === 8 ? TRACK_HEX : TICK_HEX).bgHex(filled === 8 ? fill : TRACK_HEX)('\u2502');
    // Blocks grow from the left as their code points fall from seven eighths to one.
    else out += chalk.hex(fill).bgHex(TRACK_HEX)(filled === 0 ? ' ' : String.fromCodePoint(0x2590 - filled));
  }
  return out;
}

/** Text at both edges of a line, or null when the two do not fit. */
function spread(left: string, right: string, width: number): string | null {
  const gap = width - stringWidth(left) - stringWidth(right);
  return gap < 2 && right ? null : left + ' '.repeat(Math.max(0, gap)) + right;
}

function wrapped(text: string, width: number, indent = 0): string[] {
  return Bun.wrapAnsi(text, width - indent).split('\n').map(line => ' '.repeat(indent) + line);
}

function shortName({ scope, label }: DisplayWindow): string {
  if (scope) return scope === 'weekly' ? 'Weekly' : 'Fable';
  return label.replace(/ \(.*\)$/, '');
}

/** "Mon 10:00 AM, in 6d 19h", or empty when unknown. */
function resetText(resetsAt: number | null, now: number): string {
  if (resetsAt === null) return '';
  const { relative, context } = resetParts(resetsAt, now);
  return context ? `${context.replace(/^next /, '')}, in ${relative}` : relative;
}

function limitLine(view: LimitView, width: number): string {
  const { window, percent, pace } = view;
  const barCols = Math.max(MIN_BAR_COLS, width - LABEL_COLS - PERCENT_COLS - DELTA_COLS);
  const delta = pace && `${Math.abs(pace.diff).toFixed(1)} ${pace.diff >= 0 ? 'over' : 'under'} pace`;
  return (
    label(shortName(window).slice(0, LABEL_COLS - 1).padEnd(LABEL_COLS)) +
    bar(percent, pace?.expected ?? null, barCols) +
    chalk.hex(getColorForPercentage(percent))(`${percent.toFixed(1)}%`.padStart(PERCENT_COLS)) +
    (delta ? chalk.hex(getDiffColor(paceDiffForColor(view)))(delta.padStart(DELTA_COLS)) : '')
  );
}

/** The limits, one bar each, over a line for the week they share. */
export function limitLines(raw: OAuthUsageResponse, picture: Picture | null, width: number, now: number = Date.now()): string[] {
  const windows = buildDisplayWindows(raw);
  if (windows.length === 0) return [dim('No recognizable limits in the response; claude-usage -v shows it')];
  const views = windows.map(w => limitView(w, picture, now));
  const lines = views.map(v => limitLine(v, width));

  // Limits that end together share one line; any other says so itself.
  const ends = new Map<string, DisplayWindow>();
  for (const w of windows) {
    const reset = resetText(w.resetsAt, now);
    if (reset && !ends.has(reset)) ends.set(reset, w);
  }
  const today = views.map(todayText).find(Boolean) ?? '';
  [...ends].forEach(([reset, w], i) => {
    const what = ends.size > 1 ? `${shortName(w)} resets` : 'Resets';
    const left = dim(' '.repeat(LABEL_COLS) + `${what} ${reset}`);
    lines.push(spread(left, i === 0 && today ? dim(today) : '', width) ?? left);
  });
  for (const note of weeklyNotes(windows, picture, now)) lines.push(...wrapped(noteText(note), width, LABEL_COLS));
  return lines;
}

function entry(name: string, value: string, until: string, width: number): string[] {
  const left = label(name.padEnd(LABEL_COLS)) + value;
  const line = spread(left, dim(until), width);
  return line ? [line] : [...wrapped(left, width), ...wrapped(dim(until), width, LABEL_COLS)];
}

/** Credit and resets held, then the plan for them. */
export function heldLines(extras: ExtraRow[], plans: PlanState | null, width: number): string[] {
  const lines = extras.flatMap(e => entry(e.label, label(e.value) + (e.note ? dim(`  ${e.note}`) : ''), e.until, width));
  if (!plans) return lines;
  if (plans.saved) {
    const { note } = plans.saved;
    lines.push(...entry('Plan', PALETTE.accent(savedLine(plans.saved, plans)), '', width));
    if (note) lines.push(...wrapped(dim(note), width, LABEL_COLS));
  } else if (plans.recommended) {
    lines.push(...entry('Plan', dim(`none saved, suggested: ${STRATEGY_LABELS[plans.recommended].toLowerCase()}`), '', width));
  }
  return lines;
}
