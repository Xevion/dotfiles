/**
 * Decimal estimate of the account limits. The usage endpoints report one decimal, and
 * other sources only the whole percent, which is the ceiling of the true value. The
 * rest is predicted from the tokens logged locally, priced at API rates.
 */

import { asNumber, asObject, asObjects, asTime, parseObject, type Json } from './json.ts';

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

const READING_SOURCES = new Set(['oauth', 'web', 'ccstatusline', 'desktop']);

type Reading = Omit<Observation, 'ts'>;

/** The limits in a response of either endpoint. */
function endpointReading(raw: Json, source: 'oauth' | 'web'): Reading | null {
  const limits = asObjects(raw.limits);
  const all = limits.find(l => l.kind === 'weekly_all');
  const fable = limits.find(l => l.kind === 'weekly_scoped' && l.scope_key === 'fable');
  const sevenDay = asObject(raw.seven_day);

  const decimals = limits.map(l => asNumber(l.percent_precise)).filter(p => p !== null);
  // claude.ai has filled the precise field with ceilings before, so there a decimal has to prove it.
  const precise = asNumber(all?.percent_precise) !== null && (source === 'oauth' || decimals.some(p => !Number.isInteger(p)));
  const percent = (l: Json | undefined) => (precise ? asNumber(l?.percent_precise) : null) ?? asNumber(l?.percent);

  const weekly = percent(all) ?? asNumber(sevenDay?.utilization);
  if (weekly === null) return null;
  return { weekly, fable: percent(fable), precise, resetsAt: asTime(all?.resets_at) ?? asTime(sevenDay?.resets_at) };
}

/** Reads the limits out of a stored snapshot body; null when the source or shape is unusable. */
export function observationOf(source: string, body: string): Reading | null {
  // Snapshots of other kinds share the log, and most of them are not worth parsing.
  if (!READING_SOURCES.has(source)) return null;
  const raw = parseObject(body);
  if (!raw) return null;
  if (source === 'oauth' || source === 'web') return endpointReading(raw, source);

  const weekly = asNumber(source === 'desktop' ? raw.sd : raw.weeklyUsage);
  if (weekly === null) return null;
  if (source === 'desktop') return { weekly, fable: null, precise: false, resetsAt: null };
  return { weekly, fable: asNumber(raw.fableUsage), precise: false, resetsAt: asTime(raw.weeklyResetAt) };
}

/** Weekly points per API dollar, by model family. */
export interface Rates {
  nonFable: number;
  fable: number;
}

/** What a full Fable limit is of the weekly one, so a Fable dollar moves its own limit twice as far. */
export const FABLE_SHARE_OF_WEEKLY = 0.5;

// Measured on this account in December 2026: about 25 dollars of Opus and Sonnet per
// weekly point, and Fable moving its own limit at least 1.5 times faster than its price.
export const DEFAULT_RATES: Rates = { nonFable: 1 / 25, fable: 2 / 25 };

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

/** Dollars after `from` up to `to`, of Fable or of everything else. */
function sumSpend(spend: Spend[], from: number, to: number, fable: boolean): number {
  let totals = running.get(spend);
  if (!totals) running.set(spend, (totals = runningTotals(spend)));
  const a = countUntil(totals.ts, from);
  const b = countUntil(totals.ts, to);
  if (b <= a) return 0;
  const sums = fable ? totals.fable : totals.other;
  return sums[b] - sums[a];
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
  const fable = f && f.own > 0 ? (f.points * FABLE_SHARE_OF_WEEKLY) / f.own : fallback.fable;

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

/** Best guess of the true limits at any moment of the week, for asking about many of them. */
export function estimator(obs: Observation[], spend: Spend[], rates: Rates, weekStart: number): (at: number) => Estimate {
  const weeklyGain = (from: number, to: number) =>
    rates.nonFable * sumSpend(spend, from, to, false) + rates.fable * sumSpend(spend, from, to, true);
  const fableGain = (from: number, to: number) => (rates.fable * sumSpend(spend, from, to, true)) / FABLE_SHARE_OF_WEEKLY;
  const weekly = series(obs, o => o.weekly);
  const fable = series(obs, o => o.fable);
  return at => ({
    weekly: estimateSeries(weekly, weeklyGain, weekStart, at),
    fable: estimateSeries(fable, fableGain, weekStart, at),
  });
}

/** The estimate at one moment, which may be a past one. */
export function estimate(obs: Observation[], spend: Spend[], rates: Rates, weekStart: number, at: number): Estimate {
  return estimator(obs, spend, rates, weekStart)(at);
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
