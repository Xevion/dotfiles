---
name: using-git-worktrees
description: Use when starting feature work that needs isolation from current workspace or before executing implementation plans - creates isolated git worktrees in `.claude/worktrees/` with safety verification
---

# Using Git Worktrees

## Overview

Git worktrees create isolated workspaces sharing the same repository, allowing work on multiple branches simultaneously without switching.

**Core principle:** One fixed location plus safety verification gives reliable isolation.

**Announce at start:** "I'm using the using-git-worktrees skill to set up an isolated workspace."

## Location

Worktrees live in `<repo>/.claude/worktrees/<name>` and nowhere else. The `EnterWorktree` tool
creates them there.

## Safety Verification

Before creating a worktree, verify that `.claude/` is ignored (`git check-ignore .claude`). If it
is not, add `.claude/` to `.git/info/exclude`. This keeps worktree contents out of the repository.

## Creation Steps

### 1. Create Worktree

Use the `EnterWorktree` tool with a `name`.

### 2. Run Project Setup

Install dependencies with the project's own package manager, chosen by its lockfile.

### 3. Verify Clean Baseline

Run tests to ensure worktree starts clean:

```bash
# Examples - use project-appropriate command
npm test
cargo test
pytest
go test ./...
```

**If tests fail:** Report failures, ask whether to proceed or investigate.

**If tests pass:** Report ready.

### 4. Report Location

```
Worktree ready at <full-path>
Tests passing (<N> tests, 0 failures)
Ready to implement <feature-name>
```

## Quick Reference

| Situation | Action |
|-----------|--------|
| `.claude/` not ignored | Add it to `.git/info/exclude` |
| Tests fail during baseline | Report failures + ask |
| No package.json/Cargo.toml | Skip dependency install |

## Common Mistakes

### Skipping ignore verification

- **Problem:** Worktree contents get tracked, pollute git status
- **Fix:** Always use `git check-ignore` before creating project-local worktree

### Proceeding with failing tests

- **Problem:** Can't distinguish new bugs from pre-existing issues
- **Fix:** Report failures, get explicit permission to proceed

### Hardcoding setup commands

- **Problem:** Breaks on projects using different tools
- **Fix:** Auto-detect from project files (package.json, etc.)

## Red Flags

**Never:**
- Create worktree without verifying it's ignored (project-local)
- Skip baseline test verification
- Proceed with failing tests without asking
- Stage or commit changes without explicit user request

**Always:**
- Verify directory is ignored for project-local
- Auto-detect and run project setup
- Verify clean test baseline

## Integration

**Called by:**
- **interview** - When design is approved and implementation follows
- Any skill needing isolated workspace

**Pairs with:**
- **subagent-driven-development** - Work happens in this worktree
