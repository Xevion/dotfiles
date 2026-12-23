/** Promotional credit and limit resets, as the usage responses list them. */

import { asNumber, asObject, asObjects, asTime, humanizeKey, type Json } from './json.ts';

export interface Credit {
  key: string;
  label: string;
  usedDollars: number;
  limitDollars: number;
  /** Unix ms; when the weekly allowance refills */
  resetsAt: number | null;
  /** Unix ms; when the promotion itself is over */
  endsAt: number | null;
}

/** `full` clears the whole weekly limit, Fable included; `fable` only gives back Fable's part of it. */
export type GrantKind = 'full' | 'fable' | 'other';

export interface Grant {
  id: string;
  kind: GrantKind;
  left: number;
  /** Unix ms */
  startsAt: number | null;
  expiresAt: number | null;
}

const CREDIT_LABELS: Record<string, string> = {
  maple_sundial: 'Duet credit',
};

/** Every top-level window that has a dollar allowance; the field names are codenames that change. */
export function parseCredits(raw: Json): Credit[] {
  return Object.entries(raw).flatMap(([key, value]) => {
    const o = asObject(value);
    const limitDollars = asNumber(o?.limit_dollars);
    const usedDollars = asNumber(o?.used_dollars);
    if (!o || limitDollars === null || usedDollars === null) return [];
    return [{ key, label: CREDIT_LABELS[key] ?? humanizeKey(key), usedDollars, limitDollars, resetsAt: asTime(o.resets_at), endsAt: asTime(o.ends_at) }];
  });
}

function grantKind(id: string, clears: unknown): GrantKind {
  if (Array.isArray(clears)) {
    if (clears.includes('seven_day')) return 'full';
    if (clears.includes('seven_day_overage_included')) return 'fable';
    return 'other';
  }
  return id.includes('fable') ? 'fable' : 'other';
}

/** Every reset grant in the response, spent ones included; null when it carries no list. */
export function parseResetGrants(raw: Json): Grant[] | null {
  const grants = asObject(raw.cedar_ember)?.grants;
  if (!Array.isArray(grants)) return null;
  return asObjects(grants).map(g => {
    const id = String(g.id ?? '');
    return { id, kind: grantKind(id, g.clears), left: asNumber(g.resets_left) ?? 0, startsAt: asTime(g.starts_at), expiresAt: asTime(g.ends_at) };
  });
}

export interface Held {
  left: number;
  /** Soonest expiry among them. */
  expiresAt: number | null;
  /** The grant that expires soonest. */
  id: string;
}

/** The resets of one kind that can be spent at `now`, or null when there are none. */
export function heldResets(grants: Grant[], kind: GrantKind, now: number): Held | null {
  const live = grants
    .filter(g => g.kind === kind && g.left > 0 && (g.expiresAt ?? Infinity) > now && (g.startsAt ?? 0) <= now)
    .sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity));
  if (live.length === 0) return null;
  return { left: live.reduce((n, g) => n + g.left, 0), expiresAt: live[0].expiresAt, id: live[0].id };
}
