import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "../home/dot_local/bin/executable_dotfiles-status");

let root: string;
let home: string;
let repo: string;
let other: string;
let result: string;

function run(cmd: string[], cwd = root): string {
  const proc = Bun.spawnSync(cmd, {
    cwd,
    env: {
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      HOME: home,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
  });
  if (proc.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${proc.stderr.toString()}`);
  return proc.stdout.toString().replace(/\x1b\[\d+m/g, "").trim();
}

function commit(dir: string, name: string): void {
  writeFileSync(join(dir, name), name);
  run(["git", "add", "."], dir);
  run(["git", "commit", "-qm", name], dir);
}

function chezmoiPrints(output: string, exitCode = 0): void {
  const path = join(root, "bin/chezmoi");
  writeFileSync(path, `#!/bin/sh\nprintf '${output}'\nexit ${exitCode}\n`);
  chmodSync(path, 0o755);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dotfiles-status-"));
  home = join(root, "home");
  repo = join(home, ".local/share/chezmoi");
  other = join(root, "other");
  result = join(home, ".cache/dotfiles-status/result");
  mkdirSync(join(root, "bin"));
  mkdirSync(join(home, ".local/share"), { recursive: true });
  run(["git", "init", "-q", "--bare", "-b", "master", "remote.git"]);
  run(["git", "clone", "-q", "remote.git", other]);
  run(["git", "checkout", "-q", "-B", "master"], other);
  commit(other, "first");
  run(["git", "push", "-q", "-u", "origin", "master"], other);
  run(["git", "clone", "-q", "remote.git", repo]);
  chezmoiPrints("");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

test("says so when nothing is out of date", () => {
  expect(run([SCRIPT])).toBe("dotfiles: up to date");
});

test("counts every kind of drift", () => {
  commit(other, "second");
  commit(other, "third");
  run(["git", "push", "-q"], other);
  commit(repo, "local");
  writeFileSync(join(repo, "edited"), "x");
  chezmoiPrints(" M .bashrc\\n R build.sh\\n");
  expect(run([SCRIPT])).toBe("dotfiles: 2 behind, 1 unpushed, 1 uncommitted, 2 not applied");
});

test("reports a chezmoi that cannot render", () => {
  chezmoiPrints("", 1);
  expect(run([SCRIPT])).toBe("dotfiles: chezmoi status fails");
});

test("still counts from the last fetch when the remote is unreachable", () => {
  commit(repo, "local");
  rmSync(join(root, "remote.git"), { recursive: true });
  expect(run([SCRIPT])).toBe("dotfiles: 1 unpushed");
});

test("banner prints a fresh result", () => {
  commit(repo, "local");
  run([SCRIPT, "check"]);
  expect(run([SCRIPT, "banner"])).toBe("dotfiles: 1 unpushed");
});

test("banner hides a result from before a push", () => {
  commit(repo, "local");
  run([SCRIPT, "check"]);
  run(["git", "push", "-q"], repo);
  expect(run([SCRIPT, "banner"])).toBe("");
});

test("banner hides a result from before an apply", () => {
  chezmoiPrints(" M .bashrc\\n");
  run([SCRIPT, "check"]);
  const state = join(home, ".config/chezmoi/chezmoistate.boltdb");
  mkdirSync(join(home, ".config/chezmoi"), { recursive: true });
  writeFileSync(state, "");
  const later = new Date(Date.now() + 5000);
  utimesSync(state, later, later);
  expect(run([SCRIPT, "banner"])).toBe("");
});

test("banner refreshes in the background when there is no result", async () => {
  expect(run([SCRIPT, "banner"])).toBe("");
  for (let i = 0; i < 100 && !existsSync(result); i++) await Bun.sleep(50);
  expect(existsSync(result)).toBe(true);
});

test("waits for a check that is already running", async () => {
  commit(repo, "local");
  const lock = join(home, ".cache/dotfiles-status/lock");
  mkdirSync(lock, { recursive: true });
  Bun.spawn(["sh", "-c", `sleep 0.7; rmdir ${lock}`]);
  expect(run([SCRIPT])).toBe("dotfiles: 1 unpushed");
});

test("banner is silent without a dotfiles checkout", () => {
  rmSync(repo, { recursive: true });
  expect(run([SCRIPT, "banner"])).toBe("");
});
