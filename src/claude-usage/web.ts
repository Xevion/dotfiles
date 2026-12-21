/**
 * The claude.ai web usage endpoint carries what the OAuth one leaves out: promotional
 * credit and the limit-reset inventory. It only accepts a browser session, so the
 * session is borrowed from Firefox's cookie store.
 */

import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { isAbsolute, join } from 'path';
import { cycleDaysBetween, getCycleStart } from './cycle.ts';

export type WebUsageResponse = Record<string, unknown>;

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

function obj(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function isoMs(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

function humanize(key: string): string {
  return key
    .split(/[_-]+/)
    .filter(Boolean)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/** Every top-level window that has a dollar allowance; the field names are codenames that change. */
export function parseCredits(raw: WebUsageResponse): Credit[] {
  const credits: Credit[] = [];
  for (const [key, value] of Object.entries(raw)) {
    const o = obj(value);
    const limit = o && num(o.limit_dollars);
    const used = o && num(o.used_dollars);
    if (!o || limit === null || used === null) continue;
    credits.push({
      key,
      label: CREDIT_LABELS[key] ?? humanize(key),
      usedDollars: used,
      limitDollars: limit,
      resetsAt: isoMs(o.resets_at),
      endsAt: isoMs(o.ends_at),
    });
  }
  return credits;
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
export function parseResetGrants(raw: WebUsageResponse): Grant[] | null {
  const grants = obj(raw.cedar_ember)?.grants;
  if (!Array.isArray(grants)) return null;
  return grants.flatMap(entry => {
    const g = obj(entry);
    if (!g) return [];
    const id = String(g.id ?? '');
    return [{ id, kind: grantKind(id, g.clears), left: num(g.resets_left) ?? 0, startsAt: isoMs(g.starts_at), expiresAt: isoMs(g.ends_at) }];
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

/** "today", "in 4 days", "next week", "in 11 weeks"; days turn over at the sleep boundary, not midnight. */
export function relativeProse(target: Date, now: Date): string {
  if (target.getTime() < now.getTime()) return 'ended';
  const days = cycleDaysBetween(now, target);
  if (days <= 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days < 7) return `in ${days} days`;
  if (days < 14) return 'next week';
  return `in ${Math.floor(days / 7)} weeks`;
}

export interface ExtraRow {
  label: string;
  value: string;
  /** 0-100 when the row has a spend to colour by */
  percent: number | null;
  note: string;
  /** When it ends. */
  until: string;
}

function dollars(n: number): string {
  return '$' + (Number.isInteger(n) ? String(n) : n.toFixed(2));
}

/** "Jan 8, in 2 weeks": the day is the one the deadline belongs to, so 1:59 AM counts as the night before. */
function deadline(ms: number, now: Date): string {
  const at = new Date(ms);
  const day = getCycleStart(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return `${day}, ${relativeProse(at, now)}`;
}

const GRANT_LABELS: Record<GrantKind, string> = { full: 'Full reset', fable: 'Fable resets', other: 'Other resets' };
const DAY_MS = 86_400_000;

/** A near expiry carries its hour, because the last evening is when it matters. */
function expiry(ms: number, now: Date): string {
  if (ms - now.getTime() >= 7 * DAY_MS) return `expire ${deadline(ms, now)}`;
  const at = new Date(ms).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  const hours = Math.floor((ms - now.getTime()) / 3_600_000);
  return `expires ${at}, in ${hours >= 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : `${hours}h`}`;
}

/** One row per kind of reset the account was given. */
export function resetRows(grants: Grant[], now: Date, notes: Partial<Record<GrantKind, string | null>> = {}): ExtraRow[] {
  return (Object.keys(GRANT_LABELS) as GrantKind[])
    .filter(kind => grants.some(g => g.kind === kind))
    .map(kind => {
      const held = heldResets(grants, kind, now.getTime());
      return {
        label: GRANT_LABELS[kind],
        value: held ? `${held.left} left` : 'none left',
        percent: null,
        note: (held && notes[kind]) || '',
        until: held && held.expiresAt !== null ? expiry(held.expiresAt, now) : '',
      };
    });
}

/** Rows for promotional credit, which only the web endpoint reports. */
export function creditRows(credits: Credit[], now: Date): ExtraRow[] {
  return credits.map(c => ({
    label: c.label,
    value: `${dollars(c.usedDollars)} of ${dollars(c.limitDollars)} this week`,
    percent: c.limitDollars > 0 ? (c.usedDollars / c.limitDollars) * 100 : null,
    note: '',
    until: c.endsAt === null ? '' : `ends ${deadline(c.endsAt, now)}`,
  }));
}

export function firefoxRoot(): string {
  return join(homedir(), '.mozilla', 'firefox');
}

/** Profile directories listed in profiles.ini, in file order. */
export function firefoxProfileDirs(root: string): string[] {
  let ini: string;
  try {
    ini = readFileSync(join(root, 'profiles.ini'), 'utf8');
  } catch {
    return [];
  }
  const dirs: string[] = [];
  for (const section of ini.split(/^\[/m)) {
    if (!section.startsWith('Profile')) continue;
    const path = /^Path=(.+)$/m.exec(section)?.[1]?.trim();
    if (!path) continue;
    dirs.push(isAbsolute(path) ? path : join(root, path));
  }
  return dirs;
}

/**
 * Live claude.ai cookies from a profile. Firefox holds a lock on the live file, so it
 * and its write-ahead log are copied aside and read there.
 */
export function readFirefoxCookies(profile: string, nowSeconds: number): Map<string, string> {
  const jar = new Map<string, string>();
  if (!existsSync(join(profile, 'cookies.sqlite'))) return jar;

  const scratch = mkdtempSync(join(tmpdir(), 'claude-usage-cookies-'));
  try {
    for (const file of ['cookies.sqlite', 'cookies.sqlite-wal']) {
      if (existsSync(join(profile, file))) copyFileSync(join(profile, file), join(scratch, file));
    }
    const db = new Database(join(scratch, 'cookies.sqlite'));
    try {
      const rows = db
        .query<{ name: string; value: string }, [number]>(
          "select name, value from moz_cookies where (host = 'claude.ai' or host = '.claude.ai') and expiry > ?",
        )
        .all(nowSeconds);
      for (const r of rows) jar.set(r.name, r.value);
    } finally {
      db.close();
    }
  } catch {
    // An unreadable store is the same as no session.
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return jar;
}

/**
 * Cloudflare binds its clearance cookie to the browser that earned it, so the request
 * has to carry that browser's own User-Agent or it is challenged.
 */
export function firefoxUserAgent(profile: string): string | null {
  let ini: string;
  try {
    ini = readFileSync(join(profile, 'compatibility.ini'), 'utf8');
  } catch {
    return null;
  }
  const major = /^LastVersion=(\d+)\./m.exec(ini)?.[1];
  if (!major) return null;
  return `Mozilla/5.0 (X11; Linux x86_64; rv:${major}.0) Gecko/20100101 Firefox/${major}.0`;
}

export interface WebSession {
  org: string;
  cookie: string;
  userAgent: string;
}

export function findWebSession(root: string = firefoxRoot(), nowSeconds: number = Date.now() / 1000): WebSession | null {
  for (const profile of firefoxProfileDirs(root)) {
    const jar = readFirefoxCookies(profile, nowSeconds);
    const org = jar.get('lastActiveOrg');
    const userAgent = firefoxUserAgent(profile);
    if (!org || !jar.has('sessionKey') || !userAgent) continue;
    // The org id goes into a URL path; refuse anything that is not a plain uuid.
    if (!/^[0-9a-f-]{36}$/i.test(org)) continue;
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    return { org, cookie, userAgent };
  }
  return null;
}

/** Raw body of the web usage endpoint, or null when there is no session or it is refused. */
export async function fetchWebUsage(session: WebSession, timeoutMs: number): Promise<string | null> {
  const url = `https://claude.ai/api/organizations/${session.org}/usage?cedar_ember=1&skip_spend=1`;
  try {
    const response = await fetch(url, {
      headers: { Cookie: session.cookie, 'User-Agent': session.userAgent, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const text = await response.text();
    return text.startsWith('{') ? text : null;
  } catch {
    return null;
  }
}
