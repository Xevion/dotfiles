/** Reading fields out of responses whose shape is undocumented and changes without notice. */

export type Json = Record<string, unknown>;

export function asObject(v: unknown): Json | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : null;
}

export function asNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function asString(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/** The entries of an array that are objects; empty for anything else. */
export function asObjects(v: unknown): Json[] {
  return Array.isArray(v) ? v.map(asObject).filter(o => o !== null) : [];
}

/** Unix ms of an ISO date string. */
export function asTime(v: unknown): number | null {
  return typeof v === 'string' ? asNumber(Date.parse(v)) : null;
}

/** The object a text holds, or null when it is not JSON or holds something else. */
export function parseObject(text: string | null | undefined): Json | null {
  if (!text) return null;
  try {
    return asObject(JSON.parse(text));
  } catch {
    return null;
  }
}

/** "weekly_all" -> "Weekly All" */
export function humanizeKey(key: string): string {
  return key
    .split(/[_-]+/)
    .filter(Boolean)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}
