import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ApiError } from '../src/claude-usage/api.ts';
import { Blocked, refreshLimits } from '../src/claude-usage/refresh.ts';
import { openStore, type Store } from '../src/claude-usage/store.ts';

let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'claude-usage-refresh-'));
  store = openStore(join(dir, 'events.db'));
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

test('a response is stored as a reading', async () => {
  await refreshLimits(store, async () => ({ limits: [] }), { now: () => 1000 });
  expect(store.latestSnapshot('oauth')).toEqual({ firstSeen: 1000, lastSeen: 1000, body: '{"limits":[]}' });
});

test('after a 429 background readings wait out the time the server named, and one asked for by a person does not', async () => {
  let calls = 0;
  const refuse = async () => {
    calls++;
    throw new ApiError('429', 429, 120_000);
  };
  const ok = async () => {
    calls++;
    return {};
  };

  await expect(refreshLimits(store, refuse, { now: () => 1000 })).rejects.toBeInstanceOf(ApiError);
  await expect(refreshLimits(store, ok, { now: () => 60_000 })).rejects.toBeInstanceOf(Blocked);
  expect(calls).toBe(1);

  await refreshLimits(store, ok, { now: () => 60_000, onDemand: true });
  expect(calls).toBe(2);

  await refreshLimits(store, ok, { now: () => 121_001 });
  expect(calls).toBe(3);
});

test('a 429 with no wait named blocks for five minutes, and other failures do not block', async () => {
  await expect(refreshLimits(store, async () => { throw new ApiError('500', 500, null); }, { now: () => 0 })).rejects.toBeInstanceOf(ApiError);
  await refreshLimits(store, async () => ({}), { now: () => 1 });

  await expect(refreshLimits(store, async () => { throw new ApiError('429', 429, null); }, { now: () => 10 })).rejects.toBeInstanceOf(ApiError);
  await expect(refreshLimits(store, async () => ({}), { now: () => 299_000 })).rejects.toBeInstanceOf(Blocked);
  await refreshLimits(store, async () => ({}), { now: () => 300_011 });
});
