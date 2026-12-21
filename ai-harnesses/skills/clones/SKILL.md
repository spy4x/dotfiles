---
name: clones
description: "Load before you work in an Epsilab product clone repository (Google Calendar, Google Drive, Notion, Stripe and later ones) or on a clone's page of epsilab-reports."
---

# Product clones

Part of the global rules (`AGENTS.md`); they bind as if written there. A clone repository's own
`AGENTS.md` wins where it differs (`AGENTS.md`, "Layering").

The clones are the `EpsilabAI/*` repositories that copy a real product, checked out in
`~/sync/code/<name>-clone`.

## The shared rules

The rules every clone shares live in `EpsilabAI/clone-tools`, in `rules/AGENTS.clones.md`
(`~/sync/code/clone-tools`), so teammates and their agents read the same ones. Read that file
before you work in a clone.

- Calendar, Drive and Notion hold a copy at `tools/clone-tools/rules/AGENTS.clones.md`, made by
  clone-tools' `scripts/vendor.ts`, and their own `AGENTS.md` names that copy. A test fails when
  anyone edits it. Stripe is Matthew's: it holds no copy, and never vendor into it unless he asks.
- To change a shared rule, change it in clone-tools, then vendor it again into every clone that
  holds a copy. Name every module the clone's `tools/clone-tools/VENDORED.json` lists, since the
  script replaces the whole folder.

## Changes the client's team reviews

The client's founders review the clones for security, run their own agents in the same
repositories and delete prose that a check could replace. So in a clone and in clone-tools:

- **A risky change goes alone.** A change to `.github/`, a Dockerfile, an image, a CI or deploy
  script, how credentials are read, or what data an image or Git holds gets its own small pull
  request, never a ride with feature work, so a founder can review it in a minute. Its body has
  four parts: Risk, Fix, Compatibility, and Checks with each command run and its result. Where
  `.github/CODEOWNERS` names the founders, post a two-line summary with the link in Slack instead
  of requesting GitHub reviews, and wait for their merge.
- **Never widen what CI may do.** Add no permission, trigger, secret, network destination, or
  action or image that is not pinned to a commit or a digest. A task that needs one → ask me
  first: it changes a service that belongs to someone else (`AGENTS.md`, "Autonomy").
- **A founder's security change comes first.** "Outside authors" (`AGENTS.md`) covers a security
  pull request or finding of theirs: when to warn me, and what never to do with it. Once it merges,
  merge the default branch into your open work, and never work around what it blocks.
- **A check, not prose.** What a machine can check becomes a test or a CI check, a shared one in
  clone-tools. Add no explanation to a clone's `AGENTS.md`, a README or a code comment that a check
  or the code already gives, because the founders delete it.
- **Prove a change with a number.** A pull request that changes how closely the clone matches the
  real product gives one measured number before and after (recordings that pass, screens that
  match), never a count of commits or files. The number is evidence, not a goal: what to build is
  the shared rules' "Scope".

## Peer audits, inherited maintenance, and eval suites

When reviewing another developer's clone, maintaining an inherited codebase, or patching a shared
evaluation harness:

- **Critique failure modes, never the person.** In a peer audit (such as an ERP or finance clone),
  report concrete failure modes, missing invariants, scale bottlenecks (large files, 10k+ item
  search), malformed-seed crashes, MCP/REST drift, hardcoded test-seed shortcuts, and `file:line`
  reproductions with fix cost — zero personal adjectives about the author, and no code edits until
  the client asks for implementation after reading the audit.
- **Fix financial bugs by invariant, not whack-a-mole.** In accounting or report-heavy maintenance
  clones, enforce integer minor-unit money math, double-entry / trial-balance invariants, and
  fiscal-period / timezone boundary tests before changing calculation code, one root-cause class per
  PR with a failing test first.
- **Fix eval false negatives without weakening grades.** When patching `app-clone-eval` or shared
  graders, fix harness bugs (trial attribution, input-simulation mismatches, grading declared
  `Stub`/`Absent` rows as failures, `.git`-stripped container checks) and add deterministic backend
  scale and MCP-parity checks; never lower a real grading bar to make a clone pass.
- **Human-read `FEATURES.md` and park stable clones.** Personally read every `FEATURES.md` diff
  top-to-bottom before reporting it done, and stop churning pixel polish once the client declares a
  clone stable and ready to wrap up.

## The reports site

The client follows the clones on `spy4x/epsilab-reports` (`~/sync/code/epsilab-reports`). A
clone's Screens page there is set by `screenMatch` in `src/clones.ts`. A clone without one gets
one, and a new screen goes on it once the clone has it. Clones also track **Behaviour fidelity**
(multi-step API, MCP and UI scenarios against recorded expected results), planned on the reports
site via `behaviourMatch` in `src/clones.ts` (`contracts/goldens/behaviour.json` or journey
manifests).
