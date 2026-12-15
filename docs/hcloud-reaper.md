# Temporary Hetzner servers are deleted on time

An agent that rents a Hetzner Cloud server (a CI burst agent, a test machine) can run out of quota,
crash or be killed before it deletes the server, and the server then bills until the end of the
month. A systemd user timer on mini runs [`tools/hcloud-reaper.sh`](../tools/hcloud-reaper.sh)
every 10 minutes and deletes such servers once their time is up, whatever happened to the session
that rented them. It survives reboots: the timer also runs 2 minutes after each boot.

## Marking a server as temporary

Give it the label `purpose=ci-burst` or `temporary=true` when you create it, and the label
`expires=<unix seconds>` with the time it may be deleted:

```sh
hcloud server create --name ci-burst-2 --type ccx33 --image docker-ce \\
  --label purpose=ci-burst --label expires=$(date -d '+8 hours' +%s) ...
hcloud server add-label --overwrite ci-burst-2 expires=$(date -d '+2 hours' +%s)  # extend or cut
```

Without `expires`, the server is deleted 24 hours after it was created. A server with neither
label is never touched. Every deletion, and every failure to list or delete, is sent to ntfy.

## Setup

`hcloud` must be logged in to the project (`hcloud context active`).

```sh
systemctl --user link ~/sync/code/dotfiles/.config/systemd/user/hcloud-reaper.service
systemctl --user link ~/sync/code/dotfiles/.config/systemd/user/hcloud-reaper.timer
systemctl --user enable --now hcloud-reaper.timer
journalctl --user -u hcloud-reaper.service -n 20  # what it kept and deleted
```
