# Weekly content runs

The owner publishes one post, one video and one Short a week (the `weekly-content` skill). Two
unattended runs take everything but the recording off him. Both start headless leads through
ringmaster-prototype's `agent-run`
([docs/headless-runs.md](https://github.com/spy4x/ringmaster-prototype/blob/main/docs/headless-runs.md)).

## The preparation run

A systemd user timer fires every hour on Mondays from 07:00 to 21:00; `Persistent=true` catches up
a Monday the machine was off. Each fire runs
[`tools/weekly-content-prepare.sh`](../tools/weekly-content-prepare.sh), which:

1. Exits at once when this ISO week's marker exists (`~/.local/state/weekly-content/2026-W48`
   style). A second fire in the same week does nothing.
2. Holds, without a marker, while the user CPU pressure (`some avg60` in
   `/sys/fs/cgroup/user.slice/cpu.pressure`) is above 40. The next hourly fire retries. A missing or
   unreadable pressure file does not hold.
3. Reads whose turn it is from the line `<n>. <Name>, now.` in the `weekly-content` skill and uses
   `~/sync/code/<lowercased name>` as the run's folder. Either one missing fails the unit with a
   clear message.
4. Raises that project's lead limit from 0 to 1 (`agent-run limit --project <p> --leads 1`), since a
   project's default of 0 refuses every lead. A limit of 1 or more is never changed.
5. Starts one lead (`opus`, effort `medium`, deadline 2h, cap $20) with the brief
   [`tools/weekly-content-prepare.md`](../tools/weekly-content-prepare.md), and writes the marker
   only when the start succeeded. A refused start (usage level, limit) writes none, so the next fire
   retries.

The lead picks the topic, starts the post, writes `~/recordings/<slug>/kit.md` and sends one push,
`Kit ready: <topic>`. It sends no reminders.

The lead limit of 1 stays on the project. If ringmaster-prototype's old tick timer is ever installed
again, it may start its own leads there too; it is not installed today.

Setup:

```bash
systemctl --user link ~/sync/code/dotfiles/.config/systemd/user/weekly-content-prepare.service
systemctl --user link ~/sync/code/dotfiles/.config/systemd/user/weekly-content-prepare.timer
systemctl --user enable --now weekly-content-prepare.timer
```

Stop it with `systemctl --user disable --now weekly-content-prepare.timer`. A run already started
stops with `agent-run stop <id>` (`agent-run status --active` lists it).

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
5. Starts one `read` run in `~/sync/code/seed` (`opus`, effort `medium`, deadline 3h, cap $15) with
   the brief [`tools/weekly-content-cut.md`](../tools/weekly-content-cut.md) and the recording's
   path, then writes the folder's marker. A `read` run holds no folder and takes no lead slot, so a
   Seed lead at work does not block it. A refused start writes no marker, so the next fire retries.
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
with `agent-run stop <id>`.
