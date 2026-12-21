import { loadPicture, storeFit } from '../picture.ts';
import type { Strategy } from '../plan.ts';
import { choose, planState, savePlan } from '../planstate.ts';
import { planLines } from '../planview.ts';
import { importLocalReadings, ingestRecentTranscripts } from '../sources.ts';
import { defaultStorePath, openStore } from '../store.ts';

export interface PlanOptions {
  note?: string;
  clear?: boolean;
}

/** Shows the plans for the held resets from the log alone, after saving or clearing one. */
export function runPlan(strategy: Strategy | undefined, { note, clear }: PlanOptions): void {
  if (clear && (strategy || note !== undefined)) throw new Error('--clear takes no plan and no note');
  const store = openStore(defaultStorePath());
  try {
    ingestRecentTranscripts(store);
    importLocalReadings(store);
    const now = Date.now();
    if (clear) savePlan(store, null, now);

    const picture = loadPicture(store, now);
    if (picture) storeFit(store, picture, now);
    let state = planState(store, picture, now);
    if (!state) {
      if (clear) return;
      throw new Error('no reset is held in the last reading of the limits; run claude-usage to refresh it');
    }
    if (strategy || note !== undefined) {
      const chosen = strategy ?? state.saved?.strategy;
      if (!chosen) throw new Error('no plan is saved yet, so name one along with the note');
      if (!state.outcomes.some(o => o.strategy === chosen)) throw new Error(`"${chosen}" needs a reset that is not held`);
      choose(store, state, chosen, note ?? state.saved?.note ?? '', now);
      state = planState(store, picture, now) ?? state;
    }
    console.log(planLines(state, { width: process.stdout.columns ?? 100 }).join('\n'));
  } finally {
    store.close();
  }
}
