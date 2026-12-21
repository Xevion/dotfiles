import boxen from 'boxen';
import stringWidth from 'string-width';

const ESC = '\x1B[';
const SYNC_ON = ESC + '?2026h';
const SYNC_OFF = ESC + '?2026l';
const RESET = ESC + '0m';

const FAINT = ESC + '2m';

/** A captured line with every style it sets followed by faint, so its colors stay but recede. */
export function dimmed(line: string): string {
  return FAINT + line.replace(/\x1B\[[0-9;:]*m/g, sgr => sgr + FAINT);
}

/** Content inside a titled box, one string per terminal row. */
export function panelLines(content: string[], title: string, footer: string): string[] {
  return boxen([...content, '', footer].join('\n'), {
    title,
    borderStyle: 'round',
    borderColor: 'gray',
    padding: { left: 1, right: 1, top: 0, bottom: 0 },
  }).split('\n');
}

/** The cell a panel centered in the window starts at. */
export function origin(panel: string[], cols: number, rows: number): { top: number; left: number } {
  const width = Math.max(0, ...panel.map(line => stringWidth(line)));
  return { top: Math.max(0, Math.floor((rows - panel.length) / 2)), left: Math.max(0, Math.floor((cols - width) / 2)) };
}

/** The rows of a screen kitty captured with wrap markers: each ends in a carriage return. */
export function screenRows(captured: string): string[] {
  const rows = captured.split(/\r\n?|\n/);
  if (rows[rows.length - 1] === '') rows.pop();
  return rows;
}

/** Moves the cursor to a cell, counted from zero. */
export const moveTo = (row: number, col: number) => `${ESC}${row + 1};${col + 1}H`;

/**
 * One write that repaints a captured screen and centers a panel over it. The capture
 * may hold more rows than the window; the bottom rows are the ones that were visible.
 */
export function compose(background: string[], panel: string[], cols: number, rows: number): string {
  const visible = background.slice(-rows);
  const { top, left } = origin(panel, cols, rows);

  let out = SYNC_ON + RESET + ESC + '2J';
  visible.forEach((line, row) => {
    out += moveTo(row, 0) + dimmed(line) + RESET;
  });
  panel.slice(0, rows).forEach((line, i) => {
    out += moveTo(top + i, left) + line + RESET;
  });
  return out + SYNC_OFF;
}
