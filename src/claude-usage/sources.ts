/**
 * Readings and transcripts that other programs already left on disk. Using them costs
 * no request: the statusline polls the limits on its own, the desktop app keeps a
 * month of samples, and archived sessions hold token counts from before the log began.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import type { Store } from './store.ts';
import { DAY_MS } from './time.ts';

const STATUSLINE_CACHE_DIR = join(homedir(), '.cache', 'ccstatusline');
const DESKTOP_HISTORY = join(homedir(), '.config', 'Claude', 'plan-usage-history.json');
const ARCHIVE_ROOT = join(homedir(), '.claude', 'archive');
const PROJECTS_ROOT = join(homedir(), '.claude', 'projects');
// Sessions, and the subagents each one ran.
const TRANSCRIPT_PATTERNS = ['*/*.jsonl', '*/*/subagents/*.jsonl'];
const SCAN_MARK = 'scan:transcripts';
const SCAN_OVERLAP_MS = 60_000;
const FIRST_SCAN_REACH_MS = DAY_MS;

/** Whether a file vanished or is closed to us, as opposed to the log refusing what it held. */
function isUnreadable(error: unknown): boolean {
  return ['ENOENT', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException)?.code ?? '');
}

/** Ingests every transcript modified at or after `since`; 0 reads them all. */
export function ingestTranscripts(store: Store, since: number, root: string = PROJECTS_ROOT): { files: number; messages: number } {
  let files = 0;
  let messages = 0;
  if (!existsSync(root)) return { files, messages };
  for (const pattern of TRANSCRIPT_PATTERNS) {
    for (const rel of new Bun.Glob(pattern).scanSync(root)) {
      const path = join(root, rel);
      try {
        if (since > 0 && statSync(path).mtimeMs < since) continue;
        messages += store.ingestTranscript(path);
        files++;
      } catch (error) {
        if (!isUnreadable(error)) throw error;
      }
    }
  }
  return { files, messages };
}

/**
 * Ingests what was written since the last scan. The hook only logs a session when a
 * turn ends, so this is what counts the turns still running in any session.
 */
export function ingestRecentTranscripts(store: Store, now: number = Date.now(), root: string = PROJECTS_ROOT): void {
  const last = store.mark(SCAN_MARK);
  ingestTranscripts(store, last === null ? now - FIRST_SCAN_REACH_MS : last - SCAN_OVERLAP_MS, root);
  store.setMark(SCAN_MARK, now);
}

/** The newest usage file the statusline wrote; its mtime is when the limits were read. */
function importStatuslineCache(store: Store, dir: string = STATUSLINE_CACHE_DIR): void {
  if (!existsSync(dir)) return;
  let newest: { path: string; mtime: number } | null = null;
  for (const name of readdirSync(dir)) {
    if (!/^usage(-[0-9a-f]+)?\.json$/.test(name)) continue;
    const path = join(dir, name);
    const mtime = Math.floor(statSync(path).mtimeMs);
    if (!newest || mtime > newest.mtime) newest = { path, mtime };
  }
  if (!newest) return;
  if (newest.mtime <= (store.latestSnapshot('ccstatusline')?.lastSeen ?? 0)) return;
  store.recordSnapshot('ccstatusline', readFileSync(newest.path, 'utf8'), newest.mtime);
}

/** Samples the desktop app took since the last import. */
function importDesktopHistory(store: Store, path: string = DESKTOP_HISTORY): void {
  if (!existsSync(path)) return;
  let samples: unknown;
  try {
    samples = JSON.parse(readFileSync(path, 'utf8'))?.samples;
  } catch {
    return;
  }
  if (!Array.isArray(samples)) return;
  const after = store.latestSnapshot('desktop')?.lastSeen ?? 0;
  for (const s of samples) {
    if (typeof s?.t !== 'number' || s.t <= after || typeof s?.u?.sd !== 'number') continue;
    store.recordSnapshot('desktop', JSON.stringify({ sd: s.u.sd }), s.t);
  }
}

export function importLocalReadings(store: Store): void {
  for (const step of [importStatuslineCache, importDesktopHistory]) {
    try {
      step(store);
    } catch {
      // A source that cannot be read is only a missing data point.
    }
  }
}

/** Logs what is new on disk: transcripts, then the readings other programs took. */
export function syncLocal(store: Store): void {
  ingestRecentTranscripts(store);
  importLocalReadings(store);
}

const LINE_BATCH = 2000;

/**
 * Reads every transcript inside one archive of sessions. The archives are packed with a
 * long zstd window, which the decoder has to be told to accept.
 */
async function ingestArchive(store: Store, path: string): Promise<number> {
  const zstd = Bun.spawn(['zstd', '-dc', '--long=31', '-q', path], { stdout: 'pipe', stderr: 'ignore' });
  const tar = Bun.spawn(['tar', '-xOf', '-', '--wildcards', '*.jsonl'], { stdin: zstd.stdout, stdout: 'pipe', stderr: 'ignore' });

  const decoder = new TextDecoder();
  let pending = '';
  let batch: string[] = [];
  let stored = 0;
  for await (const chunk of tar.stdout) {
    const lines = (pending + decoder.decode(chunk, { stream: true })).split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) {
      if (line.includes('"usage"')) batch.push(line);
    }
    if (batch.length >= LINE_BATCH) {
      stored += store.ingestLines(batch);
      batch = [];
    }
  }
  if (pending.includes('"usage"')) batch.push(pending);
  stored += store.ingestLines(batch);

  // tar also fails when an archive holds no transcript at all, so only the decoder is judged.
  await tar.exited;
  if ((await zstd.exited) !== 0) throw new Error(`could not read ${path}`);
  return stored;
}

/** Ingests archives not read before; returns messages stored and archives read. */
export async function importArchives(
  store: Store,
  onArchive: (path: string, stored: number) => void = () => {},
  root: string = ARCHIVE_ROOT,
): Promise<{ stored: number; archives: number }> {
  let stored = 0;
  let archives = 0;
  if (!existsSync(root)) return { stored, archives };
  for (const project of readdirSync(root)) {
    const dir = join(root, project);
    if (!statSync(dir).isDirectory()) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.tar.zst')) continue;
      const path = join(dir, name);
      const size = statSync(path).size;
      if (store.mark(path) === size) continue;
      const n = await ingestArchive(store, path);
      store.setMark(path, size);
      onArchive(path, n);
      stored += n;
      archives++;
    }
  }
  return { stored, archives };
}
