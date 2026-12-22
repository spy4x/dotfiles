---
name: psychologist
description: "Load before daily client reports, high-stakes client messages, call prep or debriefs, negotiations, reputation recovery, or sensitive interpersonal strategy."
---

# Psychologist workflow

Part of the global rules (`AGENTS.md`, "Projects and memory" and "Subagents"); they bind as if
written here. Use `agents/psychologist.md` for psychological frameworks, output structure, and
ethical guardrails, and the `owner-voice` skill for writing style. Do not duplicate them here.

Run this three-step multi-vendor workflow for high-stakes client messages, call prep or debriefs,
negotiations, reputation recovery, and sensitive interpersonal strategy. Step 1 and Step 3 run at
`high` effort as declared exceptions in `AGENTS.md`, "Effort".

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

## 2. Run analysis and drafting on Opus 5.6 (`high` effort)

Use a fresh context (`AGENTS.md`, "Subagents" — never fork) and pass only the verified evidence
packet (plus the call transcript when running a debrief) and:

- `~/sync/code/ai-memory/profile.md`, `personal.md` ("Frames I train"), and `situation.md`;
- relevant files in `people/` (the `people` skill) and `directions/`;
- the `owner-voice` skill for anything drafted in the owner's name.

Never run private client or strategy notes on a client account (such as `claude-as epsilab`):

- **Inside Claude Code on the owner's account:** spawn the `psychologist` subagent with
  `model: opus`. Its agent definition sets `effort: high`.
- **Inside a client-account Claude Code session, or outside Claude Code:** run
  `claude-as neatsoft -p --model opus --effort high` in a separate call.
- **Deep multi-transcript sessions:** when the default 200k compaction window could drop nuance,
  override it per call instead of raising the global coding cap:

  ```bash
  claude-as neatsoft -p --model opus --effort high \
    --settings '{"autoCompactWindow": 400000}'
  ```

For call prep and post-call debriefs, also follow the `meetings` skill for the Live Call Card,
clock gates, and Objective Outcome Scoreboard.

### Daily client reports

Use the workflow above. Start from the last message actually sent and the client's latest
priority. Check the reporting window, merged changes, deployment and dated measurements
separately. Compare like-for-like counts only. Label stale evidence and leave unknowns open.

Read the client's reporting instructions and recent daily updates the owner actually sent.
Match their headings, bullet order, before-and-after notation, links and length. Use a
comparable report, not an unsent draft or a one-off reply. Never copy sign-in details.
Keep the same denominators and distinguish results on main from the live build.

Write in the owner's voice. Lead with what changed for the client,
give a concrete example and a proof link, then state what remains and the next check. Ask at
most one question, only for an unresolved decision. Keep private coaching separate. Save the
unsent draft with the client's notes and show it in chat. Sending needs explicit approval.

## 3. Adversarial recipient sanity check (optional)

For high-stakes sends, pass the draft and the verified evidence packet to **Astra 6.3**
(`codex exec -s read-only -m gpt-6.3-astra -c 'model_reasoning_effort="high"'`) from the
recipient's perspective. Ask it to flag any overclaim, spin, AI phrasing, or factual gap before
handing the draft to the owner.

Never send a client or external message drafted by this workflow without the owner's approval
(extending `AGENTS.md`, "Autonomy", on messaging customers).
