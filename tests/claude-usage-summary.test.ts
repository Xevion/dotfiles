import { expect, test } from 'bun:test';
import stringWidth from 'string-width';
import { stripVTControlCharacters } from 'util';
import { bar, heldLines, limitLines } from '../src/claude-usage/summary.ts';

const plain = (lines: string[]) => lines.map(stripVTControlCharacters);

test('a bar fills in eighths of a cell and marks the even pace', () => {
  expect(stripVTControlCharacters(bar(50, null, 4))).toBe('\u2588\u2588  ');
  expect(stripVTControlCharacters(bar(37.5, 90, 4))).toBe('\u2588\u258C \u2502');
  expect(stripVTControlCharacters(bar(250, 100, 4))).toBe('\u2588\u2588\u2588\u2502');
});

test('limits that end together share one reset line, and none is wider than asked', () => {
  const at = new Date(Date.now() + 5 * 86_400_000).toISOString();
  const soon = new Date(Date.now() + 3_600_000).toISOString();
  const weekly = [
    { kind: 'weekly_all', percent: 40, resets_at: at },
    { kind: 'weekly_scoped', percent: 20, resets_at: at, scope_key: 'fable', scope: { model: { display_name: 'Fable' } } },
  ];
  const lines = plain(limitLines({ limits: weekly }, null, 80));
  expect(lines.map(l => l.trim().split(' ')[0])).toEqual(['Weekly', 'Fable', 'Resets']);
  const both = plain(limitLines({ limits: [...weekly, { kind: 'session', percent: 5, resets_at: soon }] }, null, 80));
  expect(both.filter(l => l.includes('resets'))).toHaveLength(2);
  expect(both.every(l => stringWidth(l) <= 80)).toBe(true);
});

test('an entry too long for one line moves its end date below instead of losing it', () => {
  const row = { label: 'Fable resets', value: '3 left', percent: null, note: 'now returns 31 pts (64% -> 33%), up to 50 if 53% of the rest is Fable', until: 'expire Mar 8, in 11 weeks' };
  const lines = plain(heldLines([row], null, 70));
  expect(lines.every(l => stringWidth(l) <= 70)).toBe(true);
  expect(lines.join(' ')).toContain('is Fable');
  expect(lines.at(-1)?.trim()).toBe('expire Mar 8, in 11 weeks');
});
