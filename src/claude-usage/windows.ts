import type { OAuthUsageResponse } from './api.ts';
import { asNumber, asObject, asObjects, asString, asTime, humanizeKey, type Json } from './json.ts';

/** One limit out of a usage response. */
export interface DisplayWindow {
  label: string;
  /** 0-100 */
  percent: number;
  /** Unix ms, or null when the response names no usable reset time */
  resetsAt: number | null;
  /** The length of its period, which sets the pace model; null for a limit we do not recognize. */
  kind: '5h' | '7d' | null;
  severity: string | null;
  /** Display order: weekly windows first (0/1), hourly next (2), unrecognized last (3) */
  priority: number;
  /** Which locally estimated limit this window is, when it is one of them */
  scope?: 'weekly' | 'fable';
}

type Headline = Pick<DisplayWindow, 'label' | 'kind' | 'priority' | 'scope'>;

const SESSION: Headline = { label: 'Hourly (5h)', kind: '5h', priority: 2 };
const WEEKLY: Headline = { label: 'Weekly (7d)', kind: '7d', priority: 0, scope: 'weekly' };

const HANDLED_KEYS = new Set(['five_hour', 'seven_day', 'limits', 'extra_usage', 'spend', 'member_dashboard_available']);

/** The name in a `limits[].scope` object: its model, else its surface. */
function scopeName(scope: unknown): string | null {
  const o = asObject(scope);
  return asString(asObject(o?.model)?.display_name) ?? asString(o?.surface);
}

/** A headline limit from its top-level object, which can be more exact, then from its `limits[]` entry. */
function headline(kind: Headline, top: Json | null, entry: Json | null): DisplayWindow | null {
  const percent = asNumber(top?.utilization) ?? asNumber(entry?.percent);
  if (percent === null) return null;
  return { ...kind, percent, resetsAt: asTime(top?.resets_at) ?? asTime(entry?.resets_at), severity: asString(entry?.severity) };
}

function unrecognized(label: string, percent: number, o: Json): DisplayWindow {
  return { label: `${label} (new)`, percent, resetsAt: asTime(o.resets_at), kind: null, severity: asString(o.severity), priority: 3 };
}

/**
 * The limits in a usage response, in display order. `limits[]` describes itself best, so
 * it leads; the top-level objects stand in for a headline limit it leaves out. Any other
 * top-level key shaped like a limit is shown too, so one added unannounced is noticed.
 */
export function buildDisplayWindows(raw: OAuthUsageResponse): DisplayWindow[] {
  const fiveHour = asObject(raw.five_hour);
  const sevenDay = asObject(raw.seven_day);
  const windows: (DisplayWindow | null)[] = [];

  for (const entry of asObjects(raw.limits)) {
    const percent = asNumber(entry.percent);
    if (percent === null) continue;
    const kind = asString(entry.kind);
    const scope = scopeName(entry.scope);

    if (kind === 'session') windows.push(headline(SESSION, fiveHour, entry));
    else if (kind === 'weekly_all') windows.push(headline(WEEKLY, sevenDay, entry));
    else if (kind === 'weekly_scoped') {
      windows.push({
        label: `Weekly ${scope ?? 'Scoped'} (7d)`,
        percent,
        resetsAt: asTime(entry.resets_at),
        kind: '7d',
        severity: asString(entry.severity),
        priority: 1,
        ...(entry.scope_key === 'fable' ? { scope: 'fable' as const } : {}),
      });
    } else {
      const name = humanizeKey(kind ?? asString(entry.group) ?? 'Unknown');
      windows.push(unrecognized(scope ? `${name} ${scope}` : name, percent, entry));
    }
  }

  if (!windows.some(w => w?.kind === '5h')) windows.push(headline(SESSION, fiveHour, null));
  if (!windows.some(w => w?.scope === 'weekly')) windows.push(headline(WEEKLY, sevenDay, null));

  for (const [key, value] of Object.entries(raw)) {
    const o = HANDLED_KEYS.has(key) ? null : asObject(value);
    const percent = asNumber(o?.utilization);
    if (o && percent !== null) windows.push(unrecognized(humanizeKey(key), percent, o));
  }

  return windows.filter(w => w !== null).sort((a, b) => a.priority - b.priority);
}
