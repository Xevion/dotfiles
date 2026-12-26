# Architecture

This document describes how the chezmoi dotfiles repository is structured, how files are named, how templates work, and how the various subsystems fit together.

## Repository Layout

```
chezmoi/
├── home/                          # Source files (mirrors ~/)
│   ├── .chezmoi.toml.tmpl         # Chezmoi config: encryption, data vars, hooks
│   ├── .chezmoiignore             # Patterns chezmoi won't manage
│   ├── .chezmoiremove             # Target paths to delete on next apply
│   ├── .chezmoiexternal.toml      # External archive/file sources
│   ├── .chezmoitemplates/         # Shared partial templates (included by other templates)
│   │   ├── common-rules.md.tmpl   # Shared AI assistant rules (Claude Code + OpenCode)
│   │   ├── common-rules-minimal.md.tmpl  # Reduced ruleset for Gemini
│   │   ├── banner.tmpl            # "Managed by chezmoi" notice
│   │   ├── claude-aliases.tmpl    # Claude Code alias matrix (fish abbr + bash alias)
│   │   ├── nushell/               # Shared Nushell config partials
│   │   └── scripts/               # Shared shell script partials
│   ├── .managed/                  # Config files managed as symlink targets
│   │   ├── btop/                  # btop resource monitor config
│   │   ├── cursor/                # Cursor IDE settings
│   │   ├── dconf/                 # Shared GNOME settings, loaded by a run script
│   │   ├── git/                   # Git delta config
│   │   ├── intellij/              # JetBrains keymap files
│   │   ├── lazygit/               # LazyGit config
│   │   ├── mise/                  # Mise tool version config
│   │   ├── obs-studio/            # OBS Studio global + profile settings
│   │   ├── share/                 # Shared data files
│   │   ├── vscode/                # VS Code settings (linux/windows variants)
│   │   └── zed/                   # Zed editor settings (linux/windows variants)
│   ├── hooks/                     # Pre-apply hooks (TypeScript via Bun)
│   │   ├── .init_pre.ts           # Runs on `chezmoi init`
│   │   └── .update_pre.ts        # Runs on `chezmoi update --init`
│   ├── dot_*/                     # Files deploying to ~/.<name>
│   ├── dot_config/                # Files deploying to ~/.config/
│   ├── dot_local/                 # Files deploying to ~/.local/
│   ├── private_dot_ssh/           # ~/.ssh/ (600 permissions, encrypted content)
│   ├── AppData/                   # Windows-only: %APPDATA% targets
│   └── Documents/                 # Windows-only: ~/Documents/ targets
├── src/                           # Sources for compiled binaries (outside
│   ├── claude-usage.ts            #   .chezmoiroot, so only the built binary
│   │                              #   is deployed)
│   ├── claude-usage/              # Modules of claude-usage
│   └── screen-pick/               # Go module: kitty's path/URL picker
├── firefox/                       # Firefox Dev Edition install-dir config (policies,
│                                  #   autoconfig, actor modules); copied by a run script
├── docs/                          # Reference documentation
│   ├── platform-detection.md      # Template variable reference
│   └── symlink-patterns.md        # How .managed/ symlinks work
├── ARCHITECTURE.md                # This file
├── CLAUDE.md                      # AI assistant instructions for this repo
├── TODO.md                        # Ongoing task list
├── README.md                      # Overview and quick reference
└── FAQ.md                         # Common questions
```

## File Naming Conventions

Chezmoi transforms source file names into target paths using prefixes and suffixes:

| Source pattern | Target result | Notes |
|---|---|---|
| `dot_foo` | `.foo` | Dot-prefixed file |
| `dot_config/bar` | `.config/bar` | Directory |
| `private_dot_ssh/` | `.ssh/` | Directory with 600 permissions |
| `foo.tmpl` | `foo` | Template rendered before deploy |
| `encrypted_foo.age` | `foo` | Age-encrypted, decrypted on deploy |
| `symlink_foo.tmpl` | `foo` → (symlink) | Template containing a path |
| `run_onchange_*.sh` | (executed on hash change) | Script, not a file target |
| `run_onchange_before_*` | (executed before apply) | Order: before → apply → after |
| `executable_foo` | `foo` (chmod +x) | Sets executable bit |
| `remove_foo` | (deletes `foo` on apply) | Empty file, name matters |

