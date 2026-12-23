import { describe, expect, test } from 'bun:test';
import {
  correction,
  dailyEnvelope,
  expectedPercent,
  forecast,
  plannedResetNote,
  resetNote,
  shouldFetch,
  tolerance,
} from '../src/claude-usage/pace.ts';

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);
// Monday 10 AM to Monday 10 AM.
const START = at(21, 10);
const RESET = at(28, 10);

describe('expectedPercent', () => {
  test('rises with active hours across the week', () => {
    expect(expectedPercent(START, RESET, at(22, 10))).toBeCloseTo(100 / 7, 6);
    expect(expectedPercent(START, RESET, at(22, 5))).toBeCloseTo((16 / 119) * 100, 6);
  });

  test('after a spent reset the plan restarts from where the reset left the limit', () => {
    const baseline = { ts: at(24, 10).getTime(), percent: 10 };
    expect(expectedPercent(START, RESET, at(24, 10), baseline)).toBeCloseTo(10, 6);
    expect(expectedPercent(START, RESET, at(25, 10), baseline)).toBeCloseTo(32.5, 6);
    expect(expectedPercent(START, RESET, RESET, baseline)).toBeCloseTo(100, 6);
  });
});

describe('dailyEnvelope', () => {
  test('splits what is left over the active days left, fixed at the start of the day', () => {
    const e = dailyEnvelope(40, 46, at(24, 2), RESET);
    expect(e.allowance).toBeCloseTo(60 / (69 / 17), 6);
    expect(e.used).toBeCloseTo(6, 6);
  });

  test('a day that starts late gets a share for the hours it has', () => {
    expect(dailyEnvelope(0, 2, START, RESET).allowance).toBeCloseTo((16 / 119) * 100, 6);
  });

  test('the last day gets everything that is left', () => {
    expect(dailyEnvelope(90, 91, at(28, 2), RESET).allowance).toBeCloseTo(10, 6);
  });
});

test('tolerance narrows from ten points to three across the week', () => {
  expect(tolerance(0)).toBeCloseTo(10, 6);
  expect(tolerance(0.5)).toBeCloseTo(6.5, 6);
  expect(tolerance(1)).toBeCloseTo(3, 6);
});

describe('forecast', () => {
  // The same week two weeks earlier, clear of the promotion.
  test('names the moment the limit runs out when that is before the reset', () => {
    const f = forecast(50, 2, at(10, 10), at(14, 10));
    expect(f.exhaustAt?.getTime()).toBe(at(11, 18).getTime());
  });

  test('otherwise says where the week lands', () => {
    const f = forecast(50, 0.5, at(10, 10), at(14, 10));
    expect(f.exhaustAt).toBeNull();
    expect(f.landing).toBeCloseTo(84, 6);
  });
});

test('a forecast inside the promotion counts usage at half', () => {
  const f = forecast(50, 1, at(24, 10), RESET);
  expect(f.exhaustAt).toBeNull();
  expect(f.landing).toBeCloseTo(84, 6);
});

describe('shouldFetch', () => {
  const MIN = 60_000;
  test.each([
    ['a tick is predicted', { ageMs: 5 * MIN, shown: 12, estimate: 12.1, spentSince: 3 }, true],
    ['a tick is predicted but the last reading is fresh', { ageMs: 2 * MIN, shown: 12, estimate: 12.1, spentSince: 3 }, false],
    ['inside the shown point', { ageMs: 20 * MIN, shown: 12, estimate: 11.6, spentSince: 3 }, false],
    ['half an hour of spending with no reading', { ageMs: 31 * MIN, shown: 12, estimate: 11.6, spentSince: 3 }, true],
    ['half an hour with nothing spent', { ageMs: 90 * MIN, shown: 12, estimate: 11.6, spentSince: 0 }, false],
    ['near the limit any spend is worth a reading', { ageMs: 4 * MIN, shown: 96, estimate: 95.4, spentSince: 1 }, true],
    ['never read before', { ageMs: Infinity, shown: null, estimate: 0, spentSince: 0 }, true],
  ])('%s', (_name, input, want) => {
    expect(shouldFetch(input)).toBe(want);
  });
});

