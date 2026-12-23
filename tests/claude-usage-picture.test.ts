import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { currentReset, fitPicture, loadPicture, observationsFrom } from '../src/claude-usage/picture.ts';
import { openStore, type Store } from '../src/claude-usage/store.ts';

const WEEK = 7 * 86_400_000;
const RESET = Date.parse('2026-12-14T16:00:00Z');
const START = RESET - WEEK;
const HOUR = 3_600_000;

let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'claude-usage-picture-'));
  store = openStore(join(dir, 'events.db'));
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const oauth = (weekly: number, fable: number) =>
  JSON.stringify({
    limits: [
      { kind: 'weekly_all', percent: weekly, resets_at: '2026-12-14T16:00:00+00:00' },
      { kind: 'weekly_scoped', percent: fable, scope_key: 'fable' },
    ],
  });

function message(id: string, ts: number, model: string, outputTokens: number): string {
  return JSON.stringify({
    type: 'assistant',
    timestamp: new Date(ts).toISOString(),
    sessionId: 's',
    cwd: '/p',
    message: { id, model, usage: { output_tokens: outputTokens } },
  });
}

test('a held reading becomes an observation at each end', () => {
  store.recordSnapshot('oauth', oauth(3, 0), 100);
  store.recordSnapshot('oauth', oauth(3, 0), 200);
  store.recordSnapshot('desktop', '{"sd":3}', 150);
  store.recordSnapshot('web', '{}', 160);
  expect(observationsFrom(store.readings(0)).map(o => [o.ts, o.weekly])).toEqual([[100, 3], [150, 3], [200, 3]]);
});

describe('currentReset', () => {
  const obs = [{ ts: 1, weekly: 1, fable: null, precise: false, resetsAt: RESET }];
  test('a reset still ahead is used as is', () => {
    expect(currentReset(obs, RESET - HOUR)).toBe(RESET);
  });
  test('a reset already passed rolls forward by whole weeks', () => {
    expect(currentReset(obs, RESET)).toBe(RESET + WEEK);
    expect(currentReset(obs, RESET + WEEK + HOUR)).toBe(RESET + 2 * WEEK);
  });
  test('no reading names one', () => {
    expect(currentReset([{ ts: 1, weekly: 1, fable: null, precise: false, resetsAt: null }], 5)).toBeNull();
  });
});

describe('loadPicture', () => {
  const fit = { rates: { nonFable: 0.04, fable: 0.08 }, typical: null };

  test('estimates inside the shown point from spend logged after the last tick', () => {
    store.recordSnapshot('oauth', oauth(4, 0), START + 10 * HOUR);
    store.recordSnapshot('oauth', oauth(5, 0), START + 11 * HOUR);
    // One million Opus output tokens is 20 dollars: 0.8 of a point.
    store.ingestLines([
      message('before', START - HOUR, 'claude-opus-5-5', 5_000_000),
      message('early', START + HOUR, 'claude-opus-5-5', 5_000_000),
      message('late', START + 12 * HOUR, 'claude-opus-5-5', 500_000),
      message('sonnet', START + 12 * HOUR, 'claude-sonnet-5-5', 1_000_000),
    ]);

    const p = loadPicture(store, START + 13 * HOUR, fit)!;
    expect(p.resetAt).toBe(RESET);
    expect(p.estimate.weekly).toBeCloseTo(4.8, 6);
    expect(p.shown?.weekly).toBe(5);
    expect(p.spentSinceShown).toBeCloseTo(20, 6);
    expect(p.opusShare).toBeCloseTo(110 / 120, 6);
    expect(p.baseline.weekly).toBeNull();
  });

  test('a reset spent this week becomes the baseline and the start of the day', () => {
    store.recordSnapshot('oauth', oauth(60, 100), START + 70 * HOUR);
    store.recordSnapshot('oauth', oauth(10, 0), START + 71 * HOUR);

    const p = loadPicture(store, START + 72 * HOUR, fit)!;
    expect(p.baseline.weekly).toEqual({ ts: START + 71 * HOUR, percent: 9.5 });
    expect(p.baseline.fable).toEqual({ ts: START + 71 * HOUR, percent: 0 });
    expect(p.dayStart.ts).toBe(START + 71 * HOUR);
    expect(p.dayStart.estimate.weekly).toBeCloseTo(9.5, 6);
  });

  test('while usage counts half, spend moves the estimate half as far', () => {
    const start = Date.parse('2026-12-21T16:00:00Z');
    const body = (n: number) => oauth(n, 0).replaceAll('2026-12-14T16', '2026-12-28T16');
    store.recordSnapshot('oauth', body(4), start + HOUR);
    store.recordSnapshot('oauth', body(5), start + 2 * HOUR);
    store.ingestLines([message('early', start + HOUR + 1, 'claude-opus-5-6', 5_000_000), message('late', start + 12 * HOUR, 'claude-opus-5-6', 1_000_000)]);
    // 20 dollars at 0.04 points each would be 0.8 at the usual rate, on top of 5 less the ceiling.
    const before = loadPicture(store, start + 11 * HOUR, fit)!.estimate.weekly;
    expect(loadPicture(store, start + 13 * HOUR, fit)!.estimate.weekly - before).toBeCloseTo(0.4, 6);
  });

  test('early in the week demand comes from the weeks before, later from this one', () => {
    store.recordSnapshot('oauth', oauth(1, 0), START + HOUR);
    store.ingestLines([1, 2, 3, 4].map(w => message(`w${w}`, START - w * WEEK + 5 * HOUR, 'claude-fable-5-2', 25_000_000)));
    const early = fitPicture(store, START + HOUR)!;
    // 1000 dollars of Fable a week at 0.08 points each.
    expect(early.typical).toEqual({ weekly: 80, fable: 160 });
    expect(early.demand).toEqual({ perHour: 80 / 119, fableShare: 1, basis: 'typical' });

    store.recordSnapshot('oauth', oauth(34, 34), START + 48 * HOUR);
    const later = loadPicture(store, START + 48 * HOUR, fit)!.demand!;
    expect(later.basis).toBe('week');
    expect(later.perHour).toBeCloseTo(33.5 / 34, 6);
    expect(later.fableShare).toBeCloseTo(0.5, 6);
  });

  test('nothing to go on without a reading that names the reset', () => {
    expect(loadPicture(store, START + HOUR, fit)).toBeNull();
  });
});
