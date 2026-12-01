# Monthly NeatSoft check

On the 15th of each month, `neatsoft-check.timer` starts one headless Opus lead in `ai-memory`
through [`tools/neatsoft-check.sh`](../tools/neatsoft-check.sh). The run follows the brief in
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

Stop it with `systemctl --user disable --now neatsoft-check.timer`. Run one now with
`systemctl --user start neatsoft-check.service` (it is a no-op once this month's marker exists).
