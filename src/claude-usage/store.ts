import { Database } from 'bun:sqlite';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync } from 'fs';
import { homedir } from 'os';
import { dirname, join } from 'path';

export interface UsageRow {
  msgId: string;
  ts: number;
  session: string;
  project: string;
  model: string;
  sidechain: boolean;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
}

export interface Snapshot {
  firstSeen: number;
  lastSeen: number;
  body: string;
}

export interface Reading extends Snapshot {
  source: string;
}

export interface Store {
  /** Read whatever was appended to a transcript since the last pass; returns messages stored. */
  ingestTranscript(path: string): number;
  /** Store transcript lines that came from somewhere other than a live file, such as an archive. */
  ingestLines(lines: string[]): number;
  /** How far a source was read, or null when it never was. */
  mark(key: string): number | null;
  setMark(key: string, value: number): void;
  /** Set a mark nobody has set yet; false when another process was first. */
  claim(key: string, value: number): boolean;
  clearMark(key: string): void;
  usageRows(since?: number): UsageRow[];
  /** Append a raw API response, or extend the previous row when the body is unchanged. */
  recordSnapshot(source: string, body: string, ts: number): void;
  snapshots(source: string): Snapshot[];
  latestSnapshot(source: string): Snapshot | null;
  /** Snapshots of every source still current at `since` or later, in time order. */
  readings(since: number): Reading[];
  close(): void;
}

export function defaultStorePath(): string {
  const state = process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state');
  return join(state, 'claude-usage', 'events.db');
}

const SCHEMA = `
  create table if not exists usage (
    msg_id text primary key,
    ts integer not null,
    session text not null,
    project text not null,
    model text not null,
    sidechain integer not null,
    input integer not null,
    output integer not null,
    cache_read integer not null,
    cache_write_5m integer not null,
    cache_write_1h integer not null
  ) without rowid;
  create index if not exists usage_ts on usage (ts);
  create table if not exists snapshot (
    id integer primary key,
    source text not null,
    first_seen integer not null,
    last_seen integer not null,
    body text not null
  );
  create index if not exists snapshot_source on snapshot (source, id);
  create table if not exists cursor (
    path text primary key,
    offset integer not null
  ) without rowid;
`;

function int(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : 0;
}

/** Bytes from `offset` up to the last newline, so a line still being written waits for the next pass. */
function readCompleteLines(path: string, offset: number): { text: string; next: number } {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    // An offset past the end means a truncated or replaced file: read from the top.
    const from = size < offset ? 0 : offset;
    const buf = Buffer.alloc(size - from);
    const read = readSync(fd, buf, 0, buf.length, from);
    const end = buf.lastIndexOf(0x0a, read - 1);
    if (end < 0) return { text: '', next: from };
    return { text: buf.toString('utf8', 0, end), next: from + end + 1 };
  } finally {
    closeSync(fd);
  }
}

export function openDefaultStore(): Store {
  return openStore(defaultStorePath());
}

/** The log for a display, which can do without one. */
export function tryOpenDefaultStore(): Store | null {
  try {
    return openDefaultStore();
  } catch {
    return null;
  }
}

