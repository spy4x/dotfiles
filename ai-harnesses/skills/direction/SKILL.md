---
name: direction
description: "The direction files per product and per client in ai-memory: how a session finds and follows its own, their privacy, who may edit them, and the review that files what a project lacks against its direction. Load before you write or change a direction file, before you review a product or a client against its direction, and before work for a product or client in a session whose first message shows no direction for it."
---

# Direction

Part of the global rules (`AGENTS.md`, "Direction"); they bind as if written there.

## The files

`~/sync/code/ai-memory/directions/` holds one file per product, and `directions/clients/` one per
client. Each names its repositories in a `repos:` line and says where that product or client is
going: the goal, target states in priority order, how to act, and what not to do. The format and
its size limit are in that folder's `README.md`.

- **Finding yours.** Claude Code puts the file that names the session's repository into the first
  message, or the list of files when none does (the `harness-rules` mod). In another harness, or
  when the task concerns a project the session is not in, read it before you start:
  `git -C ~/sync/code/ai-memory show origin/main:directions/<file>`.
- **Layering.** A project direction narrows `direction.md` and adds to it. Where the two disagree,
  or a rule and a direction do, ask me.
- **Strategy only.** It holds no state, plan or history: those live where the file links to. Read
  what it links before you act on a target.
- **Private.** Never quote or retell a direction file outside the chat with me and `ai-memory`: not
  in a commit, PR, issue, comment, code, report page or message. The repositories it names are
  public or a client's. An issue or PR that comes from it states only the work.
- **Editing.** I edit these files myself, straight on `main`. An agent changes one only after I
  approve the change in chat, by pull request (`workspace` skill, "Memory"). A line you find met,
  contradicted by what happens, or impossible to check → tell me, with the wording you propose.

## The review

Asked to review a product or a client against its direction, or run as its scheduled review:

1. **Read** the file and what it links to. For each target, in the file's order, find what exists:
   the repository, the live site, the open and closed issues.
2. **Check, never guess.** A target that no page, count, command or file can settle gets no issue:
   propose a wording to me that one can settle.
3. **Search and group** each gap by the `issues` skill, "Filing issues", steps 3 and 4. One issue is
   one piece of work for one implementer: an article with its languages as a checklist, never an
   issue per language.
4. **File** at most ten issues a run, the highest targets first, and say how many gaps remain. Each
   starts, after the marker, with `From the owner's direction, <date>`, which counts as asked for
   (`issues` skill, "Picking work yourself"). It gets `p3-medium` unless the file gives its target
   a priority.
5. **A client's direction.** File a build gap in the client's repository only when the direction
   file says issues are filed there. Anything about the relationship (an unanswered message, a
   promise running late, a risk to the contract) goes to me alone.
6. **Report** to me through ntfy (`workspace` skill, "Account tokens") with the title
   `Direction review: <name>`: how many issues were filed and a link that lists them, the gaps
   left, and the lines to reword or drop.
