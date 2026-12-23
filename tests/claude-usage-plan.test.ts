import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { accepted, press, type Controls } from '../src/claude-usage/keys.ts';
import { loadPicture } from '../src/claude-usage/picture.ts';
import {
  availableStrategies,
  dueReset,
  fableSchedule,
  recommend,
  simulate,
  STRATEGIES,
  type PlanInput,
  type SavedPlan,
} from '../src/claude-usage/plan.ts';
import { choose, planState } from '../src/claude-usage/planstate.ts';
import { addLimitHours, limitHoursBetween } from '../src/claude-usage/promo.ts';
import { pendingReminder } from '../src/claude-usage/remind.ts';
import { savePlan } from '../src/claude-usage/savedplan.ts';
import { openStore, type Store } from '../src/claude-usage/store.ts';

const HOUR = 3_600_000;
const WEEK = 168 * HOUR;
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const RESET = Date.parse('2026-12-28T16:00:00Z');
const EXPIRES = Date.parse('2026-12-25T07:59:00Z');
const NOW = Date.parse('2026-12-21T20:22:00Z');
const HOLD_TARGET = EXPIRES - 2 * HOUR;

const input = (over: Partial<PlanInput> = {}): PlanInput => ({
  now: NOW,
  resetAt: RESET,
  weekly: 10,
  fable: 18,
  demand: { perHour: 1, fableShare: 0.5, basis: 'typical' },
  full: { id: 'full', expiresAt: EXPIRES },
  fableResets: 3,
  ...over,
});

describe('limit hours', () => {
  const promoEnd = Date.parse('2027-01-04T00:00:00Z');

  test('count half inside the promotion and whole after it', () => {
    expect(limitHoursBetween(at(22, 10), at(23, 10))).toBeCloseTo(8.5, 6);
    expect(limitHoursBetween(promoEnd - 2 * HOUR, promoEnd + 2 * HOUR)).toBeCloseTo(3, 6);
    expect(limitHoursBetween(at(8, 10), at(9, 10))).toBeCloseTo(17, 6);
  });

  test.each([
    [at(8, 23), 5, at(9, 11)],
    [at(8, 12), 40, at(10, 18)],
    [at(22, 10), 5, at(22, 20)],
    [promoEnd - 2 * HOUR, 2, promoEnd + HOUR],
  ])('%d plus %d of them', (from, hours, want) => {
    expect(addLimitHours(from, hours, from + WEEK)).toBeCloseTo(want, -1);
  });

  test('null when the end comes first', () => {
    expect(addLimitHours(at(8, 10), 20, at(9, 10))).toBeNull();
  });
});

describe('simulate', () => {
  test('holding waits for the last evening when the limit is not reached', () => {
    const o = simulate('hold', input());
    expect(o.fires).toHaveLength(1);
    expect(o.fires[0].ts).toBe(HOLD_TARGET);
    expect(o.fires[0].returned).toBeCloseTo(10 + limitHoursBetween(NOW, o.fires[0].ts), 4);
    expect(o.lockedHours).toBe(0);
  });

  test('holding spends the reset as soon as the limit is reached', () => {
    const o = simulate('hold', input({ demand: { perHour: 6, fableShare: 0, basis: 'week' } }));
    expect(o.fires[0].returned).toBeCloseTo(100, 4);
    expect(o.fires[0].ts).toBeLessThan(HOLD_TARGET);
  });

  test('a reset spent now returns little, and heavy use is then locked out sooner', () => {
    const heavy = input({ demand: { perHour: 4, fableShare: 0, basis: 'week' } });
    const now = simulate('now', heavy);
    const hold = simulate('hold', heavy);
    expect(now.fires).toEqual([{ ts: NOW, kind: 'full', returned: 10 }]);
    expect(now.lockedHours).toBeGreaterThan(hold.lockedHours);
    expect(hold.used).toBeGreaterThan(now.used);
  });

  test('Fable first spends one Fable reset when Fable fills, giving back only its share', () => {
    const o = simulate('fable-first', input({ weekly: 40, fable: 60, demand: { perHour: 1.5, fableShare: 0.8, basis: 'week' } }));
    expect(o.fires.map(f => f.kind)).toEqual(['fable', 'full']);
    expect(o.fires[0].returned).toBeCloseTo(50, 4);
  });

  test('skipping never resets and stops at the limit', () => {
    const o = simulate('skip', input({ demand: { perHour: 4, fableShare: 0, basis: 'week' } }));
    expect(o.fires).toEqual([]);
    expect(o.landing).toBeCloseTo(100, 6);
    expect(o.lockedHours).toBeGreaterThan(0);
    expect(Math.max(...o.path.map(p => p.percent))).toBeLessThanOrEqual(100);
  });

  test('holding is suggested for light and heavy use alike', () => {
    for (const perHour of [0.5, 1, 2, 4]) {
      const i = input({ demand: { perHour, fableShare: 0.3, basis: 'week' } });
      expect(recommend(STRATEGIES.map(s => simulate(s, i)))).toBe('hold');
    }
  });
});

