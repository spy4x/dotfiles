---
name: implementer-xhigh
description: The implementer at xhigh effort, with the same procedure. Use only for one fix round, when a PR's second needs-fix verdict names a behaviour defect (the code does the wrong thing). Every other task goes to implementer.
mode: subagent
tier: strong
effort: xhigh
tools: [read, search, shell, edit]
targets: [claude]
body-from: implementer
harness:
  claude:
    color: blue
    # Only the tools an implementer calls. With no list it gets every tool the app offers (39
    # schemas, 83 KB in each request), most of them for the lead's own window. `Agent` stays out:
    # splitting work is the lead's job, and a second agent in this worktree can corrupt it.
    tools: [Read, Bash, Edit, Write, Skill, ToolSearch, WebFetch, WebSearch, TaskStop, Monitor]
    # A review round often takes more than five minutes; a 1-hour cache keeps the fix from
    # rewriting the whole context.
    experimental:
      cacheTtl: 1h
---
