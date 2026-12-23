import { describe, expect, test } from 'bun:test';
import {
  calibrate,
  DEFAULT_RATES,
  estimate,
  latestReset,
  observationOf,
  priceUsd,
  type Observation,
  type Spend,
} from '../src/claude-usage/estimate.ts';

const tokens = (model: string, over: Partial<Record<'input' | 'output' | 'cacheRead' | 'cacheWrite5m' | 'cacheWrite1h', number>>) => ({
  model,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
  ...over,
});

const obs = (ts: number, weekly: number, fable: number | null = null): Observation => ({ ts, weekly, fable, precise: false, resetsAt: null });
const fine = (ts: number, weekly: number, fable: number | null = null): Observation => ({ ts, weekly, fable, precise: true, resetsAt: null });
const spend = (ts: number, usd: number, fable = false): Spend => ({ ts, usd, fable });
const RATES = { nonFable: 0.04, fable: 0.08 };

describe('priceUsd', () => {
  test.each([
    ['claude-opus-5-5', { input: 1e6 }, 4],
    ['claude-opus-5-5', { output: 1e6 }, 20],
    ['claude-opus-5-5', { cacheRead: 1e6 }, 0.2],
    ['claude-opus-5-5', { cacheWrite5m: 1e6, cacheWrite1h: 1e6 }, 13],
    ['claude-sonnet-5-5', { input: 1e6, output: 1e6 }, 12],
    ['claude-fable-5-2', { cacheRead: 1e6, output: 1e6 }, 40.2],
    ['claude-haiku-4-5-20251001', { input: 1e6 }, 1],
    ['some-unknown-model', { input: 1e6 }, 0],
  ])('%s %j', (model, over, usd) => {
    expect(priceUsd(tokens(model, over))).toBeCloseTo(usd, 6);
  });

  test('haiku 5.5 pays the long-prompt price once the prompt passes 100k tokens', () => {
    expect(priceUsd(tokens('claude-haiku-5-5', { input: 50_000, output: 1e6 }))).toBeCloseTo(0.505, 6);
    expect(priceUsd(tokens('claude-haiku-5-5', { input: 50_000, cacheRead: 60_000, output: 1e6 }))).toBeCloseTo(2.528, 6);
  });
});

describe('observationOf', () => {
  test('oauth body', () => {
    const body = JSON.stringify({
      limits: [
        { kind: 'weekly_all', percent: 12, resets_at: '2026-12-28T16:00:00+00:00' },
        { kind: 'weekly_scoped', percent: 30, scope_key: 'fable' },
      ],
    });
    expect(observationOf('oauth', body)).toEqual({ weekly: 12, fable: 30, precise: false, resetsAt: Date.parse('2026-12-28T16:00:00Z') });
  });

  test('oauth body with decimals prefers them', () => {
    const body = JSON.stringify({
      limits: [
        { kind: 'weekly_all', percent: 2, percent_precise: 1.9, resets_at: '2026-12-28T16:00:00+00:00' },
        { kind: 'weekly_scoped', percent: 4, percent_precise: 3.7, scope_key: 'fable' },
      ],
    });
    expect(observationOf('oauth', body)).toEqual({ weekly: 1.9, fable: 3.7, precise: true, resetsAt: Date.parse('2026-12-28T16:00:00Z') });
  });

  test('oauth body without limits falls back to seven_day', () => {
    const body = JSON.stringify({ seven_day: { utilization: 7, resets_at: '2026-12-28T16:00:00+00:00' } });
    expect(observationOf('oauth', body)).toEqual({ weekly: 7, fable: null, precise: false, resetsAt: Date.parse('2026-12-28T16:00:00Z') });
  });

  test('statusline cache and desktop sample', () => {
    const cache = JSON.stringify({ weeklyUsage: 54, fableUsage: 3, weeklyResetAt: '2026-11-02T16:00:00.288341+00:00' });
    expect(observationOf('ccstatusline', cache)).toEqual({ weekly: 54, fable: 3, precise: false, resetsAt: Date.parse('2026-11-02T16:00:00.288Z') });
    expect(observationOf('desktop', '{"sd":50}')).toEqual({ weekly: 50, fable: null, precise: false, resetsAt: null });
  });

  test('unusable bodies', () => {
    expect(observationOf('oauth', 'not json')).toBeNull();
    expect(observationOf('oauth', '{}')).toBeNull();
    expect(observationOf('web', '{"sd":1}')).toBeNull();
  });
});

