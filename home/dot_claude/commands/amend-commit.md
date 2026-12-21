---
allowed-tools: Bash(git commit:*)
argument-hint: [optional custom instructions]
description: Amend the most recent commit (with staged changes and/or message reword)
---

## Context

!`commit-helper --amend`

## Your task

Amend the most recent commit using `git commit --amend -m "your new message"`.

Write a new commit message rather than using `--no-edit`.

## Commit message style requirements

- **Subject only by default**, under 72 characters (aim for 50), in the project's `type(scope): subject` convention
- **Body** only when a reader of the diff could not tell why the change was made: one to three plain sentences giving that why, with no numbers
- **Bullets** only for genuinely separate parts someone would search the log for, about one commit in twenty
- **NEVER mention:**
  - Test results, coverage percentages, or "all tests pass"
  - Lockfile hash changes or dependency graph updates
  - Number of files changed (we can see that in git)
  - Build success or warnings

**Mechanical changes deserve minimal messages:**
- Package updates: "update [package] to vX.Y.Z" (don't describe lockfile changes)
- Renames/moves: "rename X to Y" or "move X to Y"
- Formatting: "format [files/area]" or "apply prettier"
- Simple fixes: "fix [issue]" or "correct [thing]"

## Custom instructions

$ARGUMENTS

## Process

1. Analyze what files are changing:
   - If staged changes exist: combined old commit files + new staged files
   - If no staged changes: just the files from the original commit
   
2. Write an appropriate commit message that describes ALL the changes (both original and newly staged)
   - Take only the subject convention from recent history, never its length or body shape
   - Follow the style requirements above
   
3. Execute: `git commit --amend -m "your new message"`

## Important notes

- DO NOT fetch the old commit message - it's irrelevant
- The message should describe what the commit does NOW (after amendment), not what it did before
- Use a single bash command: `git commit --amend -m "message"`
- Do not stage additional files beyond what is already staged
