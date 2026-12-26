#!/usr/bin/env bun
// One launcher for headless renders, unpacked extensions and a live debug Chrome.
import { existsSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, parse, resolve } from "node:path";
import { parseArgs } from "node:util";
import puppeteer, { type Browser, type Page } from "puppeteer-core";

export type Engine = "chrome" | "firefox";
export type Gpu = "software" | "real";
export type Scheme = "light" | "dark";

/** Bump by hand; `setup` downloads whatever is named here. */
const CHROME_BUILD = "159.0.8154.112";
const GECKODRIVER = "0.37.1";

export const PROFILES = join(homedir(), ".local/state/browser-profiles");
const CACHE = join(homedir(), ".cache");
const CHROME = join(CACHE, `puppeteer/chrome/linux-${CHROME_BUILD}/chrome-linux64/chrome`);
const DRIVER_DIR = join(CACHE, "browser-skill/geckodriver", GECKODRIVER);
const FIREFOX = join(import.meta.dir, "firefox.sh");

export interface LaunchOptions {
  engine?: Engine;
  /** false opens a window on the desktop. */
  headless?: boolean;
  /** "scratch" is a throwaway profile removed on close; any other name is kept under persistent/. */
  profile?: string;
  /** Unpacked extension directories, loaded unsigned. */
  extensions?: string[];
  gpu?: Gpu;
  /** What pages see as prefers-color-scheme. Fixed for the whole browser. */
  scheme?: Scheme;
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

/** The path of a pinned binary, or an error naming the command that installs it. */
export function binary(name: "chrome" | "firefox" | "geckodriver"): string {
  const path = { chrome: CHROME, firefox: FIREFOX, geckodriver: join(DRIVER_DIR, "geckodriver") }[name];
  if (!existsSync(path)) throw new Error(`${path} is missing, run: bun ${import.meta.path} setup`);
  return path;
}

/** Downloads the pinned Chrome for Testing and geckodriver where they are missing. */
export async function setup(): Promise<void> {
  if (!existsSync(CHROME)) {
    const { install, Browser } = await import("@puppeteer/browsers");
    await install({ browser: Browser.CHROME, buildId: CHROME_BUILD, cacheDir: join(CACHE, "puppeteer") });
    console.log(`installed Chrome for Testing ${CHROME_BUILD}`);
  }
  if (!existsSync(join(DRIVER_DIR, "geckodriver"))) {
    const { download } = await import("geckodriver");
    await download(GECKODRIVER, DRIVER_DIR);
    console.log(`installed geckodriver ${GECKODRIVER}`);
  }
}

const GPU_ARGS: Record<Gpu, string[]> = {
  software: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  real: ["--use-angle=vulkan", "--enable-features=Vulkan", "--ignore-gpu-blocklist"],
};

function start(o: LaunchOptions, engine: Engine, profileDir: string, extensions: string[]): Promise<Browser> {
  const gpu = o.gpu ?? "real";
  const visible = o.headless === false;
  const common = { userDataDir: profileDir, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false };
  if (engine === "firefox") {
    return puppeteer.launch({
      ...common,
      browser: "firefox",
      executablePath: binary("firefox"),
      // The GPU needs a window, which firefox.sh puts on a hidden display.
      headless: !visible && gpu === "software",
      env: {
        ...process.env,
        ...(visible && { BROWSER_VISIBLE: "1" }),
        ...(gpu === "software" && { LIBGL_ALWAYS_SOFTWARE: "1" }),
      },
      extraPrefsFirefox: {
        "layout.css.prefers-color-scheme.content-override": o.scheme === "dark" ? 0 : 1,
        ...o.prefs,
      },
      args: o.args ?? [],
    });
  }
  const args = ["--no-first-run", "--no-default-browser-check", ...GPU_ARGS[gpu]];
  if (o.scheme === "dark") args.push("--blink-settings=preferredColorScheme=0");
  if (o.debugPort) args.push(`--remote-debugging-port=${o.debugPort}`);
  // Chrome for Testing still honours --load-extension; branded Chrome dropped it.
  if (extensions.length) {
    const list = extensions.join(",");
    args.push(`--disable-extensions-except=${list}`, `--load-extension=${list}`);
  }
  return puppeteer.launch({
    ...common,
    executablePath: binary("chrome"),
    headless: !visible,
    enableExtensions: extensions.length > 0,
    args: [...args, ...(o.args ?? [])],
  });
}

export async function launch(o: LaunchOptions = {}): Promise<Session> {
  const engine = o.engine ?? "chrome";
  const profile = o.profile ?? "scratch";
  const scratch = profile === "scratch";
  const root = join(PROFILES, scratch ? "scratch" : "persistent");
  await mkdir(root, { recursive: true });
  const profileDir = scratch ? await mkdtemp(join(root, `${engine}-`)) : join(root, profile);
  await mkdir(profileDir, { recursive: true });

  let browser: Browser | undefined;
  // The browser leads its own process group, so this also takes cage and content processes.
  const signalGroup = (signal: NodeJS.Signals | 0): boolean => {
    const pid = browser?.process()?.pid;
    if (!pid) return false;
    try {
      return process.kill(-pid, signal);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ESRCH") return false;
      throw err;
    }
  };
  const removeProfile = () => {
    if (scratch) rmSync(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  };
  const onExit = () => {
    signalGroup("SIGKILL");
    removeProfile();
  };
  const onSignal = () => process.exit(130);
  process.on("exit", onExit);
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  const release = () => {
    process.off("exit", onExit);
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  };

  try {
    const extensions = (o.extensions ?? []).map((p) => resolve(p));
    browser = await start(o, engine, profileDir, extensions);
    if (engine === "firefox") for (const ext of extensions) await browser.installExtension(ext);
  } catch (err) {
    onExit();
    release();
    throw err;
  }

  const running = browser;
  return {
    browser: running,
    profileDir,
    async close() {
      // A kept profile needs a clean shutdown; a throwaway one does not, and Firefox takes 2 s over it.
      if (!scratch) await running.close().catch(() => {});
      signalGroup("SIGKILL");
      // Processes still going down can write into the profile while it is being deleted.
      for (let i = 0; i < 100 && signalGroup(0); i++) await Bun.sleep(20);
      removeProfile();
      release();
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

/** Collects what went wrong on a page. Attach it before navigating. */
export function watch(page: Page): string[] {
  const problems: string[] = [];
  const add = (kind: string, text: string) => problems.push(`${kind}: ${text.replace(/\s+/g, " ").slice(0, 300)}`);
  page.on("console", (m) => {
    // Chrome repeats every failed request here without naming its URL.
    if (m.text().startsWith("Failed to load resource:")) return;
    if (m.type() === "error" || m.type() === "warn") add(`console ${m.type()}`, m.text());
  });
  page.on("pageerror", (e) => add("uncaught", e instanceof Error ? e.message : String(e)));
  page.on("requestfailed", (r) => add("request failed", `${r.url()} ${r.failure()?.errorText ?? ""}`));
  page.on("response", (r) => {
    if (r.status() >= 400 && !r.url().endsWith("/favicon.ico")) add(`http ${r.status()}`, r.url());
  });
  return problems;
}

const USAGE = `usage:
  launch.ts shot <url> <out.png> [--engine chrome|firefox] [--size WxH,...] [--scheme light,dark]
            [--wait-for SELECTOR] [--wait MS] [--selector SELECTOR] [--full] [--timeout MS]
            [--ext DIR]... [--profile NAME] [--auth NAME] [--gpu software|real] [--headed]
  launch.ts debug [--port 9222] [--ext DIR]...   persistent debug Chrome, runs until stopped
  launch.ts setup                                download the pinned Chrome and geckodriver
  launch.ts path chrome|firefox|geckodriver      print a pinned binary's path`;

function oneOf<T extends string>(flag: string, value: string, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) throw new Error(`--${flag} must be one of ${allowed.join(", ")}, got "${value}"`);
  return value as T;
}

function number(flag: string, value: string): number {
  const n = Number(value);
  if (value === "" || !Number.isFinite(n) || n < 0) throw new Error(`--${flag} must be a number, got "${value}"`);
  return n;
}

export interface ShotPlan {
  scheme: Scheme;
  shots: { width: number; height: number; out: string }[];
}

/** One browser per scheme, one shot per size. Names gain a suffix only for what varies. */
export function plan(out: string, sizes: string, schemes: string): ShotPlan[] {
  const parsedSizes = sizes.split(",").map((s) => {
    const match = /^(\d+)x(\d+)$/.exec(s);
    if (!match) throw new Error(`--size must look like 1280x800, got "${s}"`);
    return { width: Number(match[1]), height: Number(match[2]) };
  });
  const parsedSchemes = schemes.split(",").map((s) => oneOf("scheme", s, ["light", "dark"] as const));
  const { dir, name, ext } = parse(out);
  return parsedSchemes.map((scheme) => ({
    scheme,
    shots: parsedSizes.map(({ width, height }) => {
      const suffix = [parsedSizes.length > 1 && `${width}x${height}`, parsedSchemes.length > 1 && scheme];
      return { width, height, out: join(dir, [name, ...suffix.filter(Boolean)].join("-") + ext) };
    }),
  }));
}

async function shot(argv: string[]): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      engine: { type: "string", default: "chrome" },
      gpu: { type: "string", default: "real" },
      size: { type: "string", default: "1280x800" },
      scheme: { type: "string", default: "light" },
      timeout: { type: "string", default: "30000" },
      wait: { type: "string" },
      "wait-for": { type: "string" },
      selector: { type: "string" },
      ext: { type: "string", multiple: true },
      profile: { type: "string" },
      auth: { type: "string" },
      full: { type: "boolean" },
      headed: { type: "boolean" },
    },
  });
  const [url, out] = positionals;
  if (!url || !out || positionals.length > 2) throw new Error(USAGE);
  const engine = oneOf("engine", v.engine, ["chrome", "firefox"] as const);
  const gpu = oneOf("gpu", v.gpu, ["software", "real"] as const);
  const timeout = number("timeout", v.timeout);
  const wait = v.wait === undefined ? 0 : number("wait", v.wait);

