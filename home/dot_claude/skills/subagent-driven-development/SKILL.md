---
name: subagent-driven-development
description: Use when executing an implementation plan whose tasks are independent and sizeable enough to hand to subagents in the current session
---

# Subagent-Driven Development

Hand each sizeable task of a plan to its own implementer subagent, read its diff yourself, then move on.
Do small or tightly coupled tasks directly: a subagent costs more than it saves there.

Tasks can come from plan mode, an interview, a list the user gave, or an existing task list. Each needs a
clear scope and must be implementable on its own.

## Per task

1. Dispatch one implementer with `./implementer-prompt.md`. Point it at the plan file and the task's
   heading, and add the context the plan lacks: where the task fits, decisions already made, files other
   work owns.
2. Answer its questions fully before it goes on.
3. Read the diff yourself, against both the task and the project's conventions. Check that nothing asked
   for is missing and nothing extra was built.
4. If something is wrong, send the same implementer the specific problem, or fix it directly when that is
   quicker. Read the result again.
5. Mark the task done and start the next.

Run one implementer at a time unless the tasks touch disjoint files.

## When to use a reviewer

Use one reviewer, with `./reviewer-prompt.md`, only for large, risky or cross-cutting work: concurrency,
data loss, security, a rule shared across layers. It covers spec and quality in one pass. Give it the file
list and commit range or paths, never the diff text. Check its high-severity findings against the code
before acting on them.

## Limits

- Don't move on while a problem you found in the current task is open.
- Don't stage or commit unless the user or the project's instructions allow it, and never let a subagent
  touch git.
- Implementers follow the test-driven-development skill when the project has test infrastructure.
