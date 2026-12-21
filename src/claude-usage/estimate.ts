/**
 * Decimal estimate of the account limits. The usage endpoint reports one decimal, and
 * other sources only the whole percent, which is the ceiling of the true value. The
 * rest is predicted from the tokens logged locally, priced at API rates.
 */

export interface TokenCounts {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
}

/** USD per million tokens: input, 5m cache write, 1h cache write, cache read, output. */
type Price = readonly [number, number, number, number, number];

// First match wins, so a longer id sits above the id it extends.
const PRICES: ReadonlyArray<readonly [string, Price]> = [
  ['fable-5-2', [8, 10, 16, 0.2, 40]],
  ['fable-5-1', [10, 12.5, 20, 0.25, 50]],
  ['fable-5', [10, 12.5, 20, 1, 50]],
  ['opus-5-6', [4, 5, 8, 0.2, 20]],
  ['opus-5-5', [4, 5, 8, 0.2, 20]],
  ['opus-5', [5, 6.25, 10, 0.5, 25]],
  ['opus-4-1', [15, 18.75, 30, 1.5, 75]],
  ['opus-4-5', [5, 6.25, 10, 0.5, 25]],
  ['opus-4-6', [5, 6.25, 10, 0.5, 25]],
  ['opus-4-7', [5, 6.25, 10, 0.5, 25]],
  ['opus-4-8', [5, 6.25, 10, 0.5, 25]],
  ['opus-4', [15, 18.75, 30, 1.5, 75]],
  ['sonnet-5-6', [2, 2.5, 4, 0.1, 10]],
  ['sonnet-5-5', [2, 2.5, 4, 0.1, 10]],
  ['sonnet-5', [2, 2.5, 4, 0.2, 10]],
  ['sonnet-4', [3, 3.75, 6, 0.3, 15]],
  ['haiku-4-5', [1, 1.25, 2, 0.1, 5]],
];
const HAIKU_55: Price = [0.1, 0.125, 0.2, 0.01, 0.5];
const HAIKU_55_LONG: Price = [0.5, 0.625, 1, 0.05, 2.5];
const HAIKU_55_LONG_PROMPT = 100_000;

function priceFor(t: TokenCounts): Price | null {
  if (t.model.includes('haiku-5-5')) {
    const prompt = t.input + t.cacheRead + t.cacheWrite5m + t.cacheWrite1h;
    return prompt > HAIKU_55_LONG_PROMPT ? HAIKU_55_LONG : HAIKU_55;
  }
  return PRICES.find(([id]) => t.model.includes(id))?.[1] ?? null;
}

/** What one message would have cost on the API; 0 for a model with no known price. */
export function priceUsd(t: TokenCounts): number {
  const p = priceFor(t);
  if (!p) return 0;
  return (t.input * p[0] + t.cacheWrite5m * p[1] + t.cacheWrite1h * p[2] + t.cacheRead * p[3] + t.output * p[4]) / 1e6;
}

export function isFable(model: string): boolean {
  return model.includes('fable');
}

export interface Spend {
  ts: number;
  usd: number;
  fable: boolean;
}

/** The limits as one source showed them at one moment. */
export interface Observation {
  ts: number;
  weekly: number;
  fable: number | null;
  /** True when the values carry one decimal; false when they are whole-percent ceilings. */
  precise: boolean;
  resetsAt: number | null;
}

