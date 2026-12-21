import { ApiError, type OAuthUsageResponse } from './api.ts';
import type { Store } from './store.ts';

const BLOCK_MARK = 'oauth:blocked-until';
// Used when a 429 names no wait of its own.
const DEFAULT_BLOCK_MS = 5 * 60_000;

/** Thrown without a request being made, while an earlier refusal still stands. */
export class Blocked extends Error {
  constructor(readonly until: number) {
    super('holding off after a 429 from the usage endpoint');
  }
}

export interface RefreshOptions {
  /** A person asked for this reading, so it is attempted even after a recent refusal. */
  onDemand?: boolean;
  now?: () => number;
}

/**
 * Reads the limits through `fetcher` and stores the response. After the endpoint
 * answers 429, background callers sharing the store stay away for as long as it asked,
 * so unattended polling cannot keep a refusal alive. A reading asked for by a person is
 * always attempted.
 */
export async function refreshLimits(
  store: Store,
  fetcher: () => Promise<OAuthUsageResponse>,
  { onDemand = false, now = Date.now }: RefreshOptions = {},
): Promise<OAuthUsageResponse> {
  const until = store.mark(BLOCK_MARK);
  if (!onDemand && until !== null && now() < until) throw new Blocked(until);
  try {
    const raw = await fetcher();
    store.recordSnapshot('oauth', JSON.stringify(raw), now());
    return raw;
  } catch (error) {
    if (error instanceof ApiError && error.status === 429) {
      store.setMark(BLOCK_MARK, now() + (error.retryAfterMs ?? DEFAULT_BLOCK_MS));
    }
    throw error;
  }
}
