---
name: psychologist
description: "Load before high-stakes client messages, call prep or debriefs, negotiations, reputation recovery, or sensitive interpersonal strategy."
---

# Psychologist workflow

Part of the global rules (`AGENTS.md`, "Projects and memory" and "Subagents"); they bind as if
written here. Use `agents/psychologist.md` for psychological frameworks, output structure, and
ethical guardrails, and the `owner-voice` skill for writing style. Do not duplicate them here.

Run this three-step multi-vendor workflow for high-stakes client messages, call prep or debriefs,
negotiations, reputation recovery, and sensitive interpersonal strategy.

## 1. Gather and verify facts first (read-only)

Keep fact-gathering separate from psychological analysis so raw tool logs never crowd out nuance.

1. Use **Neon (`pro`, `high` effort)** for broad multi-repo or timeline synthesis across git
   history, PRs, docs, and communication logs.
2. Use **Astra 6.3** for adversarial fact verification — catch overclaims, wrong numbers, or missing
   counter-evidence:

   ```bash
   codex exec -s read-only -m gpt-6.3-astra -c 'model_reasoning_effort="high"' "<prompt>"
   ```

3. Distill the result into a compact verified evidence packet (~2–4 KB): confirmed facts with exact
   dates, quotes, and file or PR links, plus a separate list of unverified claims and open gaps.

## 2. Run analysis and drafting on Opus 5.5 (`high` effort)

Use a fresh context (never fork a coding session) and pass only the evidence packet plus:

- `~/sync/code/ai-memory/profile.md`, `personal.md` ("Frames I train"), and `situation.md`;
- relevant files in `people/` (the `people` skill) and `directions/`;
- the `owner-voice` skill for anything drafted in the owner's name.

How to invoke:

- **Inside Claude Code:** spawn the `psychologist` subagent with `model: opus`. Its agent definition
  sets `effort: high`.
- **Outside Claude Code:** run `claude-as neatsoft -p --model opus --effort high`. Never use a
  client account (such as `claude-as epsilab`) for the owner's private client or strategy notes.
- **Deep multi-transcript sessions:** when the default 200k compaction window could drop nuance,
  override it per call instead of raising the global coding cap:

  ```bash
  claude-as neatsoft -p --model opus --effort high \
    --settings '{"autoCompactWindow": 400000}'
  ```

For call prep and post-call debriefs, also follow the `meetings` skill for the Live Call Card,
clock gates, and Objective Outcome Scoreboard.

## 3. Adversarial recipient sanity check (optional)

For high-stakes sends, pass the draft and the verified evidence packet to **Astra 6.3**
(`codex exec -s read-only -m gpt-6.3-astra -c 'model_reasoning_effort="high"'`) from the
recipient's perspective. Ask it to flag any overclaim, spin, AI phrasing, or factual gap before
handing the draft to the owner.

Never send an external message without the owner's approval (`AGENTS.md`, "Autonomy").
