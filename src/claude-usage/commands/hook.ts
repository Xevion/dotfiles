import { existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { fetchOAuthUsage } from '../api.ts';
import { readToken } from '../auth.ts';
import { DEFAULT_RATES } from '../estimate.ts';
import { shouldFetch } from '../pace.ts';
import { loadPicture, storedRates } from '../picture.ts';
import { refreshLimits } from '../refresh.ts';
import { notify, pendingReminder } from '../remind.ts';
import { importLocalReadings } from '../sources.ts';
import { defaultStorePath, openStore, type Store } from '../store.ts';

// A hook fires on every turn of every session, so its request is cut off well inside
// the hook timeout.
export const HOOK_FETCH_TIMEOUT_MS = 4000;

export function transcriptsOf(sessionTranscript: string): string[] {
  const paths = [sessionTranscript];
  const subagents = join(sessionTranscript.replace(/\.jsonl$/, ''), 'subagents');
  if (existsSync(subagents)) {
    for (const name of readdirSync(subagents)) {
      if (name.endsWith('.jsonl')) paths.push(join(subagents, name));
    }
  }
  return paths;
}

async function readLimits(store: Store): Promise<void> {
  const token = await readToken();
  await refreshLimits(store, () => fetchOAuthUsage(token.token, token.source, HOOK_FETCH_TIMEOUT_MS));
}

/** Sends a due reminder, after asking for the limits so a reset already spent is not named. */
async function remind(store: Store, asked: boolean): Promise<void> {
  const pending = () => {
    const now = Date.now();
    return pendingReminder(store, loadPicture(store, now, storedRates(store) ?? DEFAULT_RATES), now);
  };
  let reminder = pending();
  if (reminder && !asked) {
    // Without an answer the stored state has to do: a needless reminder beats a lost reset.
    await readLimits(store).catch(() => {});
    reminder = pending();
  }
  if (!reminder) return;
  // Marked first, so sessions ending together do not all send it.
  store.setMark(reminder.mark, Date.now());
  if (!(await notify(reminder))) store.clearMark(reminder.mark);
}

/**
 * Claude Code hook entry: log the tokens the session spent since the last call, and
 * read the limits only when the log predicts the shown percent has moved and no other
 * program has read them lately. A saved plan that has come due is sent to the desktop.
 * Never prints and never fails, because a hook that does either disturbs the session it
 * is observing.
 */
export async function runHook(): Promise<void> {
  try {
    const input = JSON.parse(await Bun.stdin.text()) as { transcript_path?: unknown };
    const store = openStore(defaultStorePath());
    try {
      if (typeof input.transcript_path === 'string') {
        for (const path of transcriptsOf(input.transcript_path)) store.ingestTranscript(path);
      }
      importLocalReadings(store);

      const now = Date.now();
      const picture = loadPicture(store, now, storedRates(store) ?? DEFAULT_RATES);
      const shown = picture?.shown ?? null;
      const due = shouldFetch({
        ageMs: shown ? now - shown.ts : Infinity,
        shown: shown ? Math.ceil(shown.weekly) : null,
        estimate: picture?.estimate.weekly ?? 0,
        spentSince: picture?.spentSinceShown ?? 0,
      });
      // Only the token endpoint is read here: the browser session is used on demand.
      if (due) await readLimits(store).catch(() => {});
      await remind(store, due);
    } finally {
      store.close();
    }
  } catch {
    // Nothing useful can be done from inside a hook.
  }
}
