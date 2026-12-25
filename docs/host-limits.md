# Host limits for a many-agent workstation (`system/`)

Running a dozen or more agent sessions at once pushes kernel and daemon limits that a
single-user desktop never reaches. The files under `system/` are the tracked copies. Nothing
installs them automatically — copy them by hand on a new machine.

**Desktop CPU on the 16-CPU mini.** The user slice `app-issuemill.slice` normally limits
background work to ten CPUs (`CPUQuota=1000%`). The user timer polls logind every five seconds
with one second of scheduling leeway. While all local graphical sessions are locked or logged
out, it clears the runtime quota so workers can use all CPUs. Any unlocked desktop restores
the cap, even when idle. An unreadable session or quota also restores the cap and reports a
service failure. The timer retries on the next poll. CPU weight and quota period stay intact.

Install from the main checkout on a host with the slice already configured. The user manager
must keep running after logout for background work to continue.

```bash
mkdir -p ~/.config/systemd/user
ln -s ~/sync/code/dotfiles/.config/systemd/user/desktop-activity.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now desktop-activity.timer
systemctl --user show app-issuemill.slice -p CPUQuotaPerSecUSec
```

To undo, stop polling before restoring the normal cap and removing the two links.

```bash
systemctl --user disable --now desktop-activity.timer
systemctl --user stop desktop-activity.service
systemctl --user set-property --runtime app-issuemill.slice CPUQuota=1000%
unlink ~/.config/systemd/user/desktop-activity.timer
unlink ~/.config/systemd/user/desktop-activity.service
systemctl --user daemon-reload
```

**inotify instances.** Every editor, file watcher, dev server and agent session opens its own
inotify instance, and each one counts against `fs.inotify.max_user_instances`. On Fedora with
Plasma, `kde-inotify-survey` notices the limit filling up, raises it a little, writes
`/etc/sysctl.d/50-kde-inotify-survey-max_user_instances.conf`, and pops a notification. It will
keep doing that. `system/etc/sysctl.d/90-inotify.conf` sets the limit to 1024 once; the `90-`
prefix sorts after the KDE file, so this value wins.

```bash
sudo cp system/etc/sysctl.d/90-inotify.conf /etc/sysctl.d/90-inotify.conf
sudo sysctl --system
```

The watch limit (`fs.inotify.max_user_watches`) is a separate number and is already generous on
Fedora — check it before assuming it is the one being hit.

