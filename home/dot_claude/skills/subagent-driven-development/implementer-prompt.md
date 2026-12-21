# Implementer Subagent Prompt Template

```
Agent tool (general-purpose, or the language's own agent):
  description: "Implement Task N: [task name]"
  prompt: |
    Implement Task N: [task name].

    Read the task at [plan file], section "[heading]". [Or, when there is no file: the task text.]

    ## Context
    [Where this fits, decisions already made, dependencies, files other work owns]

    Work from: [directory]

    ## Your job
    1. If the requirements or approach are unclear, ask before starting. If something unexpected comes
       up while working, stop and ask rather than guess.
    2. Implement exactly what the task specifies, following the patterns already in the codebase.
    3. Write tests where they exercise real logic, and run them.
    4. Do not run git add, stage, branch, stash, reset or commit.

    Stay strictly inside the items being changed. Do not delete, rename or rewrite anything else; if the
    compiler forces another change, stop and report. Do not delete code as unused: get build and tests
    green and leave lint-clean for the final pass.

    ## Report
    - What you implemented, and the files changed
    - What you tested, with the results
    - Anything skipped, doubted or left open
```