Multiple modifiers stack: `private_encrypted_dot_netrc.age` → `~/.netrc` with 600 perms, decrypted from age.

## Template System

### Regular Templates

Files ending in `.tmpl` are Go templates rendered at apply time. They have direct access to chezmoi's context:

```
{{ .chezmoi.os }}          # "linux", "darwin", "windows"
{{ .chezmoi.homeDir }}     # e.g. "/home/xevion"
{{ .chezmoi.sourceDir }}   # e.g. "/home/xevion/.local/share/chezmoi/home"
{{ .wsl }}                 # bool: true when running inside WSL
{{ .chassis }}             # "laptop" or "desktop"
{{ .cpu.cores }}           # int: physical CPU cores
{{ .cpu.threads }}         # int: logical CPU threads
```

### Partial Templates (`.chezmoitemplates/`)

Partials are reusable fragments included via `{{ template "name.tmpl" . }}`. They **do not** have automatic access to chezmoi context — the calling template passes it explicitly as a parameter (conventionally called `data`). Inside a partial, access everything through that parameter:

```
{{ .data.chezmoi.os }}     # OS (inside a partial)
{{ .data.wsl }}            # WSL flag (inside a partial)
{{ .data.chassis }}        # chassis type (inside a partial)
```

Calling a partial from a regular template:
```
{{ template "common-rules.md.tmpl" . }}
```

The `.` passes the entire chezmoi context as the `data` parameter.

### Platform Conditionals

Standard pattern for platform-specific blocks:

```
{{- if and (eq .chezmoi.os "windows") (not .wsl) }}
# Windows-only (not WSL)
{{- else if .wsl }}
# WSL-only
{{- else if eq .chezmoi.os "linux" }}
# Native Linux
{{- else if eq .chezmoi.os "darwin" }}
# macOS
{{- end }}
```

See [docs/platform-detection.md](docs/platform-detection.md) for the full reference.

## The `.managed/` Pattern

Some config files need to be editable in-place without running `chezmoi apply` (e.g., IDE settings edited via GUI). These use the symlink pattern:

1. **Source**: `home/.managed/<tool>/config.toml` — the actual config, tracked by git
2. **Symlink template**: `home/dot_config/<tool>/symlink_config.toml.tmpl` — contains the target path
3. **Deployed result**: `~/.config/<tool>/config.toml` → symlink → chezmoi source file

Edits made by the application write through the symlink directly to the source file, so they're immediately tracked by git without needing `chezmoi re-add`.

### Volatile settings (`meta/reconcile.ts`)

Apps also rewrite settings nobody chose (a light/dark toggle, window geometry, install IDs). `meta/reconcile-policy.ts` lists those per file, opt-in, so every unlisted setting still shows up as a diff:

