// OpenAI Codex: `AGENTS.md`, `skills/<name>/SKILL.md` (plus `agents/openai.yaml` for user-invoked
// skills), `agents/<name>.toml`, and `config.toml` merged key by key with the MCP servers in it,
// rendered into every Codex home, plus the Claude Code mod harness-rules' Codex guard
// (`hooks/harness-rules/`, copied from its source) wired as a PreToolUse hook in `hooks.json`.

import { parse as parseToml, stringify as stringifyToml } from "jsr:@std/toml@1.0.11"
import { stringify as stringifyYaml } from "jsr:@std/yaml@1.2.0"
import {
  type Adapter,
  markdown,
  mcpFor,
  modelFor,
  type RenderedFile,
  settingsFile,
} from "./shared.ts"
import { type Source, type SourceFile, targets } from "../source.ts"
import type { AgentFrontmatter, HarnessConfig } from "../schema.ts"

/** Codex's reasoning effort for a neutral one: a model must advertise `max`, so it gets `xhigh`. */
function effortFor(effort: AgentFrontmatter[`effort`]): string | undefined {
  return effort === `max` ? `xhigh` : effort
}

/** The tracked `config.toml` with the rendered `mcp_servers` added; it may not set its own. */
function withMcp(file: SourceFile, servers: Record<string, unknown>): SourceFile {
  if (Object.keys(servers).length === 0) return file
  const settings = parseToml(file.content)
  if (`mcp_servers` in settings) {
    throw new Error(`settings/codex/config.toml: list servers in mcp.jsonc`)
  }
  return { ...file, content: stringifyToml({ ...settings, mcp_servers: servers }) }
}

/** The mod's guard and the one file it imports, under `settings/claude`. */
const GUARD_DIR = `mods/harness-rules/hooks`
const GUARD_FILES = [`guard.ts`, `rules.ts`]

/** Where the guard lands in a Codex home. */
const GUARD_HOME = `hooks/harness-rules`

/**
 * The Claude Code mod's guard files for a Codex home, and the `hooks.json` that runs the guard on
 * every shell command and patch. Codex runs a hook's command with the user's shell and `-lc`; a
 * hook that fails or times out blocks the call, since the guard fails closed.
 */
function guardFiles(source: Source, config: HarnessConfig): RenderedFile[] {
  const files: RenderedFile[] = GUARD_FILES.map((name) => {
    const path = `${GUARD_DIR}/${name}`
    const file = source.settings.claude.find((f) => f.path === path)
    if (!file) throw new Error(`settings/claude/${path} is missing: Codex runs it as its guard`)
    return { path: `${GUARD_HOME}/${name}`, content: file.content }
  })
  const command = `deno run --quiet --no-prompt --no-config --allow-env=HOME ` +
    `"\${CODEX_HOME:-$HOME/.codex}/${GUARD_HOME}/guard.ts"`
  const hooks = {
    hooks: {
      PreToolUse: [{
        matcher: `^(Bash|apply_patch)$`,
        hooks: [{
          type: `command`,
          command,
          timeout: 30,
          statusMessage: `harness-rules guard`,
          onFailure: `block`,
        }],
      }],
    },
  }
  const content = JSON.stringify(hooks, null, 2) + `\n`
  return [...files, settingsFile({ path: `hooks.json`, content }, config)]
}

export const codex: Adapter = {
  name: `codex`,
  render(source, config) {
    const files: RenderedFile[] = [{ path: `AGENTS.md`, content: source.rules }]

    for (const { meta, body, files: extra } of source.skills) {
      if (!targets(meta, `codex`)) continue
      const dir = `skills/${meta.name}`
      const frontmatter = { name: meta.name, description: meta.description, ...meta.harness?.codex }
      files.push({ path: `${dir}/SKILL.md`, content: markdown(frontmatter, body) })
      for (const file of extra) files.push({ ...file, path: `${dir}/${file.path}` })
      // Codex keeps an explicit-only skill out of the model's context; `$<name>` still runs it.
      if (meta.invocation === `user`) {
        const policy = { policy: { allow_implicit_invocation: false } }
        files.push({ path: `${dir}/agents/openai.yaml`, content: stringifyYaml(policy) })
      }
    }

    for (const { meta, body } of source.agents) {
      if (!targets(meta, `codex`)) continue
      if (meta.mode === `primary`) {
        throw new Error(`agents/${meta.name}.md: Codex has no primary agents; set targets`)
      }
      const role = {
        name: meta.name,
        description: meta.description,
        model: modelFor(config, meta.tier),
        model_reasoning_effort: effortFor(meta.effort),
        developer_instructions: body,
        ...meta.harness?.codex,
      }
      const defined = Object.fromEntries(Object.entries(role).filter(([, v]) => v !== undefined))
      files.push({ path: `agents/${meta.name}.toml`, content: stringifyToml(defined) })
    }

    const servers = Object.fromEntries(
      mcpFor(source, `codex`).map(([serverName, server]) => [serverName, {
        command: server.command,
        ...server.args && { args: server.args },
        ...server.env && { env: server.env },
        ...server.enabled === false && { enabled: false },
        ...server.harness?.codex,
      }]),
    )
    for (const file of source.settings.codex) {
      files.push(settingsFile(file.path === `config.toml` ? withMcp(file, servers) : file, config))
    }
    files.push(...guardFiles(source, config))
    return files
  },
}
