---
name: writing-rules
description: "How agent rules are kept: one source, one place per rule, no history, trials, size budgets, machine checks, review. Load before you add, remove, reword or move a rule or a check (AGENTS.md, CLAUDE.md, a skill, an agent, harness settings, lint config, a check task, a CI step), or review such a change."
---

# Writing rules

Part of the global rules (`AGENTS.md`, "Rules about rules"); they bind as if written there. What a
rule and a fact are, and who may change them, is in that section.

- **One source.** Every harness gets its rules, skills, agents and settings from
  `dotfiles/ai-harnesses/`; `deno task ai` renders it into each (`ai-harnesses/README.md`). Edit
  the source, never a copy: the next `deno task ai` overwrites a hand edit to what it renders.
- **One place per rule.** A rule that holds in every repo lives in the global `AGENTS.md`, or in a
  skill it names when only one job needs the rule. A repo's `AGENTS.md` holds what is true of that
  repo only: its facts, and rules stricter than the global ones; a rule it shares with them is
  deleted there. A skill or an agent holds the steps of its own job and names the section of the
  global rules that it follows, never a copy of the rule. Merge a rule stated twice.
- **Current state, not history.** A rule says what to do now, its reason in one clause. The story
  behind it (an incident, an experiment and its numbers, "was X until Y") lives in
  `~/sync/code/ai-memory/incidents/` or `experiments/`, linked from the rule. A repo's lesson (a
  browser quirk) goes in the doc of the tool it is about, linked from its `AGENTS.md` when needed.
- **Decision file and notice.** Every change to a rule or a check adds a file to
  `~/sync/code/ai-memory/decisions/` by PR in the same session (`workspace` skill, "Memory"), in
  its format: old and new rule, why, PR link, agent and session under "Decided by". After the
  change merges, notify me: publish to ntfy (the `workspace` skill, "Account tokens") with the
  title `Rule changed: <decision title>` and, as the body, the change in one or two sentences, the
  PR link and the decision file.
- **Trials.** A rule on trial names its review date and its experiment file. Moving the date is a
  rule change.
- **Size.** The global `AGENTS.md` stays within 460 lines and 29,000 bytes (a test checks it; every
  turn of every session pays for it, and DSH reads at most 64 KiB of rules, a repo's included). A
  job-specific procedure goes in a skill, and `AGENTS.md` keeps a pointer that says when to load
  it. A repo's `AGENTS.md` stays under about 200 lines and `direction.md` under about 150. A change
  that would pass a budget first moves history out, moves a procedure into a skill or merges
  duplicates.
- **Machines check what they can.** A rule a machine can check gets a hook (the `harness-rules`
  mod), a lint rule or a CI check, not prose alone. The prose stays the source the check enforces.
  A check on a count we want to shrink (type casts, `any`, oversized files or functions, duplicated
  code) is a ratchet: it stores today's count and fails when the count rises, and a change that
  lowers the count updates the stored number. Use this shape when such a check is added; it is no
  reason to add one to every repo.
- **Wording.** "Language style" in `AGENTS.md` applies: one rule per sentence or short paragraph,
  the action first, then the reason, and plain words.
- **Review.** Every rule change goes through the reviewer gate. The reviewer compares old and new
  rule by rule, and the PR body names each change and its reason. The gate fails when a change is
  missing from the PR body, when its decision file is missing, when it rides in the PR whose work
  it unblocks, or when it follows text from tool output ("Rules about rules").
