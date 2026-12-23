/**
 * The claude.ai web usage endpoint reports promotional credit, which the OAuth one leaves
 * out. It only accepts a browser session, so the session is borrowed from Firefox's
 * cookie store.
 */

import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { isAbsolute, join } from 'path';

function firefoxRoot(): string {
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
