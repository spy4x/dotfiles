---
name: issues
description: "Load before you pick work yourself, file, label or comment on a GitHub issue, and before the final report of a session that noticed anything outside its task."
---

# Issues

Part of the global rules (`AGENTS.md`, "Issues"); they bind as if written there.

## Picking work yourself

A wave or "work through the backlog" → the `wave` skill. Any open issue is yours to take, highest
priority first down to `p5-someday`, unless it carries `manual` (blocked on me or another person) or
`needs-decision` (waits on my answer): skip those until I remove the label. One limit comes before
priority:

A repo with an open milestone → the candidates are the issues in it (several open: the one due
first; none left to take there → the next, then the backlog), whatever their priority label, plus
any `p1-critical` or `p1-tooling` issue, plus, in `spy4x/dotfiles`, any `p2-high` tooling polish.
Nothing else is picked. An issue I asked for goes into the milestone it belongs to. Never put an
agent's own issue that does not count as asked for (below), or one at `p4-low` or `p5-someday`, into
a milestone.

An issue counts as asked for when its line after the marker is `Asked for by the owner, <date>`
or `From the owner's direction, <date>` (the `direction` skill, "The review"), when a comment of
mine without the marker says to build it, or when its priority was raised after filing (agents
never raise one, the library exception and an obstacle aside; an agent's raise to `p1-tooling` is
no sign that I asked).

The labels that gate work are mine. Never raise an issue's priority, never remove `manual` or
`needs-decision`, and never remove `p4-low` or `p5-someday` except to raise an obstacle ("Obstacles"
below). One exception: ringmaster removes `needs-decision` when it posts an answer I gave on its
dashboard, because that answer is mine. Your only label changes on an existing issue are adding
`manual`, `needs-decision` or a missing type label, and the `in-progress` claim (the `git-flow`
skill). An open issue you find blocked on me or another person, with neither label, gets the one
"Filing issues" below would give it. Library exception to this paragraph: a library issue an app
needs is built now in the app's wave, or put at `p2-high` in the library's nearest milestone.

Priority labels, six levels:

- `p1-critical`: urgent tasks and critical bugs.
- `p1-tooling`: an obstacle ("Obstacles" below). Taken right after `p1-critical`, in every repo.
- `p2-high`: work a project or consumer app needs, and tooling polish in `spy4x/dotfiles` (the
  tools, skills, hooks and settings agents work with) that removes no obstacle.
- `p3-medium`: the default. An issue with no priority label is `p3-medium`.
- `p4-low`: small or rare work. Taken after every `p3-medium` issue.
- `p5-someday`: ideas and nice-to-haves. Taken last.

Effort labels estimate the work to complete an issue, including tests and review.

- `effort-low`: a small, quick change.
- `effort-medium`: a moderate change. Treat a missing effort label as `effort-medium`.
- `effort-high`: a large change to the architecture or several connected parts.

A backlog with no issue left to take is done: report it and stop.

## Filing issues

