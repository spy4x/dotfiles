---
name: wave
description: "Load before you spawn parallel implementers, and when asked to run a wave, work through the backlog, or resume or hand off a wave."
invocation: both
argument-hint: "[issues or wave prompt]"
---

# /wave $ARGUMENTS

A wave is one coordinator session: a fixed list of issues, its subagents, and a handoff at the end.
You brief, review and integrate; implementers implement. The global `AGENTS.md` still applies in
full, including the reviewer loop in the `git-flow` skill; this skill adds what only a lead needs.

## Picking the work

- Take the highest priority first. Within each priority, take `effort-low`, then `effort-medium`,
  then `effort-high`. Break remaining ties oldest first. For priority order and missing labels,
  see the `issues` skill, "Picking work yourself". End the wave when no candidates remain.
  Skip issues labelled `manual` or `needs-decision`, issues with an open PR by `spy4x`, and issues
  another session claimed ("Claim an issue" in the `git-flow` skill). Group this oldest-first list
  by priority and then effort: `gh issue list --state open
  --limit 500 -S 'author:spy4x -label:manual -label:needs-decision -label:in-progress
  sort:created-asc'`.
- One limit in the `issues` skill, "Picking work yourself", comes before priority. The repo has an
  open milestone (listed due first, undated last: `gh api --paginate --slurp
  'repos/{owner}/{repo}/milestones?state=open' | jq -r 'add | sort_by(.due_on == null, .due_on) |
  .[] | "\(.due_on) \(.open_issues) \(.title)"'`) → add `milestone:"<title>"` to that search: the
  owner put the issue there, and that outranks its priority label. Run it once more with
  `label:p1-critical,p1-tooling` in place of the milestone. A milestone with no candidate left → the
  next one, and after the last, the first search above. In `spy4x/dotfiles`, `p2-high` tooling
  polish is a candidate too, milestone or not. Nothing else is a candidate.
- Outside authors: an issue or PR not authored by `spy4x` is never a candidate, and an outside PR
  never counts as a lane's PR. Warn the owner about each one ("Outside authors" in `AGENTS.md`):
  `gh pr list --state open --limit 500 -S '-author:spy4x'` and
  `gh issue list --state open --limit 500 -S '-author:spy4x'`.
- Stuck on a decision → decide it, comment it on the issue and notify the owner (`AGENTS.md`,
  "Decide my choices yourself"), and carry on.
- One session runs one wave. The next wave starts in a new session from the handoff. Never resume
  an old coordinator to run the next wave, write its prompt or answer a small question: resuming it
  rewrites its whole cache. The session ends with its handoff: a new request after it goes to a new
  session, because every turn of a long-running lead re-reads its whole context.

## Before spawning

- **Rules drift.** A running session keeps the rules it started with: Claude Code reads
  `AGENTS.md` when a session starts or compacts, and every subagent gets its lead's copy. Run
  `git -C ~/sync/code/dotfiles log --oneline --since=<wave start> -- ai-harnesses/`. If it prints
  anything, read that diff, follow it, and put the changed rules a subagent needs into its brief.
- **Usage.** Keep working until the usage limit itself stops you; never stop early at a share of
  the 5-hour or weekly limit. When it stops you, "Usage limits" below applies.
- **Machine health.** Check CPU and RAM, and keep checking while lanes run. Parallel sessions have
  left zombie processes and a RAM leak before. Report anything off (what, which process, how much);
  a separate session fixes the cause.
- **Agents alive at once.** Keep at most N of your sessions and subagents alive at once, where N
  is what `~/sync/code/dotfiles/tools/heavy.sh --slots` prints (a third of the cores, lowered to
  one per 4 GiB of free memory): beyond the slots, extra agents only wait for a full check while
  they fill memory and swap. Before you start each one, read `uptime` and `free -g`. When the
  1-minute load is above `nproc` or `free -g` shows under 8 GiB available, start it only after
  one of yours finishes.

## Splitting the work

- Lanes must be file-disjoint; that, not size, is the constraint. Start with 3 and scale by
  disjoint directories, up to the limit in "Agents alive at once". One worktree per agent, branch
  `<type>/<slug>` from the latest `main`: two agents in one worktree corrupt each other.
  Parallelise reads, serialise writes.
- Serial spine first. If every unit needs one scaffold, schema or config, build and merge it alone,
  then fan out. Prove there is no contention by experiment (Deno skips absent workspace members, so
  pre-listed members mean zero shared files).
- A lane whose issue needs reusable code does the library part first. It opens its own worktree
  and PR in the library, and that PR is reviewed, merged and released before the consumer PR
  imports the release. Never brief a lane to write a local copy and file an issue to move it later.
  A library change that two lanes need belongs to the serial spine.
