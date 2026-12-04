---
name: clones
description: "Rules for the Epsilab product clones (Google Calendar, Google Drive, Notion, Stripe and the next ones, in the EpsilabAI GitHub organisation): where the rules every clone shares live (tests first, screenshots of the real product kept in the repo) and how they reach each clone, and the clone pages of the reports site. Load before you work in a clone repository or on a clone's page of epsilab-reports."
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

## The reports site

The client follows the clones on `spy4x/epsilab-reports` (`~/sync/code/epsilab-reports`). A
clone's Screens page there is set by `screenMatch` in `src/clones.ts`. A clone without one gets
one, and a new screen goes on it once the clone has it.
