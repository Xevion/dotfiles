import { expect, test } from 'bun:test';
import { limitsIn } from '../src/claude-usage/commands/show.ts';
import { dynamicLines, webRows } from '../src/claude-usage/view.ts';

const grant = (left: number) => ({
  cedar_ember: {
    grants: [{ id: 'launch-2610-fable', resets_total: 3, resets_left: left, ends_at: '2099-03-09T07:59:00+00:00', clears: ['seven_day_overage_included'] }],
  },
});

test('the reset row comes from the limits response when no browser session answered', () => {
  const rows = webRows(null, null, null, grant(2));
  expect(rows.map(r => [r.label, r.value])).toEqual([['Fable resets', '2 left']]);
});

test('a fresh limits response wins over a stale web body, and only web rows are marked stale', () => {
  const rows = webRows(JSON.stringify(grant(3)), null, 2 * 3600_000, grant(1));
  expect(rows).toHaveLength(1);
  expect(rows[0].value).toBe('1 left');
  expect(rows[0].context).not.toContain('as of');
});

test('without grants in the limits response the web body still supplies them', () => {
  const rows = webRows(JSON.stringify(grant(3)), null, 2 * 3600_000, {});
  expect(rows[0].value).toBe('3 left');
  expect(rows[0].context).toContain('(as of 2h ago)');
});

test('limits taken from a claude.ai body leave its credit entries out of the table', () => {
  const body = JSON.stringify({
    limits: [{ kind: 'weekly_all', group: 'weekly', percent: 4, resets_at: '2099-12-28T16:00:00+00:00' }],
    maple_sundial: { utilization: 0.23, resets_at: '2099-12-28T16:00:00+00:00', used_dollars: 1.14, limit_dollars: 500 },
  });
  const raw = limitsIn(body);
  expect(raw).not.toBeNull();
  expect(dynamicLines(raw!).join('\n')).not.toContain('Maple');
  expect(limitsIn('{"maple_sundial":null}')).toBeNull();
});
