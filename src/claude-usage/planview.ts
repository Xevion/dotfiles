/** The plan choices as text, for the overlay and the plan command. */

import chalk from 'chalk';
import { STRATEGY_LABELS, holdUntil, type Outcome, type SavedPlan, type Strategy } from './plan.ts';
import type { PlanState } from './planstate.ts';
import { promoAt } from './promo.ts';
import { DETAIL_HEX, LABEL_HEX, getColorForPercentage } from './theme.ts';

const label = chalk.hex(LABEL_HEX);
const accent = chalk.hex('#E8D4A2');
const dim = chalk.hex(DETAIL_HEX);

export const clock = (ts: number) => new Date(ts).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const day = (ts: number) => new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

const MIN_LOCKED_HOURS = 1;
const TAG_COLS = 'suggested'.length;

/** Indented prose, on as many lines as the width needs. */
function prose(text: string, width: number): string[] {
  return (Number.isFinite(width) ? Bun.wrapAnsi(text, width - 2) : text).split('\n').map(line => `  ${line}`);
}

function whenOf(o: Outcome, now: number): string {
  const at = (ts: number) => (ts - now < 60_000 ? 'now' : clock(ts));
  if (o.fires.length === 0) return 'never';
  // Only a plan that mixes the two kinds has to say which is which.
  if (o.fires.every(f => f.kind === 'full')) return o.fires.map(f => at(f.ts)).join(', ');
  return o.fires.map(f => `${f.kind === 'fable' ? 'Fable' : 'full'} ${at(f.ts)}`).join(', ');
}

/** What a plan means in practice, for the one that is highlighted. */
function describe(o: Outcome, state: PlanState): string {
  const { full, resetAt } = state.input;
  const fableOut = o.fableOutAt ? ` Fable runs out ${clock(o.fableOutAt)}.` : '';
  switch (o.strategy) {
    case 'hold':
      return `Use up the limit, then reset at 100% or ${full ? clock(holdUntil(full, resetAt)) : ''}.${fableOut}`;
    case 'now':
      return `Gives back only what is used so far.${fableOut}`;
    case 'fable-first':
      if (!o.fires.some(f => f.kind === 'fable')) return 'Fable does not run out at this pace, so no Fable reset is needed.';
      return `A Fable reset when Fable runs out${full ? ', the full one later' : ''}.${fableOut}`;
    case 'skip':
      return (full?.expiresAt ? `Lets the full reset expire ${clock(full.expiresAt)}.` : 'Keeps the Fable resets.') + fableOut;
  }
}

export interface PlanView {
  /** The highlighted plan, marked and described when given. */
  selected?: Strategy;
  /** The note being typed, shown in place of the saved one. */
  draft?: string | null;
  width?: number;
}

export function savedLine(plan: SavedPlan, state: PlanState): string {
  const { full, resetAt } = state.input;
  const until = plan.strategy === 'hold' && full ? `, at 100% or ${clock(holdUntil(full, resetAt))}` : '';
  return `${STRATEGY_LABELS[plan.strategy]}${until}`;
}

export function planLines(state: PlanState, { selected, draft = null, width = Infinity }: PlanView = {}): string[] {
  const { input, outcomes, saved, recommended, schedule } = state;
  const promo = promoAt(input.now);
  const basis = input.demand.basis === 'week' ? "this week's pace" : 'your usual weekly pace';

  const cells = outcomes.map(o => {
    const back = o.fires.reduce((n, f) => n + f.returned, 0);
    const locked = o.lockedHours >= MIN_LOCKED_HOURS ? `, ${Math.round(o.lockedHours)}h locked out` : '';
    return [STRATEGY_LABELS[o.strategy], whenOf(o, input.now), back > 0 ? `${Math.round(back)} pts` : '-', `${Math.round(o.landing)}%${locked}`];
  });
  const table = [['Reset plan', 'When', 'Gives back', 'Week ends at'], ...cells];
  const widths = [0, 1, 2, 3].map(c => Math.max(...table.map(r => r[c].length)));
  const wide = 2 + widths.reduce((n, w) => n + w + 3, 0) + TAG_COLS <= width;
  const gap = wide ? '   ' : ' ';
  const pad = (row: string[]) => row.map((cell, c) => cell.padEnd(widths[c]));

  const lines = [dim('  ' + pad(table[0]).join(gap))];
  outcomes.forEach((o, i) => {
    const [name, when, back, end] = pad(cells[i]);
    const here = o.strategy === selected;
    const tag = saved?.strategy === o.strategy ? 'saved' : o.strategy === recommended ? 'suggested' : '';
    const landing = chalk.hex(getColorForPercentage(o.landing))(end);
    lines.push(`${here ? accent('\u203A ') : '  '}${(here ? accent : label)(name)}${gap}${(here ? label : dim)(when)}${gap}${label(back)}${gap}${landing}${gap}${accent(tag)}`.trimEnd());
  });

  const shown = outcomes.find(o => o.strategy === selected);
  if (shown) lines.push('', ...prose(label(describe(shown, state)), width));
  else lines.push('');

  const room = Math.max(10, width - '  Note: _'.length);
  if (draft !== null) {
    // The end of a long note stays in view while it is typed.
    lines.push(`  ${dim('Note: ')}${accent(draft.slice(-room) + '_')}`);
  } else if (saved?.note) {
    lines.push(`  ${dim('Note: ')}${label(saved.note.length > room ? saved.note.slice(0, room - 3) + '...' : saved.note)}`);
  }
  lines.push(...prose(dim(`Projected from ${basis}${promo ? `, usage counting ${promo.factor}x until ${day(promo.to)}` : ''}.`), width));

  if (schedule && schedule.weeks.length > 0) {
    const weeks = schedule.weeks.map(day).join(', ');
    const text = schedule.fills ? `one each in the weeks of ${weeks}, once Fable runs out.` : `only when Fable runs out. Last good weeks: ${weeks}.`;
    lines.push(...prose(dim(`Fable resets: ${text}`), width));
  }
  return lines;
}
