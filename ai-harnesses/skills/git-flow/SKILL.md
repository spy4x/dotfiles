---
name: git-flow
description: "Load before you create a worktree, start on an issue, spawn a reviewer or act on its verdict, merge, change branch protection, tag or publish, and right after a merge."
---

# Git Flow

Part of the global rules (`AGENTS.md`, "Git Flow"); they bind as if written there.

## Creating a worktree

```bash
MAIN=$(realpath "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")")
WT="$(dirname "$MAIN")/worktrees/$(basename "$MAIN")/<type>/<slug>"
git fetch -q origin && mkdir -p "$(dirname "$WT")"
git worktree add --no-track -b <type>/<slug> "$WT" origin/main
```

`--no-track` keeps the new branch from tracking `origin/main`: with that upstream and
`push.default=upstream`, a bare `git push` goes to `main`. Never set `push.default`; push with
`ship.sh pr` or `git push origin HEAD`.

Interactive foreground sessions branch as `now/<slug>` instead of `<type>/<slug>`, so their pull
requests match the reserved `!lane=now/` Woodpecker CI lanes instead of waiting behind background
work. Background leads and general waves stay on `<type>/<slug>`.

### Env setup

Repos with `.env.age`, from inside the worktree:

```bash
deno run --allow-read --allow-write --allow-run=git ~/sync/code/dotfiles/tools/env-key-copy.ts
deno task env:decrypt
```

It copies the age key from the main checkout without printing it or naming `.age/` on the command
line (a plain `cp` is refused by `permissions.deny`). Idempotent. Repos with `post-checkout` hooks
auto-decrypt once the key is in place (check repo-local `AGENTS.md`).

Never copy a decrypted env file between checkouts or worktrees: decrypt fresh in each.

### Pre-push hook

