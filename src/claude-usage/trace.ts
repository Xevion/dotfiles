/** The weekly limit over time: the week so far, and where it is heading. */

import { estimator } from './estimate.ts';
import { averageRate, forecast, type Baseline } from './pace.ts';
import { baselineOf, spendOf, storedFit, weekAt } from './picture.ts';
import type { Store } from './store.ts';
import { WEEK_MS } from './time.ts';

export interface TracePoint {
  t: number;
  percent: number;
}

export interface Trace {
  weekStart: number;
  resetAt: number;
  now: number;
  /** Estimated weekly percent over the week so far, oldest first, ending at `now`. */
  points: TracePoint[];
  /** Set when a reset was spent this week: the plan restarts from it. */
  baseline: Baseline | null;
  /** Where the week ends at the pace so far, once there is enough of it to judge. */
  forecast: { landing: number; exhaustAt: number | null } | null;
  /** The rest of the week under a chosen plan, drawn in place of the forecast. */
  plan?: {
    label: string;
    path: TracePoint[];
    /** When the plan has the limit used up and reset: the pace reaches 100 there and starts over. */
    resetAt: number | null;
  };
}

const SAMPLE_MS = WEEK_MS / 168;

/** The estimate sampled across the week so far, with where it is heading. */
export function loadTrace(store: Store, now: number): Trace | null {
  const week = weekAt(store, now);
  if (!week) return null;
  const { obs, weekStart, resetAt } = week;
  const estimateAt = estimator(obs, spendOf(store.usageRows(weekStart)), storedFit(store).rates, weekStart);
  const baseline = baselineOf(obs, weekStart);

  const points: TracePoint[] = [];
  let floor = 0;
  const sample = (t: number) => {
    // Usage only falls when a reset is spent, so earlier samples bound later ones.
    if (baseline && t >= baseline.ts && t - SAMPLE_MS < baseline.ts) floor = 0;
    floor = Math.max(floor, estimateAt(t).weekly);
    points.push({ t, percent: floor });
  };
  for (let t = weekStart; t < now; t += SAMPLE_MS) sample(t);
  sample(now);

  const rate = averageRate(floor, weekStart, baseline, now);
  const ahead = rate === null ? null : forecast(floor, rate, new Date(now), new Date(resetAt));
  return {
    weekStart,
    resetAt,
    now,
    points,
    baseline,
    forecast: ahead && { landing: ahead.landing, exhaustAt: ahead.exhaustAt?.getTime() ?? null },
  };
}
