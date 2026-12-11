---
name: people
description: "Load when I mention someone from my life by name or role (family, a friend, a client, a colleague, a landlord), ask for advice about a person, or want help writing to one."
---

# People

Every person in my life has one file in `~/sync/code/ai-memory/people/`. Its `README.md` owns the
layout, the file names, the file shape and the index; follow it, never a copy here.

## Read

- Before advice about a person or a message to them, read their file from the index in
  `people/README.md`. For someone in my personal life, also read `personal.md`, as the
  `owner-voice` skill says.
- Use what the file says instead of asking me again.

## Write

Keep the file current during the chat, not only at its end, so nothing is lost if the session
stops.

- **What:** facts that will still matter next time (age, health, where they live, family, work,
  preferences, how they react, how to talk with them) and a dated log line for each notable
  conversation, message or event. A drafted message I send goes in the log quoted in its original
  language. Skip small talk and anything that matters only today.
- **Where:** the person's file; no file yet → create it in the folder and with the name that
  `people/README.md` gives, and add it to the index. A fact about the person found in another
  ai-memory file moves into theirs, and that file links it instead.
- **How:** in the main checkout `~/sync/code/ai-memory`, on `main`: `git pull --ff-only`, edit,
  `git add -- people/` (a new file is otherwise left out), then
  `git commit -m "docs(people): <what changed>" -- people/` and `git push`. A rejected push →
  `git pull --rebase --autostash` and push again. Commit only `people/`,
  never other changes found in the checkout. This direct commit is an exception that the
  repository's `README.md`, "Rules", names; a change to `people/README.md` itself goes by pull
  request.
- **Tell me** in one line what you saved and where. I correct it in chat; a correction replaces
  the wrong fact.

Never write a password, a document number or a bank detail into a person's file.
