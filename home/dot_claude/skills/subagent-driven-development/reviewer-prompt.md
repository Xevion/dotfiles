# Reviewer Prompt Template

Only for large, risky or cross-cutting work. One reviewer covers both questions below.

```
Agent tool (code-reviewer):
  description: "Review Task N"
  prompt: |
    Review the change for Task N.

    REQUIREMENTS: [plan file and heading]
    CHANGED_FILES: [paths]
    RANGE: [commit range, or "uncommitted"]
    RISK: [why this change earned a review, and what to look at hardest]

    Read the code itself; the implementer's report may be incomplete.

    1. Does it do what was asked: anything missing, misread, or built beyond the request?
    2. Is it sound: correctness, error handling, tests that exercise real logic, fit with existing patterns?

    Report each finding with file:line, severity, and whether you verified it or suspect it.
    If nothing is wrong, say so.
```
