---
name: clones
description: "Rules for the Epsilab product clones (Google Calendar, Google Drive, Notion and the next ones, in the EpsilabAI GitHub organisation): every feature built tests first, and screenshots of the real product kept in the repo, compared with the clone and shown on the reports site. Load before you work in a clone repository or on a clone's page of epsilab-reports."
---

# Product clones

Part of the global rules (`AGENTS.md`); they bind as if written there. Each clone repository's
`AGENTS.md` adds its own rules, and the stricter one wins.

The clones are the `EpsilabAI/*` repositories that copy a real product, checked out in
`~/sync/code/<name>-clone`. The client follows them on the reports site, `spy4x/epsilab-reports`
(`~/sync/code/epsilab-reports`).

## Tests first, always

The client asked for it: each feature gets a full set of behaviour tests before its code. The
`tests` skill, "Tests first", applies with no spike exception.

- Before any code, write the feature's tests at every layer it has (API, MCP, web) and see each
  fail on the default branch's code. The real product's recordings are the expected results.
- The tests land in the same PR as the code, and its body shows each one failing before the
  change.

## Screenshots of the real product

The reports site shows each clone's screens next to the real product's. Keep that evidence current:

- **Keep them in the repo.** Screenshots of the real product, the clone's same screens and a
  difference image per screen are committed, with the command that makes them. Google Drive's
  `verification/ui/reference-frames/` and `verification/ui/screen-gallery/` are the model.
- **Make them.** Capture the real product only from the clone's throwaway account or test
  workspace, as the repo's `AGENTS.md` allows, never from a real one. Retake them when a screen
  changes in the product or a new screen is built in the clone.
- **Put them on the report page.** Each clone has a Screens page on the reports site
  (`screenMatch` in `src/clones.ts`). A clone without one gets one, and a new screen goes on it
  once the clone has it.

A tool for capturing or comparing that two clones can use goes in `EpsilabAI/clone-tools`.
