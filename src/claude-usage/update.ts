/** Bringing the log up to date: everything slow that the displays wait for. */

import { stripVTControlCharacters } from 'util';
import { ApiError, fetchOAuthUsage, type OAuthUsageResponse } from './api.ts';
import { readToken, type TokenResult } from './auth.ts';
import { loadPicture, storeFit } from './picture.ts';
import { Blocked, refreshLimits } from './refresh.ts';
import { importLocalReadings, ingestRecentTranscripts } from './sources.ts';
import type { Store } from './store.ts';
import { fetchWebUsage, findWebSession } from './web.ts';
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
  if (!body) return null;
  try {
    const all = JSON.parse(body) as Record<string, unknown>;
    // Only the limits are taken: the credit entries beside them would read as unknown limits.
    const raw = Object.fromEntries(LIMIT_KEYS.filter(k => k in all).map(k => [k, all[k]])) as OAuthUsageResponse;
    return buildDisplayWindows(raw).some(w => w.scope === 'weekly') ? raw : null;
  } catch {
    return null;
  }
}

/** Logs new transcripts, reads both endpoints and refits the rates. Never throws for a failed request. */
export async function refresh(store: Store | null, onToken: (token: TokenResult) => void = () => {}): Promise<Refreshed> {
  if (store) {
    ingestRecentTranscripts(store);
    importLocalReadings(store);
  }
  const readLimits = async () => {
    const token = await readToken();
    onToken(token);
    const read = () => fetchOAuthUsage(token.token, token.source, FETCH_TIMEOUT_MS);
    return store ? refreshLimits(store, read, { onDemand: true }) : read();
  };
  const [oauth, web] = await Promise.all([readLimits().catch((error: unknown) => ({ failed: error })), fetchWebBody().catch(() => null)]);

  // The token endpoint refuses bursts; claude.ai reports the same limits in whole percents.
  const failed = 'failed' in oauth ? oauth.failed : null;
  const limits = 'failed' in oauth ? limitsIn(web) : (oauth as OAuthUsageResponse);

  const now = Date.now();
  let webBody = web;
  let webStaleMs: number | null = null;
  if (store) {
    if (web) store.recordSnapshot('web', web, now);
    else {
      const last = store.latestSnapshot('web');
      if (last) [webBody, webStaleMs] = [last.body, now - last.lastSeen];
    }
    const picture = loadPicture(store, now);
    if (picture) storeFit(store, picture, now);
  }

  const error = failed === null ? '' : failed instanceof Error ? failed.message : 'unknown error';
  const refused = (failed instanceof ApiError && failed.status === 429) || failed instanceof Blocked;
  return { limits, web: webBody, webStaleMs, reason: refused ? '' : stripVTControlCharacters(error.split('\n')[0]), error };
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
