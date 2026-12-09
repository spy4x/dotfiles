// What every adapter produces, and the helpers they share. Adapters are pure: source in, files
// out, no filesystem access, so each one is tested against golden files alone.

import { extname } from "jsr:@std/path@^1.0.0"
import { stringify } from "jsr:@std/yaml@1.2.0"
import type { HarnessConfig, HarnessName, McpServer } from "../schema.ts"
import { type Source, type SourceFile, targets } from "../source.ts"

/** One file for a harness home. `merge` files are overlaid on the live file, never copied. */
export interface RenderedFile {
  /** Relative to the harness home. */
  path: string
  content: string
  merge?: `json` | `toml`
  /**
   * Set when the file lives outside the harness home (`mcpFile` or `settingsFile`); `path` is a
   * label.
   */
  at?: `mcpFile` | `settingsFile`
}

export interface Adapter {
  name: HarnessName
  /** Renders every canonical item that targets this harness. */
  render(source: Source, config: HarnessConfig): RenderedFile[]
}

/** The servers that ship to `harness`: listed for it. A server with `enabled: false` is kept. */
export function mcpFor(source: Source, harness: HarnessName): [string, McpServer][] {
  return Object.entries(source.mcp).filter(([, server]) => targets(server, harness))
}

/** A Markdown file with YAML frontmatter; keys with an undefined value are left out. */
export function markdown(frontmatter: Record<string, unknown>, body: string): string {
  const defined = Object.fromEntries(Object.entries(frontmatter).filter(([, v]) => v !== undefined))
  return `---\n${stringify(defined, { lineWidth: -1 })}---\n\n${body}`
}

/** A settings file: merged when `config.merge` names it, copied otherwise. */
export function settingsFile(file: SourceFile, config: HarnessConfig): RenderedFile {
  if (!config.merge.includes(file.path)) return { ...file }
  const ext = extname(file.path)
  if (ext === `.json`) return { ...file, merge: `json` }
  if (ext === `.toml`) return { ...file, merge: `toml` }
  throw new Error(`settings ${file.path}: only JSON and TOML files can be merged`)
}

/** The Claude Code mod's guard and the one file it imports, under `settings/claude`. */
const GUARD_DIR = `mods/harness-rules/hooks`
const GUARD_FILES = [`guard.ts`, `rules.ts`]

/** Where the guard lands in a Codex or Antigravity home. */
export const GUARD_HOME = `hooks/harness-rules`

/**
 * The harness-rules mod's guard files, copied byte for byte to `GUARD_HOME` for a harness that
 * runs them as a hook. `harness` names it in the error when the source lacks one.
 */
export function guardCopies(source: Source, harness: string): RenderedFile[] {
  return GUARD_FILES.map((name) => {
    const path = `${GUARD_DIR}/${name}`
    const file = source.settings.claude.find((f) => f.path === path)
    if (!file) {
      throw new Error(`settings/claude/${path} is missing: ${harness} runs it as its guard`)
    }
    return { path: `${GUARD_HOME}/${name}`, content: file.content }
  })
}

/** The session-start hook that gives a lead the owner's direction, kept under `settings/codex`. */
export const DIRECTION_HOOK = `hooks/direction.ts`

/**
 * The file that hook reads, relative to home. The hook keeps its own copy, since it runs alone in
 * the harness home; `codex-hooks.test.ts` fails when the two differ.
 */
export const DIRECTION_PATH = `sync/code/ai-memory/direction.md`

/** A hook script from `settings/codex`; `harness` names it in the error when the source lacks it. */
export function codexHook(source: Source, path: string, harness: string): RenderedFile {
  const file = source.settings.codex.find((f) => f.path === path)
  if (!file) throw new Error(`settings/codex/${path} is missing: ${harness} runs it as a hook`)
  return { path, content: file.content }
}

/** The model for a tier, or undefined when the item has no tier or the harness maps it to null. */
export function modelFor(config: HarnessConfig, tier: string | undefined): string | undefined {
  if (!tier) return undefined
  return config.tiers[tier as keyof typeof config.tiers] ?? undefined
}
