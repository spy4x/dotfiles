// Google Antigravity (App and the `agy` CLI): `AGENTS.md`, `skills/<name>/SKILL.md` and
// `agents/<name>.md` in `~/.gemini/config`, `settings.json` merged into
// `~/.gemini/antigravity-cli/settings.json` (`agy` CLI only), plus the Claude Code mod
// harness-rules' guard (`hooks/harness-rules/`, copied from its source) wired as a PreToolUse hook
// in `hooks.json`. No MCP servers yet.

import {
  type Adapter,
  codexHook,
  DIRECTION_HOOK,
  GUARD_HOME,
  guardCopies,
  markdown,
  modelFor,
  type RenderedFile,
  settingsFile,
} from "./shared.ts"
import { type Source, targets } from "../source.ts"
import type { HarnessConfig } from "../schema.ts"
import { DIRECTION_PATH } from "../settings/codex/hooks/direction.ts"

/**
 * The guard files and the `hooks.json` that runs the guard on every shell command and file read,
 * write and edit. The file maps a hook name to its events, so the guard takes its own name,
 * `harness-rules`, beside ringmaster's; the file is merged, so other names survive. The guard
 * answers with a JSON `decision`, since Antigravity does not document an exit code that blocks.
 * Under the name `direction`, Codex's direction hook gives each new session the owner's direction.
 */
function guardFiles(source: Source, config: HarnessConfig): RenderedFile[] {
  const command = `deno run --quiet --no-prompt --no-config --allow-env=HOME --allow-read ` +
    `"$HOME/.gemini/config/${GUARD_HOME}/guard.ts" --antigravity`
  const direction = `deno run --quiet --no-prompt --no-config --allow-env=HOME ` +
    `--allow-read="$HOME/${DIRECTION_PATH}" "$HOME/.gemini/config/${DIRECTION_HOOK}" --antigravity`
  const hooks = {
    "harness-rules": {
      PreToolUse: [{
        matcher: `^(run_command|read_file|write_file|edit_file)$`,
        hooks: [{ type: `command`, command, timeout: 30 }],
      }],
    },
    direction: { SessionStart: [{ type: `command`, command: direction, timeout: 10 }] },
  }
  const content = JSON.stringify(hooks, null, 2) + `\n`
  return [
    ...guardCopies(source, `Antigravity`),
    codexHook(source, DIRECTION_HOOK, `Antigravity`),
    settingsFile({ path: `hooks.json`, content }, config),
  ]
}

export const antigravity: Adapter = {
  name: `antigravity`,
  render(source, config) {
    const files: RenderedFile[] = [{ path: `AGENTS.md`, content: source.rules }]

    // Antigravity has no switch for an explicit-only skill, so a user-invoked one renders the same.
    for (const { meta, body, files: extra } of source.skills) {
      if (!targets(meta, `antigravity`)) continue
      const dir = `skills/${meta.name}`
      const frontmatter = {
        name: meta.name,
        description: meta.description,
        ...meta.harness?.antigravity,
      }
      files.push({ path: `${dir}/SKILL.md`, content: markdown(frontmatter, body) })
      for (const file of extra) files.push({ ...file, path: `${dir}/${file.path}` })
    }

    // No effort key exists, and a misspelled tool name can hang the agent, so
    // `tools` renders only from `harness.antigravity`.
    for (const { meta, body } of source.agents) {
      if (!targets(meta, `antigravity`)) continue
      const primary = meta.mode === `primary`
      const frontmatter = {
        name: meta.name,
        description: meta.description,
        model: modelFor(config, meta.tier),
        mainAgent: primary,
        subagent: !primary,
        ...meta.harness?.antigravity,
      }
      files.push({ path: `agents/${meta.name}.md`, content: markdown(frontmatter, body) })
    }
    // CLI settings live outside `~/.gemini/config` (at `config.settingsFile`). Antigravity's
    // `permissions.deny` `read_file` rules match literal paths or `*` (no `**/.age/**` glob), so
    // the `harness-rules` PreToolUse guard in `hooks.json` covers `.age` paths instead.
    for (const file of source.settings.antigravity) {
      const rendered = settingsFile(file, config)
      files.push(file.path === `settings.json` ? { ...rendered, at: `settingsFile` } : rendered)
    }
    files.push(...guardFiles(source, config))
    return files
  },
}