This section and "Features" below say what an agent may file without asking. You file issues
yourself; never hand me a list of proposed issues to choose from. Something you notice outside your
task (a bug, a test gap, a reviewer's side note) is a claim, not an issue yet. File only in
`spy4x/*` repositories, and in a client's when its direction file says so (the `direction` skill);
comment only on issues `spy4x` authored. Anything about another repository goes in your report.
Before the final report:

1. **Verify.** Find the code and say how it is reached: the ordinary action (something a normal user
   or a consumer app does on a normal day, with normal input), the deliberate attack, or the report.
   Drop what is false or already fixed.
2. **Give it a priority.** Every finding that survived step 1 is filed, grouped as step 4 says,
   because a finding left in a report is lost. Only a finding about a repository outside `spy4x/*`
   stays in the report. The priority sets the order a wave builds it in:
   - `p3-medium`, or higher only for a security or data-loss hole, the library exception or the
     tooling case below:
     - a security hole that someone other than the data's owner can trigger on purpose, however
       unusual the input;
     - data loss that the ordinary action reaches, or that happens under a condition the code
       exists to survive (a retry, a dropped connection, a crash between two writes);
     - a bug that the ordinary action hits, or that I or a person outside reported (a reviewer, an
       audit or another agent is not a report);
     - a gap that stops a lane running now: name the issue it blocks. It is the smallest change
       that unblocks it. A library gap an app needs: the library exception;
     - a small fix to what a person sees or reads (contrast, spacing, a wording, a wrong doc line).
   - `p1-tooling`: an obstacle ("Obstacles" below), in any `spy4x/*` repository.
   - `p2-high`: tooling polish in `spy4x/dotfiles` that removes no obstacle.
   - `p4-low`, taken after every `p3-medium` issue: everything else that is true, such as a
     failure that needs unusual input, rare timing or two faults at once, a missing test, a refactor
     or a nicer name.

   Name what is at stake, or it is none of the `p3-medium` kinds. A security hole lets someone read
   or change data that is not theirs, act as another user, get in without credentials, run code, or
   take the service down for others. Data loss destroys or corrupts stored data beyond recovery. A
   bug is behaviour that differs from what the code, its docs or its issue say it does; something
   the product never did is a feature. A wrong display, a rejected input or a crash that harms only
   the person who caused it is a bug at most.

   Never add to a `Parked:` issue; the ones that exist stay as they are.
3. **Search the open issues.** One that covers it → file nothing new; comment there only when you
   add a case or a file it does not name. Add to an existing issue in a comment, never by editing
   its body.
4. **Group.** Findings that belong together go in one large issue, never one issue each: I don't
   want hundreds of small ones. An issue is one piece of work for one implementer and one review, in
   the "Issues and reports" shape; items of the same priority that touch the same files or the same
   behaviour share it, and nothing else rides along. It takes that priority. Small fixes are grouped
   by kind: five contrast fixes on five screens are one issue, "fix contrast".

Give each new issue one priority label, one effort label and a type label. Add `needs-decision`
when it waits on an answer only I may give (the "Ask only when" list in `AGENTS.md`; a choice you
decide yourself never gets it). Add `manual` for any other block on me or another person, such as
an action of mine, a client's reply, someone's access or review. Type labels are the usual
open-source ones (`bug`, `enhancement`, `documentation`, `refactoring`…); a type `spy4x/dotfiles`
lacks is added there first. A repo without these labels → create them first, copying names, colours
and descriptions from `spy4x/dotfiles`.

An issue that must not start before a date carries the line `Not before: YYYY-MM-DD` (UTC) on its
own line in the body, because the ringmaster queue holds an issue only on that line and dispatches
one whose date sits in a sentence.

## Obstacles

The global rule is "Self-improving tools". An obstacle is anything that slows, weakens or blocks
building, or wastes time, compute, AI tokens or my attention: a flaky or slow test, a slow CI step,
a missing helper, a misleading doc or brief, a step agents repeat by hand, a homelab or dev-infra
fault, a bug in Seed or a shared library that costs an app time.

- **Fix it now** when it is small: about 30 minutes, in a repository you already work in. It gets
  its own branch and PR, never a ride in the PR at hand, and the full reviewer gate.
- **Else file it** at `p1-tooling` plus a type label. One already filed lower → replace its
  priority label with `p1-tooling` and comment why; this is the one priority you may raise, even
  from `p4-low` or `p5-someday`.
- A subagent does neither: it puts the obstacle in its report, and its lead fixes or files it.
- A background run (ringmaster) files it and stays on its own issue; the queue takes `p1-tooling`
  issues first, and the daily digest lists the open ones.
- **A flaky test** is filed only when it still fails, because an earlier change may have cured it.
  Run `git fetch -q origin`, because a stale default branch hides the newest fix. Find the newest
  commit on that branch that changed the test's file:
  `git log -1 --format=%H origin/main -- <file>`. For each pipeline where the test failed, run
  `git fetch -q origin <pipeline commit>`, then
  `git merge-base --is-ancestor <newest> <pipeline commit>`.
  Exit 0 means the commit contains the change, exit 1 means it does not, and any other exit is an
  error to resolve before you decide. No pipeline with exit 0 → file nothing. The issue links a
  pipeline with exit 0. Compare commits, never dates: a pipeline that starts after a fix can still
  test a branch without it.

A product bug that users hit is no obstacle: it keeps its priority from "Filing issues".

## Features

File a feature, component, export, option, package or integration that makes sense for the product
even if nobody asked for it, at `p4-low` or `p5-someday` and without `manual`. It is built in its
turn, after every issue above it ("Picking work yourself"); I raise or milestone the ones I want
sooner. When I ask for work in chat, feature or not, the session I asked writes the issue, and its
first lines after the marker are `Asked for by the owner, <date>` and my sentence, quoted. Never add
that line to an existing issue; a subagent never writes it.