- **Symlinked files**: `.gitattributes` runs every `home/.managed/**` file through the `reconcile` clean filter (defined in the repo's `.gitconfig`), so git records listed keys at their policy value or leaves them out. The working file keeps the live value.
- **Apps that save by rename** (OBS), which replaces a symlink with a plain file, deploy through a `modify_` script instead: `reconcile.ts modify` prints the source with the deployed file's volatile values kept, so `chezmoi diff` shows only real changes. `bun meta/reconcile.ts pull <source path>` copies the deployed file back into the source.

Formats: `jsonc` (comments and trailing commas preserved) and `ini`, which also covers flat `key = value` files like btop's.

> **Note**: Glob does not search hidden directories. Use `ls -la home/.managed/` to list managed subdirectories. Known subdirs: `btop`, `cline`, `cursor`, `git`, `intellij`, `lazygit`, `mise`, `nvim`, `obs-studio`, `share`, `skills`, `spicetify`, `vscode`, `zed`.

## Secret Management

Two complementary approaches:

### Age Encryption
- Encrypt files at rest in the repo using age public key
- Key: `age1s3ctpj9lafl6qwyvd89sn448us7gdzd53d8yyhsc7zny78c0k4sqerrkze`
- Identity file bootstrapped from Doppler during `chezmoi init`
- Use for files that are inherently secret (SSH config, API keys embedded in configs)
- File naming: `encrypted_<name>.age` or `private_encrypted_<name>.age`

### Doppler Integration
- Runtime secret injection via `{{ dopplerProjectJson.KEY_NAME }}`
- Project: `dotfiles`, config: `production`
- Use for secrets referenced in templates (tokens, passwords)
- The `private_key.txt.tmpl` bootstraps the age identity key from Doppler

### Decision Matrix

| Secret type | Approach |
|---|---|
| Entire file is sensitive (SSH config, API keys file) | Age-encrypted file |
| Secret value embedded in a config template | Doppler variable |
| Key/credential that unlocks other secrets | Age + Doppler (age key from Doppler) |

## Hooks

Hooks are TypeScript scripts run by Bun before chezmoi applies changes:

| Hook | Trigger | Purpose |
|---|---|---|
| `hooks/.init_pre.ts` | `chezmoi init` | Fetch age key from Doppler, write to `~/key.txt` |
| `hooks/.update_pre.ts` | `chezmoi update --init` | Same as init (workaround for `--init` flag behavior) |

`dotfiles-status` (`home/dot_local/bin/`) tells each new shell when the dotfiles are behind, unpushed,
uncommitted or not applied. Its banner prints a cached result and refreshes it in the background when it
is over six hours old, or when a push, pull or apply has made it out of date.

`run_onchange_*` scripts run during apply when their content hash changes:

| Script | When | Purpose |
|---|---|---|
| `run_onchange_install-packages.sh.tmpl` | Package list changes | Install apt/brew packages |
| `run_onchange_after_fisher-update.sh.tmpl` | Fisher plugin list changes | Install Fish plugins |
| `run_onchange_after_install-fonts.sh.tmpl` | Font list changes | Install Nerd Fonts |
| `run_onchange_before_setup-wsl-gpg.sh.tmpl` | GPG setup script changes | Symlink Windows GPG into WSL |
| `run_onchange_before_setup-intellij-keymaps.ts.tmpl` | Keymap files change | Symlink JetBrains keymaps |
| `run_onchange_after_compile-bun-binaries.sh.tmpl` | Any `.ts` file under `src/`, `package.json` or `bun.lock` changes | Compile every Bun binary to its deploy path |
| `run_onchange_after_install-browser-skill-deps.sh.tmpl` | The browser skill's `package.json`, `bun.lock`, `launch.ts` or `camoufox.py` changes | `bun install` in `~/.claude/skills/browser`, then download the Chrome for Testing, geckodriver and Camoufox builds it pins; skips without `bun`, and skips Camoufox without `uv` |
| `run_onchange_before_clone-projects.sh.tmpl` | Every apply while a repo is missing | Clone `guard`, `linear-local`, `timeline-revival`, `real-vitals` and `system-menu` into `~/projects`; never touches an existing checkout |
| `run_onchange_after_build-guard.sh.tmpl` | A new commit in `~/projects/guard`, or every apply while the hook is missing | Build the `guard` hook from the last commit, never from uncommitted edits; skips when that repo is not cloned, and warns if that leaves no hook installed |
| `run_onchange_after_build-screen-pick.sh.tmpl` | Any non-test file in `src/screen-pick` changes | Build `screen-pick` into `~/.local/bin`; skips without `go` |
| `run_onchange_after_compile-git-revival.sh.tmpl` | Private CLI source changes | Build `git-revival` when the repo is cloned |
| `run_onchange_after_build-linear-proxy.sh.tmpl` | `~/projects/linear-local` crate changes | Build `linear-proxy` into `~/.local/bin`; skips when that repo is not cloned |
| `run_onchange_after_setup-linear-proxy-service.sh.tmpl` | The crate or `linear-proxy.service` changes | Enable and restart the `linear-proxy` user service; skips without a user systemd session |
| `run_onchange_after_load-dconf.sh.tmpl` | `home/.managed/dconf/*.ini` or the extension lists change | Merge the shared GNOME settings into dconf (plus `laptop.ini` on laptops) and switch the listed extensions on or off; unlisted keys and extensions keep their local state |
| `run_onchange_after_build-gnome-extensions.sh.tmpl` | A new commit in `~/projects/real-vitals` or `~/projects/system-menu` | Build and install both extensions from their last commit; skips a repo that is not cloned |
| `run_onchange_after_setup-ringboard.sh.tmpl` | Its version, units or config change | Build the Ringboard clipboard window with nightly Rust and start its user services; the other binaries are pinned in `.chezmoiexternal.toml` |
| `run_onchange_after_setup-mpv-flatpak.sh.tmpl` | Script changes (bump its `v` line to re-run) | Install the Flathub mpv and point it at the shared `~/.config/mpv` (`MPV_HOME`); `~/.local/bin/mpv` shadows the older distro mpv. uosc, thumbfast, memo and autoload are pinned in `.chezmoiexternal.toml` |
| `run_onchange_after_deploy-firefox.{sh,ps1}.tmpl` | Any file in `firefox/` changes | Copy `policies.json`, autoconfig and actor modules into the Firefox Developer Edition install dir (`/opt/firefox-dev`, or Program Files from an elevated shell), and `userContent.css` into each `*.dev-edition-default` profile's `chrome/` |

`linear-proxy` is a local daemon (`127.0.0.1:7421`) that mirrors the official Linear MCP
server and completes the issue creates that server refuses over the free-plan cap. Claude's
`linear` entry points at it through the `override` in `meta/mcp-servers.ts`; the claude
modify script passes the override flag only where `~/projects/linear-local` exists, so other
machines keep the official server. The name stays `linear`, so `mcp__linear__*` tools and
their permissions are unchanged. The unit (`dot_config/systemd/user/linear-proxy.service.tmpl`)
renders empty, and so deploys nothing, off Linux or without the checkout. The daemon's upstream
login is `linear-proxy login`, run once by hand; it is not managed here.

`chrome-devtools`, `firefox-devtools` (testing) and `camoufox` (general browsing) in `meta/mcp-servers.ts` are local stdio servers, started by
`mcp.sh` in the browser skill and registered for Claude Code on Linux only. The skill's `firefox.sh`
runs a hardlinked mirror of `/opt/firefox-dev` without the policies and autoconfig below, which would
otherwise install every extension into each test profile. `tests/browser-skill.test.ts` covers them.

The Firefox files are copied, not symlinked: Firefox's sandboxed content processes
can read the install dir but not `$HOME`, and the actor modules load in content.
`userContent.css` is the exception: it goes into the profile, whose directory name differs per machine, so the scripts glob for it. Adding a file under `firefox/` needs a hash line and a copy line in both scripts.

Adding a Bun binary means adding an entry to the `BINARIES` array in that script.
Its hash lines come from a glob over every `.ts` file under `src/`, plus `package.json`
and `bun.lock`, so a new binary or module re-runs the script without a line of its own.

`claude-usage` is the usage display (`ctrl+alt+c` in kitty), a Claude Code hook and a
history report. `src/claude-usage.ts` is only the command line; the rest is in
`src/claude-usage/`:

- `commands/`: one file per subcommand. They import from the modules below, never from each other.
- `store.ts` (the event log) and `sources.ts` (transcripts, archives and readings other
  programs left on disk).
- `estimate.ts`, `pace.ts`, `promo.ts`, `cycle.ts` and `plan.ts`: the arithmetic, no I/O.
- `picture.ts` (what the log says about the current week), `trace.ts` (the week over time),
  `savedplan.ts` and `planstate.ts` (the stored plan, and the choices as they stand).
- `api.ts`, `auth.ts` and `client.ts` (the token endpoint), `firefox.ts` (the claude.ai one),
  `refresh.ts` and `update.ts` (when and how both are read).
- `windows.ts` and `grants.ts` read the responses, through the field readers in `json.ts`.
- `limitview.ts` works out what is said about one limit. `table.ts` and `summary.ts` draw it,
  for the table and the overlay, with `extras.ts` and `advice.ts` for the lines around it.
- `frames.ts` (stored state, then refreshed state), `view.ts` and `screen.ts` (the printed
  table), `overlayview.ts`, `panel.ts` and `keys.ts` (the overlay without its terminal).
- `chart.ts`, `chartview.ts`, `graphics.ts` and `octants.ts`: the chart.

`bun run check` type-checks `src/` and `tests/`, and `bun run test` runs the tests.
`loadPicture` reads this week alone at the rates last fitted, which keeps the hook cheap;
`fitPicture` reads five weeks and refits them.

- **Event log.** `~/.local/state/claude-usage/events.db` (SQLite, never pruned) holds
  per-message token counts and every limit reading. `claude-usage hook` runs on `Stop`,
  `SubagentStop` and `SessionEnd` and appends the session's messages; `claude-usage ingest`
  backfills from the transcripts on disk and the `~/.claude/archive` tarballs.
- **Readings.** The limits come from the OAuth usage endpoint, called with the Claude Code
  token, the query Claude Code itself sends (which adds the limit-reset inventory) and the
  User-Agent of the Claude Code installed here. The desktop app keeps its own samples,
  which are imported as readings at no request cost.
- **When a request is made.** Opening the display always asks, showing the stored state
  first and replacing it when the answer arrives. The hook asks only when the token log
  predicts the shown percentage has moved (`shouldFetch` in `pace.ts`), and stays away
  after a 429 for as long as the endpoint asked.
- **Estimate.** The endpoint reports one decimal. The second is predicted from tokens
  spent since the reading, priced per model, at points-per-dollar rates fitted to the
  logged readings; estimated values are printed with a leading `~`.
- **claude.ai.** Promotional credit is reported only by the web endpoint, which accepts
  only a browser session, so the display (never the hook) calls it with the cookies and
  User-Agent of the signed-in Firefox profile. Without one that row is absent. The same
  response carries the limits, which the display falls back to when the token endpoint
  answers 429 (it refuses bursts of more than a few requests a minute).
- **Promotions.** `promo.ts` lists the periods when usage counts for less against the
  limits. Logged spend is weighted by them before the rates are fitted, and forecasts count
  the hours ahead the same way.
- **Reset plans.** A grant's `clears` list decides what it is: `full` clears the whole weekly
  limit, `fable` only Fable's part of it. `plan.ts` simulates each way of spending them to
  the end of the week, at this week's pace or, early on, that of the median past week. The
  chosen plan and its note are stored in the event log (`savedplan.ts`), set from the overlay
  or with `claude-usage plan`. While it holds a full reset, the pace, budget, daily share and
  advice aim for 100% at that reset instead of the end of the week. The hook sends one
  desktop notification when the plan comes due and one three hours before an unused full
  reset expires (`remind.ts`). Nothing here spends a reset: that is done by hand on claude.ai.
- **Overlay.** `claude-usage overlay` reads the screen kitty pipes in, repaints it dimmed
  and draws the limits as bars, the chart and the resets held as a panel over it
  (`summary.ts`). That view takes only `p` and the closing keys; the plans are a menu
  behind `p`, and a read of several plain characters at once is ignored outside of a note
  (`keys.ts`). The chart shrinks, then goes, when the window is short.
- **Refresh process.** The transcript scan, the cookie copy and the rate fit block for
  hundreds of milliseconds, so the overlay runs them in a detached `claude-usage refresh`
  (`update.ts`) and draws the stored state meanwhile. Closing early does not stop it, so
  the reading is still logged.
- **Chart.** `claude-usage graph` and the overlay draw the week against the expected pace
  (`chart.ts`). `graphics.ts` picks how from the environment: an image through the kitty
  graphics protocol (an SVG rasterized by resvg, whose wasm file is embedded in the
  binary, sent as deflated pixels because encoding a PNG is slower than drawing the chart), octants in kitty behind tmux, braille in other terminals, eighth blocks on
  the Linux console or without UTF-8. `--render` overrides the choice.

Binaries are built from sources **outside** `.chezmoiroot`: `src/` in this repo,
and separate repos for `guard` and `git-revival`. Only the compiled artifact is
deployed. A source placed under `home/` would be copied to the target as well,
and `.chezmoiignore` cannot prevent that cleanly:
ignoring a path also exempts it from `.chezmoiremove`, leaving the stale copy on
disk forever.

## AI Assistant Configuration

AI assistant config is split between tool-specific and shared:

```
home/dot_claude/
├── CLAUDE.md.tmpl           # Claude Code: includes common-rules + subagent guidance
├── modify_settings.json     # chezmoi modify_ shim: shells out to dot_modify_settings.ts
├── dot_modify_settings.ts   # deep-merges managed keys (incl. permissions from meta/permissions.ts) into ~/.claude/settings.json
├── ccline/config.toml       # Status line layout (CCometixLine); its editor rewrites the deployed copy, so re-add after using it
├── agents/                  # Custom subagent definitions
├── skills/                  # Skill definitions
└── commands/                # Slash command definitions (shared with OpenCode via symlinks)

# Claude Code hooks are compiled binaries, not managed files. Bun sources live
# in <repo>/src; `guard` has its own repo at ~/projects/guard. run_onchange
# scripts build both into ~/.claude/hooks/.

home/dot_config/opencode/
├── AGENTS.md.tmpl          # OpenCode: includes common-rules + OpenCode-specific rules
├── opencode.jsonc.tmpl     # OpenCode settings; calls meta/permissions.ts via `output` for its permission map
├── command/                # Symlinks → ../../../dot_claude/commands/*.md
└── plugins/guard/index.ts  # Shim that runs the `guard` hook binary on bash/edit/write tool calls

# Skills are shared by pointing opencode.jsonc `skills` at ~/.claude/skills. Agents are
# converted from dot_claude/agents by meta/opencode-agents.ts (run_onchange_after_convert-opencode-agents).

home/dot_codex/
├── AGENTS.md.tmpl          # Codex: includes common-rules
└── modify_private_config.toml.tmpl  # Codex config; MCP servers from meta/mcp-servers.ts

home/dot_cline/
├── rules/
│   └── common.md.tmpl      # Cline: includes common-rules (global rules for all workspaces)
└── data/settings/
    └── symlink_global-settings.json.tmpl  # Symlink to .managed/cline/global-settings.json

home/dot_config/Code/User/globalStorage/saoudrizwan.claude-dev/settings/
└── symlink_cline_mcp_settings.json.tmpl  # Cline VS Code extension MCP config

home/.managed/cline/
├── global-settings.json    # Cline user preferences (telemetry, plan/act mode, tools)
└── mcp_settings.json       # Cline MCP server definitions (VS Code extension)

home/.chezmoitemplates/
├── common-rules.md.tmpl    # Shared rules (used by Claude + OpenCode + Codex + Cline)
└── common-rules-minimal.md.tmpl  # Reduced ruleset (used by Gemini)

meta/permissions.ts         # Single source of truth for tool permissions: Bash allow/ask/deny
                             # rules, plus Claude-only Read/Write/Edit path grants and MCP tool
                             # rules. Run standalone: `bun meta/permissions.ts claude` or
                             # `bun meta/permissions.ts opencode`.
```

When adding a new slash command, create the definition in `dot_claude/commands/` and add a `symlink_<name>.md` in `dot_config/opencode/command/` pointing to it.

When adding or changing tool permissions (Bash allow/ask/deny rules, or Claude-only `Read(...)`/`Write(...)`/`Edit(...)` path grants), edit `meta/permissions.ts` directly — both `~/.claude/settings.json` and `~/.config/opencode/opencode.jsonc` are regenerated from it on `chezmoi apply`, so hand-editing either deployed file is a no-op after the next apply.

## Stale File Cleanup

Chezmoi does **not** automatically remove target files when a source file is deleted. Use `home/.chezmoiremove` to declare target paths for removal:

```
# .chezmoiremove
.config/fish/conf.d/fzf.fish
.config/opencode/agent/**
```

After adding an entry, `chezmoi diff` will show the pending removal. Always confirm before adding to `.chezmoiremove` since removal is destructive.

## Platform Coverage

| Platform | Shell | Notes |
|---|---|---|
| Linux (native) | bash, fish, nushell | Primary development environment |
| WSL2 | bash, fish, nushell | Windows-integrated: GPG, PATH, etc. |
| Windows | PowerShell, nushell | AppData targets, Windows Terminal |
| macOS | bash, fish | Less actively maintained |
