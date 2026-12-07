// Turns rendered files into a plan of filesystem operations against each harness home, and applies
// it.

import { basename, dirname, globToRegExp, join, resolve } from "jsr:@std/path@^1.0.0"
import { parse as parseJsonc } from "jsr:@std/jsonc@^1.0.0"
import { parse as parseToml, stringify as stringifyToml } from "jsr:@std/toml@1.0.11"
import { parse as parseYaml, stringify as stringifyYaml } from "jsr:@std/yaml@1.2.0"
import type { Adapter, RenderedFile } from "./adapters/shared.ts"
import { antigravity } from "./adapters/antigravity.ts"
import { claude } from "./adapters/claude.ts"
import { codex } from "./adapters/codex.ts"
import { dsh } from "./adapters/dsh.ts"
import { opencode } from "./adapters/opencode.ts"
import { denoFileSystem } from "@spy4x/platform/server"
import {
  Config,
  type HarnessConfig,
  HARNESSES,
  type HarnessName,
  type McpServers,
  validate,
} from "./schema.ts"
import type { Source } from "./source.ts"

export const ADAPTERS: Record<HarnessName, Adapter> = {
  claude,
  opencode,
  dsh,
  codex,
  antigravity,
}

/** Lists what the engine wrote into a harness home, so only those files are ever removed. */
export const MANIFEST = `.dotfiles-sync.json`

type Json = Record<string, unknown>
type Action = `skip` | `write` | `remove`

/** A harness that is enabled on this machine, with its home resolved. */
export interface Target {
  name: HarnessName
  /** Names the target in output: the harness, plus the home's folder for per-account homes. */
  label: string
  home: string
  /** Where the harness keeps user-scope MCP servers, when it has a file for them. */
  mcpFile?: string
  /** Where the harness keeps its settings file, when that lives outside `home`. */
  settingsFile?: string
  /** The user's `$HOME`, to expand `~` in MCP server commands. */
  userHome: string
  config: HarnessConfig
}

/** One planned filesystem change. `content` is set for every `write`. */
export interface Op {
  label: string
  path: string
  action: Action
  reason: string
  content?: string
  /** Recomputes `content` from the file as it is at apply time (merged files only). */
  rebuild?: () => Promise<string>
  /** For a `remove`: the harness home. Folders the removal leaves empty go too, up to it. */
  prune?: string
}

/** The environment the engine reads, injectable for tests. */
export interface Env {
  get(key: string): string | undefined
}

export async function loadConfig(path: string): Promise<Config> {
  return validate(Config, parseJsonc(await Deno.readTextFile(path)), path)
}

