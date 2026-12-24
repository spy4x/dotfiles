# AI harness config

Claude Code, OpenAI Codex and Google Antigravity get their global rules, skills, agents and
settings from this directory. Each skill and agent is written once, in a harness-neutral format.
`deno task ai` converts it into the format each installed harness reads and copies it there. The
rules file, `AGENTS.md`, is copied byte for byte to Claude Code's `~/.claude/CLAUDE.md` and to the
`AGENTS.md` of every Codex account and Antigravity.

```bash
deno task ai           # apply: copy this directory into every installed harness
deno task ai --check   # write nothing; exit 1 if any harness differs from this directory
```

`--check` answers one question: is what the harnesses read on this machine the same as what is
committed here? It prints each file that differs, and the exit code makes it usable as a gate —
for example after a merge, to confirm the apply really happened.

Run it from the **main checkout, after merge**. From a linked worktree it refuses: config from an
unmerged branch must not go live for every session on the machine before it is
reviewed. `--check` works anywhere.

## Layout

| Source                                | Claude Code (`~/.claude`)                | Codex (`$CODEX_HOME`, else `~/.codex` and each `~/.config/codex-*`) | Antigravity (`~/.gemini/config`)                                                                      |
| ------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `AGENTS.md`                           | `CLAUDE.md`                              | `AGENTS.md`                                                         | `AGENTS.md`                                                                                           |
| `skills/<name>/` (`SKILL.md` + files) | `skills/<name>/`                         | `skills/<name>/`                                                    | `skills/<name>/`                                                                                      |
| `agents/<name>.md`                    | `agents/<name>.md`                       | `agents/<name>.toml`                                                | `agents/<name>.md`                                                                                    |
| `settings/<harness>/**`               | `settings.json` merged                   | `config.toml` merged; `hooks.json` + the mod's guard ("Codex")      | `settings.json` merged into `~/.gemini/antigravity-cli/settings.json`; `hooks.json` + the mod's guard |
| `mcp.jsonc`                           | `mcpServers` in `~/.claude.json`, merged | `mcp_servers` in `config.toml`, merged                              | not rendered                                                                                          |

`config.jsonc` says where each harness lives, whether it is enabled (`auto`: its home exists or its
binary is on `PATH`), which settings files are merged instead of copied, and which model each
neutral tier means.

A `*` in the last segment of a home path makes every directory it matches a home of its own, with
its own manifest, and labels name that folder: `codex[codex-work] AGENTS.md`. Codex uses it, since
each ringmaster account has its own `CODEX_HOME` folder. No match means no target, even when the
binary is on `PATH`. `home` may also be a list of specs, all rendered: Codex lists `~/.codex`, where
`codex login` in a shell signs in, before the glob. A set `$CODEX_HOME` wins as the one home.

| File            | Role                                                              |
| --------------- | ----------------------------------------------------------------- |
| `manage.ts`     | the `deno task ai` command                                        |
| `engine.ts`     | plans and applies file changes per harness home; settings merge   |
| `adapters/*.ts` | one per harness: source in, rendered files out, no filesystem I/O |
| `schema.ts`     | frontmatter and config validation                                 |
| `source.ts`     | reads and validates this directory                                |

## Writing a skill or an agent

Frontmatter is validated; an unknown key fails the run instead of being ignored.

```yaml
# skills/<name>/SKILL.md
name: audit # must match the directory
description: …
invocation: user # user: slash command only · both: slash command or loaded on demand (default)
argument-hint: "[path]" # Claude Code only
targets: [claude, codex] # optional; default is every harness
harness: # optional frontmatter that only one harness understands
  claude: { allowed-tools: Read }
```

```yaml
# agents/<name>.md
name: reviewer
description: …
mode: subagent # or primary (Claude Code and Codex have none: leave them out of its targets)
tier: strong # cheap | standard | strong | strongest → a model per harness
effort: high
tools: [read, search, shell] # read | search | shell | edit | web; omitted = everything
targets: [claude, codex]
harness:
  claude: { color: red }
```

The body is shared: `harness` carries frontmatter only. If a body has to differ per harness, it is
two items with two names. Two agents that differ only in frontmatter (the same reviewer at another
effort, say) share one body: the variant sets `body-from: <agent>` and leaves its own body empty.
Write tool names neutrally ("spawn a subagent", not "use the Task tool").

How `invocation` renders:

