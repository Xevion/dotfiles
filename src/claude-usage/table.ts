import chalk from 'chalk';
import type { TableRow } from './rows.ts';
import { DETAIL_HEX, LABEL_HEX, LABEL_WIDTH_CAP, PALETTE, WARN_HEX, getColorForPercentage } from './theme.ts';
import type { ExtraRow } from './web.ts';

export interface TableNote {
  text: string;
  tone: 'warn' | 'dim';
}

/** What sits under the rows: web-only rows, a line of advice, and the state of the data. */
export interface TableExtras {
  extras?: ExtraRow[];
  notes?: TableNote[];
  /** Shown dim after the header, e.g. while a refresh is in flight. */
  status?: string;
}

/**
 * Lay rows out as an aligned table: one line per window, columns padded to the widest
 * value in each column. Padding is applied to the plain (uncolored) text and only
 * colored afterward, since ANSI escape codes would otherwise throw off `padEnd`/
 * `padStart` width math. Rows without an equation get blank-padded expected/delta/`=`
 * cells so `current` still lands in the same visual column as the equation rows.
 */
export function usageTableLines(rows: TableRow[], { extras = [], notes = [], status = '' }: TableExtras = {}): string[] {
  const labelW = Math.min(LABEL_WIDTH_CAP, Math.max(...rows.map(r => r.label.length), ...extras.map(e => e.label.length)));
  const expW = Math.max(0, ...rows.filter(r => r.hasEquation).map(r => r.expectedStr.length));
  const deltaW = Math.max(0, ...rows.filter(r => r.hasEquation).map(r => r.deltaStr.length));
  const curW = Math.max(...rows.map(r => r.currentStr.length));
  const todayW = Math.max(...rows.map(r => r.todayStr.length));
  const detailW = Math.max(...rows.map(r => r.detailStr.length));
  const relW = Math.max(...rows.map(r => r.resetRelative.length));

  const lines = [PALETTE.header('Usage:') + (status ? ' ' + PALETTE.detail(status) : '')];
  for (const r of rows) {
    const label = chalk.hex(LABEL_HEX)(r.label.padEnd(labelW));
    const expected = PALETTE.detail((r.hasEquation ? r.expectedStr : '').padStart(expW));
    const delta = chalk.hex(r.hasEquation ? r.deltaColor : DETAIL_HEX)((r.hasEquation ? r.deltaStr : '').padStart(deltaW));
    const eq = PALETTE.detail(r.hasEquation ? '=' : ' ');
    const current = chalk.hex(r.currentColor)(r.currentStr.padStart(curW));
    const today = todayW > 0 ? chalk.hex(LABEL_HEX)(r.todayStr.padEnd(todayW)) + '  ' : '';
    const detail = chalk.hex(r.detailColor)(r.detailStr.padEnd(detailW));
    const resetRel = chalk.hex(r.resetColor)(r.resetRelative.padEnd(relW));
    const resetCtx = PALETTE.detail(r.resetContext);
    lines.push(`  ${label}  ${expected} ${delta} ${eq} ${current}  ${today}${detail}  ${resetRel} ${resetCtx}`.trimEnd());
  }

  const valueW = Math.max(0, ...extras.map(e => e.value.length));
  for (const e of extras) {
    const label = chalk.hex(LABEL_HEX)(e.label.padEnd(labelW));
    const value = chalk.hex(e.percent === null ? LABEL_HEX : getColorForPercentage(e.percent))(e.value.padEnd(valueW));
    lines.push(`  ${label}  ${value}  ${PALETTE.detail([e.note, e.until].filter(Boolean).join('; '))}`.trimEnd());
  }
  for (const note of notes) lines.push(`  ${chalk.hex(note.tone === 'warn' ? WARN_HEX : DETAIL_HEX)(note.text)}`);
  return lines;
}