  for (const { scheme, shots } of plan(out, v.size, v.scheme)) {
    const session = await launch({
      engine,
      gpu,
      scheme,
      headless: !v.headed,
      profile: v.profile,
      extensions: v.ext,
    });
    try {
      for (const { width, height, out } of shots) {
        const page = await session.browser.newPage();
        const problems = watch(page);
        await page.setViewport({ width, height });
        if (v.auth) await applyAuth(page, v.auth);
        const response = await page.goto(url, { waitUntil: "load", timeout });
        const ready = v["wait-for"] ?? v.selector;
        if (ready) await page.waitForSelector(ready, { visible: true, timeout });
        // A shot taken before the resized viewport has painted comes out tiled and doubled.
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        if (wait) await Bun.sleep(wait);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        if (overflow > 0) problems.push(`layout: page is ${overflow}px wider than the viewport`);
        if (v.selector) await (await page.$(v.selector))!.screenshot({ path: out });
        else await page.screenshot({ path: out, fullPage: v.full });
        console.log(`${out}  ${width}x${height} ${scheme}  status ${response?.status() ?? "none"}`);
        for (const problem of problems) console.log(`  ${problem}`);
        await page.close();
      }
    } finally {
      await session.close();
    }
  }
}

async function debug(argv: string[]): Promise<void> {
  const { values: v } = parseArgs({
    args: argv,
    options: { port: { type: "string", default: "9222" }, ext: { type: "string", multiple: true } },
  });
  const port = number("port", v.port);
  const session = await launch({ headless: false, profile: "debug", extensions: v.ext, debugPort: port });
  console.log(`debug Chrome up: attach with --browserUrl=http://127.0.0.1:${port}, profile ${session.profileDir}`);
  await new Promise<void>((done) => session.browser.once("disconnected", () => done()));
  await session.close();
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "shot") await shot(rest);
  else if (cmd === "debug") await debug(rest);
  else if (cmd === "setup") await setup();
  else if (cmd === "path") console.log(binary(oneOf("path", rest[0] ?? "", ["chrome", "firefox", "geckodriver"] as const)));
  else throw new Error(USAGE);
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
