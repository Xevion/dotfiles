---
name: browser
description: Use before launching any browser from a script or shell: headless renders and screenshots, scripted browsing, testing an unpacked or unsigned extension, logged-in pages that need credentials, or watching a live page. Gives the one launcher that pins the browser binary, profile directory and GPU mode, so a session never rolls its own.
---

# Browser

Pick the lightest tool that does the job.

| Need | Use |
|---|---|
| Read a public page | `curl`, then the `web` MCP (`fetch`/`grep`), which renders through Camoufox when needed |
| Screenshot or script a page | `launch.ts shot`, or `launch()` from your own Bun script |
| Test an unpacked extension | `launch.ts shot --ext DIR`, either engine |
| A page behind a login | `--auth NAME` (see Auth) |
| Watch or drive a live page like the Chrome extension does | `launch.ts debug`, then attach `chrome-devtools-mcp --browserUrl` |

Never run `google-chrome --headless`, `playwright install`, `puppeteer browsers install` or a `--user-data-dir=/tmp/...` profile by hand; a guard rule warns on the first. The claude-in-chrome extension tools drive the user's real Chrome and cannot run Firefox, headless or extensions under test.

## Launcher

`~/.claude/skills/browser/launch.ts`, run with Bun. Dependencies (`puppeteer-core`) are installed there by `chezmoi apply` whenever the skill's `package.json` or `bun.lock` changes; `node_modules` is not part of the chezmoi source. If an import fails, run `bun install` in that directory.

```sh
bun ~/.claude/skills/browser/launch.ts shot <url> <out.png> \
  [--engine chrome|firefox] [--ext DIR]... [--profile NAME] \
  [--gpu software|real] [--size 1280x800] [--wait MS] [--full] [--auth NAME] [--headed]
bun ~/.claude/skills/browser/launch.ts debug [--port 9222] [--ext DIR]...
```

From a script: `import { launch } from "/home/xevion/.claude/skills/browser/launch.ts"`, then `const s = await launch({ engine, extensions, gpu, profile })`, use `s.browser` (a puppeteer `Browser`), and `await s.close()`.

What is pinned:

- **chrome**: the newest Chrome for Testing in `~/.cache/puppeteer/chrome/` (146 today). Branded `/usr/bin/google-chrome` is never used: it ignores `--load-extension`.
- **firefox**: `/opt/firefox-dev/firefox` (Developer Edition, which allows unsigned add-ons; the launcher sets `xpinstall.signatures.required=false`).
- **profile**: `scratch` (default) is a fresh directory under `~/.local/state/browser-profiles/scratch/`, removed on close, on exit and on SIGINT/SIGTERM. Any other name is kept under `persistent/NAME`.
- **gpu**: `real` (default) is ANGLE on Vulkan with the GTX 1080 Ti. `software` is SwiftShader, deterministic and GPU-free; pass it for reproducible renders. Both were confirmed on `chrome://gpu`; `real` reports WebGL as hardware accelerated at reduced performance.

Behaviours measured on this machine:

- Chrome loads unpacked extensions through `--load-extension`. Puppeteer 26.2's `installExtension` and `enableExtensions: [paths]` fail on Chrome for Testing 146 (`Extensions.getExtensions` does not exist there), so the launcher does not use them for Chrome.
- Firefox loads extensions through `browser.installExtension(dir)` over WebDriver BiDi. A manifest needs `browser_specific_settings.gecko.id`.
- A screenshot taken straight after `setViewport` and `goto` comes out tiled and doubled; the launcher waits two animation frames first.
- `debug` (headed, persistent profile `debug`, real GPU, fixed port) was checked only headless: the port answered `/json/version` with an extension loaded. The headed window was not opened.

## Auth

Credentials live as plain files in `~/.local/state/browser-profiles/auth/` (mode 700, outside every repo): `NAME.json` holding `{ "cookies": [ ... ], "headers": { ... } }`, cookies in puppeteer's `CookieData` shape. `--auth NAME` or `applyAuth(page, NAME)` applies them before navigation. Never copy a credential into a repo, a report or a command line.

## Live attach

`debug` runs until the browser closes, so start it with the Bash tool's `run_in_background`, then point `chrome-devtools-mcp@1.16.0 --browserUrl=http://127.0.0.1:9222` at it. The user's own Chrome is never the target.

## MCP servers

Two pinned servers, added per project only where a page must be driven interactively: `chrome-devtools-mcp@1.16.0` and `@mozilla/firefox-mcp@0.11.2` (`--firefoxPath /opt/firefox-dev/firefox --toolPreset slim`). Never `@latest`. Whether `--firefoxPath` accepts a Camoufox binary is untested.
