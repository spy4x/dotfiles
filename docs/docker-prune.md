# Nightly Docker prune

A systemd user timer runs [`tools/docker-prune.sh`](../tools/docker-prune.sh) every night at 04:00
to clean up Docker data that finished test runs leave behind. `Persistent=true` catches up a night
the machine was off or asleep at the next start.

## What it removes

The age limits are defined in one place at the top of `tools/docker-prune.sh`
(`LEFTOVER_AGE_HOURS=24` and `CACHE_AGE_HOURS=168`):

- **Unused anonymous volumes older than 24 hours** (`dangling=true` and labeled
  `com.docker.volume.anonymous`).
- **Unused custom networks older than 24 hours** (custom networks not referenced by any running or
  stopped container).
- **Unused build cache older than 7 days** (`docker builder prune --force --filter until=168h`,
  without `--all`).

With the timer active, `tools/sweep-orphans.sh --all` lists only leftovers younger than a day,
which a lead can still trace to a recent session.

## What it keeps

- Every named volume (including volumes left by `docker compose down`).
- Anything referenced by a running or stopped container.
- Built-in networks (`bridge`, `host`, `none`).
- Containers and images.
- Anonymous volumes and custom networks younger than 24 hours, and build cache used within the last
  7 days.

## Setup

```bash
systemctl --user link ~/sync/code/dotfiles/.config/systemd/user/docker-prune.service
systemctl --user link ~/sync/code/dotfiles/.config/systemd/user/docker-prune.timer
systemctl --user enable --now docker-prune.timer
```

Run it once now with `systemctl --user start docker-prune.service`, and read its output with
`journalctl --user -u docker-prune.service`.

## Switch it off

```bash
systemctl --user disable --now docker-prune.timer
```