test('strategies that need a reset that is not held are left out', () => {
  expect(availableStrategies({ id: 'f', expiresAt: null }, 0)).toEqual(['hold', 'now', 'skip']);
  expect(availableStrategies(null, 2)).toEqual(['fable-first', 'skip']);
  expect(availableStrategies(null, 0)).toEqual([]);
});

describe('dueReset', () => {
  const plan = (strategy: SavedPlan['strategy']): SavedPlan => ({ strategy, note: '', savedAt: NOW, grantId: 'full' });
  const state = { now: NOW + HOUR, resetAt: RESET, weekly: 50, fable: 50, full: { id: 'full', expiresAt: EXPIRES }, fableResets: 1 };

  test.each([
    ['hold', {}, null],
    ['hold', { weekly: 99.4 }, 'full'],
    ['hold', { now: HOLD_TARGET }, 'full'],
    ['hold', { weekly: 100, full: null }, null],
    ['now', { now: NOW + 60_000 }, null],
    ['now', {}, 'full'],
    ['fable-first', { fable: 100 }, 'fable'],
    ['fable-first', { fable: 100, fableResets: 0 }, null],
    ['skip', { weekly: 100, now: HOLD_TARGET }, null],
  ] as const)('%s with %j is %p', (strategy, over, want) => {
    expect(dueReset(plan(strategy), { ...state, ...over })).toBe(want);
  });
});

describe('fableSchedule', () => {
  const promoEnd = Date.parse('2027-01-04T00:00:00Z');
  const expires = Date.parse('2027-03-09T07:59:00Z');
  const weeks = (s: { weeks: number[] }) => s.weeks.map(w => new Date(w).toISOString().slice(0, 10));

  test('weeks that use Fable up get one each as soon as usage counts in full', () => {
    expect(weeks(fableSchedule(3, expires, RESET, promoEnd, 100))).toEqual(['2027-01-04', '2027-01-11', '2027-01-18']);
  });

  test('otherwise the last weeks with room before the expiry are named', () => {
    const s = fableSchedule(3, expires, RESET, promoEnd, 40);
    expect(s.fills).toBe(false);
    expect(weeks(s)).toEqual(['2027-02-15', '2027-02-22', '2027-03-01']);
  });
});

describe('keys', () => {
  const view: Controls = { mode: 'view', selected: 1, draft: '' };
  const menu = { plans: 4, saved: -1, note: '' };
  const type = (from: Controls, keys: string[], m = menu) => keys.reduce((r, key) => press(r.state, key, m), { state: from } as ReturnType<typeof press>);

  test('the usage view only closes or opens the menu', () => {
    for (const key of ['\r', 'x', 'n', 'o', 'j', '1', ' ', '\x1B[A']) expect(press(view, key, menu)).toEqual({ state: view });
    expect(press(view, 'q', menu).effect).toBe('close');
    expect(press(view, '\x1B', menu).effect).toBe('close');
    expect(press(view, 'p', menu).state.mode).toBe('plans');
    expect(press(view, 'p', { ...menu, plans: 0 }).state.mode).toBe('view');
  });

  test('escape in the menu goes back rather than closing', () => {
    expect(type(view, ['p', '\x1B'])).toEqual({ state: view });
  });

  test('saving returns to the usage view, and moving wraps', () => {
    const r = type(view, ['p', '\x1B[A', '\x1B[A', '\r']);
    expect(r).toEqual({ state: { mode: 'view', selected: 3, draft: '' }, effect: 'save' });
  });

  test('clearing needs a saved plan', () => {
    expect(type(view, ['p', 'x']).effect).toBeUndefined();
    expect(type(view, ['p', 'x'], { ...menu, saved: 0 }).effect).toBe('clear');
  });

  test('letters are text while a note is typed', () => {
    const r = type(view, ['p', 'n', '\x7F', 'q', 'x', '\x1B[A'], { ...menu, note: 'old' });
    expect(r.state).toMatchObject({ mode: 'note', draft: 'olqx' });
    expect(press(r.state, '\r', menu)).toMatchObject({ state: { mode: 'view', draft: 'olqx' }, effect: 'save' });
    expect(press(r.state, '\x1B', menu).state.mode).toBe('plans');
  });

  test('a burst of text is ignored except in a note; held arrows are not', () => {
    expect(accepted('px\r', 'view')).toEqual([]);
    expect(accepted('px', 'plans')).toEqual([]);
    expect(accepted('px', 'note')).toEqual(['p', 'x']);
    expect(accepted('\x1B[B\x1B[B', 'plans')).toEqual(['\x1B[B', '\x1B[B']);
    expect(accepted('\x1B', 'view')).toEqual(['\x1B']);
  });
});

