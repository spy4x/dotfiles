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
2. **Spawn the `psychologist` subagent.** Pass the person's profile, recent messages/friction,
   settled decisions never to re-ask, contract incentives (hourly vs fixed, tracker visibility),
   local call hour (sleep/fatigue risk), target call length, and the 1–2 outcomes I need. Ask it
   for:
   - stakeholder state, unspoken tests, and off-limits tripwires (at most 5 lines);
   - my top 3 predicted failure modes for _this_ call and the 2 business frames to hold;
   - 2–3 natural warm check-in openers matched to their recent week and energy;
   - If-Then responses (at most 15 words each) for pushback, spotted defects, workflow changes, or
     surprise scope;
   - a one-screen **Live Call Card** (at most 20 lines, zero PR numbers or dense tables).
3. **Save and surface.** Write the full runbook to `call-YYYY-MM-DD.md` in the client's
   communication folder (or scratch notes when no client folder exists), and print the 20-line Live
   Call Card directly in chat so I can keep it next to the video window.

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

## 3. After the call (debrief)

1. **Psychological debrief.** Spawn `psychologist` on the transcript to evaluate relationship stage,
   what landed well, and my ranked slips with concrete spoken fixes.
2. **Update records.** Log the call and update promises, answered/open questions, plan, and Slack
   or email follow-up drafts in `people/` (`people` skill) and the client's `communication/` files.
3. **Codify fixes.** Turn any repeated artifact or code slip exposed on the call into a machine
   check rather than more prose ("Rules about rules").
