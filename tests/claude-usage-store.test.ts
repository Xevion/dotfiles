import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { ingestRecentTranscripts } from "../src/claude-usage/sources.ts";
import { openStore, type Store } from "../src/claude-usage/store.ts";

let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "claude-usage-store-"));
  store = openStore(join(dir, "events.db"));
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function assistantLine(id: string, model: string, usage: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-07T23:23:33.228Z",
    sessionId: "sess-1",
    cwd: "/home/u/proj",
    isSidechain: false,
    message: { id, model, usage },
    ...extra,
  });
}

const USAGE = {
  input_tokens: 2,
  output_tokens: 224,
  cache_read_input_tokens: 50,
  cache_creation_input_tokens: 300,
  cache_creation: { ephemeral_1h_input_tokens: 200, ephemeral_5m_input_tokens: 100 },
  speed: "standard",
};

describe("transcript ingestion", () => {
  test("stores one row per message id, though a message repeats once per content block", () => {
    const path = join(dir, "t.jsonl");
    const line = assistantLine("msg_1", "claude-opus-5-5", USAGE);
    writeFileSync(path, [line, line, JSON.stringify({ type: "user" }), assistantLine("msg_2", "claude-sonnet-5-5", USAGE)].join("\n") + "\n");

    expect(store.ingestTranscript(path)).toBe(2);
    const rows = store.usageRows();
    expect(rows.map(r => r.msgId)).toEqual(["msg_1", "msg_2"]);
    expect(rows[0]).toMatchObject({
      model: "claude-opus-5-5",
      session: "sess-1",
      project: "/home/u/proj",
      sidechain: false,
      input: 2,
      output: 224,
      cacheRead: 50,
      cacheWrite5m: 100,
      cacheWrite1h: 200,
      ts: Date.parse("2026-12-07T23:23:33.228Z"),
    });
  });

  test("a second pass reads only what was appended", () => {
    const path = join(dir, "t.jsonl");
    writeFileSync(path, assistantLine("msg_1", "claude-opus-5-5", USAGE) + "\n");
    expect(store.ingestTranscript(path)).toBe(1);
    expect(store.ingestTranscript(path)).toBe(0);

    appendFileSync(path, assistantLine("msg_2", "claude-opus-5-5", USAGE) + "\n");
    expect(store.ingestTranscript(path)).toBe(1);
    expect(store.usageRows()).toHaveLength(2);
  });

  test("a half-written last line is left for the next pass", () => {
    const path = join(dir, "t.jsonl");
    const full = assistantLine("msg_2", "claude-opus-5-5", USAGE);
    writeFileSync(path, assistantLine("msg_1", "claude-opus-5-5", USAGE) + "\n" + full.slice(0, 40));
    expect(store.ingestTranscript(path)).toBe(1);

    appendFileSync(path, full.slice(40) + "\n");
    expect(store.ingestTranscript(path)).toBe(1);
    expect(store.usageRows().map(r => r.msgId)).toEqual(["msg_1", "msg_2"]);
  });

  test("a later copy of a message replaces its token counts", () => {
    const path = join(dir, "t.jsonl");
    writeFileSync(
      path,
      assistantLine("msg_1", "claude-opus-5-5", { ...USAGE, output_tokens: 10 }) + "\n" +
        assistantLine("msg_1", "claude-opus-5-5", { ...USAGE, output_tokens: 900 }) + "\n",
    );
    store.ingestTranscript(path);
    expect(store.usageRows()[0].output).toBe(900);
  });

  test("skips synthetic messages and malformed lines", () => {
    const path = join(dir, "t.jsonl");
    writeFileSync(path, ["{not json", assistantLine("msg_s", "<synthetic>", USAGE), assistantLine("msg_1", "claude-haiku-5-5", USAGE)].join("\n") + "\n");
    expect(store.ingestTranscript(path)).toBe(1);
    expect(store.usageRows()[0].msgId).toBe("msg_1");
  });

  test("a missing transcript is not an error", () => {
    expect(store.ingestTranscript(join(dir, "absent.jsonl"))).toBe(0);
  });
});

describe("snapshots", () => {
  test("an unchanged body extends the last row instead of adding one", () => {
    store.recordSnapshot("oauth", '{"a":1}', 1000);
    store.recordSnapshot("oauth", '{"a":1}', 2000);
    store.recordSnapshot("oauth", '{"a":2}', 3000);
    store.recordSnapshot("oauth", '{"a":1}', 4000);

    expect(store.snapshots("oauth")).toEqual([
      { firstSeen: 1000, lastSeen: 2000, body: '{"a":1}' },
      { firstSeen: 3000, lastSeen: 3000, body: '{"a":2}' },
      { firstSeen: 4000, lastSeen: 4000, body: '{"a":1}' },
    ]);
  });

  test("a sample older than the last one does not move it back", () => {
    store.recordSnapshot("desktop", "{}", 2000);
    store.recordSnapshot("desktop", "{}", 1000);
    expect(store.latestSnapshot("desktop")).toEqual({ firstSeen: 2000, lastSeen: 2000, body: "{}" });
  });

  test("sources are tracked independently", () => {
    store.recordSnapshot("oauth", "{}", 1000);
    store.recordSnapshot("web", "{}", 1500);
    expect(store.latestSnapshot("oauth")?.lastSeen).toBe(1000);
    expect(store.latestSnapshot("web")?.lastSeen).toBe(1500);
    expect(store.latestSnapshot("other")).toBeNull();
  });
});

