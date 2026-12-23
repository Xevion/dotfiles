/** The usage as it becomes known, for the displays to draw. */

import type { OAuthUsageResponse } from './api.ts';
import { ago } from './format.ts';
import { parseObject } from './json.ts';
import { loadPicture, type Picture } from './picture.ts';
import type { Store } from './store.ts';
import type { Refreshed } from './update.ts';
import { buildDisplayWindows } from './windows.ts';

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

export interface StoredFrame {
  frame: Frame;
  /** When its limits were read. */
  readAt: number;
}

/** The last logged state, or null when there is none of this week. */
export function storedFrame(store: Store, now: number): StoredFrame | null {
  const oauth = store.latestSnapshot('oauth');
  const raw = parseObject(oauth?.body);
  if (!oauth || !raw) return null;
  const resetsAt = buildDisplayWindows(raw).find(w => w.scope === 'weekly')?.resetsAt ?? null;
  if (resetsAt === null || resetsAt <= now) return null;
  const web = store.latestSnapshot('web')?.body ?? null;
  return { frame: { raw, web, webStaleMs: null, picture: loadPicture(store, now), status: '', final: false }, readAt: oauth.lastSeen };
}

/**
 * The stored state at once when there is one, then the refreshed state. A refresh that
 * fails ends on the stored state with the reason in its status, and throws only when
 * there is nothing stored to show.
 */
export async function* usageFrames(store: Store | null, stored: StoredFrame | null, update: () => Promise<Refreshed>): AsyncGenerator<Frame> {
  if (stored) yield stored.frame;

  const { limits, web, webStaleMs, reason, error } = await update();
  const now = Date.now();
  const picture = store && loadPicture(store, now);
  if (limits) {
    yield { raw: limits, web, webStaleMs, picture, status: '', final: true };
    return;
  }
  if (!stored) throw new Error(error);
  const status = `reading from ${ago(now - stored.readAt)}${reason ? ` (${reason})` : ''}`;
  yield { ...stored.frame, web: web ?? stored.frame.web, webStaleMs, picture, status, final: true };
}
