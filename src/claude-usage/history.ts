import { getCycleStart } from './cycle.ts';
import { isFable, priceUsd, type Rates } from './estimate.ts';
import { usageWeight } from './promo.ts';
import type { UsageRow } from './store.ts';
import { DAY_MS } from './time.ts';

export type HistoryBy = 'day' | 'week' | 'model' | 'project';

export const FAMILIES = ['opus', 'sonnet', 'fable', 'haiku'] as const;
export type Family = (typeof FAMILIES)[number] | 'other';

export interface HistoryRow {
  key: string;
  messages: number;
  /** API-priced dollars, total and by model family. */
  usd: number;
  byFamily: Record<Family, number>;
  /** Weekly-limit points that spend is worth at the given rates. */
  points: number;
}

function familyOf(model: string): Family {
  return FAMILIES.find(f => model.includes(f)) ?? 'other';
}

function isoDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function keyOf(row: UsageRow, by: HistoryBy, home: string): string {
  if (by === 'model') return row.model;
  if (by === 'project') {
    const inHome = home !== '' && (row.project === home || row.project.startsWith(home + '/'));
    return inHome ? '~' + row.project.slice(home.length) : row.project || '(unknown)';
  }
  const day = getCycleStart(new Date(row.ts));
  if (by === 'day') return isoDay(day);
  // Weeks are named by their Monday.
  day.setDate(day.getDate() - ((day.getDay() + 6) % 7));
  return isoDay(day);
}

/** Where a range of `days` back from `now` starts: at the turn of a day, so the oldest one is whole. */
export function historyStart(now: number, days: number): number {
  return getCycleStart(new Date(now - days * DAY_MS)).getTime();
}

/** Totals per day, week, model or project. Dated groups come in time order, the rest by spend. */
export function summarize(rows: UsageRow[], by: HistoryBy, rates: Rates, home = ''): HistoryRow[] {
  const groups = new Map<string, HistoryRow>();
  for (const row of rows) {
    const key = keyOf(row, by, home);
    let g = groups.get(key);
    if (!g) {
      g = { key, messages: 0, usd: 0, byFamily: { opus: 0, sonnet: 0, fable: 0, haiku: 0, other: 0 }, points: 0 };
      groups.set(key, g);
    }
    const usd = priceUsd(row);
    g.messages++;
    g.usd += usd;
    g.byFamily[familyOf(row.model)] += usd;
    g.points += usd * usageWeight(row.ts) * (isFable(row.model) ? rates.fable : rates.nonFable);
  }
  const out = [...groups.values()];
  return by === 'day' || by === 'week' ? out.sort((a, b) => a.key.localeCompare(b.key)) : out.sort((a, b) => b.usd - a.usd);
}
