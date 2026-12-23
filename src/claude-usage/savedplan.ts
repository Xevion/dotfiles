/** The plan and the grants as the event log holds them. */

import { heldResets, parseResetGrants, type Grant } from './grants.ts';
import { asNumber, parseObject } from './json.ts';
import { STRATEGIES, type SavedPlan } from './plan.ts';
import type { Store } from './store.ts';

const SOURCE = 'plan';

/** The grants in the newest stored response that lists any. */
export function storedGrants(store: Store): Grant[] {
  const newest = ['oauth', 'web']
    .map(source => store.latestSnapshot(source))
    .filter(s => s !== null)
    .sort((a, b) => b.lastSeen - a.lastSeen);
  for (const { body } of newest) {
    const raw = parseObject(body);
    const grants = raw && parseResetGrants(raw);
    if (grants) return grants;
  }
  return [];
}

export function savePlan(store: Store, plan: SavedPlan | null, now: number): void {
  store.recordSnapshot(SOURCE, JSON.stringify(plan), now);
}

/** The saved plan, or null once the reset it was made for is spent or gone. */
export function savedPlan(store: Store, grants: Grant[], now: number): SavedPlan | null {
  const p = parseObject(store.latestSnapshot(SOURCE)?.body);
  const strategy = STRATEGIES.find(s => s === p?.strategy);
  const savedAt = asNumber(p?.savedAt);
  if (!p || !strategy || savedAt === null) return null;

  const grantId = typeof p.grantId === 'string' ? p.grantId : null;
  const held = grantId === null ? heldResets(grants, 'fable', now) !== null : heldResets(grants, 'full', now)?.id === grantId;
  return held ? { strategy, note: String(p.note ?? ''), savedAt, grantId } : null;
}
