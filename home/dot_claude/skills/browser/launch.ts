#!/usr/bin/env bun
// One launcher for headless renders, unpacked extensions and a live debug Chrome.
import { existsSync, readdirSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";

export type Engine = "chrome" | "firefox";
export type Gpu = "software" | "real";

export const PROFILES = join(homedir(), ".local/state/browser-profiles");
const CHROME_CACHE = join(homedir(), ".cache/puppeteer/chrome");
const FIREFOX = "/opt/firefox-dev/firefox";

export interface LaunchOptions {
  engine?: Engine;
  headless?: boolean;
  /** "scratch" is a throwaway profile removed on close; any other name is kept under persistent/. */
  profile?: string;
  /** Unpacked extension directories, loaded unsigned. */
  extensions?: string[];
  gpu?: Gpu;
  /** Extra browser arguments, appended after the pinned ones. */
  args?: string[];
  /** Extra Firefox prefs, applied over the pinned ones. */
  prefs?: Record<string, string | number | boolean>;
  /** Fixed remote debugging port, for attaching chrome-devtools-mcp with --browserUrl. */
  debugPort?: number;
}

export interface Session {
  browser: Browser;
  profileDir: string;
  close(): Promise<void>;
}

/** The newest Chrome for Testing build in the puppeteer cache. */
export function chromeForTesting(): string {
  const numeric = (v: string) => v.replace(/^linux-/, "").split(/[.-]/).map(Number);
  const newest = readdirSync(CHROME_CACHE)
    .filter((d) => d.startsWith("linux-"))
    .sort((a, b) => {
      const [x, y] = [numeric(a), numeric(b)];
      for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return (x[i] ?? 0) - (y[i] ?? 0);
      return 0;
    })
    .at(-1);
  if (!newest) throw new Error(`no Chrome for Testing build under ${CHROME_CACHE}`);
  return join(CHROME_CACHE, newest, "chrome-linux64/chrome");
}

const GPU_ARGS: Record<Gpu, string[]> = {
  software: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  real: ["--use-angle=vulkan", "--enable-features=Vulkan", "--ignore-gpu-blocklist"],
};

export async function launch(o: LaunchOptions = {}): Promise<Session> {
  const engine = o.engine ?? "chrome";
  const profile = o.profile ?? "scratch";
  const scratch = profile === "scratch";
  const root = join(PROFILES, scratch ? "scratch" : "persistent");
  await mkdir(root, { recursive: true });
  const profileDir = scratch ? await mkdtemp(join(root, `${engine}-`)) : join(root, profile);
  await mkdir(profileDir, { recursive: true });

  const removeProfile = () => scratch && rmSync(profileDir, { recursive: true, force: true });
  const onSignal = () => {
    removeProfile();
    process.exit(130);
  };
  process.on("exit", removeProfile);
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  const extensions = (o.extensions ?? []).map((p) => resolve(p));
  let browser: Browser;
  try {
    if (engine === "chrome") {
      const args = ["--no-first-run", "--no-default-browser-check", ...GPU_ARGS[o.gpu ?? "real"]];
      if (o.debugPort) args.push(`--remote-debugging-port=${o.debugPort}`);
      // Chrome for Testing still honours --load-extension (branded Chrome dropped it); the
      // Extensions CDP domain is not available on this build.
      if (extensions.length) {
        const list = extensions.join(",");
        args.push(`--disable-extensions-except=${list}`, `--load-extension=${list}`);
      }
      browser = await puppeteer.launch({
        executablePath: chromeForTesting(),
        userDataDir: profileDir,
        headless: o.headless ?? true,
        enableExtensions: extensions.length > 0,
        args: [...args, ...(o.args ?? [])],
      });
    } else {
      browser = await puppeteer.launch({
        browser: "firefox",
        executablePath: FIREFOX,
        userDataDir: profileDir,
        headless: o.headless ?? true,
        extraPrefsFirefox: { "xpinstall.signatures.required": false, ...o.prefs },
        args: o.args ?? [],
      });
      for (const ext of extensions) await browser.installExtension(ext);
    }
  } catch (err) {
    removeProfile();
    throw err;
  }

  return {
    browser,
    profileDir,
    async close() {
      await browser.close().catch(() => {});
      if (scratch) await rm(profileDir, { recursive: true, force: true });
    },
  };
}

/** Auth files are `{ cookies?: Cookie[], headers?: Record<string, string> }` under auth/<name>.json. */
export async function applyAuth(page: Page, name: string): Promise<void> {
  const file = join(PROFILES, "auth", `${name}.json`);
  if (!existsSync(file)) throw new Error(`no auth file at ${file}`);
  const auth = JSON.parse(await readFile(file, "utf8"));
  if (auth.headers) await page.setExtraHTTPHeaders(auth.headers);
  if (auth.cookies?.length) await page.browser().setCookie(...auth.cookies);
}

const USAGE = `usage:
  launch.ts shot <url> <out.png> [--engine chrome|firefox] [--ext DIR]... [--profile NAME]
            [--gpu software|real] [--size WxH] [--wait MS] [--full] [--auth NAME] [--headed]
  launch.ts debug [--port 9222] [--ext DIR]...   persistent debug Chrome, runs until stopped`;

function flags(argv: string[]) {
  const pos: string[] = [];
  const opt: Record<string, string[]> = {};
  const bool = new Set(["full", "headed"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) pos.push(a);
    else if (bool.has(a.slice(2))) (opt[a.slice(2)] ??= []).push("1");
    else (opt[a.slice(2)] ??= []).push(argv[++i] ?? "");
  }
  return { pos, opt };
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, opt } = flags(rest);
  const engine = (opt.engine?.[0] ?? "chrome") as Engine;
  const gpu = (opt.gpu?.[0] ?? "real") as Gpu;

  if (cmd === "shot") {
    const [url, out] = pos;
    if (!url || !out) throw new Error(USAGE);
    const [w, h] = (opt.size?.[0] ?? "1280x800").split("x").map(Number);
    const session = await launch({
      engine,
      gpu,
      headless: !opt.headed,
      profile: opt.profile?.[0],
      extensions: opt.ext,
    });
    try {
      const page = await session.browser.newPage();
      await page.setViewport({ width: w, height: h });
      if (opt.auth) await applyAuth(page, opt.auth[0]);
      await page.goto(url, { waitUntil: "load" });
      // A shot taken before the resized viewport has painted comes out tiled and doubled.
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      if (opt.wait) await new Promise((r) => setTimeout(r, Number(opt.wait[0])));
      await page.screenshot({ path: out, fullPage: !!opt.full });
      console.log(`wrote ${out}`);
    } finally {
      await session.close();
    }
  } else if (cmd === "debug") {
    const port = Number(opt.port?.[0] ?? 9222);
    const session = await launch({
      engine: "chrome",
      headless: false,
      profile: "debug",
      gpu: "real",
      extensions: opt.ext,
      debugPort: port,
    });
    console.log(`debug Chrome up: attach with --browserUrl=http://127.0.0.1:${port}, profile ${session.profileDir}`);
    await new Promise<void>((done) => session.browser.once("disconnected", () => done()));
  } else {
    throw new Error(USAGE);
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