| `invocation`     | Claude Code                           | Codex                                   | Antigravity          |
| ---------------- | ------------------------------------- | --------------------------------------- | -------------------- |
| `both` (default) | skill                                 | skill                                   | skill                |
| `user`           | skill with `disable-model-invocation` | skill with `agents/openai.yaml` (below) | not rendered (below) |

## Codex

Each Codex home gets `AGENTS.md`, `skills/`, `agents/`, `config.toml`, `hooks.json` and
`hooks/` (`harness-rules/`, `spawn.ts`, `direction.ts`).

- **Guard**: `hooks.json` runs the `harness-rules` mod's `hooks/guard.ts` (copied with the
  `rules.ts` it imports from `settings/claude/mods/harness-rules/`, never kept twice) before every
  shell command and `apply_patch`. It refuses what the mod refuses for Claude Code: a path inside
  a `.age` folder, `rm` of a variable or a critical path, `find /`, `gh pr merge --admin` and the
  other Bash rules, and a patch that adds a version 4 UUID call to code. It refuses input it
  cannot read, and `onFailure: "block"` refuses the call when the guard cannot run (no `deno` on
  the login shell's `PATH`). `hooks.json` is merged: the render owns `hooks.PreToolUse`, and
  another event a person adds there stays. Background runs pass `--dangerously-bypass-hook-trust`;
  an interactive `codex` asks once to trust the hook.
- **Spawn guard**: `settings/codex/hooks/spawn.ts` runs before every `spawn_agent` (Codex 0.174
  names it `collaborationspawn_agent` for hooks, so the matcher ends with the tool's name). It
  refuses a spawn without `fork_turns: "none"`, since Codex's default (`"all"`) copies the lead's
  whole conversation into the agent, and a spawn of the built-in `worker`, which skips the
  implementer's procedure. It fails closed like the guard.
- **Direction**: `settings/codex/hooks/direction.ts` runs at `SessionStart` (startup, clear,
  compact) and prints `~/sync/code/ai-memory/direction.md` without its HTML comments, which Codex
  adds as developer context. It skips a subagent (its transcript's first line names a spawn) and
  adds nothing when the file is missing. `additionalContextLimit` lifts Codex's 2,500-token cap on
  hook output. Antigravity runs the same file.
- **Plugins**: the app switches its plugins on in `config.toml`, so the tracked file sets
  `enabled = false` for each one no session here calls. `codex-app-tools`,
  `unified-computer-use`, `pdf` and the `node_repl` server stay as the app set them.

- **Settings**: `settings/codex/config.toml` is merged key by key, like Claude Code's
  `settings.json`, and the `mcp.jsonc` servers are added to it as `mcp_servers`, so the tracked
  file may not list its own. It sets the model, medium effort, no approvals and no sandbox (Claude
  Code's bypassPermissions) and live web search. Codex rewrites the file itself (`projects`, `tui`),
  and those keys stay. `codex doctor` names any key Codex ignores.

- **Agents** become `agents/<name>.toml` with `name`, `description`, `model` (from the tier),
  `model_reasoning_effort` and the body as `developer_instructions`, then `harness.codex` keys.
  `effort: max` becomes `xhigh`: Codex accepts `max` only for a model that advertises it. Codex
  has no tool list per agent, so `tools` is not rendered, and no primary agents, so one fails the
  run unless its `targets` leave Codex out. A custom agent named like a built-in one replaces it:
  `agents/explorer.md` (Codex only) puts search on the cheap tier instead of the lead's model.
- **User-invoked skills** get `agents/openai.yaml` with `policy.allow_implicit_invocation: false`:
  Codex then keeps the skill out of the model's context, and `$<name>` still runs it.
- **Skills go to `$CODEX_HOME/skills`**, which Codex still reads but calls a deprecated location
  kept for backward compatibility; its current user skill root is `~/.agents/skills`. That keeps
  each account under one manifest. If Codex drops the old path, skills stop loading there, and they
  move to `~/.agents/skills`. Antigravity does not read that folder.

## Antigravity

Google Antigravity's App and its `agy` CLI both read `~/.gemini/config` for global customizations:
`AGENTS.md`, `skills/` (`~/.gemini/config/skills/`, as documented by the built-in
`agy-customizations` skill — not `~/.gemini/antigravity-cli/skills/`), `agents/`, `hooks.json`,
`hooks/harness-rules/` and `hooks/direction.ts`. MCP servers are not rendered yet.

- **Settings (`agy` CLI)**: `settings/antigravity/settings.json` (plain JSON, schema at
  `https://antigravity.google/schemas/v1/settings.json`) is merged key by key into
  `~/.gemini/antigravity-cli/settings.json`, outside the home, so CLI-managed keys such as
  `trustedWorkspaces` and `model` survive. `agy` drops keys equal to their defaults when it saves
  the file, so the tracked file sets only non-default keys (the defaults `agentMode: "auto"` and
  `enableTerminalSandbox: false` already match Claude Code and Codex). Tracked keys:
  - `$schema`: schema URL for editor validation and autocomplete (ignored and kept by `agy`).
  - `toolPermission: "always-proceed"`: run commands, web requests and MCP tools without prompting
    (twin of Claude Code's `bypassPermissions` and Codex's `approval_policy = "never"`).
  - `allowNonWorkspaceAccess: true`: read and edit files outside the workspace without prompting.
  - `artifactReviewPolicy: "always-proceed"`: never pause for review on artifacts such as plans.
  - `showFeedbackSurvey: false` and `showTips: false`: hide feedback prompts and tips (like Codex's
    `hide_full_access_warning`).
  - No `permissions.deny` twin of Claude Code's `Read(//**/.age/**)`: Antigravity's `read_file(...)`
    rules match literal paths or global `*` only (no `**/.age/**` glob), so the `harness-rules`
    PreToolUse guard in `hooks.json` covers `.age` paths instead.

- **Antigravity App**: the desktop App (`~/.local/opt/antigravity-app/`) does not read
  `~/.gemini/antigravity-cli/settings.json`. (`~/.config/Antigravity/` is the older VS Code-based
  Antigravity IDE; the Antigravity 2.0 App keeps Electron UI state in
  `~/.config/antigravity/app_storage.json` and stores agent settings in
  `~/.gemini/config/config.json`, managed internally by its language server and warned against
  hand-editing.) There is no documented settings file for the App's permission preset, so choose
  **Turbo** (or **Auto**) in the App UI (**Settings > General > Global Permissions > Permission
  Preset**, or the message-box preset picker).

- **Guard**: `hooks.json` runs the same `hooks/guard.ts` as Codex, with `--antigravity`, before
  every `run_command`, `read_file`, `write_file` and `edit_file`. It refuses a path inside a `.age`
  folder in any of them, the Bash rules on `run_command`, and a write or edit that adds a version
  4 UUID call to code (a write is judged against the file it replaces, read from disk). It
  answers on stdout with `{"decision":"deny","reason":…}` or `{"decision":"allow"}` and refuses
  input it cannot read. `hooks.json` maps a hook name to its events, so the guard takes the name
  `harness-rules` and the file is merged: ringmaster's `ringmaster` entry stays.
- **Direction**: under the name `direction`, Codex's `hooks/direction.ts` runs at `SessionStart`
  with `--antigravity` and injects the owner's direction as a system message step.
- **Open**: undocumented in hooks — whether a hook that crashes or times out blocks the call,
  whether `agy` runs the command through a shell (the rendered command needs one for `$HOME`), and
  whether hooks run under `--dangerously-skip-permissions`.

- **Agents** become `agents/<name>.md` with `name`, `description`, `model` (from the tier, e.g.
  `Gemini Helium (Medium)` or `pro`) and the body as the system prompt, then
  `harness.antigravity` keys. A subagent renders `mainAgent: false, subagent: true`, a primary
  agent the reverse.
- **User-invoked skills** are not rendered: Antigravity has no switch that keeps a skill out of
  the model's reach, so a session reads one from its source file ("Layering" in the rules).

- **Antigravity cannot match**:
  - compaction threshold (no schema key; Claude Code's `autoCompactWindow`, Codex's
    `model_auto_compact_token_limit`);
  - persistent `effortLevel` (no schema key; only interactive `/effort`, which switches the saved
    model variant, or the per-run `--effort <level>` flag);
  - `autoContinueAtUsageLimit` (no wait-and-resume on quota reset; `useG1Credits` bills paid AI
    credits instead);
  - `skillOverrides` (no switch to disable built-in skills);
  - subagent `tools` lists (tool names such as `read_file` and `run_command` are not all
    documented, and a misspelled one can hang the agent, so `tools` is left out unless set in
    `harness.antigravity.tools`);
  - per-agent `effort`, explicit-only (`user`) skills, `attribution`,
    `bashOutputMaxChars`, `project_doc_max_bytes` and `env` overrides.

- **Headless use**: `agy -p "<prompt>" --dangerously-skip-permissions` prints the reply on stdout
  when piped (diagnostics go to stderr). `--output-format json` prints one JSON object
  (`conversation_id`, `status`, `response`, `usage`) on stdout. `--continue` or
  `--conversation <id>` resumes a conversation.

Unconfirmed: whether an empty `tools` list means every tool or none, and how the 29,000-byte rules
file fits the 20,000-token budget Antigravity shares across all customizations.

## MCP servers

`mcp.jsonc` lists every MCP server once, by lowercase name. `deno task ai` renders it into Claude
Code's `mcpServers` and Codex's `mcp_servers`. The list is empty today.

```jsonc
"lookup": {
  "command": "~/bin/lookup", // a leading ~/ is expanded when rendering
  "args": [], // optional
  "env": {}, // optional
  "enabled": false, // optional; default true
  "targets": ["codex"], // optional; default every harness that has MCP servers (not Antigravity)
  "harness": { "codex": { "startup_timeout_sec": 30 } } // optional keys only one harness understands
}
```

No harness runs the command through a shell, so write `~/` and let the renderer expand it; do
not use `$HOME`.

Claude Code keeps user-scope servers in `~/.claude.json` (or `$CLAUDE_CONFIG_DIR/.claude.json`),
outside its home, and a running session rewrites that file. The engine reads the file again right
before writing, changes only the `mcpServers.<name>` keys listed here, and swaps it in with an
atomic rename that keeps the file's permissions. Servers you added with `claude mcp add` stay.

`enabled: false` becomes `enabled: false` in Codex. Claude Code has no off switch for a user-scope
server, so a disabled server is not rendered there. As with all merged settings, removing a server
from `mcp.jsonc` does not remove it from the live files; run `claude mcp remove <name>` and delete
its `mcp_servers.<name>` table from each Codex `config.toml` by hand.

## Details worth knowing

- **Real directories, never symlinks.** Claude Code skips a symlinked `~/.claude/CLAUDE.md` in
  some session types, apps that save settings replace a symlink with a real file, and a symlinked
  home would put sessions, lockfiles and credentials inside this synced repo.
- **Settings merge.** A tracked settings file merges plain objects recursively, key by key, and
  replaces scalars and arrays wholesale: `permissions.ask` and `hooks.PreToolUse` are replaced,
  while `permissions.allow`, `theme` and app-saved keys inside nested entries such as
  `modelSettings."claude-opus-5-6"` are left alone. Machine-specific settings go in the live file
  directly — just not under a tracked key.
- **The merge adds and replaces; it never removes.** Deleting a key here does not delete it from
  the live file. Remove such a key from the live file by hand on each machine, in the same change.
- **Synced skills in Claude Code.** `skillOverrides` in `settings/claude/settings.json` hides
  built-in skills only; skills synced from the claude.ai account (`anthropic-skills:*`) ignore it,
  whether named with the prefix or bare. The only switches for synced skills are the claude.ai
  account itself and `syncClaudeAiSkills: false`, which removes all of them.
- **Manifest.** Each home gets a `.dotfiles-sync.json` listing the files the command copied there.
  A file deleted here is deleted there on the next run; a file the command never wrote is never
  touched. Merged settings are never deleted.
- **Tests.** `deno task test` covers each adapter with golden files in `fixtures/golden/`. After an
  intended rendering change: `deno test -A ai-harnesses/adapters.test.ts -- --update`, then review
  the golden diff. `source.test.ts` fails on any prose line of `ai-harnesses/**/*.md` past 100
  columns; front matter, code fences, table rows, link definitions, single-token lines and
  `fixtures/` are skipped.

## Hooks and mods

Rules live in `AGENTS.md` and in the skills it names, which every harness reads, not in hooks that
only Claude Code runs. The
Claude Code adapter would still ship a `settings/claude/hooks/` directory if one came back with a
`hooks` key in `settings/claude/settings.json`.

One exception: the Claude Code mod `harness-rules` (`settings/claude/mods/harness-rules/`, copied
to `~/.claude/mods/harness-rules/` and loaded through `CLAUDE_CODE_PLUGIN_DIRS` in
`settings.json`). It enforces rules `AGENTS.md` already states, so the prose stays the source:

- the first message of every conversation carries the owner's direction as a context block named
  `direction`, as it carries `CLAUDE.md` (the slim arm below cuts it per role). The text is
  `direction.md` on `origin/main` of `~/sync/code/ai-memory`, after a fetch, so uncommitted edits do
  not reach Claude Code sessions. A failed fetch keeps the last fetched text. When git cannot show
  that file, the working file `~/sync/code/ai-memory/direction.md` is read instead; no text from
  either adds nothing;
- that first message also carries a block named `projectDirection`: the files under `directions/`
  on `origin/main` of `~/sync/code/ai-memory` whose `repos:` line names the repository of the
  session's `origin` remote (`owner/repo`, or `owner/*`), or the list of those files when none
  does. One `git grep` finds the `repos:` lines; that folder's `README.md` is skipped. The slim arm
  below gives the block to a lead only. No direction files, or a failed command, adds nothing;
- that first message also carries a one-line block named `memoryCheckout` when
  `~/sync/code/ai-memory` has uncommitted changes or is behind `origin/main`. It gives counts only,
  never file names, and a failed git command only leaves out what it would have told;
- that first message also carries a block named `agentsMd` with the repository's `AGENTS.md` when
  the session's working directory (or an ancestor inside the same git checkout) has one and no
  `CLAUDE.md` (`CLAUDE.md`, `CLAUDE.local.md`, `.claude/CLAUDE.md`) or engine `claudeMd` block
  already loads it. Every role in the slim arm keeps it intact;
- with `RINGMASTER_CONTEXT_ARM=slim` in the environment, which `settings.json` sets for every
  session (it began as the slim arm of the trial in spy4x/issuemill#289), each role reads only
  its part of the global rules file, the
  direction and the skills listing: a headless lead (main loop with `AGENT_RUN_ID` set), an
  `implementer` or `implementer-xhigh`, a `reviewer`, a `design-reviewer`, and an adviser
  (`product-designer`, `product-lead`, `ux-writer`, `marketing-seo`, `psychologist`). Its
  `instructions` then start with `<!-- context-arm: slim -->`. The keep lists live in
  `hooks/context-arm.ts`; a top-level heading they do not know is kept for every role. Any other
  value, the main loop of an interactive session, another agent type or an error leaves the
  context as it is;
- an Agent call without `model` is refused, and so is a reviewer on anything but Opus;
- `rm` and `rmdir` of a variable or a command substitution (`$`, `$(…)`, backticks), recursive or
  not, are refused: an empty one deletes from `/`. So are `/`, a top-level directory, home, `.`,
  `..`, and the session's working directory or one of its parents. Claude Code stops for approval
  on these paths, and on some substitutions (`rm -rf $(…)`), even in bypass mode; the refusal
  instead tells the agent to retry with `find "<literal path>" -delete` or `rm` of a literal path;
- `find … -delete` without a path, with an unguarded variable or command substitution (requiring
  `${VAR:?}` or a literal path), or on a critical path is refused, including inside `trap` and
  `sh`/`bash`/`zsh -c`; `find /` and `ulimit -u` are refused, and so is `gh pr merge` with
  `--admin` or without `--repo`;
- a Bash command that names a path inside a `.age` folder is refused, the shell's twin of the
  `Read(//**/.age/**)` deny; Codex and Antigravity get this and the rules above through
  `hooks/guard.ts` ("Codex", "Antigravity");
- a `Write` or `Edit` that adds a version 4 UUID call (`crypto.randomUUID`, `gen_random_uuid`,
  `uuid_generate_v4`, `uuidv4`) to a JavaScript, TypeScript or SQL file is refused; one that keeps
  the calls the file or the replaced text already had is not;
- a `gh issue` or `gh pr` body must carry `<!-- agent -->`, and `gitleaks` scans the command and any
  body file it can read. That covers `create`, `comment`, `edit`, `review`, the `--comment` of
  `close` and `reopen`, and the body of `pr merge`; the `--subject` of `pr merge` is scanned but
  needs no marker. A `--body-file` the hook can read must hold the marker itself, so a marker in a
  shell comment does not count, and a file a heredoc in the same command rewrites is judged as it
  was before. The hook expands a leading `~/`, `$HOME` or `${HOME}` in its path, and a variable
  the same command sets once to a literal. A path inside a folder or file that `D=$(mktemp …)`
  made in the same command (literal arguments only, no `..`, glob or other expansion) is judged
  through the command without being read, but only when every other command in it is on a short
  allowlist: a literal assignment, `cd` or `mkdir -p` to a literal path or one inside the folder,
  `cat` fed only by a quoted heredoc, `echo` or `printf` with no substitution or glob (literal text
  when redirected), and redirects only to literal paths or ones inside the folder. Any other
  command (`ln -s`, `cp -r`, `find -exec`, `sh`, `xargs`, a script, a glob) refuses the post. Every
  mention of the variable counts toward "sets once", heredoc text included, since what reads as a
  heredoc may run. Any other `$` or backtick in the path refuses the post. It reads a
  relative path from the folder an earlier `cd` or `pushd` in the command moved to, or else from
  the session's directory; a relative path after a `cd` it cannot follow (`cd "$D"`, `cd -`,
  `popd`, a `cd` inside `( … )`) refuses the post. A file it cannot read yet (one a heredoc in the
  same command writes), a `mktemp` one, or `-` (standard input) is judged and scanned through the
  command text. The command may write the body file only with a heredoc into `cat > <file>` (an
  unquoted one without `$` or backtick), or `printf` or `echo` of literal text; any other step that
  names the file (`cat .env >> b.md`, `cp`, `ln`, `sed -i`, a script whose heredoc names it)
  refuses the post. What the command text cannot show is scanned at run time: the hook puts the
  mod's `bin/gh` shim first on `PATH` for every Bash command, so a `gh issue` or `gh pr` call from
  the command, a script or `xargs` runs it first. The shim scans the finished arguments (after
  `$(…)` and `xargs`), every `-F` or `--body-file` file and a body read from `-` (standard input,
  held in memory and passed on) with `gitleaks`, and sends nothing on a finding, an unreadable
  body file or a failed scan. Read-only verbs (`view`, `list`, `status`, `diff`, `checks`,
  `checkout`) and other nouns pass untouched. The hook makes the shim executable once per load,
  since the install drops the file's mode; when that fails, a post is refused and other commands
  still run. A `gh` called by absolute path (`/usr/bin/gh`), a command that resets `PATH`, or a
  shim that is not executable bypasses the scan: the guard catches accidents, not deliberate
  leaks. A check that breaks refuses the post.
  It reads heredoc lines as the heredoc's body, a backslash as an escape and a
  `#` that starts a word as a comment; global flags before the noun (`gh -R a/b pr comment`); and
  a short flag's attached value (`-bx`, `-F/abs/b.md`, `-F=/abs/b.md`). Several inline posts in one
  command (`gh issue close 1 -c …; gh issue close 2 -c …`) must each carry the marker. It refuses a
  post with a body that it cannot place: one inside quotes (`bash -c '…'`), `$(…)`, a shell
  function or after a wrapper it does not know (`xargs -I {}`, `stdbuf`), a repeated body flag (gh
  posts the last), a second post next to a body file, and a heredoc whose text mentions such a
  call: write that file with the Write tool. The refusal names the one plain command to send
  instead.

It reads a command's words, not what the shell would run. It sees `rm` and `gh` after `sudo`,
`timeout`, `env`, `nice`, `xargs`, `X=1`, `do`, `then` or `(`, but misses `rm` inside `xargs -I`,
`find -exec`, `bash -c '…'` and `trap '…'`. It also misses bodies posted by `gh api`, `gh release`
or `gh pr create --fill`; the `rm` rule reads heredoc lines as commands of their own. A variable
whose name the shell builds at run time (`eval "$(printf …)=…"`, `declare {C..E}=…`) can make it
read a different body file than `gh` posts, and the file actually posted then goes out unchecked.

A session reads `CLAUDE_CODE_PLUGIN_DIRS` when it starts: one started before the mod existed runs
without it, and so do its subagents, until it is restarted. A desktop-app session also keeps the
version it started with; it reloads a changed mod only when `CLAUDE_CODE_PLUGIN_DIR_WATCH=1` is set.

Each spawn and each refusal is a line in `~/.claude/mods-log/harness-rules.jsonl`. A refused Bash
command is logged whole, unless it also posts with `gh`: then it is logged without its command,
since the post's body may hold a secret. The guard cannot see a `gh` post that another mod's hook
makes beneath the guard's own call (its `gitleaks` run, its log write): the engine skips every
hook already on the call stack (the recursion skip, `next.origin` in the engine types). Test it
with `claude plugin test ai-harnesses/settings/claude/mods/harness-rules`. `deno task test` skips
it; CI runs it for every mod, on the Claude Code version pinned in `.woodpecker.yml`.

Claude Code's built-in worktree features nest checkouts under `<repo>/.claude/worktrees/`, which
repo tooling then walks. The `git-flow` skill tells the agent to create worktrees by hand instead;
don't tick the worktree option when starting a desktop session.

Codex picks up changes on the next session start.