describe('saved plan and reminders', () => {
  let dir: string;
  let store: Store;
  const rates = { nonFable: 0.04, fable: 0.08 };

  const body = (weekly: number, left = 1) =>
    JSON.stringify({
      limits: [{ kind: 'weekly_all', percent: weekly, percent_precise: weekly, resets_at: '2026-12-28T16:00:00+00:00' }],
      cedar_ember: { grants: [{ id: 'full', resets_left: left, ends_at: '2026-12-25T07:59:00+00:00', clears: ['seven_day'] }] },
    });
  const picture = (now: number) => loadPicture(store, now);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'claude-usage-plan-'));
    store = openStore(join(dir, 'events.db'));
    store.recordSnapshot('rates', JSON.stringify({ ...rates, typical: { weekly: 80, fable: 100 } }), NOW);
    store.recordSnapshot('oauth', body(10), NOW);
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('a choice is read back, survives a new note, and ends with its reset', () => {
    choose(store, planState(store, picture(NOW), NOW)!, 'hold', '', NOW);
    choose(store, planState(store, picture(NOW), NOW + HOUR)!, 'hold', 'after dinner', NOW + HOUR);
    expect(planState(store, picture(NOW), NOW + HOUR)!.saved).toEqual({ strategy: 'hold', note: 'after dinner', savedAt: NOW, grantId: 'full' });

    store.recordSnapshot('oauth', body(0, 0), NOW + 2 * HOUR);
    expect(planState(store, picture(NOW + 2 * HOUR), NOW + 2 * HOUR)).toBeNull();
  });

  test('only a plan that holds the full reset moves what the pace aims for', () => {
    expect(picture(NOW)!.plannedResetAt).toBeNull();
    choose(store, planState(store, picture(NOW), NOW)!, 'hold', '', NOW);
    expect(picture(NOW)!.plannedResetAt).toBe(HOLD_TARGET);
    choose(store, planState(store, picture(NOW), NOW)!, 'skip', '', NOW + 1);
    expect(picture(NOW)!.plannedResetAt).toBeNull();
  });

  test('clearing leaves the choices with none saved', () => {
    choose(store, planState(store, picture(NOW), NOW)!, 'skip', '', NOW);
    savePlan(store, null, NOW + 1);
    expect(planState(store, picture(NOW), NOW + 1)!.saved).toBeNull();
  });

  test('a plan to hold reminds once at the limit', () => {
    choose(store, planState(store, picture(NOW), NOW)!, 'hold', '', NOW);
    expect(pendingReminder(store, picture(NOW), NOW)).toBeNull();
    store.recordSnapshot('oauth', body(100), NOW + HOUR);
    const r = pendingReminder(store, picture(NOW + HOUR), NOW + HOUR)!;
    expect(r.title).toContain('full');
    store.setMark(r.mark, NOW + HOUR);
    expect(pendingReminder(store, picture(NOW + HOUR), NOW + HOUR)).toBeNull();
  });

  test('an unused reset is named three hours before it lapses, unless skipping it is the plan', () => {
    const late = EXPIRES - 2.5 * HOUR;
    expect(pendingReminder(store, picture(EXPIRES - 4 * HOUR), EXPIRES - 4 * HOUR)).toBeNull();
    expect(pendingReminder(store, picture(late), late)?.mark).toBe('plan:expiring:full');
    choose(store, planState(store, picture(late), late)!, 'skip', '', late);
    expect(pendingReminder(store, picture(late), late)).toBeNull();
  });
});
