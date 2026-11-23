---
name: design-review
description: Run an intensive code design review and rework of one area of a codebase, scoped through questions first, then a dimension-split review (direct or fanned out to subagents), an architected phased plan, execution and a light closing review. Use when the user asks to review code design, find design problems, hunt code smells, "do a deep review of X", "find the god class and fix it", "refactor this area properly", "what's wrong with the architecture here", or asks for a list of design problems to look for. Also use when the user wants a review plan proposed before any work starts.
---

# Design Review

A design review is only as good as its scope. Most of the value is decided before anyone reads
code: which area, how far out, how much behaviour may change, how it is verified, and who does the
reading. Settle those with the user, then review by dimension, then plan, then execute.

The catalogue of problems to look for is in `references/smells.md`. Read it before writing review
briefs; each brief draws its checklist from one or two of its sections.

## Phase 1: Survey, then propose areas

Measure before asking, so the questions are about judgment and not facts you could read.

- Size census: largest files and per-package line counts (`wc -l`, `tokei`). A file far larger
  than its neighbours is the usual god-class candidate.
- Project instructions (CLAUDE.md, docs/patterns) for stated architecture and known gaps. Known
  gaps listed there are often the best review targets.
- Uncommitted work touching candidate areas: mention it, treat it as the baseline.

Then propose a handful of candidate areas (three to five), each with its core files, its
neighbours one to two levels out, and the kind of problem it most likely holds. Recommend one and
say why. Cross-cutting seams (two models of one truth, a rule computed in two layers) are worth
listing as their own candidate; they usually have the highest bug yield.

## Phase 2: Ask, with the question tool

Batch these in one call. Recommended option first.

| Question | Typical options |
| --- | --- |
| Which area | the candidates from Phase 1 |
| Behaviour latitude | neutral refactor only / fixes allowed, flips explained by mechanism / redesign freely |
| Verification bar per phase | project's check + fast test loop / plus slower integration or replay / check only until the end |
| Commits | none, user commits / one per phase by pathspec |
| Execution shape, when unclear | direct (no subagents) / fan out review only / fan out review and execution |

Ask about models and effort only where the user's global rules leave it open or require
confirmation (some setups require explicit approval for the largest model). If the user already
named models, effort or scale, do not ask again.

Choosing direct vs fan-out: an area under roughly 2-3K lines that one reader can hold is reviewed
directly. Fan out when the area is wide enough that dimensions are genuinely independent reads, or
the user asked for it. Never fan out a review of content already in context.

Read the answers literally. "Lean towards X, but Y if large problems arise" is a standing
permission with a threshold; record the threshold and apply it in Phase 4.

## Phase 3: Review by dimension

Split by dimension, not by file, so each reader carries one lens across the whole area:

1. **Structure and decomposition**: responsibility inventory, tangles, target module shape,
   extraction order.
2. **Duplicated and divergent rules**: the same fact computed in several places, where they
   disagree, where it should live.
3. **State, invalidation, concurrency**: caches and their invalidation, repaired vs fresh
   equivalence, thread confinement, temporal coupling, unbounded growth.
4. **API surface and coupling**: who consumes what, leaked internals, parameter bags, result
   types that permit illegal states, a proposed public API.
5. **Hygiene and hot-path cost**: helper misuse, primitive obsession, dead code, comment voice,
   allocation in inner loops.

Drop or merge dimensions to fit the area; five is a ceiling, not a target.

Each brief states: the project instructions to read first, the files (paths, not content), the
dimension and its checklist from `references/smells.md`, what the other reviewers cover (so they
stay in lane), read-only with no builds, cite by file and symbol, verified vs suspected marked,
severity-tagged, a word cap, findings returned as text. Correctness dimensions (state,
concurrency) earn a higher effort than structure or hygiene; say why in the dispatch.

While they run, tell the user what each dimension covers and what happens next. Do not predict
findings.

## Phase 4: Architect the plan

Synthesise, do not concatenate:

- De-duplicate findings across reviewers; two lenses hitting the same code is a signal of
  severity.
- Verify every high-severity finding yourself by reading the cited code before it enters the
  plan. A reviewer's confident claim is not evidence.
- Separate bugs (behaviour wrong today) from structure (behaviour fine, shape wrong). Bugs get a
  failing test first where the project has test infra.
- Order phases so mechanical, behaviour-neutral extractions land first and prove neutral, then
  behaviour fixes, each in its own phase so a corpus or ledger change has one cause.
- Each phase names: files touched, concrete changes, expected behaviour change (none, or which),
  verification, and the commit subject it will carry.
- Phases that touch disjoint files may run in parallel; anything sharing a file runs in sequence.

Present the plan (what is wrong, each phase, what changes visibly, how it is verified), then ask
only the decisions that are genuinely the user's: contested findings, scope expansions past the
Phase 2 threshold, anything deleting capability. Wait for approval.

## Phase 5: Execute

One phase at a time unless phases are file-disjoint. Per phase:

1. Implement (directly, or an implementer subagent whose brief carries the scope lock from the
   user's global rules and restates any helper-library or formatting rules it must follow).
2. Run the agreed verification bar. A neutral phase that changes output is not neutral: stop and
   find the mechanism.
3. Read the diff yourself before committing. Commit per the Phase 2 answer.
4. If a phase uncovers a problem past the agreed threshold, stop and ask before widening.

## Phase 6: Light closing review

Read the combined diff yourself. Spend one reviewer pass only on the riskiest phase (concurrency,
invalidation, a rule unified across layers), with the file list and commit range, not the diff
content. Run the project's full integration checkpoint once if it has one. Report: what changed
per phase, verification tier actually run, findings deferred and why, and anything left that
should become a tracker issue.
