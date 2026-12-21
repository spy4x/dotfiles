# Weekly content runs

The owner publishes one post, one video and one Short a week (the `weekly-content` skill). Two
unattended runs take everything but the recording off him. Preparation uses Issuemill. The cut run still uses
the older runner.

## The preparation run

The user timer fires hourly on Mondays from 07:00 to 21:00 and catches up missed fires.
[`weekly-content-prepare.sh`](../tools/weekly-content-prepare.sh) takes a nonblocking lock.
It holds new work above 40 percent user CPU pressure (`some avg60`). Missing pressure data
does not block it. It reads `<n>. <Name>, now.` from the weekly-content skill and runs in
`~/sync/code/<lowercased name>`. Exactly one named profile must match the repository in
[the account table](claude-accounts.md). Seed uses `personal`.

The engine starts a manual write run with an explicit account, Opus, medium effort, a two-hour
deadline and a $20 budget. The [brief](../tools/weekly-content-prepare.md) requests one kit,
one post and one push. The service waits up to 125 minutes. After an interruption the next
fire waits on the saved run ID. It never starts another run while the outcome is uncertain.

### Rollout

Install Issuemill with PR #1783 and its `--account` support first. The engine must run
`claude-as <account>` with that profile signed in. Check that the user service can find
Deno, jq, flock and claude-as. The engine checkout defaults to `~/apps/issuemill`.
Set `WEEKLY_CONTENT_ENGINE` to its absolute path in a local service override if necessary.
The checkout needs its configured host database wrapper, running database and push settings.
Reload user units with `systemctl --user daemon-reload` before enabling the timer. Enabling
a persistent timer can start work immediately. Reconcile this week's old marker first.

### Recovery

Use the ISO week as a prefix under `~/.local/state/weekly-content/`, for example `2026-W48`.
The bare file says `verified` only after the engine returns done, the recording page contains
that week and the matching record command, and the draft and notification receipts exist.
A notification receipt records intent, not delivery. The engine may suppress a push.

- A timestamp from the previous runner moves to `.legacy` on first fire. Check the old run,
  recording folders, Content ideas, post branches, PRs, published posts and notification history.
  Only after confirming no work remains active and no effects occurred, put the ISO week alone
  in `.cleared` beside `.legacy`. The next fire can then start safely.
- A `.run` containing `starting` means the start response was lost or ambiguous. Find the run by its
  `weekly-content-<week>` name in the engine. Restore its UUID in `.run` to resume waiting.
  If no run exists, archive the reservation only after the same checks as for a legacy marker.
- A `.slug`, `.draft`, `.notified` or existing kit for this week blocks automatic retries.
  Inspect the original work and finish only missing steps by hand. Keep the receipts. Never
  republish or resend on uncertain delivery. Leave the hold in place for the rest of the week
  if completion cannot be verified.
- A missing account sign-in or confirmed terminal failure with no work reserved can retry on the next fire,
  up to three starts per week. Inspect `.attempt`, `.failed` and `.refused` before recovery.
  Later weeks have independent state.

Setup:

```bash
systemctl --user link ~/sync/code/dotfiles/.config/systemd/user/weekly-content-prepare.service
systemctl --user link ~/sync/code/dotfiles/.config/systemd/user/weekly-content-prepare.timer
systemctl --user enable --now weekly-content-prepare.timer
```

Stop it with `systemctl --user disable --now weekly-content-prepare.timer`. A run already started
can be stopped from the engine checkout with
`sh infra/scripts/engine-db-env.sh deno task engine:run stop <id>`.

## The cut run

After the owner records, `record <slug>` moves the file to `~/recordings/<slug>/raw.mkv`. A
systemd user timer fires every 10 minutes and runs
[`tools/weekly-content-cut.sh`](../tools/weekly-content-cut.sh), which starts at most one run per
fire:

1. Looks at every `~/recordings/*/raw.mkv` and skips a folder whose name is not a slug `record`
   accepts (lowercase letters, digits and dashes), a folder that has `cut/`, and a folder with a
   marker of a cut run already started (`~/.local/state/weekly-content/cut/<slug>`). With nothing
   left, it exits at once and prints nothing.
2. Holds, without a marker, while the user CPU pressure is above 40, like the preparation run. The
   next fire retries.
3. Waits until the recording is complete: its size must stay the same for 60 seconds. A file that
   grows is skipped until a later fire, and the next folder is tried.
4. Fast-forwards `~/sync/code/seed` to `origin/main` (`git fetch`, then `git merge --ff-only`), so
   the run has the current `video:cut`. A checkout on another branch, diverged, with local changes
   the update would touch, or offline starts nothing and writes no marker: the unit fails with the
   reason, and the next fire retries.
5. Starts one `write` run through Issuemill on `personal` in `~/sync/code/seed` (`opus`, effort `medium`, deadline 3h, cap $15) with
   the brief [`tools/weekly-content-cut.md`](../tools/weekly-content-cut.md) and the recording's
   path, then writes the folder's marker.
   A refused start writes no marker, so the next fire retries.
   Several new recordings are started one per fire, in name order.

The run cuts with Seed's `deno task video:cut --no-claude`, answers the edit brief itself, runs the
`talking-video` skill's checks, makes the thumbnails in `cut/` and sends one push,
`Cut ready: <slug>`, with the paths of the long cut, the Short and the thumbnails. It sends no
reminders. To cut a recording again, delete its `cut/` folder and its marker.

A timer, not a path unit on `~/recordings/*/raw.mkv`: systemd starts a path unit's service again
the moment it ends while the glob still matches, which is always once a recording exists, so the
service hits its start rate limit within a second and the path unit fails.

Setup:

```bash
systemctl --user link ~/sync/code/dotfiles/.config/systemd/user/weekly-content-cut.service
systemctl --user link ~/sync/code/dotfiles/.config/systemd/user/weekly-content-cut.timer
systemctl --user enable --now weekly-content-cut.timer
```

Before enabling it, mark the recordings that were cut by hand, or have no `cut/` and should not be
cut, so the first fire does not start a run for them:
`mkdir -p ~/.local/state/weekly-content/cut && touch ~/.local/state/weekly-content/cut/<slug>`.

Stop it with `systemctl --user disable --now weekly-content-cut.timer`. A run already started stops
from the engine checkout with `sh infra/scripts/engine-db-env.sh deno task engine:run stop <id>`.