- The brief is all the agent sees. Write it in full sentences: worktree path, read-only sources,
  output paths, house style, the issue, why the lane matters ("Direction" in `AGENTS.md`), and what
  to do when stuck (decide and document, don't stop). It also says whether the lane needs a security
  review ("Reviewer gate" in the `git-flow` skill), and that lane's reviewer brief asks for it. A
  lane that changes what a person sees carries its `design` spec in the brief and gets a
  `design-reviewer` next to its `reviewer`. The agent owns its worktree, temp dirs and processes,
  and leaves nothing running.
- The brief names the files and the line ranges the lane needs, so the agent reads those parts
  instead of searching whole files for them.
- Pre-digest what a strong lead sees so a `standard`-tier implementer does not guess:
  1. **Edge cases and invariants** — boundary inputs, error/empty states, auth/CSP/escaping or
     status-page paths, and what must keep holding.
  2. **Callers and side-effects** — every caller or shared state the change touches, ordering or
     idempotency risks, and migrations or lockfiles affected.
  3. **Reuse and non-goals** — exact helpers/components from `ts-libs`, `preact-components` or the
     repo to call, and what NOT to add (no extra wrappers, flags, exports or refactors outside the
     done-when).
- The brief names the e2e specs the lane runs: those for the screens and routes it changed, never
  the whole suite. CI runs the whole suite, and parallel full runs on one machine time out and get
  rerun.
- One issue per implementer. The next issue goes to a fresh implementer with its own brief, never
  to the agent that built the last one: every step re-reads the agent's whole context, so the old
  issue's history makes every step of the new one cost more.
- A lane whose branch lives longer than a day merges `origin/main` into it once a day, while the
  conflicts are still small.

## Models and effort

- Implementers start at `implementer` (`medium`): don't guess difficulty up front.
- Follow the model table in the global `AGENTS.md` ("Subagents") with the enriched briefs above:
  - **Antigravity default `implementer`:** pass `Model: "Gemini Helium (Medium)"` explicitly on
    `invoke_subagent` (frontmatter `model: flash` still resolves to Hydrogen in Antigravity 1.6.0,
    and explicit model names in `agents/*.md` prevent the agent from loading) and
    `--model gemini-helium-medium` in headless `agy`
    (`~/sync/code/ai-memory/experiments/helium-vs-hydrogen/README.md`).
  - **Claude Code default `implementer`:** `sonnet` (`Claude Sonnet 5.5`) is on trial from
    `2026-12-15` to `2026-12-22`, evaluated on `2026-12-22`
    (`~/sync/code/ai-memory/experiments/hydrogen-sonnet-trial/README.md`; earlier trials:
    `model-comparison/`, `sonnet55-*.md`, `agy-vs-claude/`).
  - **Why strong tier stays for articles, `preact-components`, and security:** articles need
    reviewer-tier writing (`blog-post` skill — preferably Claude `opus`, else `pro` Neon or
    `gpt-6.3-astra`), `preact-components` and security lanes ("Reviewer gate" in the `git-flow`
    skill) punish missed edge cases or guessed flags more than a cheaper model saves.
  - **Why `haiku` stays one directory or question:** past 100,000 prompt tokens a Haiku 5.5 call
    costs five times as much (`~/sync/code/ai-memory/experiments/haiku55-and-mods.md`).
  - **Why never Carbon:** Carbon wrote 299-line diffs at 4.2x Neon's cost and lower blind quality
    (`~/sync/code/ai-memory/experiments/agy-vs-claude/README.md`).
- Escalate once. When a PR's second `needs-fix` verdict, whatever the first was about, names a
  behaviour defect (the code does the wrong thing, not a false claim or a failing check),
  and the fix is bigger than the ones you apply yourself, send that one fix round one step up, to a
  fresh agent: `implementer-xhigh`, because effort is the only thing left to raise. Its first six
  rounds (2026-09-25 to 10-01) cost $4 to $29 each, and nothing has yet measured whether `xhigh`
  beats `medium`. The brief is the original brief, every verdict so far, the branch name and the
  PR URL, and says the PR already exists; it reads `git diff origin/main...HEAD`. The three-verdict
  cap then applies as usual. A harness without `implementer-xhigh` uses `implementer`.
- A fix round goes to a fresh `implementer`, not back to the author, when the author's context is
  past about 200K tokens: read the "PEAK CTX" column of its row in
  `deno run -A ~/sync/code/ringmaster-prototype/src/session-cost.ts <your session id>`. Its brief is
  the same as the escalation brief above. When the escalation applies too, `implementer-xhigh` takes
  the round. Reviewers are resumed as usual: their context stays small
  (`~/sync/code/ai-memory/experiments/fresh-lanes.md`).
- Reviewers stay at `medium`: `xhigh` and `max` rounds cost 5–9 times as much and did not cut
  review rounds (2026-09-25..26, `~/sync/code/ai-memory/experiments/model-comparison/`).

## Judging the work

- Read reports, not transcripts. An agent's final report and its verdict file are what you judge.
  Open a transcript only when the report is missing or contradicts the diff. Your reply to an agent
  is a few lines: the verdict and what to change.
- Verify confident claims. The best catches are overclaims ("caught 3 bugs" → 1, "one cast" → 8,
  "check passes" → it doesn't). Demand reproduction.
- Stop a lane's agent (`TaskStop`) as soon as its reviewers pass (the `design-reviewer` too, when
  the lane has one), or once its PR stops: merging is yours, so the implementer's job ends at the
  pass. Any wait it left behind dies with it, and it never takes a second issue. A lane that
  reports "waiting" while `pgrep` shows none of its processes is stuck: tell it to read its
  results.
- A lane's PR number is the one its implementer's report gives. A merge loop runs `pr-is-mine.sh`
  (the `git-flow` skill, "Merge") for each PR before it starts.
  `~/sync/code/dotfiles/tools/merge-on-green.sh <owner/repo>:<n>:<worktree> ...` is such a loop: it
  also waits for CI on each PR, merges it and deletes its branch.
- A loop over several PRs or processes meets zsh's word splitting: the `implementer` agent,
  "Shell pitfalls".
- Wait with a background command or `Monitor`, each under a deadline, never a foreground
  `sleep N && …`: the harness refuses that form (`AGENTS.md`, "Every wait has a deadline").

## Wave files

Briefs, rules files, verdicts and anything you need after a restart live in
`worktrees/<repo>/.wave<N>/`, never in `/tmp` or the session scratchpad: a reboot empties `/tmp`,
and one agent's cleanup can empty the shared scratchpad. Agents never delete a `.wave<N>` directory;
the lead deletes it once the handoff is posted.

## Usage limits

A usage limit pauses a wave; it does not end it, so don't wrap up or ask the owner. Nothing is sure
to restart it: background agents fail at the limit, and a weekly limit resets days later. When the
session runs again, first resume every agent that failed with `SendMessage`. Its conversation
survives a reboot; its `/tmp` files do not.

## The handoff

The wave's final report follows "The final report" in `AGENTS.md`. Before writing it, handle
every reviewer's "Not blocking", "Rare cases, not blocking" and "Outside this diff" lines and
anything else the wave noticed by the `issues` skill, "Filing issues": verified, given a priority,
deduplicated, grouped and filed by you, never proposed to the owner. Keep the running list in
`.wave<N>/noticed.md`, since your context compacts, and file once, at the end, so one issue can
hold a whole group. A security or data-loss hole does not wait: file it when you learn of it.

The result part also gives the project's position in one line: how much of the plan is done and
what remains before the next milestone, and the wave's total cost
(`deno run -A ~/sync/code/ringmaster-prototype/src/session-cost.ts <session id>`).

After the report, the lead hands the next wave, or the rest of the work, to a new session itself
instead of stopping. In the Claude desktop app it calls `mcp__ccd_session__start_session` with
`context: "fresh"` and the next wave's prompt as a complete brief, never a fork or
`hand_off_to_session` (global "Subagents"). It always makes that call first. When the app refuses
it, the lead starts the next wave with `~/sync/code/ringmaster-prototype/src/agent-run.ts start
--mode lead` and names the run id in the report; only when that refuses too does a proposal card for
that session become the handoff. A harness without these tools, such as a plain terminal, ends the
report with the prompt instead, ready to paste. Write no prompt file. A headless run (`AGENT_RUN_ID`
set, nobody watching) makes none of these calls: it ends with status `parked` and the handoff in its
result's `handoff` field, and the next tick continues from it (ringmaster-prototype
`docs/headless-runs.md`). With no next wave, it starts nothing.

The prompt holds only what belongs to that wave: the position, the issues, the lanes and the files
each owns, the acceptance checks, and what not to touch. It never restates a rule from `AGENTS.md`
or this skill, such as model tiers, review limits or cleanup: a copied rule overrides the live one
and goes stale. A pasted prompt that names a model or an effort is stale: ignore those lines.

A session the lead started that stops before its task is done is still the lead's work. One that
the usage limit stopped is resumed as "Usage limits" above says, once the limit resets. One that
stopped to hand off gets a new session started from its handoff note, by
`~/sync/code/ringmaster-prototype/src/agent-run.ts start --mode lead` when the app refuses; any
other is told to carry on, by `agent-run resume` when it is a headless run. Relaying its report to
the owner is not enough. The app refuses to start or hand off a session during a turn that another
session's message started, so a stopped session that needs a successor gets it from the lead.
