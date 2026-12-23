import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { stripVTControlCharacters } from 'util';
import { storedFrame, usageFrames, type Frame } from '../src/claude-usage/frames.ts';
import { INITIAL, layOut, plotRows, type OverlayState } from '../src/claude-usage/overlayview.ts';
import { openStore, type Store } from '../src/claude-usage/store.ts';

const HOUR = 3_600_000;
const RESET = Date.parse('2026-12-28T16:00:00Z');
const NOW = RESET - 60 * HOUR;
const RAW = { limits: [{ kind: 'weekly_all', percent: 40, percent_precise: 40, resets_at: new Date(RESET).toISOString() }] };

const frame: Frame = { raw: RAW, web: null, webStaleMs: null, picture: null, status: '', final: true };
const state = (over: Partial<OverlayState> = {}): OverlayState => ({ ...INITIAL, frame, ...over });
const text = (lines: string[]) => lines.map(stripVTControlCharacters);

describe('layout', () => {
  test('the footer is found where it was drawn', () => {
    const size = { cols: 100, rows: 40 };
    const { box, footer } = layOut(state(), null, size, NOW);
    const top = Math.floor((size.rows - box.length) / 2);
    expect(text(box)[footer!.row - top].slice(2)).toStartWith('q close');
  });

  test('a window that cuts the panel short has no footer or chart to write to', () => {
    const { box, footer, chart } = layOut(state(), null, { cols: 100, rows: 4 }, NOW);
    expect(box.length).toBeGreaterThan(5);
    expect([footer, chart]).toEqual([null, null]);
  });

  test('nothing is drawn before there is a frame or a message', () => {
    expect(layOut(INITIAL, null, { cols: 100, rows: 40 }, NOW).box).toEqual([]);
    expect(text(layOut({ ...INITIAL, message: ['Fetching'] }, null, { cols: 100, rows: 40 }, NOW).box).join('\n')).toContain('Fetching');
  });

  test('a problem takes the place of the key hints', () => {
    const out = text(layOut(state({ problem: 'database is locked' }), null, { cols: 100, rows: 40 }, NOW).box).join('\n');
    expect(out).toContain('database is locked');
    expect(out).not.toContain('q close');
  });

  test('the chart shrinks with the window, then goes', () => {
    const rows = (n: number, cols = 100) => plotRows(state(), { cols, rows: n }, NOW);
    expect(rows(40)).toBe(9);
    expect(rows(14)).toBeLessThan(9);
    expect(rows(8)).toBe(0);
    expect(rows(40, 50)).toBe(0);
  });
});

describe('frames', () => {
  let dir: string;
  let store: Store;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'claude-usage-overlay-'));
    store = openStore(join(dir, 'events.db'));
    store.recordSnapshot('oauth', JSON.stringify(RAW), NOW);
    store.recordSnapshot('web', '{"stored":1}', NOW);
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('a reading from a finished week is not a state to show', () => {
    expect(storedFrame(store, NOW)?.frame.raw).toEqual(RAW);
    expect(storedFrame(store, RESET + HOUR)).toBeNull();
  });

  test('when nothing answers, what is kept says how old it is', async () => {
    const failed = { limits: null, web: '{"stored":1}', webStaleMs: 5 * HOUR, reason: 'timed out', error: 'timed out' };
    const frames: Frame[] = [];
    for await (const f of usageFrames(store, storedFrame(store, NOW), async () => failed)) frames.push(f);
    expect(frames.map(f => [f.final, f.webStaleMs])).toEqual([[false, null], [true, 5 * HOUR]]);
    expect(frames[1].status).toContain('(timed out)');
  });

  test('a failure with nothing stored is thrown whole', async () => {
    const failed = { limits: null, web: null, webStaleMs: null, reason: 'a', error: 'a\nb' };
    expect(usageFrames(store, null, async () => failed).next()).rejects.toThrow('a\nb');
  });
});
