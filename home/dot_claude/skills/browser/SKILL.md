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
| Poke at one page over many steps | the `firefox-devtools` or `chrome-devtools` MCP tools (see MCP servers) |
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

`firefox-devtools` and `chrome-devtools` are registered for Claude Code in every project (`meta/mcp-servers.ts` in the dotfiles), through `mcp.sh`. The browser starts on the first tool call and stays up between calls with its tabs and page state, so later calls take milliseconds. It ends with the session. Profiles are throwaway and nothing is logged in.

- Firefox starts at about 1280x635. Call `set_viewport_size` before judging a layout.
- Chrome closes after 30 idle minutes and reopens on the next call, losing its tabs.
- A server killed with SIGKILL leaves its Firefox running. A normal exit does not.

## What is pinned

- **chrome**: the Chrome for Testing build named in `launch.ts`, in `~/.cache/puppeteer`. Branded `/usr/bin/google-chrome` is never used, because it ignores `--load-extension`.
- **firefox**: `firefox.sh`, which runs `/opt/firefox-dev` through a hardlinked mirror in `~/.cache/browser-skill/firefox`. The real install directory carries the user's `policies.json` and autoconfig, which put all of their extensions into every profile, Dark Reader included. The mirror has none of that, and rebuilds itself when Firefox updates.
- **profile**: `scratch` (default) is a fresh directory under `~/.local/state/browser-profiles/scratch/`, removed on close, on exit and on SIGINT/SIGTERM. Any other name is kept under `persistent/NAME`.
- **scheme**: `light` unless asked, never the desktop's theme.
- **gpu**: `real` (default) or `software`. Pass `software` for reproducible renders. Headless Firefox always composites on the CPU, so `real` gives it a window on a hidden `cage` display instead; without `cage` installed it says so and falls back to the CPU.

`chezmoi apply` installs the dependencies and runs `launch.ts setup`, which downloads the pinned Chrome and geckodriver. If something is missing, run `bun install` in the skill directory, then `setup`. To upgrade, edit the versions in `launch.ts` or `package.json`.

Known behaviour:

- Firefox loads extensions through `browser.installExtension(dir)`. A manifest needs `browser_specific_settings.gecko.id`.
- A screenshot taken straight after `setViewport` and `goto` comes out tiled and doubled; `shot` waits two animation frames first, and a script of your own must too.
- Firefox reports a generic WebGL renderer name, so it cannot tell you which GPU is in use. Measure frame rate instead.

## Auth

Credentials live as plain files in `~/.local/state/browser-profiles/auth/` (mode 700, outside every repo): `NAME.json` holding `{ "cookies": [ ... ], "headers": { ... } }`, cookies in puppeteer's `CookieData` shape. `--auth NAME` or `applyAuth(page, NAME)` applies them before navigation. Never copy a credential into a repo, a report or a command line.

## Visible browser

`launch.ts debug [--port 9222] [--ext DIR]...` opens a Chrome window on the desktop with the persistent profile `debug`, and runs until it is closed, so start it with `run_in_background`. Only for when the user wants to watch or take part. The user's own browser is never the target.
