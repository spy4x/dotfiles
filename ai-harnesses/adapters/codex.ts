// OpenAI Codex: `AGENTS.md`, `skills/<name>/SKILL.md` (plus `agents/openai.yaml` for user-invoked
// skills), `agents/<name>.toml`, and `config.toml` merged key by key with the MCP servers in it,
// rendered into every Codex home, plus the Claude Code mod harness-rules' Codex guard
// (`hooks/harness-rules/`, copied from its source), the spawn guard and the direction hook
// (`hooks/`, from `settings/codex`), all wired in `hooks.json`.

import { parse as parseToml, stringify as stringifyToml } from "jsr:@std/toml@1.0.11"
import { stringify as stringifyYaml } from "jsr:@std/yaml@1.2.0"
import {
  type Adapter,
  codexHook,
  DIRECTION_HOOK,
  GUARD_HOME,
  guardCopies,
  markdown,
  mcpFor,
  modelFor,
  type RenderedFile,
  settingsFile,
} from "./shared.ts"
import { type Source, type SourceFile, targets } from "../source.ts"
import type { AgentFrontmatter, HarnessConfig } from "../schema.ts"
import { DIRECTION_PATH } from "../settings/codex/hooks/direction.ts"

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

/** Refuses a `spawn_agent` call that forks the conversation or asks for `worker`. */
const SPAWN_HOOK = `hooks/spawn.ts`

/**
 * The Claude Code mod's guard files for a Codex home, and the `hooks.json` that runs the guard on
 * every shell command and patch, the spawn guard on every `spawn_agent` (`Agent` is its alias),
 * and the direction hook when a lead's session starts, clears or compacts (it reads the session's
 * transcript to skip subagents). Codex runs a hook's command
 * with the user's shell and `-lc`; a guard that fails or times out blocks the call, since both
 * guards fail closed. The direction is about 3,500 tokens, over Codex's default 2,500-token cap
 * on hook output.
 */
function guardFiles(source: Source, config: HarnessConfig): RenderedFile[] {
  for (const path of [SPAWN_HOOK, DIRECTION_HOOK]) codexHook(source, path, `Codex`)
  const home = `\${CODEX_HOME:-$HOME/.codex}`
  const deno = `deno run --quiet --no-prompt --no-config`
  const guard = (matcher: string, script: string, statusMessage: string) => ({
    matcher,
    hooks: [{
      type: `command`,
      command: `${deno} ${script}`,
      timeout: 30,
      statusMessage,
      onFailure: `block`,
    }],
  })
  const hooks = {
    hooks: {
      PreToolUse: [
        guard(
          `^(Bash|apply_patch)$`,
          `--allow-env=HOME "${home}/${GUARD_HOME}/guard.ts"`,
          `harness-rules guard`,
        ),
        guard(`^(spawn_agent|Agent)$`, `"${home}/${SPAWN_HOOK}"`, `spawn guard`),
      ],
      SessionStart: [{
        matcher: `^(startup|clear|compact)$`,
        hooks: [{
          type: `command`,
          command:
            `${deno} --allow-env=HOME --allow-read="$HOME/${DIRECTION_PATH},${home}/sessions" ` +
            `"${home}/${DIRECTION_HOOK}"`,
          timeout: 10,
          additionalContextLimit: 8000,
        }],
      }],
    },
  }
  const content = JSON.stringify(hooks, null, 2) + `\n`
  return [...guardCopies(source, `Codex`), settingsFile({ path: `hooks.json`, content }, config)]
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
