---
name: meetings
description: "Load before preparing for, running, or debriefing a client, partner, or hiring call or meeting."
---

# Meetings and calls

Part of the global rules (`AGENTS.md`, "Projects and memory"); they bind as if written there.

## 1. Before the call (prep + `psychologist`)

1. **Gather technical and personal context.** Read the person's file in
   `~/sync/code/ai-memory/people/` (the `people` skill), any client or product file in
   `~/sync/code/ai-memory/directions/`, the communication log, open promises and unanswered
   questions (`~/sync/code/upwork-guide/docs/clients/<client>/communication/` when it exists),
   `~/sync/code/ai-memory/profile.md`, and `~/sync/code/ai-memory/personal.md` ("Frames I train").
   Verify recent PRs, metrics, and any file on `main` likely to appear on screen.
2. **Run the `psychologist` workflow** (follow the `psychologist` skill: verified evidence packet
   from step 1, then Opus `high` on the owner's account). Include recent messages/friction, settled
   decisions never to re-ask, contract incentives (hourly vs fixed, tracker visibility), local call
   hour (sleep/fatigue risk), target call length, and the 1–2 outcomes I need inside the evidence
   packet. Ask it for:
   - stakeholder state, unspoken tests, and off-limits tripwires (at most 5 lines);
   - my top 3 predicted failure modes for _this_ call and the 2 business frames to hold;
   - 2–3 natural warm check-in openers matched to their recent week and energy;
   - If-Then responses (at most 15 words each) for pushback, spotted defects, workflow changes, or
     surprise scope;
   - a one-screen **Live Call Card** (at most 20 lines, zero PR numbers or dense tables).
3. **Save and surface.** Update the owner's draft in place or use `call-prep-YYYY-MM-DD.md` in
   the client's communication folder (scratch notes without one). Check the call date and both
   time zones. Put the Live Call Card first, directly below the title. Give each timed cue a
   short line I can say aloud and a Markdown link to its detail. End every detail section with
   [Back to the live call card](#live-call-card). Use unique headings and check every jump in
   both directions. Print the card in chat so I can keep it next to the video window.

## 2. Pre-call readiness, bedtime, and time-watch reminder

Always remind me in chat before the call to watch my sleep window, the clock, and these gates:

- **T-9h bedtime reminder:** Whenever preparing for an upcoming morning or scheduled meeting,
  compute `call_start - 9 hours` in my local time, explicitly remind me in chat to go to bed 9
  hours before the call, and (when prepping the day before) schedule or offer an `ntfy` bedtime
  reminder 30 minutes before that `T-9h` cutoff.
- **T-15m physical & file check:** Never join an early call sleepy — take 5–10 minutes to wake up
  physically, start a visible countdown timer beside the camera, and personally skim every spec or
  doc (`FEATURES.md`, README, open PRs) on `main` that could be screen-shared. Never discuss or
  ship uninspected AI-generated prose.
- **Three clock gates:**
  - `T+01:00`: end small talk and pivot cleanly into the spoken headline.
  - `Deflection stop`: if they hedge on a guarded detail, drop it immediately with zero follow-ups.
  - `T-02:00`: call the clock yourself before the cap (_"We're two minutes from 15 — wrap here, or
    take five more for [topic]?"_) so I keep time ownership even when they extend.
- **Live discipline:**
  - **No JADE** (justify, argue, defend, explain) on a workflow directive or a spotted issue: own
    it in one sentence, state the self-verified fix, never ask them to re-review routine cleanup,
    and stop talking.
  - **Never volunteer unused AI quota or spare hours** on an hourly contract; frame capacity around
    milestone wrap-up and priority order.
  - **Peer code audits:** when reviewing another developer's code, critique failure modes, test
    gaps, and architecture with zero adjectives about the person.

## 3. After the call (automatic full debrief)

Whenever I ask to evaluate how a call went or share a transcript, run the full debrief
automatically without waiting for me to repeat these steps:

1. **Outcome-first psychological debrief (`psychologist`).** Run the `psychologist` workflow on the
   verified evidence packet (including recent messages) and transcript plus relationship context
   (`~/sync/code/ai-memory/people/`, `~/sync/code/ai-memory/directions/`, `profile.md`,
   `personal.md`). Require the debrief to:
   - **Lead with the Objective Outcome Scoreboard** — what the other person actually _did_ or
     granted (revealed behavior, scope/trust signals, wins) before listing any slips, so
     concentrated critique never creates an availability illusion or "everything is bad" spiral.
   - **Evaluate relationship stage and perception** of my work or standing.
   - **Rank real execution slips honestly** with concrete spoken fixes (separating fixable system,
     sleep, or preflight bugs from personal/identity verdicts), and explicitly reality-test any
     verbal stumble against how much it actually mattered to the other person.
   - **Guard against overthinking and spiraling** with a warm, grounded recalibration whenever the
     debrief surfaces heavy self-criticism or multiple slips.
2. **Technical and commitment review.** Extract every technical priority, gap, bug, promise, and
   unanswered question from the transcript, give candid technical feedback, and outline the next
   plan.
3. **Update records and follow-up drafts.** Log the call in `people/` (`people` skill) and the
   client's `communication/` files (`call-YYYY-MM-DD.md`, `raw/`, `promises-and-questions.md`,
   `plan.md`, `drafts.md`), and present ready-to-send follow-up messages in the recommended send
   order.
4. **Codify durable improvements.** Turn any repeated artifact or code slip exposed on the call into
   a machine check rather than more prose whenever a machine can check it, and propose or implement
   reusable global/project rule or skill updates for the rest ("Rules about rules").
