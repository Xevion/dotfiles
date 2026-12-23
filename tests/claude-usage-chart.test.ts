import { describe, expect, test } from 'bun:test';
import { stripVTControlCharacters } from 'util';
import { inflateSync } from 'zlib';
import { forecastAt, framed, paceAt, plotCells, plotSvg, usedAt } from '../src/claude-usage/chart.ts';
import { detectTier, imageEscape, straightAlpha } from '../src/claude-usage/graphics.ts';
import { octant } from '../src/claude-usage/octants.ts';
import { screenRows } from '../src/claude-usage/panel.ts';
import type { Trace } from '../src/claude-usage/trace.ts';

const DAY = 86_400_000;
const start = new Date(2026, 11, 21, 10).getTime();
// Half the week gone at a steady climb to 40%.
const trace: Trace = {
  weekStart: start,
  resetAt: start + 7 * DAY,
  now: start + 3.5 * DAY,
  points: Array.from({ length: 36 }, (_, i) => ({ t: start + (i / 35) * 3.5 * DAY, percent: (i / 35) * 40 })),
  baseline: null,
  forecast: { landing: 80, exhaustAt: null },
};
const plain = (lines: string[]) => lines.map(stripVTControlCharacters);

test('octants map a filling to its character, old block characters included', () => {
  expect(octant(0)).toBe(' ');
  expect(octant(0xff)).toBe('\u2588');
  expect(octant(0b00001111)).toBe('\u2580');
  expect(octant(0b11110000)).toBe('\u2584');
  expect(octant(0b00000100)).toBe(String.fromCodePoint(0x1cd00));
  expect(octant(0b11111110)).toBe(String.fromCodePoint(0x1cde5));
});

describe('series', () => {
  test('usage is unknown after now and the forecast runs from now to its landing', () => {
    expect(usedAt(trace, trace.now)).toBe(40);
    expect(usedAt(trace, trace.now + 1)).toBeNull();
    expect(forecastAt(trace, trace.now - 1)).toBeNull();
    expect(forecastAt(trace, trace.resetAt)).toBe(80);
    expect(forecastAt(trace, trace.now + 1.75 * DAY)).toBeCloseTo(60, 5);
  });

  test('a forecast that runs out holds 100 from then on', () => {
    const out = { ...trace, forecast: { landing: 100, exhaustAt: trace.now + DAY } };
    expect(forecastAt(out, trace.now + 0.5 * DAY)).toBeCloseTo(70, 5);
    expect(forecastAt(out, trace.now + 2 * DAY)).toBe(100);
  });
});

test('the pace reaches 100 at a planned reset and starts over to the end of the week', () => {
  const resetAt = start + 3.5 * DAY;
  const planned = { ...trace, plan: { label: 'Hold', path: [], resetAt } };
  expect(paceAt(planned, resetAt - 1000)).toBeCloseTo(100, 1);
  expect(paceAt(planned, resetAt)).toBe(0);
  expect(paceAt(planned, trace.resetAt)).toBeCloseTo(100, 6);
  expect(paceAt(planned, start + DAY)).toBeGreaterThan(paceAt(trace, start + DAY));
});

describe('plotCells', () => {
  test('blocks draw a bar a column, rising with usage and absent after now', () => {
    const rows = plain(plotCells(trace, 20, 5, 'block'));
    expect(rows).toHaveLength(5);
    const height = (c: number) => rows.filter(r => /[\u2581-\u2588]/.test(r[c])).length;
    expect(height(9)).toBe(2);
    expect(height(2)).toBe(1);
    expect(height(12)).toBe(0);
  });

  test('octants fill under the line and braille draws only the line', () => {
    const filled = plain(plotCells(trace, 20, 5, 'octant'));
    const lined = plain(plotCells(trace, 20, 5, 'braille'));
    expect([...filled[4]][5]).toBe('\u2588');
    expect([...lined[4]][0]).toMatch(/[\u2801-\u28FF]/);
    expect([...filled[0]].length).toBe(20);
    expect([...lined[0]].length).toBe(20);
  });
});

test('the frame adds the scale, a day axis starting at the week start, and a legend', () => {
  const lines = plain(framed(trace, Array<string>(5).fill(' '.repeat(70)), 70));
  expect(lines[0].startsWith('100 ')).toBe(true);
  expect(lines[4].startsWith('  0 ')).toBe(true);
  expect(lines[5].trim().split(/\s+/)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  expect(lines[6]).toContain('used ~40.0%');
  expect(lines[6]).toContain('ends the week at 80%');
});

test('the svg has the size asked for and one line each for usage, pace and forecast', () => {
  const svg = plotSvg(trace, 800, 300);
  expect(svg).toContain('width="800" height="300"');
  expect(svg.match(/<polyline/g)).toHaveLength(3);
});

describe('imageEscape', () => {
  test('a large image is sent in chunks that join back into its pixels', () => {
    // Noise, so that it stays large once deflated.
    const rgba = new Uint8Array(40 * 50 * 4).map((_, i) => (i * 7919) % 251);
    const parts = imageEscape({ width: 40, height: 50, rgba }, { id: 9, cols: 40, rows: 6 }).split('\x1B\\').filter(Boolean);
    const fields = parts.map(p => p.slice(3).split(';'));
    expect(fields[0][0]).toStartWith('a=T,f=32,s=40,v=50,o=z,i=9,c=40,r=6,z=-1,C=1,q=2,m=');
    expect(fields.at(-1)?.[0]).toEndWith('m=0');
    expect(fields.every(f => f[1].length <= 4096)).toBe(true);
    expect(new Uint8Array(inflateSync(Buffer.from(fields.map(f => f[1]).join(''), 'base64')))).toEqual(rgba);
  });

  test('half-clear pixels get back the color they were multiplied out of', () => {
    expect([...straightAlpha(new Uint8Array([128, 64, 0, 128, 9, 9, 9, 255, 0, 0, 0, 0]))]).toEqual([255, 128, 0, 128, 9, 9, 9, 255, 0, 0, 0, 0]);
  });
});

test.each([
  [{ KITTY_WINDOW_ID: '1', LANG: 'en_US.UTF-8' }, true, 'pixels'],
  [{ TERM: 'xterm-kitty', TMUX: '/tmp/t', LANG: 'en_US.UTF-8' }, true, 'octant'],
  [{ TERM_PROGRAM: 'WezTerm', LANG: 'en_US.UTF-8' }, true, 'pixels'],
  [{ TERM: 'xterm-256color', LANG: 'en_US.UTF-8' }, true, 'braille'],
  [{ TERM: 'xterm-256color', TMUX: '/tmp/t', LANG: 'en_US.UTF-8' }, true, 'braille'],
  [{ TERM: 'linux', LANG: 'en_US.UTF-8' }, true, 'block'],
  [{ TERM: 'xterm-kitty', LANG: 'C' }, true, 'block'],
  [{ KITTY_WINDOW_ID: '1', LANG: 'en_US.UTF-8' }, false, 'braille'],
] as const)('detectTier(%j, tty %p) is %s', (env, tty, tier) => {
  expect(detectTier(env, tty)).toBe(tier);
});

test('a captured screen splits into the rows it had, soft wraps included', () => {
  expect(screenRows('one\r\nAAAA\rBBB\r\nlast\r')).toEqual(['one', 'AAAA', 'BBB', 'last']);
  expect(screenRows('plain\nlines\n')).toEqual(['plain', 'lines']);
});
