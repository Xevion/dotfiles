/** Desktop reminders to spend a held reset, each sent once. */

import type { Picture } from './picture.ts';
import { dueReset, expiring } from './plan.ts';
import { savedPlan, storedGrants } from './planstate.ts';
import type { Store } from './store.ts';
import { heldResets } from './web.ts';

export interface Reminder {
  /** Names the reminder in the log so it is not sent twice. */
  mark: string;
  title: string;
  body: string;
}

const WHERE = 'claude.ai, Settings, Usage, "Reset for free".';

/** The reminder that should go out now, or null. */
export function pendingReminder(store: Store, picture: Picture | null, now: number): Reminder | null {
  if (!picture) return null;
  const grants = storedGrants(store);
  const full = heldResets(grants, 'full', now);
  const plan = savedPlan(store, grants, now);
  const { weekly, fable } = picture.estimate;
  const candidates: Reminder[] = [];

  if (full?.expiresAt && expiring(plan, full, now)) {
    const at = new Date(full.expiresAt).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
    candidates.push({
      mark: `plan:expiring:${full.id}`,
      title: `Claude full reset expires ${at}`,
      body: `Unused so far. It returns about ${Math.round(weekly)} points now. ${WHERE}`,
    });
  }
  const fableResets = heldResets(grants, 'fable', now)?.left ?? 0;
  const due = plan && dueReset(plan, { now, resetAt: picture.resetAt, weekly, fable, full, fableResets });
  if (plan && due) {
    candidates.push({
      mark: `plan:due:${plan.savedAt}:${due}`,
      title: due === 'full' ? 'Time to use the full Claude reset' : 'Time to use a Fable reset',
      body: `Weekly ${Math.round(weekly)}%, Fable ${Math.round(fable)}%. ${plan.note ? plan.note + '. ' : ''}${WHERE}`,
    });
  }
  return candidates.find(r => store.mark(r.mark) === null) ?? null;
}

const NOTIFY_TIMEOUT_MS = 2000;

/** Shows a desktop notification; false when it could not be shown. */
export async function notify({ title, body }: Reminder): Promise<boolean> {
  const bin = Bun.which('notify-send');
  if (!bin) return false;
  // The body is markup to the notification server, and a note may hold anything.
  const text = body.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const child = Bun.spawn([bin, '--app-name=claude-usage', '--urgency=critical', '--', title, text], {
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
    timeout: NOTIFY_TIMEOUT_MS,
  });
  return (await child.exited) === 0;
}
