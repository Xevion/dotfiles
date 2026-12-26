import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const SOURCE = join(import.meta.dir, "../home/dot_claude/skills/browser");
const SCRATCH = join(homedir(), ".local/state/browser-profiles/scratch");

// The source directory must stay free of node_modules, which chezmoi would deploy, so the
// skill is assembled elsewhere the way an apply would.
const skill = mkdtempSync(join(tmpdir(), "browser-skill-"));
cpSync(SOURCE, skill, { recursive: true });
for (const name of readdirSync(skill)) {
  if (name.startsWith("executable_")) renameSync(join(skill, name), join(skill, name.slice("executable_".length)));
}
const installed = Bun.spawnSync(["bun", "install", "--frozen-lockfile", "--cwd", skill]);
if (installed.exitCode !== 0) throw new Error(installed.stderr.toString());
const { binary, launch, plan } = await import(join(skill, "launch.ts"));

const has = (check: () => unknown) => {
  try {
    check();
    return true;
  } catch {
    return false;
  }
};
const available = {
  chrome: has(() => binary("chrome")),
  firefox: existsSync("/opt/firefox-dev/firefox"),
};

const PAGE = `<!doctype html><title>page</title>
<style>body { margin: 0; background: #fff } #wide { width: 900px } #late { width: 120px; height: 40px }</style>
<div id="wide">wide</div><img src="/missing.png">
<script>
  console.error("boom");
  setTimeout(() => document.body.insertAdjacentHTML("beforeend", '<div id="late">late</div>'), 300);
</script>`;

const PROMPTS = `<!doctype html><title>prompts</title>
<button id="notify" onclick="Notification.requestPermission()">notify</button>
<button id="locate" onclick="navigator.geolocation.getCurrentPosition(() => {})">locate</button>
<a id="tab" href="/prompts" target="_blank">tab</a> <a id="save" href="/save">save</a>`;
const pages: Record<string, string> = { "/": PAGE, "/prompts": PROMPTS };

let server: ReturnType<typeof Bun.serve>;
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/save") return new Response("x", { headers: { "content-disposition": "attachment" } });
      const page = pages[pathname];
      return page
        ? new Response(page, { headers: { "content-type": "text/html" } })
        : new Response("missing", { status: 404 });
    },
  });
});
afterAll(() => {
  server.stop(true);
  rmSync(skill, { recursive: true, force: true });
});

const cli = async (...args: string[]) => {
  const child = Bun.spawn(["bun", join(skill, "launch.ts"), ...args], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code: await child.exited, stdout, stderr };
};

const pngSize = (path: string) => {
  const png = readFileSync(path);
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
};

describe("plan", () => {
  test("names carry only what varies", () => {
    const names = (sizes: string, schemes: string): string[] =>
      plan("/a/b.png", sizes, schemes).flatMap((p: { shots: { out: string }[] }) => p.shots.map((s) => s.out));
    expect(names("1x2", "light")).toEqual(["/a/b.png"]);
    expect(names("1x2,3x4", "dark")).toEqual(["/a/b-1x2.png", "/a/b-3x4.png"]);
    expect(names("1x2", "light,dark")).toEqual(["/a/b-light.png", "/a/b-dark.png"]);
    expect(names("1x2,3x4", "light,dark")[3]).toBe("/a/b-3x4-dark.png");
  });
});

test("bad arguments fail before a browser starts", async () => {
  const cases = [
    [["--engine", "safari"], "--engine must be one of"],
    [["--size", "big"], "--size must look like"],
    [["--wait", "soon"], "--wait must be a number"],
    [["--no-such-flag"], "no-such-flag"],
  ] as const;
  for (const [args, message] of cases) {
    const result = await cli("shot", "http://127.0.0.1:1/", "/dev/null", ...args);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(message);
  }
});

