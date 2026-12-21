import chalk from 'chalk';
import { clientHeaders } from './client.ts';
import { options } from './options.ts';

export interface UsagePeriod {
  utilization: number;
  reset: number;
}

export interface UsageData {
  five_hour: UsagePeriod;
  seven_day: UsagePeriod;
}

// The /api/oauth/usage response is undocumented and Anthropic has reshaped it before
// (per-model 7d buckets appeared unannounced in April 2026) — so it's parsed loosely,
// field-by-field, rather than trusting a fixed shape end to end.
export type OAuthUsageResponse = Record<string, unknown>;

/**
 * Generate user_id metadata for the request (mimics Claude Code's format)
 */
export function generateUserId(accessToken: string): string {
  // Use hash of token as device/user ID
  const hash = Bun.hash(accessToken).toString(16).padStart(64, '0').substring(0, 64);
  
  // Generate a session UUID
  const sessionId = crypto.randomUUID();
  
  return `user_${hash}_session_${sessionId}`;
}

/**
 * Get human-readable status message from HTTP status code
 */
export function getStatusMessage(status: number): string {
  const statusMessages: Record<number, string> = {
    400: 'Bad Request',
    401: 'Unauthorized',
    403: 'Forbidden',
    404: 'Not Found',
    429: 'Rate Limited',
    500: 'Internal Server Error',
    502: 'Bad Gateway',
    503: 'Service Unavailable',
  };
  return statusMessages[status] || 'Unknown Error';
}

/**
 * Format API error with enhanced details
 */
/** A refused request, with how long the server asked callers to stay away. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfterMs: number | null) {
    super(message);
  }
}

function retryAfterMs(response: Response): number | null {
  const seconds = Number(response.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

export function formatApiError(status: number, url: string, accessToken: string, responseText: string, tokenSource?: string): string {
  const statusMsg = getStatusMessage(status);
  const tokenPreview = `${accessToken.substring(0, 8)}...${accessToken.substring(accessToken.length - 4)}`;
  
  let errorDetails = '';
  try {
    const errorJson = JSON.parse(responseText);
    
    // Extract key fields for compact display
    const errorType = errorJson.error?.type || errorJson.type || 'unknown';
    const errorMessage = errorJson.error?.message || errorJson.message || 'No message';
    
    errorDetails = chalk.hex('#E89999')(`  ${chalk.bold('Type:')} ${errorType}\n`);
    errorDetails += chalk.hex('#F4B8A4')(`  ${chalk.bold('Message:')} ${errorMessage}`);
  } catch {
    // If not JSON, show raw text (truncated)
    const truncated = responseText.length > 150 ? responseText.substring(0, 150) + '...' : responseText;
    errorDetails = chalk.hex('#F4B8A4')(`  ${truncated}`);
  }
  
  const lines = [
    chalk.hex('#E89999')(`${chalk.bold('API Error:')} ${status} ${statusMsg}`),
    chalk.hex('#9CA3AF')(`  ${chalk.bold('URL:')} ${url}`),
    chalk.hex('#9CA3AF')(`  ${chalk.bold('Token:')} ${tokenPreview}${tokenSource ? ` (from ${tokenSource})` : ''}`),
    errorDetails
  ];
  
  return lines.join('\n');
}

/**
 * Fetch usage data by making an API request and reading rate limit headers
 * This request matches what Claude Code sends for checking limit
 */
