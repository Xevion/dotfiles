/** Moments and spans as text. */

import { cycleDaysBetween } from './cycle.ts';
import { DAY_MS, HOUR_MS } from './time.ts';

/** "Fri 1:59 AM" */
export const clock = (ts: number) => new Date(ts).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });

/** "Jan 8" */
export const monthDay = (ts: number) => new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

export const weekday = (ts: number) => new Date(ts).toLocaleDateString('en-US', { weekday: 'short' });

/** "Fri 3 PM" */
export const hourLabel = (ts: number) => `${weekday(ts)} ${new Date(ts).toLocaleTimeString('en-US', { hour: 'numeric' })}`;

/** "4h 43m", or "6d 19h" from a day up. */
export function countdown(ms: number): string {
  const hours = Math.floor(ms / HOUR_MS);
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  return `${hours}h ${Math.floor((ms % HOUR_MS) / 60_000)}m`;
}

export function ago(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)}h ago`;
  return `${Math.round(minutes / 1440)}d ago`;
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

/** A reset as the countdown people act on and the moment behind it, which are styled apart. */
export function resetParts(resetsAt: number, now: number): { relative: string; context: string } {
  if (resetsAt < now) return { relative: 'overdue', context: '' };

  const midnight = (ts: number) => new Date(ts).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(resetsAt) - midnight(now)) / DAY_MS);
  const time = new Date(resetsAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const name = weekday(resetsAt);

  let context = `${name} ${time}`;
  if (days === 0) context = `${time} today`;
  else if (days === 1) context = `${time} tomorrow`;
  else if (days >= 7 && name === weekday(now)) context = `next ${context}`;
  return { relative: countdown(resetsAt - now), context };
}
