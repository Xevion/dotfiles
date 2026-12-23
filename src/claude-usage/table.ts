/** The limits as an aligned table. */

import chalk from 'chalk';
import type { ExtraRow } from './extras.ts';
import { resetParts } from './format.ts';
import { paceDiffForColor, todayText, type LimitView } from './limitview.ts';
import { DETAIL_HEX, PALETTE, WARN_HEX, getColorForPercentage, getDiffColor, getResetColor } from './theme.ts';
import { HOUR_MS } from './time.ts';

// With less time left than this, a budget per hour is mostly noise.
const BUDGET_MIN_HOURS = 0.5;
const LABEL_WIDTH_CAP = 28;

interface Cell {
  text: string;
  hex: string;
}

/** One line, as plain text with its colors, because padding has to be measured without escapes. */
export interface TableRow {
  label: string;
  /** Reads as `expected + delta = current`; null for a limit with no pace to compare to. */
  equation: { expected: string; delta: Cell } | null;
  current: Cell;
  today: string;
  detail: Cell;
  reset: { relative: string; context: string; hex: string };
}

function detailOf({ window, pace }: LimitView): Cell {
  if (pace) {
    const text = pace.remainingHours >= BUDGET_MIN_HOURS ? `budget ${pace.budgetRate.toFixed(2)}%/h (avg ${pace.avgRate.toFixed(2)}%/h)` : '';
    return { text, hex: DETAIL_HEX };
  }
  if (window.kind === null) return { text: 'unrecognized, schema drift', hex: DETAIL_HEX };
  return { text: window.severity && window.severity !== 'normal' ? window.severity : '', hex: WARN_HEX };
}

function resetOf(resetsAt: number | null, now: number): TableRow['reset'] {
  if (resetsAt === null) return { relative: 'no reset info', context: '', hex: DETAIL_HEX };
  const { relative, context } = resetParts(resetsAt, now);
  return { relative, context: context && `(${context})`, hex: getResetColor((resetsAt - now) / HOUR_MS) };
}

export function tableRow(view: LimitView, now: number): TableRow {
  const { window, percent, pace } = view;
  return {
    label: window.label,
    equation: pace && {
      expected: `${pace.expected.toFixed(2)}%`,
      delta: { text: `${pace.diff >= 0 ? '+' : ''}${pace.diff.toFixed(2)}%`, hex: getDiffColor(paceDiffForColor(view)) },
    },
    current: { text: `${view.estimated ? '~' : ''}${percent.toFixed(2)}%`, hex: getColorForPercentage(percent) },
    today: todayText(view),
    detail: detailOf(view),
    reset: resetOf(window.resetsAt, now),
  };
}

export interface TableNote {
  text: string;
  tone: 'warn' | 'dim';
}

/** What sits around the rows: other holdings, lines of advice, and the state of the data. */
export interface TableExtras {
  extras?: ExtraRow[];
  notes?: TableNote[];
  /** Shown dim after the header, e.g. while a refresh is in flight. */
  status?: string;
}

/** One line per limit, then one per extra, then the notes. Rows without an equation leave its columns blank. */
export function usageTableLines(rows: TableRow[], { extras = [], notes = [], status = '' }: TableExtras = {}): string[] {
  const widest = (texts: string[]) => Math.max(0, ...texts.map(t => t.length));
  const labelW = Math.min(LABEL_WIDTH_CAP, widest([...rows, ...extras].map(r => r.label)));
  const expectedW = widest(rows.map(r => r.equation?.expected ?? ''));
  const deltaW = widest(rows.map(r => r.equation?.delta.text ?? ''));
  const currentW = widest(rows.map(r => r.current.text));
  const todayW = widest(rows.map(r => r.today));
  const detailW = widest(rows.map(r => r.detail.text));
  const relativeW = widest(rows.map(r => r.reset.relative));
  const valueW = widest(extras.map(e => e.value));

  const lines = [PALETTE.header('Usage:') + (status ? ' ' + PALETTE.detail(status) : '')];
  for (const { label, equation, current, today, detail, reset } of rows) {
    const plan = [
      PALETTE.detail((equation?.expected ?? '').padStart(expectedW)),
      chalk.hex(equation?.delta.hex ?? DETAIL_HEX)((equation?.delta.text ?? '').padStart(deltaW)),
      PALETTE.detail(equation ? '=' : ' '),
      chalk.hex(current.hex)(current.text.padStart(currentW)),
    ].join(' ');
    const cells = [PALETTE.label(label.padEnd(labelW)), plan];
    if (todayW > 0) cells.push(PALETTE.label(today.padEnd(todayW)));
    cells.push(chalk.hex(detail.hex)(detail.text.padEnd(detailW)));
    cells.push(`${chalk.hex(reset.hex)(reset.relative.padEnd(relativeW))} ${PALETTE.detail(reset.context)}`);
    lines.push(`  ${cells.join('  ')}`.trimEnd());
  }
  for (const { label, value, percent, note, until } of extras) {
    const paint = percent === null ? PALETTE.label : chalk.hex(getColorForPercentage(percent));
    const detail = PALETTE.detail([note, until].filter(Boolean).join('; '));
    lines.push(`  ${PALETTE.label(label.padEnd(labelW))}  ${paint(value.padEnd(valueW))}  ${detail}`.trimEnd());
  }
  for (const note of notes) lines.push(`  ${noteText(note)}`);
  return lines;
}

export function noteText({ text, tone }: TableNote): string {
  return (tone === 'warn' ? PALETTE.warn : PALETTE.detail)(text);
}