**Pipe buffers.** The kernel counts pipe buffer pages per user, and root's pipes (Docker,
containers, daemons) pass the default soft limit of 16384 pages. Past it, each new pipe makes the
kernel ask for `CAP_SYS_RESOURCE` and `CAP_SYS_ADMIN`; SELinux denies that for confined daemons
such as `nm-dispatcher` and `mandb`, and SETroubleshoot pops an alert for each, often thousands a
day (every CI pipeline's Docker network wakes `nm-dispatcher`). The daemons keep working, with
new pipes cut from 16 pages to 2. `system/etc/sysctl.d/90-pipe-user-pages.conf` raises the limit
to 131072 pages, and the denials stop.

```bash
sudo cp system/etc/sysctl.d/90-pipe-user-pages.conf /etc/sysctl.d/90-pipe-user-pages.conf
sudo sysctl --system
```

**Quiet pasta denials.** Rootless Podman's network helper, `pasta`, triggers two SELinux denials
that change nothing, and SETroubleshoot popped a desktop alert for each, about 70 a day
(2026-12-17). First, `tools/heavy.sh` holds its slot lock on a file descriptor that every child
inherits, so pasta, started by Podman inside a heavy check, gets it too and is denied its use; the
lock still works, because Podman and the test keep the descriptor. Second, pasta reads
`/proc/<pid>/net` of a container started with `--security-opt label=disable` and is denied; the
container's network still works. `system/selinux/local_pasta_quiet.te` adds `dontaudit` rules for
exactly these two: access stays denied, only the report goes.

```bash
D=$(mktemp -d)
checkmodule -M -m -o $D/local_pasta_quiet.mod system/selinux/local_pasta_quiet.te
semodule_package -o $D/local_pasta_quiet.pp -m $D/local_pasta_quiet.mod
sudo semodule -i $D/local_pasta_quiet.pp
find $D -delete
sudo semodule -l | grep local_pasta_quiet
```

**Docker MTU behind the VPN.** Every packet this machine sends to the internet, forwarded
container traffic included, leaves through the `wg2` WireGuard tunnel, whose MTU is 1420.
Docker's networks default to 1500, so a container's large TLS packets do not fit the tunnel and
the connection is reset:
`git ls-remote https://github.com/…` failed from every container on the default bridge and worked
on a network created with MTU 1420 (2026-10-30). That broke every CI clone when this machine ran a
Woodpecker agent. `system/etc/docker/daemon.json` sets 1420 through `default-network-opts` for
every bridge network created after a restart, such as each pipeline's own network, and through
`mtu` for the default bridge. A restart would normally stop every running container (the shared
integration-test services have no restart policy). `live-restore` keeps them running through it,
and unlike the MTU it is applied by a reload, so reload first:

```bash
sudo mkdir -p /etc/docker
sudo cp system/etc/docker/daemon.json /etc/docker/daemon.json
sudo systemctl reload docker    # turns on live-restore
sudo systemctl restart docker   # new networks get 1420; containers keep running
```

Networks that already exist keep MTU 1500 until they are recreated (`docker compose down` and
`up`). The default bridge (`docker0`) changes only on a restart with no container running: while
containers run, Docker logs that it kept the old network settings. So a plain `docker run` stays
on 1500 until a restart with every container stopped. Live-restore is meant for restarts within
one Docker release; a dnf upgrade to a new major version may still stop containers.

**`/tmp` on tmpfs.** Fedora mounts `/tmp` as tmpfs and cleans it at an age of 10 days. Throwaway
Deno caches from CI-emulation runs accumulate far faster than that, and because tmpfs is RAM
they cost memory the whole time. `system/etc/tmpfiles.d/tmp.conf` shortens the age to 2 days;
the agent instructions tell every run to delete its own cache, and this is the backstop for the
ones that get killed. It keeps the upstream basename on purpose — a drop-in under a different
name would also win, by sort order, but systemd then logs a duplicate-line warning on every
cleanup run.

```bash
sudo cp system/etc/tmpfiles.d/tmp.conf /etc/tmpfiles.d/tmp.conf
sudo systemd-tmpfiles --clean
```

**zram swap.** Fedora sizes zram at the smaller of RAM and 8 GB. Many parallel sessions fill
that quickly, and the kernel then falls back to disk swap or the OOM killer.
`system/etc/systemd/zram-generator.conf` raises it to 64 GB. zram only takes RAM for pages
actually swapped, compressed, so a large size costs nothing while idle.

```bash
sudo cp system/etc/systemd/zram-generator.conf /etc/systemd/zram-generator.conf
sudo systemctl daemon-reload
sudo swapoff /dev/zram0
sudo zramctl --reset /dev/zram0
sudo cat /sys/class/zram-control/hot_add
sudo systemctl start systemd-zram-setup@zram0.service dev-zram0.swap
zramctl
```

A plain `systemctl restart systemd-zram-setup@zram0.service` fails here with "Device or resource
busy" and leaves the machine without swap. `zramctl --reset` removes the device node as well, so
`hot_add` recreates it (it prints the new device number, `0`) before the service can set the size.

**Tasks per app.** An agent's test once put a fake `rsync` on `PATH` that found and ran itself.
It grew to 4,900 processes, about 40,600 tasks and 77 GB of RAM inside the Claude app, and a game
crashed. Nothing stopped it, because systemd lets each app create up to 111,895 tasks by default.
`system/etc/systemd/user.conf.d/50-tasks-max.conf` lowers that default to 16,384 tasks for each
app, service and scope. A task is a process or a thread. Each app keeps its own budget, so a runaway
in the Claude app cannot use up the game's or the browser's. When this was written, the Claude app
held about 900 tasks and no other app more than 900. The agent rules still cap each command at
4,000 tasks (500 until 2026-10-14); this file is the backstop for a command that skips that cap.
When the Claude app reaches the limit, every session in it fails to start new processes until the
runaway ends, and the kernel log says `fork rejected by pids controller`.

```bash
sudo mkdir -p /etc/systemd/user.conf.d
sudo cp system/etc/systemd/user.conf.d/50-tasks-max.conf /etc/systemd/user.conf.d/50-tasks-max.conf
systemctl --user daemon-reexec
for u in $(systemctl --user list-units --plain --no-legend 'app-com.anthropic.Claude-*.scope' | awk '{print $1}'); do
  systemctl --user set-property --runtime "$u" TasksMax=16384
done
systemctl --user show -p DefaultTasksMax
systemctl --user show 'app-com.anthropic.Claude-*.scope' -p Id -p TasksMax
```

The loop caps the running Claude app now; other apps get the new default when they next start.

**Webcam frame rate.** In dim light the Logitech C922's auto exposure lowers its frame rate
(25 fps or less instead of 30), and OBS records that as stutter. Turning off
`exposure_dynamic_framerate` holds 30 fps; a side-by-side test showed no visible loss of
brightness. The camera forgets the setting when it is unplugged, so
`system/etc/udev/rules.d/90-c922-fixed-fps.rules` sets it again on every plug-in. It needs
`v4l2-ctl` from `v4l-utils`.

```bash
sudo dnf install -y v4l-utils
sudo cp system/etc/udev/rules.d/90-c922-fixed-fps.rules /etc/udev/rules.d/90-c922-fixed-fps.rules
sudo udevadm control --reload
sudo udevadm trigger --action=add --settle /sys/class/video4linux/video0
v4l2-ctl -d /dev/video0 -C exposure_dynamic_framerate   # prints 0
```
