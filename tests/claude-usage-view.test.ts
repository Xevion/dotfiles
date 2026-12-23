import { expect, test } from 'bun:test';
import { webRows } from '../src/claude-usage/extras.ts';
import { limitsIn } from '../src/claude-usage/update.ts';
import { usageLines } from '../src/claude-usage/view.ts';

const grant = (left: number) => ({
  cedar_ember: {
    grants: [{ id: 'launch-2610-fable', resets_total: 3, resets_left: left, ends_at: '2099-03-09T07:59:00+00:00', clears: ['seven_day_overage_included'] }],
  },
});

test('the reset row comes from the limits response when no browser session answered', () => {
  const rows = webRows({ raw: grant(2), web: null, webStaleMs: null, picture: null }, Date.now());
  expect(rows.map(r => [r.label, r.value])).toEqual([['Fable resets', '2 left']]);
});

test('a fresh limits response wins over a stale web body, and only web rows are marked stale', () => {
  const rows = webRows({ raw: grant(1), web: JSON.stringify(grant(3)), webStaleMs: 2 * 3600_000, picture: null }, Date.now());
  expect(rows).toHaveLength(1);
  expect(rows[0].value).toBe('1 left');
  expect(rows[0].until).not.toContain('as of');
});

test('without grants in the limits response the web body still supplies them', () => {
  const rows = webRows({ raw: {}, web: JSON.stringify(grant(3)), webStaleMs: 2 * 3600_000, picture: null }, Date.now());
  expect(rows[0].value).toBe('3 left');
  expect(rows[0].until).toContain('(as of 2h ago)');
});

test('limits taken from a claude.ai body leave its credit entries out of the table', () => {
  const body = JSON.stringify({
    limits: [{ kind: 'weekly_all', group: 'weekly', percent: 4, resets_at: '2099-12-28T16:00:00+00:00' }],
    maple_sundial: { utilization: 0.23, resets_at: '2099-12-28T16:00:00+00:00', used_dollars: 1.14, limit_dollars: 500 },
  });
  const raw = limitsIn(body);
  expect(raw).not.toBeNull();
  expect(usageLines(raw!).join('\n')).not.toContain('Maple');
  expect(limitsIn('{"maple_sundial":null}')).toBeNull();
});
