/** The choices for the held resets as they stand. */

import { heldResets } from './grants.ts';
import type { Picture } from './picture.ts';
import {
  availableStrategies,
  fableSchedule,
  plannedReset,
  recommend,
  simulate,
  STRATEGY_LABELS,
  type FableSchedule,
  type Outcome,
  type PlanInput,
  type SavedPlan,
  type Strategy,
} from './plan.ts';
import { promoAt } from './promo.ts';
import { savedPlan, savePlan, storedGrants } from './savedplan.ts';
import type { Store } from './store.ts';
import type { Trace } from './trace.ts';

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
  const fableResets = fable?.left ?? 0;
  const strategies = availableStrategies(full, fableResets);
  if (strategies.length === 0) return null;

  const input: PlanInput = { now, resetAt: picture.resetAt, ...picture.estimate, demand: picture.demand, full, fableResets };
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