/** Resolves `$VAR|~/path`: the first `$VAR` that is set, else the first path. `~` is HOME. */
export function resolveHome(spec: string, env: Env): string {
  const home = env.get(`HOME`)
  for (const alternative of spec.split(`|`).map((part) => part.trim())) {
    if (alternative.startsWith(`$`)) {
      const [variable, ...rest] = alternative.slice(1).split(`/`)
      const value = env.get(variable)
      if (value) return resolve(value, ...rest)
      continue
    }
    if (alternative.startsWith(`~`)) {
      if (!home) throw new Error(`HOME is not set; cannot resolve ${alternative}`)
      return resolve(home, alternative.slice(1).replace(/^\//, ``))
    }
    return resolve(alternative)
  }
  throw new Error(`home "${spec}" resolves to nothing`)
}

/** The home a set `$VAR` alternative in `spec` names, if any. */
function fromVariable(spec: string, env: Env): string | undefined {
  for (const alternative of spec.split(`|`).map((part) => part.trim())) {
    if (!alternative.startsWith(`$`)) continue
    const [variable, ...rest] = alternative.slice(1).split(`/`)
    const value = env.get(variable)
    if (value) return resolve(value, ...rest)
  }
}

/** Every home a harness's `home` names: one spec or a list, deduplicated, in order. */
async function homesOf(home: string | string[], env: Env): Promise<string[]> {
  const specs = typeof home === `string` ? [home] : home
  for (const spec of specs) {
    const pinned = fromVariable(spec, env)
    if (pinned) return [pinned]
  }
  const homes: string[] = []
  for (const spec of specs) homes.push(...await resolveHomes(spec, env))
  return [...new Set(homes)]
}

/**
 * Every home `spec` names. Like `resolveHome`, except that a path whose last segment holds a `*`
 * (`~/.config/codex-*`, one folder per account) stands for every directory it matches, sorted:
 * none, one or several. A set `$VAR` before it still wins as the one home.
 */
export async function resolveHomes(spec: string, env: Env): Promise<string[]> {
  const home = resolveHome(spec, env)
  if (!basename(home).includes(`*`)) return [home]
  const pattern = globToRegExp(basename(home))
  const parent = dirname(home)
  return (await denoFileSystem.readDir(parent))
    .filter((entry) => entry.isDirectory && pattern.test(entry.name))
    .map((entry) => join(parent, entry.name))
    .sort()
}

async function exists(path: string): Promise<boolean> {
  return await Deno.lstat(path).then(() => true, () => false)
}

async function onPath(bin: string, env: Env): Promise<boolean> {
  for (const dir of (env.get(`PATH`) ?? ``).split(`:`).filter(Boolean)) {
    if (await exists(join(dir, bin))) return true
  }
  return false
}

/** Harnesses to render on this machine: forced on, or `auto` and installed. */
export async function detect(config: Config, env: Env): Promise<Target[]> {
  const found: Target[] = []
  for (const name of HARNESSES) {
    const harness = config.harnesses[name]
    // A harness with one home per account names the home in every label, so two accounts'
    // changes stay apart in the output: `codex[codex-work] AGENTS.md`.
    const perAccount = [harness.home].flat().some((spec) => spec.includes(`*`))
    for (const home of await homesOf(harness.home, env)) {
      const enabled = harness.enabled === `auto`
        ? await exists(home) || await onPath(harness.bin, env)
        : harness.enabled
      if (!enabled) continue
      const userHome = env.get(`HOME`) ?? ``
      const mcpFile = harness.mcpFile ? resolveHome(harness.mcpFile, env) : undefined
      const settingsFile = harness.settingsFile ? resolveHome(harness.settingsFile, env) : undefined
      const label = perAccount ? `${name}[${basename(home)}]` : name
      found.push({ name, label, home, mcpFile, settingsFile, userHome, config: harness })
    }
  }
  return found
}

/** Plans a plain copy of `content` to `path`. */
async function planCopy(label: string, path: string, content: string): Promise<Op> {
  const lstat = await Deno.lstat(path).catch(() => null)
  if (!lstat) return { label, path, action: `write`, reason: `missing`, content }
  if (lstat.isSymlink) {
    return { label, path, action: `write`, reason: `symlink → real file`, content }
  }
  if (await denoFileSystem.readText(path) === content) {
    return { label, path, action: `skip`, reason: `in sync` }
  }
  return { label, path, action: `write`, reason: `content drift`, content }
}

function isObject(value: unknown): value is Json {
  return typeof value === `object` && value !== null && !Array.isArray(value)
}

/**
 * Overlays the tracked settings on the live ones. A tracked scalar or array
 * replaces the live value; a tracked object replaces the live object's keys one
 * level down and leaves its other keys alone. So `permissions.ask` and
 * `hooks.PreToolUse` are owned by the tracked file, while `permissions.allow`
 * and `theme`, which it does not name, stay whatever the app last saved.
 */
export function mergeSettings(live: Json, tracked: Json): Json {
  const merged: Json = structuredClone(live)
  for (const [key, value] of Object.entries(tracked)) {
    const current = merged[key]
    merged[key] = isObject(value) && isObject(current)
      ? { ...current, ...structuredClone(value) }
      : value
  }
  return merged
}

function canonical(value: unknown): string {
  return JSON.stringify(
    value,
    (_key, inner) =>
      isObject(inner)
        ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => a.localeCompare(b)))
        : inner,
  )
}

/** The live file overlaid with the tracked one: its text before (null if missing) and after. */
async function mergeFile(
  path: string,
  file: RenderedFile,
): Promise<{ before: string | null; after: string; same: boolean }> {
  const [decode, encode] = {
    yaml: [parseYaml, (data: Json) => stringifyYaml(data, { lineWidth: -1 })],
    toml: [parseToml, (data: Json) => stringifyToml(data)],
    json: [JSON.parse, (data: Json) => JSON.stringify(data, null, 2) + `\n`],
  }[file.merge!] as [(text: string) => unknown, (data: Json) => string]
  const tracked = decode(file.content)
  if (!isObject(tracked)) throw new Error(`tracked ${file.path} is not a mapping`)
  const before = await denoFileSystem.readText(path)
  let live: unknown = {}
  try {
    live = before === null ? {} : decode(before) ?? {}
  } catch {
    throw new Error(`${path} does not parse — fix it by hand; refusing to overwrite it`)
  }
  if (!isObject(live)) throw new Error(`${path} is not a mapping; refusing to overwrite it`)
  const merged = mergeSettings(live, tracked)
  // A file that does not exist yet is written as tracked, comments and all.
  return {
    before,
    after: before === null ? file.content : encode(merged),
    same: before !== null && canonical(merged) === canonical(live),
  }
}

/** Plans a key-level merge of a tracked JSON, YAML or TOML settings file into the live one. */
async function planMerge(label: string, path: string, file: RenderedFile): Promise<Op> {
  const { before, after, same } = await mergeFile(path, file)
  if (same) return { label, path, action: `skip`, reason: `in sync` }
  const reason = before === null ? `missing` : `tracked keys differ`
  return {
    label,
    path,
    action: `write`,
    reason,
    content: after,
    rebuild: async () => (await mergeFile(path, file)).after,
  }
}