describe("reading back", () => {
  test("usage rows can be limited to those since a moment", () => {
    const path = join(dir, "t.jsonl");
    writeFileSync(path, [
      assistantLine("msg_old", "claude-opus-5-5", USAGE, { timestamp: "2026-12-01T00:00:00.000Z" }),
      assistantLine("msg_new", "claude-opus-5-5", USAGE, { timestamp: "2026-12-08T00:00:00.000Z" }),
    ].join("\n") + "\n");
    store.ingestTranscript(path);

    expect(store.usageRows(Date.parse("2026-12-05T00:00:00Z")).map(r => r.msgId)).toEqual(["msg_new"]);
  });

  test("readings come from every source in time order, skipping those that ended earlier", () => {
    store.recordSnapshot("oauth", "a", 100);
    store.recordSnapshot("desktop", "b", 150);
    store.recordSnapshot("oauth", "a", 200);
    store.recordSnapshot("oauth", "c", 300);

    expect(store.readings(0).map(r => [r.source, r.body, r.firstSeen, r.lastSeen])).toEqual([
      ["oauth", "a", 100, 200],
      ["desktop", "b", 150, 150],
      ["oauth", "c", 300, 300],
    ]);
    expect(store.readings(250).map(r => r.body)).toEqual(["c"]);
  });

  test("lines from outside a transcript file are stored once and counted", () => {
    const lines = [assistantLine("msg_1", "claude-opus-5-5", USAGE), "{broken", assistantLine("msg_2", "claude-opus-5-5", USAGE)];
    expect(store.ingestLines(lines)).toBe(2);
    expect(store.ingestLines(lines)).toBe(0);
    expect(store.usageRows().length).toBe(2);
  });

  test("a mark records that a source was fully read", () => {
    expect(store.mark("archive.tar.zst")).toBeNull();
    store.setMark("archive.tar.zst", 4096);
    expect(store.mark("archive.tar.zst")).toBe(4096);
  });

  test("only the first to claim a mark gets it, until it is cleared", () => {
    const other = openStore(join(dir, "events.db"));
    expect(store.claim("plan:due", 1)).toBe(true);
    expect(other.claim("plan:due", 2)).toBe(false);
    expect(store.mark("plan:due")).toBe(1);
    other.clearMark("plan:due");
    expect(store.claim("plan:due", 3)).toBe(true);
    other.close();
  });
});

describe("scanning for transcripts", () => {
  test("reads sessions and their subagents written since the last scan, and only those", () => {
    const root = join(dir, "projects");
    mkdirSync(join(root, "proj", "sess", "subagents"), { recursive: true });
    const session = join(root, "proj", "sess.jsonl");
    const subagent = join(root, "proj", "sess", "subagents", "a.jsonl");
    const stale = join(root, "proj", "old.jsonl");
    writeFileSync(session, assistantLine("msg_main", "claude-opus-5-5", USAGE) + "\n");
    writeFileSync(subagent, assistantLine("msg_sub", "claude-sonnet-5-5", USAGE) + "\n");
    writeFileSync(stale, assistantLine("msg_stale", "claude-opus-5-5", USAGE) + "\n");

    const now = Date.now();
    store.setMark("scan:transcripts", now - 3_600_000);
    utimesSync(stale, new Date(now - 7_200_000), new Date(now - 7_200_000));

    ingestRecentTranscripts(store, now, root);
    expect(store.usageRows().map(r => r.msgId).sort()).toEqual(["msg_main", "msg_sub"]);
    expect(store.mark("scan:transcripts")).toBe(now);
  });

  test("a transcript that cannot be read does not stop the rest", () => {
    const root = join(dir, "projects");
    mkdirSync(join(root, "proj"), { recursive: true });
    writeFileSync(join(root, "proj", "locked.jsonl"), "{}\n", { mode: 0o000 });
    writeFileSync(join(root, "proj", "sess.jsonl"), assistantLine("msg_1", "claude-opus-5-5", USAGE) + "\n");

    ingestRecentTranscripts(store, Date.now(), root);
    expect(store.usageRows().map(r => r.msgId)).toEqual(["msg_1"]);
  });
});
