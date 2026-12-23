import { existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { fetchOAuthUsage } from '../api.ts';
import { readToken } from '../auth.ts';
import { shouldFetch } from '../pace.ts';
import { loadPicture, type Picture } from '../picture.ts';
import { refreshLimits } from '../refresh.ts';
import { notify, pendingReminder } from '../remind.ts';
import { importLocalReadings } from '../sources.ts';
import { openDefaultStore, type Store } from '../store.ts';

// A hook fires on every turn of every session, so its request is cut off well inside
// the hook timeout.
const FETCH_TIMEOUT_MS = 4000;

function transcriptsOf(sessionTranscript: string): string[] {
  const paths = [sessionTranscript];
  const subagents = join(sessionTranscript.replace(/\.jsonl$/, ''), 'subagents');
  if (existsSync(subagents)) {
    for (const name of readdirSync(subagents)) {
      if (name.endsWith('.jsonl')) paths.push(join(subagents, name));
    }
  }
  return paths;
}

/** Asks for the limits; false when there was no answer. */
async function readLimits(store: Store): Promise<boolean> {
  try {
    const login = await readToken();
    await refreshLimits(store, () => fetchOAuthUsage(login, FETCH_TIMEOUT_MS));
    return true;
  } catch {
    return false;
  }
}

function worthReading(picture: Picture | null, now: number): boolean {
  const shown = picture?.shown ?? null;
  return shouldFetch({
    ageMs: shown ? now - shown.ts : Infinity,
    shown: shown ? Math.ceil(shown.weekly) : null,
    estimate: picture?.estimate.weekly ?? 0,
    spentSince: picture?.spentSinceShown ?? 0,
  });
}

/** Reads the limits when that should show something new, and sends a reminder that has come due. */
async function react(store: Store): Promise<void> {
  const due = () => {
    const now = Date.now();
    const picture = loadPicture(store, now);
    return { reminder: pendingReminder(store, picture, now), read: worthReading(picture, now) };
  };
  let { reminder, read } = due();
  // A reminder is checked against fresh limits, so a reset already spent is not named. Without
  // an answer the stored state has to do: a needless reminder beats a lost reset.
  if ((read || reminder) && (await readLimits(store))) ({ reminder } = due());
  if (!reminder || !store.claim(reminder.mark, Date.now())) return;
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
    const store = openDefaultStore();
    try {
      if (typeof input.transcript_path === 'string') {
        for (const path of transcriptsOf(input.transcript_path)) store.ingestTranscript(path);
      }
      importLocalReadings(store);
      // Only the token endpoint is read here: the browser session is used on demand.
      await react(store);
    } finally {
      store.close();
    }
  } catch {
    // Nothing useful can be done from inside a hook.
  }
}
