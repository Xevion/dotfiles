import { stripVTControlCharacters } from 'util';
import chalk from 'chalk';
import { spinners } from 'ora';
import { ApiError, fetchOAuthUsage, fetchUsage, type OAuthUsageResponse } from '../api.ts';
import { CLAUDE_CODE_PATH, OPENCODE_PATH, readToken, type TokenResult } from '../auth.ts';
import { DEFAULT_RATES } from '../estimate.ts';
import { options } from '../options.ts';
import { loadPicture, storedRates, type Picture } from '../picture.ts';
import { Blocked, refreshLimits } from '../refresh.ts';
import { Screen } from '../screen.ts';
import { importLocalReadings, ingestRecentTranscripts } from '../sources.ts';
import { defaultStorePath, openStore, type Store } from '../store.ts';
import { ago, dynamicLines, legacyLines, webRows } from '../view.ts';
import { fetchWebUsage, findWebSession } from '../web.ts';
import { buildDisplayWindows } from '../windows.ts';

export const FETCH_TIMEOUT_MS = 10_000;
export const WEB_FETCH_TIMEOUT_MS = 5000;

export function openDefaultStore(): Store | null {
  try {
    return openStore(defaultStorePath());
  } catch {
    return null;
  }
}

/** The web endpoint's raw body, or null when Firefox holds no claude.ai session or the call fails. */
export async function fetchWebBody(timeoutMs: number): Promise<string | null> {
  const session = findWebSession();
  return session ? fetchWebUsage(session, timeoutMs) : null;
}