function finite(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function isoMs(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? null : ms;
}

/** Reads the limits out of a stored snapshot body; null when the source or shape is unusable. */
export function observationOf(source: string, body: string): Omit<Observation, 'ts'> | null {
  let raw: any;
  try {
    raw = JSON.parse(body);
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== 'object') return null;

  // claude.ai fills percent_precise with the whole percent, so only the token endpoint has decimals.
  if (source === 'oauth' || source === 'web') {
    const limits: any[] = Array.isArray(raw.limits) ? raw.limits : [];
    const all = limits.find(l => l?.kind === 'weekly_all');
    const fable = limits.find(l => l?.kind === 'weekly_scoped' && l?.scope_key === 'fable');
    const precise = source === 'oauth' && finite(all?.percent_precise) !== null;
    const weekly = (precise ? finite(all?.percent_precise) : null) ?? finite(all?.percent) ?? finite(raw.seven_day?.utilization);
    if (weekly === null) return null;
    return {
      weekly,
      fable: precise ? finite(fable?.percent_precise) ?? finite(fable?.percent) : finite(fable?.percent),
      precise,
      resetsAt: isoMs(all?.resets_at) ?? isoMs(raw.seven_day?.resets_at),
    };
  }
  if (source === 'ccstatusline') {
    const weekly = finite(raw.weeklyUsage);
    if (weekly === null) return null;
    return { weekly, fable: finite(raw.fableUsage), precise: false, resetsAt: isoMs(raw.weeklyResetAt) };
  }
  if (source === 'desktop') {
    const weekly = finite(raw.sd);
    return weekly === null ? null : { weekly, fable: null, precise: false, resetsAt: null };
  }
  return null;
}

/** Weekly points per API dollar, by model family. */
export interface Rates {
  nonFable: number;
  fable: number;
}

// Measured on this account in December 2026: about 25 dollars of Opus and Sonnet per
// weekly point, and Fable moving its own limit at least 1.5 times faster than its price.
export const DEFAULT_RATES: Rates = { nonFable: 1 / 25, fable: 2 / 25 };

/** The Fable limit is half the weekly one, so a Fable dollar moves it twice as far. */
const FABLE_LIMIT_PER_WEEKLY = 2;
const MIN_CALIBRATION_POINTS = 5;

interface Point {
  ts: number;
  value: number;
  /** Width of the band the true value lies in: 0.1 for a decimal reading, 1 for a ceiling. */
  step: number;
}

const PRECISE_STEP = 0.1;
// Sources of different precision disagree by up to a point; only a larger fall is a reset.
const RESET_DROP = 1.5;

function series(obs: Observation[], pick: (o: Observation) => number | null, preciseOnly = false): Point[] {
  const out: Point[] = [];
  for (const o of obs) {
    const value = pick(o);
    if (value === null || (preciseOnly && !o.precise)) continue;
    out.push({ ts: o.ts, value, step: o.precise ? PRECISE_STEP : 1 });
  }
  return out;
}

/** Dollars up to each moment, so a sum over any span is two lookups. */
interface RunningTotals {
  ts: Float64Array;
  fable: Float64Array;
  other: Float64Array;
}

const running = new WeakMap<Spend[], RunningTotals>();

function runningTotals(spend: Spend[]): RunningTotals {
  const sorted = [...spend].sort((a, b) => a.ts - b.ts);
  const fable = new Float64Array(sorted.length + 1);
  const other = new Float64Array(sorted.length + 1);
  sorted.forEach((s, i) => {
    fable[i + 1] = fable[i] + (s.fable ? s.usd : 0);
    other[i + 1] = other[i] + (s.fable ? 0 : s.usd);
  });
  return { ts: Float64Array.from(sorted, s => s.ts), fable, other };
}

/** How many entries are at or before `at`. */
function countUntil(ts: Float64Array, at: number): number {
  let low = 0;
  let high = ts.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (ts[mid] <= at) low = mid + 1;
    else high = mid;
  }
  return low;
}

function sumSpend(spend: Spend[], from: number, to: number, fable: boolean | null): number {
  let totals = running.get(spend);
  if (!totals) running.set(spend, (totals = runningTotals(spend)));
  const a = countUntil(totals.ts, from);
  const b = countUntil(totals.ts, to);
  if (b <= a) return 0;
  const own = totals.fable[b] - totals.fable[a];
  const other = totals.other[b] - totals.other[a];
  return fable === null ? own + other : fable ? own : other;
}

/**
 * Spans from the first to the last change of each rising run. A tick is seen right
 * after the true value crosses a whole number, so the points gained between two ticks
 * are known far better than the position of any single reading.
 */
function risingSpans(points: Point[]): { from: number; to: number; gained: number }[] {
  const spans: { from: number; to: number; gained: number }[] = [];
  let first: Point | null = null;
  let last: Point | null = null;
  const flush = () => {
    if (first && last && last.value > first.value) spans.push({ from: first.ts, to: last.ts, gained: last.value - first.value });
    first = last = null;
  };
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const cur = points[i];
    if (cur.value < prev.value - RESET_DROP) flush();
    else if (cur.value > (last ?? prev).value) {
      first ??= cur;
      last = cur;
    }
  }
  flush();
  return spans;
}