A repository whose manifest has a `hooks:install` task → run `deno task hooks:install` in the new
worktree; it is idempotent. Its `pre-push` hook refuses a push while `deno task check` is red, so
CI never spends a slot finding what the local check finds. Never push with `--no-verify`: fix the
check instead (spy4x/issuemill#287).

## Claim an issue

Claim an issue before working on it, so no two agents build it at once: add the `in-progress` label,
push an empty commit, open the PR with `Closes #<n>`, and comment on the issue `Working on it in <PR
link>. My session id is <id>.` (`$CLAUDE_CODE_HOST_SESSION_ID`, else `$AGENT_RUN_ID` in a headless
run, else `$CLAUDE_CODE_SESSION_ID`; a wave's lead posts its own). An issue labelled `in-progress`
or claimed by an open PR is taken; to work next to it, message that session (`SendMessage`). Work
dropped → remove the label.

## Reviewer gate

Prefer a cross-vendor reviewer (for example, Claude or Codex reviewing a Gemini diff, or Gemini or
Codex reviewing a Claude diff) whenever a second provider is signed in and allowed for that
repository's account (`ai-memory/experiments/agy-vs-claude/`): same-family reviewers share blind
spots and favour their own family's style. Never cross personal and client accounts to do so.

Every decision the done-when names that a test guards needs one `Mutation:` line in the PR body; a
decision no test guards needs none. A missing one goes back to the implementer before any reviewer
is spent. Whether a change needs a security review is
decided when the work is requested, in its design (`start-task`) or its lane brief (`wave`): it does
when it touches sign-in, sessions, roles or permissions, tenant boundaries, secrets, crypto,
billing, payments, webhooks, uploads, raw SQL, dynamic imports or what a host exposes. The reviewer
brief then says so, and the same reviewer does the security review in the same pass (its step 6);
it is never recommended on to me. `needs-fix` → the fix goes back to the author with the cause the
verdict names, and the same reviewer re-reviews it (`SendMessage`: it keeps its findings, and its
cache lasts an hour); a new PR or a rework of most of the diff → a fresh reviewer. At most three
`needs-fix` verdicts per PR. A wording fix, or one of about ten lines or fewer, you apply yourself
from the first round: show the test red then green, and have the same reviewer confirm. After the
third verdict, do that if about ten lines remain; otherwise leave the PR open with a comment on what
is left, and move on. After a second `needs-fix` that names a behaviour defect, the `wave` skill
says when and how to escalate that fix round. Never count rejections in a summary, PR body or issue.
A PR body or issue says what the review found and what changed. Gate failed, or a revert can't undo
it → leave the PR open and say so. Gate passed → comment on the PR once per passed head,
starting with `<!-- agent -->`, with `Reviewer gate passed on <full head commit>.` and
`<!-- gate-passed <full head commit> -->`, so the background lead merges it on green even after
your session ends.

A reviewer rejects only for a bug, a security or data-loss risk, a false claim, a failing required
check, or code these rules forbid outright (the `reviewer` agent lists which). Its other findings
(another risk, a missing test, a nit, a question) come under **Not blocking** and never block the
PR; neither does a rare case, listed under **Rare cases, not blocking**, nor a finding about code
the diff did not change, listed under **Outside this diff**. The lead files all three lists by the
`issues` skill, "Filing issues", and answers the questions. This bar's baseline is in
`ai-memory/experiments/reviewer-value/`.

What the `design-reviewer` checks, and how its verdicts count: the `design` skill, "Design gate".

## Merge

`[WIP]` stays in the title until the reviewer gate has passed on the head commit, and the lead
removes it as the last act before the merge. In a repository whose Woodpecker files check the
title for `[WIP]` (as Seed's do), a push while `[WIP]` is on runs only the light pipeline, and
removing it starts the pull request's one full CI run. In a repository without that check, every
push runs the full pipeline and the title edit starts nothing. In either case, when the head's
last run was cancelled or skipped, restart it once the title is clean (`tools/woodpecker-api.sh`,
`POST repos/<id>/pipelines/<n>`). In a repository with that check, every push after `[WIP]` is
gone (a fix or a merge of `origin/main`) goes out with `[WIP]` back on the title (`ship.sh pr`
does this itself); remove it again once the reviewer gate passes on the new head. A push without it
starts a full run, and the body edit after it starts a second one (spy4x/issuemill#1527).

Before every merge, run `~/sync/code/dotfiles/tools/pr-is-mine.sh <owner>/<repo> <n> <worktree>`.
It passes only for a PR from this repository (not a fork), on the lane's branch, whose head is the
worktree's HEAD, so an outsider's look-alike PR fails it (#435), and whose Woodpecker checks on
that head all come from one pipeline, so it merges on one pipeline's whole run, never a mix of
two (spy4x/pursekin#388). In Claude Code the
`harness-rules` mod's `gh` refuses a merge without that record for the current head.
Take `<n>` from your own PR-creation output (`ship.sh pr` or `gh api …/pulls`), which the claim
comment names; never find a PR by searching for the issue, `Closes #<n>` or a matching diff. A head
that moves after the check → run it again. A REST merge passes the head as `-f sha=<head>`.

One feature → `gh pr merge <n> --repo <owner>/<repo> --squash --delete-branch`; independent
commits → the same with `--rebase`. Always pass `--repo`: without it, gh tries to delete the local
branch, fails while its worktree exists, and skips the remote delete.

The default branch of every public repo with CI is protected, admins included: a merge needs the
Woodpecker pull-request check green, and nothing pushes to it directly or force-pushes. A branch
need not be up to date with it, so a slow pipeline never falls behind; the push pipeline on the
default branch tests each merge. A conflict → merge the default branch in (a merge commit, never a
rebase or force-push). A blocked merge → wait with
`~/sync/code/dotfiles/tools/ci-wait.sh <owner>/<repo> <n>` (REST, 9 minutes, so run it in the
foreground with the Bash timeout at 600000); red → fix
it; still pending after that (a pipeline waiting for approval) → leave the PR open and say so.
Never approve a pipeline: approving runs code on my server, so that is my action. Never pass
`--admin`, and never loosen or lift the protection, which is mine to change. Whoever adds CI to a
public repo protects its default branch the same way once its first pull-request pipeline has run.

## Releases

Releases are not questions (`AGENTS.md`, "Autonomy"). I build in public and ship often: once the
gate is green, tag, publish to the registry (JSR, npm) and deploy `main` without asking, and say so
in the report. A shared library is the exception. Release it when an app PR that is open now cannot
merge without the change (merge everything that lane needs first, then cut one release), or when the
change closes a security or data-loss hole. Anything else waits for the next such release, or for
one release by the lead as the last step of its wave or session. A subagent never releases.

A release tag points at the merged version-bump commit on the default branch, never at a branch
commit: a registry version cannot be deleted, and a tag build runs the tagged commit's own pipeline
with the publish token.

## After merge

Unless told otherwise:

1. Untracked files in the worktree → `find <path> -delete`; temp files → `shred -u`.
2. `git worktree remove`, then `git branch -D`, then delete the remote branch if `--delete-branch`
   missed it.
3. `git fetch -q --prune`, `git worktree prune`, `git branch -d` branches merged locally,
   `find <path> -delete` orphan directories, fast-forward the main checkout to `origin/main`,
   orphan sweep.
4. When the merged PR fixed a CI cause (a failing or flaky check, a runner limit, a workflow
   change or a bundle ceiling), whoever closes the issue re-runs the open pull requests that
   failed on that cause in small batches, oldest first, so the CI queue is not flooded. Update
   the branch from `origin/main` when the fix lives in repository files, or restart the pipeline
   when the fix is outside the branch; note or close stale conflicting pull requests that cannot
   update cleanly.