/** The stored reading and web body to show while a refresh is in flight, when still of this week. */
export function storedFrame(store: Store, now: number): { raw: OAuthUsageResponse; web: string | null; picture: Picture | null; at: number } | null {
  const oauth = store.latestSnapshot('oauth');
  if (!oauth) return null;
  try {
    const raw = JSON.parse(oauth.body) as OAuthUsageResponse;
    const weekly = buildDisplayWindows(raw).find(w => w.scope === 'weekly');
    if (!weekly?.resetTimestamp || weekly.resetTimestamp * 1000 <= now) return null;
    return {
      raw,
      web: store.latestSnapshot('web')?.body ?? null,
      picture: loadPicture(store, now, storedRates(store) ?? DEFAULT_RATES),
      at: oauth.lastSeen,
    };
  } catch {
    return null;
  }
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

export const SPINNER = spinners.dots;

export interface Frame {
  lines: string[];
  /** False for the stored state shown while the refresh is in flight. */
  final: boolean;
  /** For a frame that is not final: the same lines with a spinner glyph as the status. */
  spin?: (glyph: string) => string[];
}

function debugToken(token: TokenResult): void {
  console.log(chalk.hex('#6B7280')('=== Debug: Authentication ==='));
  console.log(chalk.hex('#9CA3AF')('Token source:'), token.source);
  console.log(chalk.hex('#9CA3AF')('Token loaded:'), `${token.token.substring(0, 20)}...${token.token.substring(token.token.length - 10)}`);
  console.log(chalk.hex('#9CA3AF')('Token length:'), token.token.length);
  if (token.expiresAt) {
    const isExpired = token.expiresAt < Date.now();
    console.log(chalk.hex('#9CA3AF')('Token expires:'), new Date(token.expiresAt).toLocaleString(), isExpired ? chalk.hex('#E89999')('(EXPIRED)') : chalk.hex('#9DCCB4')('(valid)'));
  }
  console.log();
}

/**
 * The usage table as it becomes known: the stored state at once when there is one, then
 * the refreshed state. A refresh that fails ends on the stored state with the reason in
 * its header, and throws only when there is nothing stored to show.
 */
export async function* usageFrames(store: Store | null): AsyncGenerator<Frame> {
  let stored: ReturnType<typeof storedFrame> = null;
  if (store) {
    ingestRecentTranscripts(store);
    importLocalReadings(store);
    stored = storedFrame(store, Date.now());
    if (stored) {
      const shown = stored;
      const spin = (glyph: string) =>
        dynamicLines(shown.raw, { extras: webRows(shown.web, shown.picture, null, shown.raw), picture: shown.picture, status: glyph });
      yield { lines: spin(SPINNER.frames[0]), final: false, spin };
    }
  }

  try {
    const token = await readToken();
    if (options.verbose) debugToken(token);

    const read = () => fetchOAuthUsage(token.token, token.source, FETCH_TIMEOUT_MS);
    const [limits, web] = await Promise.all([
      (store ? refreshLimits(store, read, { onDemand: true }) : read()).catch((error: unknown) => error),
      fetchWebBody(WEB_FETCH_TIMEOUT_MS).catch(() => null),
    ]);

    // The token endpoint refuses bursts; claude.ai reports the same limits in whole percents.
    const raw = limits instanceof Error || limits === null || typeof limits !== 'object' ? limitsIn(web) : (limits as OAuthUsageResponse);
    if (!raw) throw limits;

    const now = Date.now();
    let picture: Picture | null = null;
    let staleWeb: { body: string; ageMs: number } | null = null;
    if (store) {
      const lastWeb = web ? null : store.latestSnapshot('web');
      if (lastWeb) staleWeb = { body: lastWeb.body, ageMs: now - lastWeb.lastSeen };
      if (web) store.recordSnapshot('web', web, now);
      importLocalReadings(store);
      picture = loadPicture(store, now);
      if (picture) store.recordSnapshot('rates', JSON.stringify(picture.rates), now);
    }
    const extras = web ? webRows(web, picture, null, raw) : webRows(staleWeb?.body, picture, staleWeb?.ageMs ?? null, raw);
    yield { lines: dynamicLines(raw, { extras, picture }), final: true };
  } catch (error) {
    if (!stored) throw error;
    const message = error instanceof Error ? error.message : 'unknown error';
    // A refusal is routine and the estimate covers the gap, so only other failures are named.
    const refused = (error instanceof ApiError && error.status === 429) || error instanceof Blocked;
    const reason = refused ? '' : ` (${stripVTControlCharacters(message.split('\n')[0])})`;
    const status = `reading from ${ago(Date.now() - stored.at)}${reason}`;
    yield { lines: dynamicLines(stored.raw, { extras: webRows(stored.web, stored.picture, null, stored.raw), picture: stored.picture, status }), final: true };
  }
}

export async function main(): Promise<void> {
  const screen = new Screen();
  if (options.verbose) {
    console.log(chalk.hex('#6B7280')('=== Debug: Configuration ==='));
    console.log(chalk.hex('#9CA3AF')('Claude Code path:'), CLAUDE_CODE_PATH);
    console.log(chalk.hex('#9CA3AF')('OpenCode path:'), OPENCODE_PATH);
    console.log();
  }

  const store = options.legacy ? null : openDefaultStore();
  let spinning: ReturnType<typeof setInterval> | undefined;
  try {
    if (options.legacy) {
      const token = await readToken();
      if (options.verbose) debugToken(token);
      screen.wait();
      screen.final(legacyLines(await fetchUsage(token.token, token.source)));
      return;
    }

    screen.wait();
    for await (const frame of usageFrames(store)) {
      clearInterval(spinning);
      if (frame.final) screen.final(frame.lines);
      else {
        screen.preview(frame.lines);
        const spin = frame.spin;
        let tick = 0;
        if (spin) spinning = setInterval(() => screen.preview(spin(SPINNER.frames[++tick % SPINNER.frames.length])), SPINNER.interval);
      }
    }
  } catch (error) {
    screen.fail(error instanceof Error ? error.message : 'Error: Unknown error occurred');
    process.exitCode = 1;
  } finally {
    clearInterval(spinning);
    store?.close();
  }
}