export async function fetchUsage(accessToken: string, tokenSource?: string): Promise<UsageData> {
  const userId = generateUserId(accessToken);
  const apiUrl = 'https://api.anthropic.com/v1/messages?beta=true';
  
  const requestBody = {
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 1,
    messages: [
      {
        role: 'user',
        content: 'limit',
      },
    ],
    metadata: {
      user_id: userId,
    },
  };
  
  const requestHeaders = {
    'Accept': 'application/json',
    'Authorization': `Bearer ${accessToken.substring(0, 20)}...`,
    'anthropic-version': '2023-06-01',
    'anthropic-beta': 'oauth-2025-04-20,interleaved-thinking-2025-05-14',
    'anthropic-dangerous-direct-browser-access': 'true',
    'x-app': 'cli',
    ...clientHeaders(),
    'Content-Type': 'application/json',
    'accept-language': '*',
    'sec-fetch-mode': 'cors',
    'accept-encoding': 'br, gzip, deflate',
  };
  
  if (options.verbose) {
    console.log(chalk.hex('#6B7280')('\n=== Debug: API Request ==='));
    console.log(chalk.hex('#9CA3AF')('URL:'), apiUrl);
    console.log(chalk.hex('#9CA3AF')('Method:'), 'POST');
    console.log(chalk.hex('#9CA3AF')('Headers:'), JSON.stringify(requestHeaders, null, 2));
    console.log(chalk.hex('#9CA3AF')('Body:'), JSON.stringify(requestBody, null, 2));
    console.log();
  }
  
  // Make the exact same request Claude Code makes for checking limit
  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      'Accept': 'application/json',
      'Authorization': `Bearer ${accessToken}`,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'oauth-2025-04-20,interleaved-thinking-2025-05-14',
      'anthropic-dangerous-direct-browser-access': 'true',
      'x-app': 'cli',
      ...clientHeaders(),
      'Content-Type': 'application/json',
      'accept-language': '*',
      'sec-fetch-mode': 'cors',
      'accept-encoding': 'br, gzip, deflate',
    },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new ApiError(formatApiError(response.status, apiUrl, accessToken, text, tokenSource), response.status, retryAfterMs(response));
  }

  // Extract rate limit headers from response
  const headers = response.headers;
  const fiveHourUtil = parseFloat(headers.get('anthropic-ratelimit-unified-5h-utilization') || '0');
  const sevenDayUtil = parseFloat(headers.get('anthropic-ratelimit-unified-7d-utilization') || '0');
  const fiveHourReset = parseInt(headers.get('anthropic-ratelimit-unified-5h-reset') || '0');
  const sevenDayReset = parseInt(headers.get('anthropic-ratelimit-unified-7d-reset') || '0');

  if (options.verbose) {
    console.log(chalk.hex('#6B7280')('=== Debug: Response Headers ==='));
    console.log(chalk.hex('#9CA3AF')('Status:'), response.status, response.statusText);
    
    // Show all response headers
    const allHeaders: Record<string, string> = {};
    headers.forEach((value, key) => {
      allHeaders[key] = value;
    });
    console.log(chalk.hex('#9CA3AF')('All Headers:'), JSON.stringify(allHeaders, null, 2));
    
    console.log(chalk.hex('#6B7280')('\n=== Debug: Parsed Values ==='));
    console.log(chalk.hex('#9CA3AF')('5h utilization:'), fiveHourUtil);
    console.log(chalk.hex('#9CA3AF')('5h reset:'), fiveHourReset, `(${new Date(fiveHourReset * 1000).toLocaleString()})`);
    console.log(chalk.hex('#9CA3AF')('7d utilization:'), sevenDayUtil);
    console.log(chalk.hex('#9CA3AF')('7d reset:'), sevenDayReset, `(${new Date(sevenDayReset * 1000).toLocaleString()})`);
    console.log();
  }

  return {
    five_hour: {
      utilization: fiveHourUtil,
      reset: fiveHourReset,
    },
    seven_day: {
      utilization: sevenDayUtil,
      reset: sevenDayReset,
    },
  };
}

/**
 * Fetch usage data from the dedicated (undocumented) OAuth usage endpoint — a single
 * GET instead of a throwaway message probe. Same Bearer token Claude Code itself uses.
 * Returns the parsed JSON body as-is; callers must not assume a fixed shape, since this
 * endpoint isn't part of any published contract and Anthropic has reshaped it before.
 */
export async function fetchOAuthUsage(accessToken: string, tokenSource?: string, timeoutMs?: number): Promise<OAuthUsageResponse> {
  // The query Claude Code itself sends: it adds the limit-reset inventory.
  const apiUrl = 'https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1';

  const requestHeaders = {
    'Accept': 'application/json',
    'Authorization': `Bearer ${accessToken}`,
    'anthropic-beta': 'oauth-2025-04-20',
    'anthropic-dangerous-direct-browser-access': 'true',
    ...clientHeaders(),
  };

  if (options.verbose) {
    console.log(chalk.hex('#6B7280')('\n=== Debug: API Request ==='));
    console.log(chalk.hex('#9CA3AF')('URL:'), apiUrl);
    console.log(chalk.hex('#9CA3AF')('Method:'), 'GET');
    console.log(chalk.hex('#9CA3AF')('Headers:'), JSON.stringify({ ...requestHeaders, Authorization: `Bearer ${accessToken.substring(0, 20)}...` }, null, 2));
    console.log();
  }

  const response = await fetch(apiUrl, {
    method: 'GET',
    headers: requestHeaders,
    signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
  });

  if (!response.ok) {
    const text = await response.text();
    throw new ApiError(formatApiError(response.status, apiUrl, accessToken, text, tokenSource), response.status, retryAfterMs(response));
  }

  const text = await response.text();

  if (options.verbose) {
    console.log(chalk.hex('#6B7280')('=== Debug: Response Body ==='));
    console.log(chalk.hex('#9CA3AF')('Status:'), response.status, response.statusText);
    console.log(chalk.hex('#9CA3AF')('Body:'), text);
    console.log();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`/api/oauth/usage returned unparseable JSON (schema may have changed): ${error instanceof Error ? error.message : 'unknown error'}\nRaw body (first 300 chars): ${text.slice(0, 300)}`);
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`/api/oauth/usage returned a non-object JSON body (schema may have changed): ${text.slice(0, 300)}`);
  }

  return parsed as OAuthUsageResponse;
}
