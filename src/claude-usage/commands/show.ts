import chalk from 'chalk';
import { spinners } from 'ora';
import { fetchUsage, type OAuthUsageResponse } from '../api.ts';
import { CLAUDE_CODE_PATH, OPENCODE_PATH, readToken, type TokenResult } from '../auth.ts';
import { DEFAULT_RATES } from '../estimate.ts';
import { options } from '../options.ts';
import { loadPicture, storedRates, type Picture } from '../picture.ts';
import { planState } from '../planstate.ts';
import { savedLine } from '../planview.ts';
import { Screen } from '../screen.ts';
import { defaultStorePath, openStore, type Store } from '../store.ts';
import { LABEL_HEX, PALETTE } from '../theme.ts';
import { refresh, type Refreshed } from '../update.ts';
import { ago, dynamicLines, legacyLines, webRows } from '../view.ts';
import { buildDisplayWindows } from '../windows.ts';

export function openDefaultStore(): Store | null {
  try {
    return openStore(defaultStorePath());
  } catch {
    return null;
  }
}

/** Everything a display needs to draw one state of the limits. */
export interface Frame {
  raw: OAuthUsageResponse;
  web: string | null;
  webStaleMs: number | null;
  picture: Picture | null;
  /** Why the state is not current, or empty. */
  status: string;
  /** False for the stored state shown while the refresh is in flight. */
  final: boolean;
}

/** The last logged state, when it is still of this week, and when it was read. */
export function storedFrame(store: Store, now: number): { frame: Frame; at: number } | null {
  const oauth = store.latestSnapshot('oauth');
  if (!oauth) return null;
  try {
    const raw = JSON.parse(oauth.body) as OAuthUsageResponse;
    const weekly = buildDisplayWindows(raw).find(w => w.scope === 'weekly');
    if (!weekly?.resetTimestamp || weekly.resetTimestamp * 1000 <= now) return null;
    const web = store.latestSnapshot('web')?.body ?? null;
    const picture = loadPicture(store, now, storedRates(store) ?? DEFAULT_RATES);
    return { frame: { raw, web, webStaleMs: null, picture, status: '', final: false }, at: oauth.lastSeen };
  } catch {
    return null;
  }
}

export const SPINNER = spinners.dots;

/**
 * The usage as it becomes known: the stored state at once when there is one, then the
 * refreshed state. A refresh that fails ends on the stored state with the reason in its
 * status, and throws only when there is nothing stored to show.
 */
export async function* usageFrames(store: Store | null, update: () => Promise<Refreshed>): AsyncGenerator<Frame> {
  const stored = store ? storedFrame(store, Date.now()) : null;
  if (stored) yield stored.frame;

  const { limits, web, webStaleMs, reason, error } = await update();
  const now = Date.now();
  const picture = store ? loadPicture(store, now, storedRates(store) ?? DEFAULT_RATES) : null;
  if (limits) {
    yield { raw: limits, web, webStaleMs, picture, status: '', final: true };
    return;
  }
  if (!stored) throw new Error(error);
  const status = `reading from ${ago(now - stored.at)}${reason ? ` (${reason})` : ''}`;
  yield { ...stored.frame, picture, status, final: true };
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

function tableLines(frame: Frame, store: Store | null, status = frame.status): string[] {
  const extras = webRows(frame.web, frame.picture, frame.webStaleMs, frame.raw);
  const lines = dynamicLines(frame.raw, { extras, picture: frame.picture, status });
  const plans = store ? planState(store, frame.picture, Date.now()) : null;
  if (!plans?.saved) return lines;
  const { note } = plans.saved;
  return [...lines, `  ${chalk.hex(LABEL_HEX)('Plan')}  ${savedLine(plans.saved, plans)}${note ? PALETTE.detail(`  (${note})`) : ''}`];
}

export async function main(): Promise<void> {
  const screen = new Screen();
  if (options.verbose) {
    console.log(chalk.hex('#6B7280')('=== Debug: Configuration ==='));
    console.log(chalk.hex('#9CA3AF')('Claude Code path:'), CLAUDE_CODE_PATH);
    console.log(chalk.hex('#9CA3AF')('OpenCode path:'), OPENCODE_PATH);
    console.log();
  }
  const onToken = options.verbose ? debugToken : undefined;

  const store = options.legacy ? null : openDefaultStore();
  let spinning: ReturnType<typeof setInterval> | undefined;
  try {
    screen.wait();
    if (options.legacy) {
      const token = await readToken();
      onToken?.(token);
      screen.final(legacyLines(await fetchUsage(token.token, token.source)));
      return;
    }

    for await (const frame of usageFrames(store, () => refresh(store, onToken))) {
      clearInterval(spinning);
      if (frame.final) screen.final(tableLines(frame, store));
      else {
        let tick = 0;
        const spin = () => screen.preview(tableLines(frame, store, SPINNER.frames[tick++ % SPINNER.frames.length]));
        spin();
        spinning = setInterval(spin, SPINNER.interval);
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