/**
 * Replaces `path` with `content` through a temp file and a rename, so a reader (a running Claude
 * Code rewrites its own config) never sees a half-written file. Keeps the file's mode: some of
 * these files hold credentials.
 */
async function writeAtomic(path: string, content: string): Promise<void> {
  const mode = await Deno.stat(path).then((stat) => stat.mode, () => null)
  const temp = `${path}.${crypto.randomUUID()}.tmp`
  try {
    await Deno.writeTextFile(temp, content)
    if (mode !== null) await Deno.chmod(temp, mode & 0o777)
    await Deno.rename(temp, path)
  } catch (error) {
    await Deno.remove(temp).catch(() => {})
    throw error
  }
}

/**
 * Every change that brings one harness home in line with the rendered files. The manifest lists
 * the files this engine copied there, so a file dropped from the source is removed, and a file
 * the engine never wrote is never touched.
 */
export async function planTarget(target: Target, rendered: RenderedFile[]): Promise<Op[]> {
  const manifestPath = join(target.home, MANIFEST)
  const previous: string[] =
    JSON.parse(await denoFileSystem.readText(manifestPath) ?? `{}`).files ?? []
  const ops: Op[] = []
  const copied: string[] = []
  const seen = new Set<string>()
  for (const file of rendered) {
    if (seen.has(file.path)) throw new Error(`${target.label}: two items render ${file.path}`)
    seen.add(file.path)
    if (file.at && !target[file.at]) {
      throw new Error(`${target.label}: config has no ${file.at} for ${file.path}`)
    }
    const path = file.at ? target[file.at]! : join(target.home, file.path)
    const label = `${target.label} ${file.path}`
    if (file.merge) {
      ops.push(await planMerge(`${label} (merge of tracked keys)`, path, file))
    } else {
      copied.push(file.path)
      ops.push(await planCopy(label, path, file.content))
    }
  }

  for (const rel of previous.filter((file) => !seen.has(file))) {
    const path = join(target.home, rel)
    if (await exists(path)) {
      ops.push({
        label: `${target.label} ${rel}`,
        path,
        action: `remove`,
        reason: `no longer tracked`,
        prune: target.home,
      })
    }
  }
  const manifest = JSON.stringify({ files: copied.sort() }, null, 2) + `\n`
  ops.push(await planCopy(`${target.label} sync manifest`, manifestPath, manifest))
  return ops
}

/** MCP servers with a leading `~/` in the command, args and env values replaced by `home`. */
export function expandMcp(servers: McpServers, home: string): McpServers {
  const expand = (text: string) => text.startsWith(`~/`) ? join(home, text.slice(2)) : text
  return Object.fromEntries(
    Object.entries(servers).map(([name, server]) => [name, {
      ...server,
      command: expand(server.command),
      ...server.args && { args: server.args.map(expand) },
      ...server.env &&
        { env: Object.fromEntries(Object.entries(server.env).map(([k, v]) => [k, expand(v)])) },
    }]),
  )
}

/** Every change needed on every detected harness. */
export async function plan(source: Source, found: Target[]): Promise<Op[]> {
  const ops: Op[] = []
  for (const target of found) {
    const expanded = { ...source, mcp: expandMcp(source.mcp, target.userHome) }
    ops.push(...await planTarget(target, ADAPTERS[target.name].render(expanded, target.config)))
  }
  return ops
}

/** Carries out every `write` and `remove`; returns how many files changed. */
export async function apply(ops: Op[]): Promise<number> {
  let changed = 0
  for (const op of ops) {
    if (op.action === `skip`) continue
    // Merged files are re-read now: the app that owns the file may have saved since the plan.
    const content = op.rebuild ? await op.rebuild() : op.content ?? ``
    // Deno.writeTextFile follows symlinks; remove one first so the write creates a real file.
    const lstat = await Deno.lstat(op.path).catch(() => null)
    if (lstat && (lstat.isSymlink || op.action === `remove`)) await Deno.remove(op.path)
    if (op.action === `remove` && op.prune) await removeEmptyFolders(dirname(op.path), op.prune)
    if (op.action === `write`) {
      await Deno.mkdir(dirname(op.path), { recursive: true })
      if (op.rebuild) await writeAtomic(op.path, content)
      else await Deno.writeTextFile(op.path, content)
    }
    changed++
  }
  return changed
}

/**
 * Removes `folder`, then each parent, while it is empty, and stops below `home`: a deleted skill
 * leaves no empty folder behind, and the harness home itself always stays.
 */
async function removeEmptyFolders(folder: string, home: string): Promise<void> {
  while (folder.startsWith(`${home}/`)) {
    if ((await denoFileSystem.readDir(folder)).length > 0) return
    await denoFileSystem.remove(folder)
    folder = dirname(folder)
  }
}