describe('estimate', () => {
  test('with no observation it is the priced spend since the week began', () => {
    const e = estimate([], [spend(5, 25), spend(50, 25, true)], RATES, 10, 100);
    expect(e.weekly).toBeCloseTo(2, 6);
    expect(e.fable).toBeCloseTo(4, 6);
  });

  test('a shown percent is a ceiling, so the estimate stays inside its point', () => {
    // 5 shown means the true value is in (4, 5]; spend alone would say 8.
    const e = estimate([obs(90, 5)], [spend(20, 200)], RATES, 10, 100);
    expect(e.weekly).toBeCloseTo(5, 6);
    // Spend alone would say 1, below the point's floor.
    expect(estimate([obs(90, 5)], [spend(20, 25)], RATES, 10, 100).weekly).toBeCloseTo(4, 6);
  });

  test('after a tick it restarts from the crossed value plus later spend', () => {
    // 4 -> 5 seen between t=40 and t=50 with nothing spent in that gap: true was 4 at the tick.
    const o = [obs(40, 4), obs(50, 5)];
    const e = estimate(o, [spend(20, 500), spend(60, 10)], RATES, 10, 100);
    expect(e.weekly).toBeCloseTo(4.4, 6);
  });

  test('spend inside the gap where the tick landed counts half', () => {
    const o = [obs(40, 4), obs(50, 5)];
    const e = estimate(o, [spend(45, 10)], RATES, 10, 100);
    expect(e.weekly).toBeCloseTo(4.2, 6);
  });

  test('spend after the last observation can carry the estimate past the shown point', () => {
    const o = [obs(40, 4), obs(50, 5)];
    const e = estimate(o, [spend(60, 50)], RATES, 10, 100);
    expect(e.weekly).toBeCloseTo(6, 6);
  });

  test('a jump or a drop restarts from the middle of the shown point', () => {
    expect(estimate([obs(40, 4), obs(50, 9)], [], RATES, 10, 100).weekly).toBeCloseTo(8.5, 6);
    expect(estimate([obs(40, 60), obs(50, 10)], [spend(70, 25)], RATES, 10, 100).weekly).toBeCloseTo(10.5, 6);
  });

  test('zero shown means zero until something is spent', () => {
    expect(estimate([obs(50, 0)], [], RATES, 10, 100).weekly).toBe(0);
    expect(estimate([obs(50, 0)], [spend(60, 5)], RATES, 10, 100).weekly).toBeCloseTo(0.2, 6);
  });

  test('observations and spend from before the week are ignored', () => {
    const e = estimate([obs(5, 80), obs(50, 1)], [spend(5, 1000), spend(60, 5)], RATES, 10, 100);
    expect(e.weekly).toBeCloseTo(0.2, 6);
  });

  test('the fable limit moves at twice the fable weekly rate', () => {
    const o = [obs(40, 4, 6), obs(50, 4, 7)];
    const e = estimate(o, [spend(60, 5, true)], RATES, 10, 100);
    expect(e.fable).toBeCloseTo(6.8, 6);
  });

  test('a decimal reading is the anchor, and later spend supplies the second decimal', () => {
    const e = estimate([obs(30, 1), fine(40, 1.9)], [spend(20, 999), spend(60, 1)], RATES, 10, 100);
    expect(e.weekly).toBeCloseTo(1.94, 6);
  });

  test('a newer whole percent bounds an estimate built on an older decimal', () => {
    // 1.9 plus 0.4 of spend says 2.3, and the later ceiling of 3 agrees.
    expect(estimate([fine(40, 1.9), obs(80, 3)], [spend(60, 10)], RATES, 10, 100).weekly).toBeCloseTo(2.3, 6);
    // The later ceiling of 2 caps it.
    expect(estimate([fine(40, 1.9), obs(80, 2)], [spend(60, 10)], RATES, 10, 100).weekly).toBeCloseTo(2, 6);
  });

  test('time can be rewound to estimate an earlier moment', () => {
    const o = [obs(40, 4), obs(50, 5), obs(80, 9)];
    expect(estimate(o, [spend(60, 10), spend(90, 100)], RATES, 10, 70).weekly).toBeCloseTo(4.4, 6);
  });
});

