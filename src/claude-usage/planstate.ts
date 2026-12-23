/** The plan for the held resets: what is saved in the log, and the choices as they stand. */

import type { Trace } from './chart.ts';
import type { Picture } from './picture.ts';
import {
  availableStrategies,
  fableSchedule,
  plannedReset,
  recommend,
  simulate,
  STRATEGIES,
  STRATEGY_LABELS,
  type FableSchedule,
  type Outcome,
  type PlanInput,
  type SavedPlan,
  type Strategy,
} from './plan.ts';
import { promoAt } from './promo.ts';
import type { Store } from './store.ts';
import { heldResets, parseResetGrants, type Grant } from './web.ts';

const SOURCE = 'plan';

/** The grants in the newest stored response that lists any. */
export function storedGrants(store: Store): Grant[] {
  const bodies = ['oauth', 'web'].map(s => store.latestSnapshot(s)).filter(s => s !== null);
  for (const { body } of bodies.sort((a, b) => b.lastSeen - a.lastSeen)) {
    try {
      const grants = parseResetGrants(JSON.parse(body));
      if (grants) return grants;
    } catch {
      // An unreadable response only means looking at the other one.
    }
  }
  return [];
}

export function savePlan(store: Store, plan: SavedPlan | null, now: number): void {
  store.recordSnapshot(SOURCE, JSON.stringify(plan), now);
}

/** The saved plan, or null once the reset it was made for is spent or gone. */
export function savedPlan(store: Store, grants: Grant[], now: number): SavedPlan | null {
  let p: Partial<SavedPlan> | null;
  try {
    p = JSON.parse(store.latestSnapshot(SOURCE)?.body ?? 'null');
  } catch {
    return null;
  }
  if (!p || !STRATEGIES.includes(p.strategy as Strategy) || typeof p.savedAt !== 'number') return null;
  const grantId = p.grantId ?? null;
  if (grantId !== null && heldResets(grants, 'full', now)?.id !== grantId) return null;
  if (grantId === null && !heldResets(grants, 'fable', now)) return null;
  return { strategy: p.strategy as Strategy, note: String(p.note ?? ''), savedAt: p.savedAt, grantId };
}

export interface PlanState {
  input: PlanInput;
  outcomes: Outcome[];
  recommended: Strategy | null;
  saved: SavedPlan | null;
  schedule: FableSchedule | null;
}

/** The choices at `now`, or null when no reset is held or there is no usage to project. */
export function planState(store: Store, picture: Picture | null, now: number): PlanState | null {
  if (!picture?.demand) return null;
  const grants = storedGrants(store);
  const full = heldResets(grants, 'full', now);
  const fable = heldResets(grants, 'fable', now);
  const strategies = availableStrategies(full, fable?.left ?? 0);
  if (strategies.length === 0) return null;

  const input: PlanInput = {
    now,
    resetAt: picture.resetAt,
    weekly: picture.estimate.weekly,
    fable: picture.estimate.fable,
    demand: picture.demand,
    full,
    fableResets: fable?.left ?? 0,
  };
  const outcomes = strategies.map(s => simulate(s, input));
  return {
    input,
    outcomes,
    recommended: recommend(outcomes),
    saved: savedPlan(store, grants, now),
    schedule:
      fable && fable.expiresAt !== null && picture.typical
        ? fableSchedule(fable.left, fable.expiresAt, picture.resetAt, promoAt(now)?.to ?? now, picture.typical.fable)
        : null,
  };
}

/** The trace with the rest of the week, and the pace to hold, as `strategy` has them. */
export function withPlan(trace: Trace, state: PlanState | null, strategy: Strategy | undefined): Trace {
  const o = state?.outcomes.find(x => x.strategy === strategy);
  if (!state || !o) return trace;
  const { full, resetAt } = state.input;
  return { ...trace, plan: { label: STRATEGY_LABELS[o.strategy], path: o.path, resetAt: plannedReset(o.strategy, full, resetAt) } };
}

/** Saves a choice for the resets held now. Keeping the strategy keeps when it was chosen. */
export function choose(store: Store, state: PlanState, strategy: Strategy, note: string, now: number): void {
  const savedAt = state.saved?.strategy === strategy ? state.saved.savedAt : now;
  savePlan(store, { strategy, note, savedAt, grantId: state.input.full?.id ?? null }, now);
}
