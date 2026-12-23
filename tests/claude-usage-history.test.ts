import { expect, test } from 'bun:test';
import { historyStart, summarize } from '../src/claude-usage/history.ts';
import type { UsageRow } from '../src/claude-usage/store.ts';

const RATES = { nonFable: 0.04, fable: 0.08 };

function row(ts: Date, model: string, output: number, project = '/home/u/a'): UsageRow {
  return { msgId: '', ts: ts.getTime(), session: '', project, model, sidechain: false, input: 0, output, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 };
}

const ROWS = [
  // 1 AM belongs to the day before.
  row(new Date(2026, 11, 15, 1), 'claude-opus-5-5', 1_000_000),
  row(new Date(2026, 11, 14, 12), 'claude-sonnet-5-5', 1_000_000, '/home/u/b'),
  row(new Date(2026, 11, 15, 12), 'claude-fable-5-2', 1_000_000),
  row(new Date(2026, 11, 13, 12), 'claude-opus-5-5', 500_000),
];

test('by day, with days turning over at the sleep boundary', () => {
  const days = summarize(ROWS, 'day', RATES);
  expect(days.map(d => [d.key, d.messages, d.usd])).toEqual([
    ['2026-12-13', 1, 10],
    ['2026-12-14', 2, 30],
    ['2026-12-15', 1, 40],
  ]);
  expect(days[1].byFamily).toMatchObject({ opus: 20, sonnet: 10, fable: 0 });
  expect(days[1].points).toBeCloseTo(1.2, 6);
  expect(days[2].points).toBeCloseTo(3.2, 6);
});

test('by week, named by Monday', () => {
  // The 13th is a Sunday, so it closes the week of the 7th.
  expect(summarize(ROWS, 'week', RATES).map(w => [w.key, w.usd])).toEqual([['2026-12-07', 10], ['2026-12-14', 70]]);
});

test('by model and by project, largest spend first', () => {
  expect(summarize(ROWS, 'model', RATES).map(m => [m.key, m.usd])).toEqual([
    ['claude-fable-5-2', 40],
    ['claude-opus-5-5', 30],
    ['claude-sonnet-5-5', 10],
  ]);
  expect(summarize(ROWS, 'project', RATES, '/home/u').map(p => [p.key, p.usd])).toEqual([['~/a', 70], ['~/b', 10]]);
});

test('the range starts with a whole day, turning over at the sleep boundary', () => {
  expect(historyStart(new Date(2026, 11, 22, 15).getTime(), 2)).toBe(new Date(2026, 11, 20, 2).getTime());
  expect(historyStart(new Date(2026, 11, 22, 1).getTime(), 1)).toBe(new Date(2026, 11, 20, 2).getTime());
});

test('only paths under home are shortened', () => {
  const rows = [row(new Date(), 'claude-opus-5-5', 1, '/home/user2/a'), row(new Date(), 'claude-opus-5-5', 1, '/home/u')];
  expect(summarize(rows, 'project', RATES, '/home/u').map(p => p.key).sort()).toEqual(['/home/user2/a', '~']);
});
