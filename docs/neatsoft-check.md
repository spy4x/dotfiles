# Monthly NeatSoft check

On the 15th of each month, `neatsoft-check.timer` calls [`tools/neatsoft-check.sh`](../tools/neatsoft-check.sh).
It starts one Issuemill write run with Opus and the `neatsoft` account from `~/sync/code`.
The run works in `ai-memory` as directed by the brief in
[`tools/neatsoft-check.md`](../tools/neatsoft-check.md): it reads `neatsoft.txt` and the company
mail, checks what NEATSOFT PTE. LTD. owes the Singapore authorities in the next two months, appends
one entry to `ai-memory/neatsoft-checks.md`, and pushes the owner only when something needs doing.

The timer fires hourly from 09:00 to 21:00 on the 15th to the 20th. The first fire that starts a run
writes `~/.local/state/neatsoft-check/<YYYY-MM>`, and later fires that month exit at once. A busy
machine (user CPU pressure above 40) or a refused start writes no marker, so the next fire retries.

Setup:

```bash
systemctl --user link ~/sync/code/dotfiles/.config/systemd/user/neatsoft-check.service
systemctl --user link ~/sync/code/dotfiles/.config/systemd/user/neatsoft-check.timer
systemctl --user enable --now neatsoft-check.timer
```

Disable future checks with `systemctl --user disable --now neatsoft-check.timer`. Run one now with
`systemctl --user start neatsoft-check.service` (it is a no-op once this month's marker exists).

To find a running check, look for `neatsoft-check-YYYY-MM` in the status output. Use its run ID
to stop it. Stopping a run leaves the month’s marker in place.

```bash
cd ~/apps/issuemill
sh infra/scripts/engine-db-env.sh deno task engine:run status
sh infra/scripts/engine-db-env.sh deno task engine:run stop <id>
```
