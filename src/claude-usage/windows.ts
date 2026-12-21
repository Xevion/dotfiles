import type { OAuthUsageResponse } from './api.ts';

/** A single renderable usage window, after loosely parsing the raw API response. */
export interface DisplayWindow {
  label: string;
  /** 0-100 */
  percent: number;
  /** Unix seconds, or null if the response didn't include a usable reset time */
  resetTimestamp: number | null;
  /** Which pace model to apply — null means "unrecognized window, don't guess a period" */
  kind: '5h' | '7d' | null;
  severity: string | null;
  /** false for anything not in the known kind/key list below — surfaced but not trusted for pace math */
  known: boolean;
  /** Display order: weekly windows first (0/1), hourly next (2), unrecognized last (3) */
  priority: number;
  /** Which locally estimated limit this window is, when it is one of them */
  scope?: 'weekly' | 'fable';
}

export function safeNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function safeString(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

export function safeObject(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : null;
}

export function parseIsoToUnixSeconds(iso: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms / 1000 : null;
}

/** "weekly_all" -> "Weekly All", "nimbus_quill" -> "Nimbus Quill" */
export function humanizeKey(key: string): string {
  return key
    .split(/[_-]+/)
    .filter(Boolean)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** Best-effort human label for a `limits[].scope` object of unknown shape. */
export function describeScope(scope: unknown): string | null {
  const obj = safeObject(scope);
  if (!obj) return null;
  const model = safeObject(obj.model);
  const displayName = model ? safeString(model.display_name) : null;
  if (displayName) return displayName;
  return typeof obj.surface === 'string' ? obj.surface : null;
}

/**
 * Turn a raw /api/oauth/usage response into renderable windows. Drives primarily off
 * the `limits[]` array (the most structured, self-describing part of the response),
 * falls back to the top-level `five_hour`/`seven_day` objects if `limits` is missing
 * a window it's expected to have, and finally scans every other top-level key for
 * anything window-shaped (`{ utilization, resets_at, ... }`) that isn't accounted for
 * yet — that last pass is what lets a brand-new window Anthropic ships unannounced
 * (they've done exactly this before, e.g. `seven_day_opus` in April 2026) show up
 * automatically instead of silently vanishing.
 */
export function buildDisplayWindows(raw: OAuthUsageResponse): DisplayWindow[] {
  const windows: DisplayWindow[] = [];

  const fiveHourObj = safeObject(raw.five_hour);
  const sevenDayObj = safeObject(raw.seven_day);

  const limitsArr = Array.isArray(raw.limits) ? raw.limits : [];
  const renderedKinds = new Set<string>();

  for (const entry of limitsArr) {
    const obj = safeObject(entry);
    if (!obj) continue;

    const kind = safeString(obj.kind) ?? '';
    const group = safeString(obj.group) ?? '';
    const percent = safeNumber(obj.percent);
    if (percent === null) continue; // nothing to render without a percentage

    const resetTimestamp = parseIsoToUnixSeconds(safeString(obj.resets_at));
    const severity = safeString(obj.severity);
    const scopeLabel = describeScope(obj.scope);

    if (kind === 'session') {
      renderedKinds.add('session');
      // Prefer the top-level `five_hour` object in case it ever carries sub-percent
      // precision the `limits[].percent` integer doesn't.
      const preciseUtil = fiveHourObj ? safeNumber(fiveHourObj.utilization) : null;
      const preciseReset = fiveHourObj ? parseIsoToUnixSeconds(safeString(fiveHourObj.resets_at)) : null;
      windows.push({
        label: 'Hourly (5h)',
        percent: preciseUtil ?? percent,
        resetTimestamp: preciseReset ?? resetTimestamp,
        kind: '5h',
        severity,
        known: true,
        priority: 2,
      });
    } else if (kind === 'weekly_all') {
      renderedKinds.add('weekly_all');
      const preciseUtil = sevenDayObj ? safeNumber(sevenDayObj.utilization) : null;
      const preciseReset = sevenDayObj ? parseIsoToUnixSeconds(safeString(sevenDayObj.resets_at)) : null;
      windows.push({
        label: 'Weekly (7d)',
        percent: preciseUtil ?? percent,
        resetTimestamp: preciseReset ?? resetTimestamp,
        kind: '7d',
        severity,
        known: true,
        priority: 0,
        scope: 'weekly',
      });
    } else if (kind === 'weekly_scoped') {
      windows.push({
        label: `Weekly — ${scopeLabel ?? 'Scoped'} (7d)`,
        percent,
        resetTimestamp,
        kind: '7d',
        severity,
        known: true,
        priority: 1,
        ...(safeString(obj.scope_key) === 'fable' ? { scope: 'fable' as const } : {}),
      });
    } else {
      // A `limits[]` kind we don't recognize — Anthropic added something new.
      // Show it, but don't guess at a period length for pace math.
      const base = humanizeKey(kind || group || 'Unknown');
      windows.push({
        label: `${base}${scopeLabel ? ` — ${scopeLabel}` : ''} (new)`,
        percent,
        resetTimestamp,
        kind: null,
        severity,
        known: false,
        priority: 3,
      });
    }
  }

  // `limits[]` didn't include a session and/or weekly_all entry — fall back to the
  // top-level objects directly so the two headline numbers never silently disappear.
  if (!renderedKinds.has('session') && fiveHourObj) {
    const util = safeNumber(fiveHourObj.utilization);
    if (util !== null) {
      windows.unshift({
        label: 'Hourly (5h)',
        percent: util,
        resetTimestamp: parseIsoToUnixSeconds(safeString(fiveHourObj.resets_at)),
        kind: '5h',
        severity: null,
        known: true,
        priority: 2,
      });
    }
  }
  if (!renderedKinds.has('weekly_all') && sevenDayObj) {
    const util = safeNumber(sevenDayObj.utilization);
    if (util !== null) {
      windows.splice(1, 0, {
        label: 'Weekly (7d)',
        percent: util,
        resetTimestamp: parseIsoToUnixSeconds(safeString(sevenDayObj.resets_at)),
        kind: '7d',
        severity: null,
        known: true,
        priority: 0,
        scope: 'weekly',
      });
    }
  }

  // Anything else window-shaped at the top level that `limits[]` didn't cover
  // (e.g. a newly-populated `seven_day_opus`, or a codenamed field like `nimbus_quill`).
  const HANDLED_TOP_LEVEL_KEYS = new Set(['five_hour', 'seven_day', 'limits', 'extra_usage', 'spend', 'member_dashboard_available']);
  for (const [key, value] of Object.entries(raw)) {
    if (HANDLED_TOP_LEVEL_KEYS.has(key)) continue;
    const obj = safeObject(value);
    if (!obj) continue; // null / non-object — not a populated window
    const util = safeNumber(obj.utilization);
    if (util === null) continue; // not window-shaped
    windows.push({
      label: `${humanizeKey(key)} (new)`,
      percent: util,
      resetTimestamp: parseIsoToUnixSeconds(safeString(obj.resets_at)),
      kind: null,
      severity: null,
      known: false,
      priority: 3,
    });
  }

  // Weekly first (the number that actually matters day to day), then weekly-scoped
  // breakdowns, then hourly, then anything unrecognized. Stable sort keeps discovery
  // order within each tier (e.g. multiple weekly_scoped entries stay in response order).
  windows.sort((a, b) => a.priority - b.priority);

  return windows;
}
