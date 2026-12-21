<div align="center">

# dotfiles

**My AI-agent setup and Linux workstation, as code.**

[![CI](https://ci.antonshubin.com/api/badges/spy4x/dotfiles/status.svg)](https://ci.antonshubin.com/repos/spy4x/dotfiles)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[AI harness config](ai-harnesses/README.md) · [Global agent rules](ai-harnesses/AGENTS.md) ·
[Apps](docs/apps.md) · [Shell](docs/shell.md) · [Sync](docs/sync.md) ·
[Host limits](docs/host-limits.md) · [Weekly content](docs/weekly-content.md) ·
[Development](docs/development.md)

[![Demo video, 58 seconds: one reviewer agent from ai-harnesses/ shown side by side as three harnesses render it. One edit to the source reaches all three, and deno task ai --check catches a hand edit to one copy.](media/demo/poster.webp)](https://antonshubin.com/tools/dotfiles)

</div>

I run several AI coding agents at once, in Claude Code, Codex and Antigravity.
Their rules, skills, agents and settings are written once, in `ai-harnesses/`, and
`deno task ai` renders them into the format each harness reads. `deno task ai --check` writes
nothing: it compares what every harness on this machine reads with what is committed, and
exits 1 if they differ.

The rest of the repository is the workstation those agents run on: the apps, the shell, the
config files synced into my home directory, and the kernel and systemd limits a dozen parallel
agent sessions need. It is this machine's live config: a merged change is not done until it
is applied here.

## The AI-agent setup

- **One rules file, every harness.** [`ai-harnesses/AGENTS.md`](ai-harnesses/AGENTS.md) holds
  the global rules: autonomy, Git flow, secrets, cleanup, subagent orchestration. It becomes
  Claude Code's `CLAUDE.md` and the `AGENTS.md` of Codex and Antigravity, byte for byte.
- **Agents and skills, written once.** [The agents](ai-harnesses/agents/) and
  [skills](ai-harnesses/skills/) in one harness-neutral format. Validated frontmatter picks a
  model tier and effort per agent; each adapter renders its harness's format, covered by golden
  tests.
- **A reviewer gate.** A separate, read-only [reviewer](ai-harnesses/agents/reviewer.md) runs
  the checks itself, breaks the code to prove each test goes red, and counts every claim in the
  PR body. Its verdict is what authorises a merge.
- **Nothing left running.** [`tools/sweep-orphans.sh`](tools/sweep-orphans.sh) lists the
  processes and stale `systemd-run` scopes an agent session left behind, and the anonymous Docker
  volumes and networks no container uses, and stops exactly those on request. The rules cap the
  processes and memory of anything that spawns processes, and give every wait a deadline.
- **Fewer calls per change.** [`tools/ship.sh`](tools/ship.sh) runs a check into a log and
  prints only its exit code, the count of failing lines and the log's tail, and commits, pushes
  and opens the `[WIP]` PR in one call, so an implementer's context stays small.
- **Isolated background workers.** [`tools/agent-worker.sh`](tools/agent-worker.sh) (with wrappers
  [`agy-worker.sh`](tools/agy-worker.sh), [`codex-worker.sh`](tools/codex-worker.sh) and
  [`claude-worker.sh`](tools/claude-worker.sh)) spawns a single headless `agy`, `codex` or `claude`
  worker inside a transient `systemd-run --user` unit with `MemoryMax`, `RuntimeMaxSec`,
  `KillMode=control-group`, per-role model and effort selection, and persistent JSON/text logs, so
  an orchestrator stays lean and workers survive restarts. Claude workers require `--account`
  with the [repository’s profile](docs/claude-accounts.md#which-account-does-what).
- **Secrets stay local.** Committed env files are age-encrypted one value per line, and
  [`tools/env-key-copy.ts`](tools/env-key-copy.ts) gives a worktree its key without the key
  ever being printed. [`tools/woodpecker-api.sh`](tools/woodpecker-api.sh) calls the
  Woodpecker CI API with the token on curl's stdin, so `ps` never shows it, and removes the
  agent tokens from agents answers.

How the rendering works, the file layout per harness and how to write a skill or an agent:
[ai-harnesses/README.md](ai-harnesses/README.md).

## The workstation

- **Apps.** [`install-apps.ts`](docs/apps.md) installs everything in `apps.jsonc` with dnf, apt
  or zypper, and falls back to Flatpak.
- **Claude Desktop.** [`tools/claude-desktop-update.sh`](tools/claude-desktop-update.sh)
  installs or updates the app from Anthropic's Debian package, which Fedora has no updater for.
  A [nightly timer](docs/sync.md#claude-desktop-nightly-update) runs it and says when to restart.
- **Several Claude accounts.** [`tools/claude-desktop-as.sh`](tools/claude-desktop-as.sh) and
  [`tools/claude-as.sh`](tools/claude-as.sh) run the desktop app and the CLI on a second or
  third account, side by side, each with its own sign-in: [docs](docs/claude-accounts.md).
- **Secrets backup.** [`tools/secrets-backup.sh`](tools/secrets-backup.sh) backs up the age keys
  and plaintext env files that exist only on this machine, with restic, every
  [night](docs/sync.md#secrets-backup).
- **Work backup.** [`tools/work-backup.sh`](tools/work-backup.sh) backs up the work under
  `~/sync/code` that is not on GitHub (uncommitted files, unpushed commits, folders with no
  repository), with restic, every [night](docs/sync.md#work-backup).
- **Shell.** [`install-shell.ts`](docs/shell.md) sets up Zsh, Oh My Zsh, Powerlevel10k and the
  aliases in `aliases.sh`.
- **Weekly recording kit.** [`tools/weekly-content-prepare.sh`](docs/weekly-content.md) starts
  one headless lead on Monday that writes the week's recording kit and sends one push.
- **Monthly NeatSoft check.** [`tools/neatsoft-check.sh`](docs/neatsoft-check.md) starts one
  headless lead on the 15th that checks the company's filings and pushes only when one is due.
- **Nightly Docker prune.** [`tools/docker-prune.sh`](docs/docker-prune.md) removes unused
  anonymous Docker volumes and custom networks older than a day, and unused build cache older than
  a week, keeping named volumes and everything containers use.
- **Temporary Hetzner servers.** [`tools/hcloud-reaper.sh`](docs/hcloud-reaper.md) deletes a
  rented server labelled `purpose=ci-burst` or `temporary=true` once its `expires` label passes,
  even when the session that rented it died.
- **Config in home.** tmux, Neovim, Zsh and the prompt are [symlinked](docs/sync.md) from this
  repository.
- **Limits for many agents.** [`system/`](docs/host-limits.md) raises inotify instances and zram
  swap, cleans `/tmp` sooner, and caps the tasks each app can start.
- **Unattended agent runs** and session costs live in a separate private repository,
  ringmaster-prototype.
- **VPN only while it works.** [`tools/vpn-guard/`](docs/vpn-guard.md) connects a full-tunnel VPN
  at boot and every 30 minutes, and drops it when the internet does not work through it.
- **Cloned, not synced.** Each machine clones this repository from GitHub and pushes its work, and
  a [nightly backup](docs/sync.md#work-backup) saves what is not pushed yet.

**Use it if** you want a working example of one rules source driving several AI coding agents,
or a Linux workstation set up by script. **Skip it if** you want a framework: these are my own
settings, not a configurable product.

## Quick start

```bash
curl -fsSL https://deno.land/install.sh | sh   # install Deno
git clone https://github.com/spy4x/dotfiles && cd dotfiles
deno task ai --check       # compare your harness homes with ai-harnesses/, write nothing
deno task install-all      # installs my apps and replaces your shell setup
```

Only the last line installs my setup: it adds my apps and replaces your shell configuration. Read
[docs/apps.md](docs/apps.md) and [docs/shell.md](docs/shell.md) before you run it.

`deno task ai` without `--check` replaces the global rules, skills and agents of every installed
harness with mine, and merges my settings into theirs. Read
[ai-harnesses/README.md](ai-harnesses/README.md) first.

## Development

```bash
deno task test             # adapter golden files, engine, tools
deno task ai --check       # exit 1 if any harness differs from ai-harnesses/
```

File layout, adding apps and the encrypted env file: [development.md](docs/development.md).

## Licence

[MIT](LICENSE).

## Built by

I'm [Anton Shubin](https://antonshubin.com), a senior full-stack engineer and tech lead. This is
how I run AI agents on real work, on my own machine. Need something like it built for your
product? [That's my day job →](https://antonshubin.com)

---

Made by Anton Shubin · [antonshubin.com/tools](https://antonshubin.com/tools)
