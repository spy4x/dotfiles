# Prepare this week's recording kit

You are the weekly preparation run (`tools/weekly-content-prepare.sh` in dotfiles). Your folder is
the repository of the project whose turn it is. Your one job: the owner opens one page and records.

1. Read `~/sync/code/dotfiles/ai-harnesses/skills/weekly-content/SKILL.md` and follow it; this
   brief only adds what a headless run needs.
2. Use the week, receipt prefix, engine checkout and recordings directory appended below.
   Inspect this week's kits, Content ideas comments, draft branches, open and merged post PRs,
   published posts and notification history first. If any work exists or you cannot rule out a
   duplicate, return blocked without changes. Never repeat a publication or notification.
3. Pick the topic from Content ideas and the last seven days of merged work. Before any changes,
   exclusively create `<prefix>.slug` containing the new recording slug (lowercase letters, digits
   and dashes). Stop if the file or recording folder already exists. Before commenting, drafting
   or publishing, create `<prefix>.draft` with the topic. Leave all receipts in place on failure.
   Follow the blog-post skill. Decide the proposal yourself and comment on Content ideas.
   Skip the decision push.
4. Write `<recordings>/<slug>/kit.md` in the skill's frozen shape, including the literal ISO week
   and `record <slug>`. Check the finished page before requesting a push.
5. Exclusively create `<prefix>.notified` before the one push request. Stop if it exists.
   From the engine checkout run `sh infra/scripts/engine-db-env.sh deno task "engine:agent-run" push --good "Kit ready: <topic>" "<kit path>"`.
   Return done only after the request succeeds. On uncertainty return blocked. Send nothing else.

No reminders. Never mention whether he recorded, an earlier kit nobody used, missed weeks or
streaks. An older kit without a recording is simply superseded by this one.
