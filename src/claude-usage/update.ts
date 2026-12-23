/** Bringing the log up to date: everything slow that the displays wait for. */

import { ApiError, fetchOAuthUsage, type OAuthUsageResponse } from './api.ts';
import { readToken } from './auth.ts';
import { fetchWebUsage, findWebSession } from './firefox.ts';
import { parseObject } from './json.ts';
import { fitPicture } from './picture.ts';
import { Blocked, refreshLimits } from './refresh.ts';
import { syncLocal } from './sources.ts';
import type { Store } from './store.ts';
import { buildDisplayWindows } from './windows.ts';

const FETCH_TIMEOUT_MS = 10_000;
const WEB_FETCH_TIMEOUT_MS = 5000;

/** What a refresh found. It crosses a process boundary as JSON. */
export interface Refreshed {
  /** The limits, or null when neither endpoint gave them. */
  limits: OAuthUsageResponse | null;
  /** The claude.ai body, possibly an older one: `webStaleMs` is then its age. */
  web: string | null;
  webStaleMs: number | null;
  /** Why there are no limits; empty for a refusal, which is routine. */
  reason: string;
  /** The whole message, for when there is nothing else to show. */
  error: string;
}

/** The web endpoint's raw body, or null when Firefox holds no claude.ai session or the call fails. */
async function fetchWebBody(): Promise<string | null> {
  const session = findWebSession();
  return session ? fetchWebUsage(session, WEB_FETCH_TIMEOUT_MS) : null;
}

const LIMIT_KEYS = ['limits', 'five_hour', 'seven_day', 'weekly_scoped_shares', 'cedar_ember'];

/** The limits inside a claude.ai response body, when it carries any. */
export function limitsIn(body: string | null): OAuthUsageResponse | null {
  const all = parseObject(body);
  if (!all) return null;
  // Only the limits are taken: the credit entries beside them would read as unknown limits.
  const raw = Object.fromEntries(LIMIT_KEYS.filter(k => k in all).map(k => [k, all[k]]));
  return buildDisplayWindows(raw).some(w => w.scope === 'weekly') ? raw : null;
}

async function fetchLimits(store: Store | null): Promise<OAuthUsageResponse> {
  const login = await readToken();
  const read = () => fetchOAuthUsage(login, FETCH_TIMEOUT_MS);
  return store ? refreshLimits(store, read, { onDemand: true }) : read();
}

/** Why a request failed: in full, and in a line that is empty for a refusal, which is routine. */
function failure(cause: unknown): Pick<Refreshed, 'reason' | 'error'> {
  const error = cause instanceof Error ? cause.message : 'unknown error';
  const refused = (cause instanceof ApiError && cause.status === 429) || cause instanceof Blocked;
  return { error, reason: refused ? '' : error.split('\n')[0] };
}

/** Logs new transcripts, reads both endpoints and refits the rates. Never throws for a failed request. */
export async function refresh(store: Store | null): Promise<Refreshed> {
  if (store) syncLocal(store);
  const [oauth, webResult] = await Promise.allSettled([fetchLimits(store), fetchWebBody()]);

  const now = Date.now();
  const fresh = webResult.status === 'fulfilled' ? webResult.value : null;
  let web = fresh;
  let webStaleMs: number | null = null;
  if (store) {
    if (fresh) store.recordSnapshot('web', fresh, now);
    else {
      const last = store.latestSnapshot('web');
      if (last) [web, webStaleMs] = [last.body, now - last.lastSeen];
    }
    fitPicture(store, now);
  }

  if (oauth.status === 'fulfilled') return { limits: oauth.value, web, webStaleMs, reason: '', error: '' };
  // The token endpoint refuses bursts; claude.ai reports the same limits.
  return { limits: limitsIn(fresh), web, webStaleMs, ...failure(oauth.reason) };
}

/** The command that runs this program: the binary itself, or bun with the script. */
function self(): string[] {
  return Bun.main.startsWith('/$bunfs/') ? [process.execPath] : [process.execPath, Bun.main];
}

/**
 * The same refresh in a process of its own. It reads thousands of transcripts and copies
 * a cookie store without yielding, which would leave a display deaf to keys meanwhile.
 * It is detached so that closing the display early still logs the reading.
 */
export async function refreshApart(): Promise<Refreshed> {
  const child = Bun.spawn([...self(), 'refresh'], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', detached: true });
  const out = await new Response(child.stdout).text();
  try {
    return JSON.parse(out) as Refreshed;
  } catch {
    const error = `the refresh failed (exit ${await child.exited})`;
    return { limits: null, web: null, webStaleMs: null, reason: error, error };
  }
}
