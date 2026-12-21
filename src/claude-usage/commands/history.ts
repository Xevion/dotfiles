import { homedir } from 'os';
import chalk from 'chalk';
import { DEFAULT_RATES } from '../estimate.ts';
import { FAMILIES, summarize, type HistoryBy } from '../history.ts';
import { storedRates } from '../picture.ts';
import { defaultStorePath, openStore } from '../store.ts';
import { LABEL_HEX, PALETTE } from '../theme.ts';

export const HISTORY_DEFAULT_DAYS = 14;

export interface HistoryOptions {
  by: HistoryBy;
  days: number;
  all?: boolean;
}

/** Logged spend at API prices, grouped by day, week, model or project. */
export function runHistory({ by, days, all }: HistoryOptions): void {
  const since = all ? 0 : Date.now() - days * 24 * 3600 * 1000;

  const store = openStore(defaultStorePath());
  let groups;
  try {
    groups = summarize(store.usageRows(since), by, storedRates(store) ?? DEFAULT_RATES, homedir());
  } finally {
    store.close();
  }
  if (groups.length === 0) {
    console.log('No logged usage in that range.');
    return;
  }

  const usd = (n: number) => (n >= 0.005 ? '$' + n.toFixed(2) : '');
  const table = [
    [by, 'msgs', 'total', ...FAMILIES, 'weekly pts'],
    ...groups.map(g => [g.key, String(g.messages), usd(g.usd), ...FAMILIES.map(f => usd(g.byFamily[f])), g.points.toFixed(1)]),
  ];
  const total = groups.reduce((a, g) => ({ m: a.m + g.messages, u: a.u + g.usd, p: a.p + g.points }), { m: 0, u: 0, p: 0 });
  table.push(['total', String(total.m), usd(total.u), ...FAMILIES.map(f => usd(groups.reduce((a, g) => a + g.byFamily[f], 0))), total.p.toFixed(1)]);

  const widths = table[0].map((_, c) => Math.max(...table.map(r => r[c].length)));
  table.forEach((row, i) => {
    const cells = row.map((cell, c) => (c === 0 ? cell.padEnd(widths[c]) : cell.padStart(widths[c])));
    const line = cells.join('  ');
    console.log(i === 0 || i === table.length - 1 ? PALETTE.header(line) : `${chalk.hex(LABEL_HEX)(cells[0])}  ${cells.slice(1).join('  ')}`);
  });
}
