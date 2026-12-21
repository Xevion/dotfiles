import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { currentReset, loadPicture, observationsFrom } from '../src/claude-usage/picture.ts';
import { openStore, type Store } from '../src/claude-usage/store.ts';

const WEEK = 7 * 86_400_000;
const RESET = Date.parse('2026-12-28T16:00:00Z');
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
      { kind: 'weekly_all', percent: weekly, resets_at: '2026-12-28T16:00:00+00:00' },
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
  const rates = { nonFable: 0.04, fable: 0.08 };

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

    const p = loadPicture(store, START + 13 * HOUR, rates)!;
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

    const p = loadPicture(store, START + 72 * HOUR, rates)!;
    expect(p.baseline.weekly).toEqual({ ts: START + 71 * HOUR, percent: 9.5 });
    expect(p.baseline.fable).toEqual({ ts: START + 71 * HOUR, percent: 0 });
    expect(p.dayStart.ts).toBe(START + 71 * HOUR);
    expect(p.dayStart.estimate.weekly).toBeCloseTo(9.5, 6);
  });

  test('nothing to go on without a reading that names the reset', () => {
    expect(loadPicture(store, START + HOUR, rates)).toBeNull();
  });
});
