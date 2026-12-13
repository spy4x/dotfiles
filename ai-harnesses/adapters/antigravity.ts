// Google Antigravity (App and the `agy` CLI): `AGENTS.md` (and `GEMINI.md` when the rules pass
// one file's cap), `skills/<name>/SKILL.md` and
// `agents/<name>.md` in `~/.gemini/config`, `settings.json` merged into
// `~/.gemini/antigravity-cli/settings.json` (`agy` CLI only), plus the Claude Code mod
// harness-rules' guard (`hooks/harness-rules/`, copied from its source) wired as a PreToolUse hook
// in `hooks.json`. No MCP servers yet.

import {
  type Adapter,
  codexHook,
  DIRECTION_HOOK,
  DIRECTION_PATH,
  GUARD_HOME,
  guardCopies,
  markdown,
  modelFor,
  type RenderedFile,
  settingsFile,
} from "./shared.ts"
import { type Source, targets } from "../source.ts"
import type { HarnessConfig } from "../schema.ts"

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

/** Antigravity cuts each rules file after this many bytes, on a line boundary, and says nothing. */
export const RULES_FILE_MAX_BYTES = 24_000

/** Character offsets of top-level `# ` headings outside fenced code blocks. */
function headingOffsets(text: string): number[] {
  const offsets: number[] = []
  let fence = ``
  let offset = 0
  for (const line of text.split(`\n`)) {
    const trimmed = line.trim()
    const marker = /^(`{3,}|~{3,})/.exec(trimmed)?.[1]
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && marker === trimmed) {
        fence = ``
      }
    } else if (marker) {
      fence = marker
    } else if (line.startsWith(`# `)) {
      offsets.push(offset)
    }
    offset += line.length + 1
  }
  return offsets
}

/**
 * The rules as the two files Antigravity loads from one directory, `AGENTS.md` and `GEMINI.md`:
 * whole in `AGENTS.md` when they fit, else cut at the last top-level heading outside fenced code
 * blocks that keeps `AGENTS.md` within the cap. Throws when no such cut fits both files.
 */
export function rulesFiles(rules: string): RenderedFile[] {
  const bytes = (text: string) => new TextEncoder().encode(text).byteLength
  if (bytes(rules) <= RULES_FILE_MAX_BYTES) return [{ path: `AGENTS.md`, content: rules }]
  const cut = headingOffsets(rules)
    .filter((index) => index > 0 && bytes(rules.slice(0, index)) <= RULES_FILE_MAX_BYTES)
    .at(-1)
  if (cut === undefined || bytes(rules.slice(cut)) > RULES_FILE_MAX_BYTES) {
    throw new Error(`the rules do not fit two Antigravity files of ${RULES_FILE_MAX_BYTES} bytes`)
  }
  return [
    { path: `AGENTS.md`, content: rules.slice(0, cut) },
    { path: `GEMINI.md`, content: rules.slice(cut) },
  ]
}

export const antigravity: Adapter = {
  name: `antigravity`,
  render(source, config) {
    const files = rulesFiles(source.rules)

    // Antigravity has no switch for an explicit-only skill, so a user-invoked one is not rendered;
    // a session reads it from its source file ("Layering" in the rules).
    for (const { meta, body, files: extra } of source.skills) {
      if (!targets(meta, `antigravity`) || meta.invocation === `user`) continue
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