for (const engine of ["chrome", "firefox"] as const) {
  describe.skipIf(!available[engine])(engine, () => {
    test(
      "shot captures each size and reports what is wrong with the page",
      async () => {
        const out = join(skill, `${engine}.png`);
        const result = await cli("shot", String(server.url), out, "--engine", engine, "--size", "390x600,1000x600", "--wait-for", "#late");
        expect(result.stderr).toBe("");
        expect(pngSize(join(skill, `${engine}-390x600.png`))).toEqual([390, 600]);
        expect(pngSize(join(skill, `${engine}-1000x600.png`))).toEqual([1000, 600]);
        expect(result.stdout).toContain("status 200");
        expect(result.stdout).toContain("console error: boom");
        expect(result.stdout).toContain("http 404");
        expect(result.stdout.match(/510px wider/g)).toHaveLength(1);
      },
      40_000,
    );

    test(
      "a scratch browser is clean, follows the scheme and leaves nothing behind",
      async () => {
        const session = await launch({ engine, scheme: "dark" });
        const pid = session.browser.process()!.pid!;
        const page = await session.browser.newPage();
        await page.goto(String(server.url));
        const seen = await page.evaluate(() => ({
          dark: matchMedia("(prefers-color-scheme: dark)").matches,
          background: getComputedStyle(document.body).backgroundColor,
        }));
        const addons = join(session.profileDir, "extensions");
        const extensions = existsSync(addons) ? readdirSync(addons) : [];
        await session.close();

        expect(seen).toEqual({ dark: true, background: "rgb(255, 255, 255)" });
        expect(extensions).toEqual([]);
        expect(existsSync(session.profileDir)).toBe(false);
        expect(() => process.kill(-pid, 0)).toThrow();
      },
      40_000,
    );

    test(
      "a killed script takes its browser and profile with it",
      async () => {
        const script = `const { launch } = await import(${JSON.stringify(join(skill, "launch.ts"))});
          const s = await launch({ engine: "${engine}" });
          console.log(s.browser.process().pid + " " + s.profileDir);
          await Bun.sleep(60000);`;
        const child = Bun.spawn(["bun", "-e", script], { stdout: "pipe", stderr: "inherit" });
        const { value } = await child.stdout.getReader().read();
        const [pid, profile] = new TextDecoder().decode(value).trim().split(" ") as [string, string];
        expect(profile.startsWith(SCRATCH)).toBe(true);
        child.kill("SIGTERM");
        expect(await child.exited).toBe(130);
        expect(existsSync(profile)).toBe(false);
        await Bun.sleep(200);
        expect(() => process.kill(-Number(pid), 0)).toThrow();
      },
      40_000,
    );

    test(
      "loads an unpacked extension",
      async () => {
        const ext = join(skill, `ext-${engine}`);
        await Bun.write(
          join(ext, "manifest.json"),
          JSON.stringify({
            manifest_version: 3,
            name: "probe",
            version: "1",
            browser_specific_settings: { gecko: { id: "probe@example.com" } },
            host_permissions: ["<all_urls>"],
            content_scripts: [{ matches: ["<all_urls>"], js: ["probe.js"] }],
          }),
        );
        await Bun.write(join(ext, "probe.js"), `document.documentElement.dataset.probe = "on";`);
        const session = await launch({ engine, extensions: [ext] });
        try {
          const page = await session.browser.newPage();
          await page.goto(String(server.url));
          await page.waitForSelector("html[data-probe=on]", { timeout: 5000 });
        } finally {
          await session.close();
        }
      },
      40_000,
    );
  });
}

/** The browser processes started by `root`, at any depth: uv and node may sit in between. */
const browsersUnder = (root: number): string[] => {
  const rows = Bun.spawnSync(["ps", "-eo", "pid=,ppid=,comm="])
    .stdout.toString()
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/));
  const below = (pid: string): string[] =>
    rows.filter(([, parent]) => parent === pid).flatMap(([child, , name]) => [name!, ...below(child!)]);
  return below(String(root)).filter((name) => /^(chrome|firefox|camou|cage|geckodriver)/.test(name));
};

const connect = async (engine: string) => {
  const sdk = join(skill, "node_modules/@modelcontextprotocol/sdk/dist/esm/client");
  const { Client } = await import(join(sdk, "index.js"));
  const { StdioClientTransport } = await import(join(sdk, "stdio.js"));
  const command = { command: join(skill, "mcp.sh"), args: [engine], env: process.env, stderr: "ignore" };
  const transport = new StdioClientTransport(command);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  return { client, root: transport.pid as number };
};

const camoufoxReady = existsSync(join(homedir(), ".cache/browser-skill/camoufox-identity.json"));
const evaluated = /"n":\s*(\d+)/;
const servers = [
  { engine: "chrome", open: "new_page", evaluate: "evaluate_script", target: { pageId: 2 }, ready: available.chrome },
  { engine: "firefox", open: "navigate_page", evaluate: "evaluate_script", target: {}, ready: available.firefox },
  {
    engine: "camoufox",
    open: "browser_navigate",
    evaluate: "browser_evaluate",
    target: {},
    ready: camoufoxReady,
  },
];
for (const { engine, open, evaluate, target, ready } of servers) {
  test.skipIf(!ready)(
    `the ${engine} MCP server starts its browser on the first call and keeps it`,
    async () => {
      const { client, root } = await connect(engine);
      try {
        expect(browsersUnder(root)).toEqual([]);
        await client.callTool({ name: open, arguments: { url: String(server.url) } });
        expect(browsersUnder(root)).not.toEqual([]);
        const visit = async () => {
          const result = await client.callTool({
            name: evaluate,
            arguments: { function: "() => ({ n: (window.visits = (window.visits ?? 0) + 1) })", ...target },
          });
          return evaluated.exec(result.content[0].text)?.[1];
        };
        expect([await visit(), await visit()]).toEqual(["1", "2"]);
      } finally {
        await client.close();
      }
    },
    40_000,
  );
}

test.skipIf(!camoufoxReady)(
  "Camoufox survives closing its own popups",
  async () => {
    const { client } = await connect("camoufox");
    const call = async (name: string, args: object) => {
      const result = await client.callTool({ name: `browser_${name}`, arguments: args }, undefined, { timeout: 15_000 });
      expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    };
    try {
      await call("navigate", { url: `${server.url}prompts` });
      for (const target of ["#notify", "#locate", "#save"]) await call("click", { target });
      await call("wait_for", { time: 1 });
      await call("take_screenshot", { type: "png", scale: "css" });
      await call("click", { target: "#tab" });
      await call("tabs", { action: "select", index: 0 });
      await call("navigate", { url: String(server.url) });
    } finally {
      await client.close();
    }
  },
  60_000,
);
