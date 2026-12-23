/** Rows for what sits beside the limits: promotional credit and the resets held. */

import { getCycleStart } from './cycle.ts';
import { ago, clock, countdown, monthDay, relativeProse } from './format.ts';
import { heldResets, parseCredits, parseResetGrants, type Credit, type Grant, type GrantKind } from './grants.ts';
import { parseObject, type Json } from './json.ts';
import { resetNote } from './pace.ts';
import type { Picture } from './picture.ts';
import { DAY_MS, HOUR_MS, WEEK_MS } from './time.ts';

export interface ExtraRow {
  label: string;
  value: string;
  /** 0-100 when the row has a spend to colour by */
  percent: number | null;
  note: string;
  /** When it ends. */
  until: string;
}

type GrantNotes = Partial<Record<GrantKind, string | null>>;

const GRANT_LABELS: Record<GrantKind, string> = { full: 'Full reset', fable: 'Fable resets', other: 'Other resets' };

function dollars(n: number): string {
  return '$' + (Number.isInteger(n) ? String(n) : n.toFixed(2));
}

/** "Jan 8, in 2 weeks": the day is the one the deadline belongs to, so 1:59 AM counts as the night before. */
function deadline(ts: number, now: number): string {
  return `${monthDay(getCycleStart(new Date(ts)).getTime())}, ${relativeProse(new Date(ts), new Date(now))}`;
}

/** A near expiry carries its hour, because the last evening is when it matters. */
function expiry(ts: number, now: number): string {
  const left = ts - now;
  if (left >= WEEK_MS) return `expire ${deadline(ts, now)}`;
  return `expires ${clock(ts)}, in ${left >= DAY_MS ? countdown(left) : `${Math.floor(left / HOUR_MS)}h`}`;
}

/** One row per kind of reset the account was given. */
export function resetRows(grants: Grant[], now: number, notes: GrantNotes = {}): ExtraRow[] {
  return (Object.keys(GRANT_LABELS) as GrantKind[])
    .filter(kind => grants.some(g => g.kind === kind))
    .map(kind => {
      const held = heldResets(grants, kind, now);
      return {
        label: GRANT_LABELS[kind],
        value: held ? `${held.left} left` : 'none left',
        percent: null,
        note: (held && notes[kind]) || '',
        until: held && held.expiresAt !== null ? expiry(held.expiresAt, now) : '',
      };
    });
}

export function creditRows(credits: Credit[], now: number): ExtraRow[] {
  return credits.map(c => ({
    label: c.label,
    value: `${dollars(c.usedDollars)} of ${dollars(c.limitDollars)} this week`,
    percent: c.limitDollars > 0 ? (c.usedDollars / c.limitDollars) * 100 : null,
    note: '',
    until: c.endsAt === null ? '' : `ends ${deadline(c.endsAt, now)}`,
  }));
}

/** What spending each kind of reset would do as things stand. */
function grantNotes(grants: Grant[], picture: Picture | null, now: number): GrantNotes {
  const full = heldResets(grants, 'full', now);
  const fable = heldResets(grants, 'fable', now);
  const notes: GrantNotes = {};
  if (full && picture) notes.full = `weekly and Fable, ${Math.round(picture.estimate.weekly)} pts back now`;
  if (fable && full) notes.fable = 'Fable only, keep for later';
  else if (fable && picture) {
    const weeksLeft = fable.expiresAt === null ? Infinity : Math.ceil((fable.expiresAt - now) / WEEK_MS);
    notes.fable = resetNote({ ...picture.estimate, resetsLeft: fable.left, weeksLeft });
  }
  return notes;
}

export interface ExtrasInput {
  /** The limits response, whose list of resets is the fresher one. */
  raw: Json | null;
  /** The claude.ai body, and its age when it could not be refreshed. */
  web: string | null;
  webStaleMs: number | null;
  picture: Picture | null;
}

export function webRows({ raw, web, webStaleMs, picture }: ExtrasInput, now: number): ExtraRow[] {
  const body = parseObject(web);
  const fromWeb = (rows: ExtraRow[]) =>
    webStaleMs === null ? rows : rows.map(row => ({ ...row, until: `${row.until} (as of ${ago(webStaleMs)})`.trimStart() }));

  const credits = body ? fromWeb(creditRows(parseCredits(body), now)) : [];
  const fresh = raw && parseResetGrants(raw);
  const grants = fresh ?? (body && parseResetGrants(body)) ?? [];
  const resets = resetRows(grants, now, grantNotes(grants, picture, now));
  return [...credits, ...(fresh ? resets : fromWeb(resets))];
}
