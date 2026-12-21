/** The overlay's text: the limits as bars, what is held, and the saved plan. */

import chalk from 'chalk';
import stringWidth from 'string-width';
import type { OAuthUsageResponse } from './api.ts';
import type { Picture } from './picture.ts';
import type { PlanState } from './planstate.ts';
import { STRATEGY_LABELS } from './plan.ts';
import { savedLine } from './planview.ts';
import { windowState } from './rows.ts';
import { DETAIL_HEX, LABEL_HEX, WARN_HEX, getColorForPercentage, getDiffColor } from './theme.ts';
import { weeklyNotes } from './view.ts';
import type { ExtraRow } from './web.ts';
import { buildDisplayWindows } from './windows.ts';

const label = chalk.hex(LABEL_HEX);
const dim = chalk.hex(DETAIL_HEX);
const TRACK_HEX = '#2B313B';
const TICK_HEX = '#C7CCD4';

const LABEL_COLS = 14;
const PERCENT_COLS = 8;
const DELTA_COLS = 18;

/** A bar of `cols` cells in eighths, with a tick where an even pace would stand. */
export function bar(percent: number, pace: number | null, cols: number): string {
  const eighths = Math.round((Math.min(100, Math.max(0, percent)) / 100) * cols * 8);
  const tick = pace === null ? -1 : Math.min(cols - 1, Math.floor((Math.min(100, Math.max(0, pace)) / 100) * cols));
  const fill = getColorForPercentage(percent);
  let out = '';
  for (let c = 0; c < cols; c++) {
    const filled = Math.min(8, Math.max(0, eighths - c * 8));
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

/** The limits, one bar each, over a line for the week they share. */
export function limitLines(raw: OAuthUsageResponse, picture: Picture | null, width: number): string[] {
  const windows = buildDisplayWindows(raw);
  if (windows.length === 0) return [dim('No recognizable limits in the response; claude-usage -v shows it')];

  const barCols = Math.max(10, width - LABEL_COLS - PERCENT_COLS - DELTA_COLS);
  const states = windows.map(w => windowState(w, picture));
  const lines = states.map(s => {
    const delta = s.pace === null ? '' : `${Math.abs(s.percent - s.pace).toFixed(1)} ${s.percent >= s.pace ? 'over' : 'under'} pace`;
    return (
      label(s.name.slice(0, LABEL_COLS - 1).padEnd(LABEL_COLS)) +
      bar(s.percent, s.pace, barCols) +
      chalk.hex(getColorForPercentage(s.percent))(`${s.percent.toFixed(1)}%`.padStart(PERCENT_COLS)) +
      (s.pace === null ? '' : chalk.hex(getDiffColor(s.percent - s.pace))(delta.padStart(DELTA_COLS)))
    );
  });

  // Limits that end together share one line; any other says so itself.
  const seen = new Set<string>();
  const ends = states.filter(s => s.reset && !seen.has(s.reset) && seen.add(s.reset));
  const today = states.find(s => s.today)?.today;
  ends.forEach((s, i) => {
    const what = ends.length > 1 ? `${s.name} resets` : 'Resets';
    const left = dim(' '.repeat(LABEL_COLS) + `${what} ${s.reset}`);
    lines.push(spread(left, i === 0 && today ? dim(today) : '', width) ?? left);
  });
  for (const note of weeklyNotes(windows, picture)) {
    lines.push(...wrapped(chalk.hex(note.tone === 'warn' ? WARN_HEX : DETAIL_HEX)(note.text), width, LABEL_COLS));
  }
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
    lines.push(...entry('Plan', chalk.hex('#E8D4A2')(savedLine(plans.saved, plans)), '', width));
    if (note) lines.push(...wrapped(dim(note), width, LABEL_COLS));
  } else if (plans.recommended) {
    lines.push(...entry('Plan', dim(`none saved, suggested: ${STRATEGY_LABELS[plans.recommended].toLowerCase()}`), '', width));
  }
  return lines;
}
