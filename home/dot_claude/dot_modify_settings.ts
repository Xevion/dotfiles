// Worker for chezmoi modify_settings.json — deep-merges managed keys into
// Claude Code settings. Receives current target on stdin, outputs merged JSON.
// Preserves keys Claude Code adds at runtime (e.g. skipDangerousModePermissionPrompt).

import { resolve } from "path";

const sourceDir = process.argv[2];
if (!sourceDir) {
  console.error("Usage: .modify_settings.ts <chezmoi-source-dir>");
  process.exit(1);
}
const permissionsScript = resolve(sourceDir, "../meta/permissions.ts");

// Read current target file from stdin
const stdin = await Bun.stdin.text();
const current = stdin.trim() ? JSON.parse(stdin) : {};

// Generate permissions block
const permProc = Bun.spawnSync(["bun", permissionsScript, "claude"]);
if (permProc.exitCode !== 0) {
  console.error("Failed to generate permissions:", permProc.stderr.toString());
  process.exit(1);
}
const permissions = JSON.parse(permProc.stdout.toString());

// Desired state — keys chezmoi manages. Anything not here is left as-is.
const desired: Record<string, unknown> = {
  cleanupPeriodDays: 999, // effectively disable transcript auto-deletion (~2.7yr)
  includeCoAuthoredBy: false, // legacy fallback for pre-attribution Claude Code
  attribution: {
    commit: "",
    pr: "",
    sessionUrl: false, // suppresses the Claude-Session: URL trailer
  },
  permissions,
  hooks: {
    PreToolUse: [
      {
        matcher: "Bash",
        hooks: [
          {
            type: "command",
            command: "~/.claude/hooks/guard hook",
            timeout: 3,
          },
        ],
      },
    ],
    PostToolUse: [
      {
        matcher: "Write|Edit",
        hooks: [
          {
            type: "command",
            // Bare invocation exits 2 on an older binary, blocking every call.
            command: "~/.claude/hooks/guard hook",
            timeout: 5,
          },
        ],
      },
      {
        matcher: "Skill",
        hooks: [
          {
            type: "command",
            command: "ccstatusline --hook",
            timeout: 5,
          },
        ],
      },
    ],
    // Appends the session's token spend to the claude-usage event log.
    ...Object.fromEntries(
      ["Stop", "SubagentStop", "SessionEnd"].map((event) => [
        event,
        [
          {
            hooks: [
              {
                type: "command",
                command: "~/.local/bin/claude-usage hook",
                timeout: 10,
              },
            ],
          },
        ],
      ]),
    ),
    UserPromptSubmit: [
      {
        hooks: [
          {
            type: "command",
            command: "ccstatusline --hook",
            timeout: 5,
          },
        ],
      },
    ],
  },
  worktree: { baseRef: "head" }, // branch off local HEAD; origin/<default> runs stale
  statusLine: {
    type: "command",
    // Installed by mise (npm:ccstatusline); bunx @latest hits the registry on every repaint.
    command: "ccstatusline",
    padding: 0,
    refreshInterval: 10,
  },
  enabledPlugins: {
    "rust-analyzer-lsp@claude-plugins-official": false,
    "gopls-lsp@claude-plugins-official": false,
    "code-simplifier@claude-plugins-official": true,
    "claude-md-management@claude-plugins-official": true,
  },
  alwaysThinkingEnabled: true,
  voiceEnabled: true,
  disabledMcpjsonServers: [
    "claude.ai Linear",
    "claude.ai Cloudflare Developer Platform",
    "claude.ai Google Calendar",
    "claude.ai Gmail",
  ],
  deniedMcpServers: [
    { serverName: "claude.ai Linear" },
    { serverName: "claude.ai Gmail" },
    { serverName: "claude.ai Google Calendar" },
    { serverName: "claude.ai Google Drive" },
  ],
};

// Merge: desired keys overwrite current, current-only keys preserved. Plugins
// merge per entry so one installed at runtime survives an apply.
const merged = {
  ...current,
  ...desired,
  enabledPlugins: { ...current.enabledPlugins, ...(desired.enabledPlugins as object) },
};

console.log(JSON.stringify(merged, null, 2));
