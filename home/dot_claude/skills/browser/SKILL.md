---
name: browser
description: "Use before launching or driving any browser: headless renders and screenshots, checking a page for console errors or overflow, scripted browsing, a long-running browser driven through MCP tools, testing an unpacked or unsigned extension, or logged-in pages that need credentials. Gives the one launcher that pins the browser binary, profile directory and GPU mode, so a session never rolls its own."
---

# Browser

Pick the lightest tool that does the job.

| Need | Use |
|---|---|
| Read a public page | `curl`, then the `web` MCP (`fetch`/`grep`), which renders through Camoufox when needed |
| Screenshot a page, or check it for errors | `launch.ts shot` |
| Browse other people's sites interactively | the `camoufox` MCP tools (see MCP servers) |
| Test or debug a page of your own over many steps | the `firefox-devtools` or `chrome-devtools` MCP tools |
| A scripted flow | `launch()` from your own Bun script |
| Test an unpacked extension | `launch.ts shot --ext DIR`, either engine |
| A page behind a login | `--auth NAME` (see Auth) |

Never run `google-chrome --headless`, `/opt/firefox-dev/firefox`, `playwright install`, `puppeteer browsers install` or a `--user-data-dir=/tmp/...` profile by hand. The claude-in-chrome extension tools drive the user's real Chrome and cannot run Firefox, headless or extensions under test.

## shot

```sh
bun ~/.claude/skills/browser/launch.ts shot <url> <out.png> \
  [--engine chrome|firefox] [--size 390x844,1600x1000] [--scheme light,dark] \
  [--wait-for SELECTOR] [--wait MS] [--selector SELECTOR] [--full] [--timeout MS] \
  [--ext DIR]... [--profile NAME] [--auth NAME] [--gpu software|real] [--headed]
```

- Several sizes or schemes give one file each, `out-390x844-dark.png`; the suffix names only what varies.
- Each shot prints the HTTP status, then console errors and warnings, uncaught exceptions, failed requests and horizontal overflow. No lines under a shot means none were seen. Problems do not change the exit code.
- Use `--wait-for` for content that arrives late. `--wait` is for animations with nothing to wait on.
- `--selector` captures one element.

## Scripts

`import { launch, watch, applyAuth } from "/home/xevion/.claude/skills/browser/launch.ts"`, then `const s = await launch({ engine, scheme, extensions, gpu, profile })`, use `s.browser` (a puppeteer `Browser`), and `await s.close()`. `watch(page)`, called before navigating, returns the array that `shot` prints. Keep one session for the whole script: a launch takes seconds, a new page does not. `scheme` is fixed per browser, because Firefox cannot emulate it per page.

## MCP servers

`camoufox`, `firefox-devtools` and `chrome-devtools` are registered for Claude Code in every project (`meta/mcp-servers.ts` in the dotfiles), through `mcp.sh`. The browser starts on the first tool call and stays up between calls with its tabs and page state, so later calls take milliseconds. It ends with the session. Profiles are throwaway and nothing is logged in.

- `camoufox` is for general browsing: a Firefox patched to look like an ordinary visitor, with uBlock Origin, driven by Playwright's tools. Every session presents the same saved identity but starts with no cookies. It blocks ads and reports invented screen and hardware details, so never judge your own page in it. Unlike the other two, it does not report `navigator.webdriver`. That is why it exists, not a licence to solve a check it still meets.
- `firefox-devtools` is for testing only: a plain Firefox Developer Edition with nothing added.
- Both start at about 1280x635. Before judging a layout in `firefox-devtools`, call `set_viewport_size`. Leave the size alone in `camoufox`: `browser_resize` makes the page larger than its window, which a site can see.
- `camoufox` saves downloads, logs and unnamed screenshots in `~/.cache/browser-skill/camoufox-output`. A screenshot given a relative `filename` lands in the open project instead.
- `camoufox` uploads files only from the open project or that output directory, so copy anything else into the latter first. A refused upload leaves the file chooser open, which blocks the other tools until `browser_file_upload` is called again, without paths to cancel. `browser_drop` delivers an empty drop: use the page's file input with `browser_file_upload`.
- `browser_evaluate` in `camoufox` shares the DOM with the page but not its variables: read those through `window.wrappedJSObject`.
- Nobody can answer a permission prompt in `camoufox`, so a page that asks for location or notifications gets no reply.
- Chrome and Camoufox close after 30 idle minutes and reopen on the next call, losing their tabs.
- A server killed with SIGKILL leaves its Firefox running. A normal exit does not.

## What is pinned

- **chrome**: the Chrome for Testing build named in `launch.ts`, in `~/.cache/puppeteer`. Branded `/usr/bin/google-chrome` is never used, because it ignores `--load-extension`.
- **firefox**: `firefox.sh`, which runs `/opt/firefox-dev` through a hardlinked mirror in `~/.cache/browser-skill/firefox`. The real install directory carries the user's `policies.json` and autoconfig, which put all of their extensions into every profile, Dark Reader included. The mirror has none of that, and rebuilds itself when Firefox updates.
- **camoufox**: `camoufox.py`, a uv script that pins the launcher (published as `camoucat`, the project's new name), which picks the matching browser build in `~/.cache/camoucat`. `setup` also draws the identity, kept in `~/.cache/browser-skill/camoufox-identity.json` until the launcher version changes; delete it and run `setup` for a new one. The launcher's telemetry is off. `@playwright/mcp` must carry a Playwright version the launcher accepts, so upgrade the two together.
- **profile**: `scratch` (default) is a fresh directory under `~/.local/state/browser-profiles/scratch/`, removed on close, on exit and on SIGINT/SIGTERM. Any other name is kept under `persistent/NAME`.
- **scheme**: `light` unless asked, never the desktop's theme.
- **gpu**: `real` (default) or `software`. Pass `software` for reproducible renders. Headless Firefox always composites on the CPU, so `real` gives it a window on a hidden `cage` display instead; without `cage` installed it says so and falls back to the CPU.

`chezmoi apply` installs the dependencies and runs `launch.ts setup`, which downloads the pinned Chrome and geckodriver, and `camoufox.py setup`. If something is missing, run `bun install` in the skill directory, then both setups. Never run `camoucat fetch` or start Camoufox while a setup is running: its launcher deletes an unfinished install. To upgrade, edit the versions in `launch.ts`, `package.json` or `camoufox.py` (then `uv lock --script camoufox.py`).

Known behaviour:

- Firefox loads extensions through `browser.installExtension(dir)`. A manifest needs `browser_specific_settings.gecko.id`.
- A screenshot taken straight after `setViewport` and `goto` comes out tiled and doubled; `shot` waits two animation frames first, and a script of your own must too.
- Firefox reports a generic WebGL renderer name, so it cannot tell you which GPU is in use. Measure frame rate instead.

## Auth

Credentials live as plain files in `~/.local/state/browser-profiles/auth/` (mode 700, outside every repo): `NAME.json` holding `{ "cookies": [ ... ], "headers": { ... } }`, cookies in puppeteer's `CookieData` shape. `--auth NAME` or `applyAuth(page, NAME)` applies them before navigation. Never copy a credential into a repo, a report or a command line.

## Visible browser

`launch.ts debug [--port 9222] [--ext DIR]...` opens a Chrome window on the desktop with the persistent profile `debug`, and runs until it is closed, so start it with `run_in_background`. Only for when the user wants to watch or take part. The user's own browser is never the target.