describe('calibrate', () => {
  test('points gained between the first and last tick over the dollars spent between them', () => {
    const o = [obs(0, 10), obs(10, 11), obs(20, 11), obs(30, 12), obs(40, 14), obs(50, 17), obs(60, 17)];
    const s = [spend(5, 999), spend(15, 50), spend(35, 50), spend(45, 50), spend(55, 999)];
    // 11 at t=10 to 17 at t=50: six points for 150 dollars.
    expect(calibrate(o, s).nonFable).toBeCloseTo(0.04, 6);
  });

  test('a drop starts a new run and the runs are pooled', () => {
    const o = [obs(0, 50), obs(10, 51), obs(20, 54), obs(30, 0), obs(40, 1), obs(50, 4)];
    const s = [spend(15, 60), spend(45, 90)];
    expect(calibrate(o, s).nonFable).toBeCloseTo(6 / 150, 6);
  });

  test('fable dollars are taken out using the fable limit before fitting the rest', () => {
    const o = [obs(0, 10, 0), obs(10, 11, 1), obs(50, 21, 11)];
    // Fable limit gained 10 points on 50 dollars: 0.1 weekly points per fable dollar.
    const s = [spend(20, 50, true), spend(30, 100)];
    const r = calibrate(o, s);
    expect(r.fable).toBeCloseTo(0.1, 6);
    expect(r.nonFable).toBeCloseTo(0.05, 6);
  });

  test('decimal readings are fitted alone when they cover enough movement', () => {
    // The whole-percent reading at t=25 would read as six points gained by t=25.
    const o = [fine(0, 1.0), fine(10, 1.2), obs(25, 7), fine(50, 7.2)];
    expect(calibrate(o, [spend(30, 120)]).nonFable).toBeCloseTo(6 / 120, 6);
  });

  test('a ceiling next to a decimal is not a drop', () => {
    const o = [obs(0, 1), obs(10, 2), fine(20, 1.9), obs(30, 4), obs(40, 8)];
    expect(calibrate(o, [spend(35, 150)]).nonFable).toBeCloseTo(6 / 150, 6);
  });

  test('too little movement keeps the fallback', () => {
    expect(calibrate([obs(0, 1), obs(10, 2), obs(20, 3)], [spend(15, 1)])).toEqual(DEFAULT_RATES);
    expect(calibrate([], [])).toEqual(DEFAULT_RATES);
  });
});

describe('latestReset', () => {
  test('finds the last drop inside the week', () => {
    const o = [obs(5, 90), obs(20, 3), obs(30, 60), obs(40, 12), obs(50, 13)];
    expect(latestReset(o, 10)).toEqual({ ts: 40, before: 60, after: 12, precise: false });
  });

  test('a ceiling followed by its own decimal is not a reset', () => {
    expect(latestReset([obs(20, 2), fine(30, 1.9), obs(40, 2)], 10)).toBeNull();
  });

  test('the fall at the week boundary is not a reset', () => {
    expect(latestReset([obs(5, 90), obs(20, 3), obs(30, 4)], 10)).toBeNull();
  });
});

test('a claude.ai reading whose percents are all whole is taken as ceilings, though it fills percent_precise', () => {
  const body = JSON.stringify({
    limits: [
      { kind: 'weekly_all', percent: 3, percent_precise: 3, resets_at: '2026-12-28T16:00:00+00:00' },
      { kind: 'weekly_scoped', scope_key: 'fable', percent: 6, percent_precise: 6 },
    ],
  });
  expect(observationOf('web', body)).toEqual({ weekly: 3, fable: 6, precise: false, resetsAt: Date.parse('2026-12-28T16:00:00+00:00') });
  expect(observationOf('web', '{"maple_sundial":null}')).toBeNull();
});

test('a claude.ai reading with a decimal anywhere is precise throughout', () => {
  const body = JSON.stringify({
    limits: [
      { kind: 'weekly_all', percent: 36, percent_precise: 36, resets_at: null },
      { kind: 'weekly_scoped', scope_key: 'fable', percent: 19, percent_precise: 18.8 },
    ],
  });
  expect(observationOf('web', body)).toEqual({ weekly: 36, fable: 18.8, precise: true, resetsAt: null });
});