function fit(obs: Observation[], pick: (o: Observation) => number | null, usd: (from: number, to: number) => { own: number; other: number }) {
  // Decimal readings alone give the cleaner fit; whole percents fill in when there are too few.
  for (const preciseOnly of [true, false]) {
    let points = 0;
    let own = 0;
    let other = 0;
    for (const s of risingSpans(series(obs, pick, preciseOnly))) {
      const spent = usd(s.from, s.to);
      points += s.gained;
      own += spent.own;
      other += spent.other;
    }
    if (points >= MIN_CALIBRATION_POINTS) return { points, own, other };
  }
  return null;
}

/** Fits the rates from logged readings and spend; a family with too little movement keeps its fallback. */
export function calibrate(obs: Observation[], spend: Spend[], fallback: Rates = DEFAULT_RATES): Rates {
  const split = (from: number, to: number) => ({ own: sumSpend(spend, from, to, true), other: sumSpend(spend, from, to, false) });

  const f = fit(obs, o => o.fable, split);
  const fable = f && f.own > 0 ? f.points / FABLE_LIMIT_PER_WEEKLY / f.own : fallback.fable;

  const w = fit(obs, o => o.weekly, split);
  const nonFablePoints = w ? w.points - fable * w.own : 0;
  const nonFable = w && w.other > 0 && nonFablePoints >= MIN_CALIBRATION_POINTS ? nonFablePoints / w.other : fallback.nonFable;

  return { nonFable, fable };
}

function estimateSeries(points: Point[], gained: (from: number, to: number) => number, weekStart: number, now: number): number {
  const inWeek = points.filter(p => p.ts >= weekStart && p.ts <= now);
  const latest = inWeek.at(-1);
  if (!latest) return gained(weekStart, now);

  let anchorTs = weekStart;
  let anchorValue = 0;
  const precise = inWeek.findLast(p => p.step < 1);
  if (precise) {
    anchorTs = precise.ts;
    anchorValue = precise.value;
  } else {
    for (let i = inWeek.length - 1; i > 0; i--) {
      const prev = inWeek[i - 1];
      const cur = inWeek[i];
      if (cur.value === prev.value) continue;
      anchorTs = cur.ts;
      // One point up: the true value passed prev.value somewhere inside the gap.
      anchorValue = cur.value === prev.value + 1
        ? Math.min(cur.value, prev.value + gained(prev.ts, cur.ts) / 2)
        : cur.value - 0.5;
      break;
    }
  }

  // A decimal reading is taken as rounded, a whole percent as a ceiling.
  const floor = Math.max(0, latest.step < 1 ? latest.value - latest.step / 2 : latest.value - 1);
  const ceiling = latest.value + gained(latest.ts, now);
  return Math.min(ceiling, Math.max(floor, anchorValue + gained(anchorTs, now)));
}

export interface Estimate {
  weekly: number;
  fable: number;
}

/** Best guess of the true limits at `now`, which may be a past moment. */
export function estimate(obs: Observation[], spend: Spend[], rates: Rates, weekStart: number, now: number): Estimate {
  const weeklyGain = (from: number, to: number) =>
    rates.nonFable * sumSpend(spend, from, to, false) + rates.fable * sumSpend(spend, from, to, true);
  const fableGain = (from: number, to: number) => FABLE_LIMIT_PER_WEEKLY * rates.fable * sumSpend(spend, from, to, true);
  return {
    weekly: estimateSeries(series(obs, o => o.weekly), weeklyGain, weekStart, now),
    fable: estimateSeries(series(obs, o => o.fable), fableGain, weekStart, now),
  };
}

export interface LimitReset {
  ts: number;
  before: number;
  after: number;
  /** Whether `after` carries a decimal. */
  precise: boolean;
}

/** The last time the weekly percent fell inside the week, which only a spent reset does. */
export function latestReset(obs: Observation[], weekStart: number): LimitReset | null {
  for (let i = obs.length - 1; i > 0; i--) {
    const prev = obs[i - 1];
    const cur = obs[i];
    if (prev.ts < weekStart) break;
    if (cur.weekly < prev.weekly - RESET_DROP) return { ts: cur.ts, before: prev.weekly, after: cur.weekly, precise: cur.precise };
  }
  return null;
}