export function openStore(path: string): Store {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  // First, so that switching the journal mode waits for other writers too.
  db.run('pragma busy_timeout = 2000');
  db.run('pragma journal_mode = wal');
  db.run('pragma synchronous = normal');
  db.run(SCHEMA);

  const getCursor = db.query<{ offset: number }, [string]>('select offset from cursor where path = ?');
  const setCursor = db.query('insert into cursor (path, offset) values (?, ?) on conflict (path) do update set offset = excluded.offset');
  const hasUsage = db.query<{ n: number }, [string]>('select 1 as n from usage where msg_id = ?');
  const putUsage = db.query(`
    insert into usage values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    on conflict (msg_id) do update set
      input = excluded.input, output = excluded.output, cache_read = excluded.cache_read,
      cache_write_5m = excluded.cache_write_5m, cache_write_1h = excluded.cache_write_1h
  `);
  const lastSnapshot = db.query<{ id: number; first_seen: number; last_seen: number; body: string }, [string]>(
    'select id, first_seen, last_seen, body from snapshot where source = ? order by id desc limit 1',
  );

  const storeLines = (lines: string[]): number => {
    let stored = 0;
    for (const line of lines) {
      // Cheap reject before parsing: most transcript lines are not assistant messages.
      if (!line.includes('"usage"')) continue;
      let entry: any;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      const message = entry?.message;
      const usage = message?.usage;
      if (entry?.type !== 'assistant' || typeof message?.id !== 'string' || !usage) continue;
      if (typeof message.model !== 'string' || message.model.startsWith('<')) continue;

      const cacheWrite = int(usage.cache_creation_input_tokens);
      const cacheWrite1h = int(usage.cache_creation?.ephemeral_1h_input_tokens);
      if (!hasUsage.get(message.id)) stored++;
      putUsage.run(
        message.id,
        Date.parse(entry.timestamp) || 0,
        String(entry.sessionId ?? ''),
        String(entry.cwd ?? ''),
        message.model,
        entry.isSidechain ? 1 : 0,
        int(usage.input_tokens),
        int(usage.output_tokens),
        int(usage.cache_read_input_tokens),
        Math.max(0, cacheWrite - cacheWrite1h),
        cacheWrite1h,
      );
    }
    return stored;
  };
  const ingest = db.transaction((path: string, text: string, next: number): number => {
    const stored = storeLines(text.split('\n'));
    setCursor.run(path, next);
    return stored;
  });
  const ingestLines = db.transaction(storeLines);

  const recordSnapshot = db.transaction((source: string, body: string, ts: number): void => {
    const last = lastSnapshot.get(source);
    if (last && last.body === body) {
      // Importers can deliver samples out of order.
      db.run('update snapshot set last_seen = max(last_seen, ?) where id = ?', [ts, last.id]);
    } else {
      db.run('insert into snapshot (source, first_seen, last_seen, body) values (?, ?, ?, ?)', [source, ts, ts, body]);
    }
  });

  const toSnapshot = (r: { first_seen: number; last_seen: number; body: string }): Snapshot => ({
    firstSeen: r.first_seen,
    lastSeen: r.last_seen,
    body: r.body,
  });

  return {
    ingestTranscript(path) {
      if (!existsSync(path)) return 0;
      const offset = getCursor.get(path)?.offset ?? 0;
      const { text, next } = readCompleteLines(path, offset);
      if (next === offset) return 0;
      // Immediate, because a read that turns into a write fails at once instead of waiting.
      return ingest.immediate(path, text, next);
    },
    ingestLines(lines) {
      return ingestLines.immediate(lines);
    },
    mark(key) {
      return getCursor.get(key)?.offset ?? null;
    },
    setMark(key, value) {
      setCursor.run(key, value);
    },
    claim(key, value) {
      return db.run('insert into cursor (path, offset) values (?, ?) on conflict (path) do nothing', [key, value]).changes === 1;
    },
    clearMark(key) {
      db.run('delete from cursor where path = ?', [key]);
    },
    usageRows(since = 0) {
      return db
        .query<any, [number]>('select * from usage where ts >= ? order by ts, msg_id')
        .all(since)
        .map(r => ({
          msgId: r.msg_id,
          ts: r.ts,
          session: r.session,
          project: r.project,
          model: r.model,
          sidechain: r.sidechain === 1,
          input: r.input,
          output: r.output,
          cacheRead: r.cache_read,
          cacheWrite5m: r.cache_write_5m,
          cacheWrite1h: r.cache_write_1h,
        }));
    },
    recordSnapshot(source, body, ts) {
      recordSnapshot.immediate(source, body, ts);
    },
    snapshots(source) {
      return db
        .query<any, [string]>('select first_seen, last_seen, body from snapshot where source = ? order by id')
        .all(source)
        .map(toSnapshot);
    },
    latestSnapshot(source) {
      const last = lastSnapshot.get(source);
      return last ? toSnapshot(last) : null;
    },
    readings(since) {
      return db
        .query<any, [number]>('select source, first_seen, last_seen, body from snapshot where last_seen >= ? order by first_seen, id')
        .all(since)
        .map(r => ({ source: r.source as string, ...toSnapshot(r) }));
    },
    close() {
      db.close();
    },
  };
}
