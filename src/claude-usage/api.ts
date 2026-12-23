import type { TokenResult } from './auth.ts';
import { clientHeaders } from './client.ts';
import { debug, tokenPreview } from './debug.ts';
import { asObject, asString, parseObject, type Json } from './json.ts';

/** Undocumented, and reshaped before without notice, so every field is read defensively. */
export type OAuthUsageResponse = Json;

// The query Claude Code itself sends: it adds the limit-reset inventory.
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1';
const EXCERPT = 300;

/** A refused request, with how long the server asked callers to stay away. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfterMs: number | null) {
    super(message);
  }
}

const STATUS_TEXT: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  429: 'Rate Limited',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
};

function refusal(response: Response, text: string, { token, source }: TokenResult): ApiError {
  const body = parseObject(text);
  const error = asObject(body?.error) ?? body;
  const lines = [
    `API Error: ${response.status} ${STATUS_TEXT[response.status] ?? 'Unknown Error'}`,
    `  URL: ${USAGE_URL}`,
    `  Token: ${tokenPreview(token)} (from ${source})`,
    ...(error
      ? [`  Type: ${asString(error.type) ?? 'unknown'}`, `  Message: ${asString(error.message) ?? 'No message'}`]
      : [`  ${text.slice(0, EXCERPT)}`]),
  ];
  const seconds = Number(response.headers.get('retry-after'));
  return new ApiError(lines.join('\n'), response.status, Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null);
}

/** The account's limits, from the endpoint and with the token Claude Code itself uses. */
export async function fetchOAuthUsage(login: TokenResult, timeoutMs: number): Promise<OAuthUsageResponse> {
  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${login.token}`,
    'anthropic-beta': 'oauth-2025-04-20',
    'anthropic-dangerous-direct-browser-access': 'true',
    ...clientHeaders(),
  };
  debug('API Request', () => ({ URL: USAGE_URL, Headers: { ...headers, Authorization: `Bearer ${tokenPreview(login.token)}` } }));

  const response = await fetch(USAGE_URL, { headers, signal: AbortSignal.timeout(timeoutMs) });
  const text = await response.text();
  debug('API Response', () => ({ Status: response.status, Body: text }));
  if (!response.ok) throw refusal(response, text, login);

  const body = parseObject(text);
  if (!body) throw new Error(`the usage endpoint did not return a JSON object: ${text.slice(0, EXCERPT)}`);
  return body;
}