describe('resetNote', () => {
  const held = { resetsLeft: 3, weeksLeft: 11 };

  test('says what a reset gives back now and what reaching more would take', () => {
    expect(resetNote({ weekly: 64.2, fable: 62, ...held })).toBe('now returns 31 pts (64% -> 33%), up to 50 if 53% of the rest is Fable');
  });

  test('says so when it is at full value', () => {
    expect(resetNote({ weekly: 70, fable: 99.5, ...held })).toBe('now returns 50 pts (70% -> 20%), full value');
  });

  test('does not suggest chasing more when that means spending the rest on Fable', () => {
    expect(resetNote({ weekly: 85, fable: 60, ...held })).toBe('now returns 30 pts (85% -> 55%), more only by spending the rest on Fable');
  });

  test('calls a reset pointless when the week has no room left to make it worth one', () => {
    // Ten weekly points left can lift Fable to 40 at most, so 20 points back.
    expect(resetNote({ weekly: 90, fable: 20, ...held })).toBe('not worth one this week: at most 20 pts back');
  });

  test('names the cost of getting there while the return is still small', () => {
    expect(resetNote({ weekly: 30, fable: 12, ...held })).toBe('returns 6 pts now, 50 only if 63% of the rest is Fable');
  });

  test('stays quiet with no reset held or with Fable barely used', () => {
    expect(resetNote({ weekly: 64, fable: 62, resetsLeft: 0, weeksLeft: 11 })).toBeNull();
    expect(resetNote({ weekly: 50, fable: 0, ...held })).toBeNull();
    expect(resetNote({ weekly: 95, fable: 4, ...held })).toBeNull();
  });

  test('with as many resets as weeks left, a smaller return is still worth naming', () => {
    expect(resetNote({ weekly: 30, fable: 24, resetsLeft: 3, weeksLeft: 2 })).toBe('now returns 12 pts (30% -> 18%), use one each week or lose it');
  });
});

describe('plannedResetNote', () => {
  const base = { weekly: 36, delta: -10.6, tolerance: 7, landing: 73, exhaustLabel: null, resetLabel: 'Thu 11:59 PM', due: false };

  test('behind: where it lands by the reset and how much faster 100% is', () => {
    expect(plannedResetNote(base)).toEqual({ text: '10.6 behind: 73% by the Thu 11:59 PM reset; 100% takes 1.7x this pace', behind: true });
  });

  test('running out before the reset is the aim, not a warning', () => {
    const n = plannedResetNote({ ...base, delta: 12, landing: 100, exhaustLabel: 'Wed 6 PM' });
    expect(n).toEqual({ text: 'at this pace: 100% by Wed 6 PM, before the Thu 11:59 PM reset', behind: false });
  });

  test('at the limit or past the planned moment the reset is due', () => {
    expect(plannedResetNote({ ...base, weekly: 100 }).text).toContain('due now');
    expect(plannedResetNote({ ...base, due: true }).text).toContain('due now');
  });
});

describe('correction', () => {
  const base = { delta: 0, tolerance: 6, budgetRate: 1, avgRate: 1, exhaustLabel: null, opusShare: 0, slackHours: 0 };

  test('nothing inside the tolerance', () => {
    expect(correction({ ...base, delta: 5.9 })).toBeNull();
    expect(correction({ ...base, delta: -5.9 })).toBeNull();
  });

  test('ahead: when it runs out, the pace that lasts, and the model mix when Opus dominates', () => {
    const line = correction({ ...base, delta: 12.1, budgetRate: 0.6, avgRate: 1, exhaustLabel: 'Sat 4 PM', opusShare: 0.8 });
    expect(line).toBe('12.1 ahead: out Sat 4 PM at this pace; 60% of your average lasts the week; Opus is 80% of spend, half of it on Sonnet stretches the rest 1.25x');
  });

  test('ahead with little Opus leaves the mix out', () => {
    expect(correction({ ...base, delta: 8, budgetRate: 0.9, avgRate: 1, opusShare: 0.2 })).toBe('8.0 ahead: 90% of your average lasts the week');
  });

  test('behind: only the slack, no advice', () => {
    expect(correction({ ...base, delta: -9.5, slackHours: 7.4 })).toBe('9.5 of slack, about 7 active hours at your average');
  });
});
