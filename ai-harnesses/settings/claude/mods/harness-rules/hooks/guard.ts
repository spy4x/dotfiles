// The Codex and Antigravity side of this mod: a PreToolUse hook command. It judges with the same
// rules.ts as register.ts, so a rule changed there changes for every harness. Both write one JSON
// to stdin.
// - Codex: exit 2 with the reason on stderr refuses the tool call, exit 0 with no output lets it
//   run.
// - Antigravity (`--antigravity`): stdout gets `{"decision":"deny","reason":...}` or
//   `{"decision":"allow"}`, exit 0. It reads the file a write_file replaces, so it needs
//   `--allow-read`.
// `deno task ai` copies this file and rules.ts into every Codex and Antigravity home
// (adapters/codex.ts, adapters/antigravity.ts). It imports nothing else, so it runs offline from
// a cold cache.

import { ageVerdict, ALLOW, bashVerdict, uuidVerdict, type Verdict } from "./rules.ts"

/** One file an apply_patch touches: its paths (a move has two) and its removed and added lines. */
interface PatchedFile {
  paths: string[]
  removed: string[]
  added: string[]
}

const FILE_HEADER = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/
const MOVE_TO = /^\*\*\* Move to: (.+)$/

/** The files of a Codex apply_patch body, in order. */
function patchedFiles(patch: string): PatchedFile[] {
  const files: PatchedFile[] = []
  let updating = false
  for (const line of patch.split(/\r?\n/)) {
    // Like Codex: an indented header counts, except inside an Update File section, where an
    // indented line is context and only the line's end is trimmed.
    const text = updating ? line.trimEnd() : line.trim()
    const header = text.match(FILE_HEADER)
    const move = text.match(MOVE_TO)
    if (header) updating = text.startsWith(`*** Update`)
    if (header) files.push({ paths: [header[1].trim()], removed: [], added: [] })
    else if (move) files.at(-1)?.paths.push(move[1].trim())
    else if (line.startsWith(`+`)) files.at(-1)?.added.push(line.slice(1))
    else if (line.startsWith(`-`)) files.at(-1)?.removed.push(line.slice(1))
  }
  return files
}

/** Judges an apply_patch: no file inside a `.age` folder, no new version 4 UUID call in code. */
function patchVerdict(patch: string): Verdict {
  for (const { paths, removed, added } of patchedFiles(patch)) {
    for (const path of paths) {
      const verdict = [
        ageVerdict(path),
        uuidVerdict(path, removed.join(`\n`), added.join(`\n`)),
      ].find((v) => v.deny)
      if (verdict) return verdict
    }
  }
  return ALLOW
}

/**
 * Judges one Codex PreToolUse input. Shell commands and patches get the mod's rules; other tools
 * pass. Input it cannot read is refused: this is a security guard, so it fails closed.
 */
export function guardVerdict(stdin: string, home: string | undefined): Verdict {
  let input: { tool_name?: unknown; tool_input?: { command?: unknown }; cwd?: unknown }
  try {
    input = JSON.parse(stdin)
  } catch {
    input = {}
  }
  const tool = input?.tool_name
  const command = input?.tool_input?.command
  if (typeof tool !== `string`) return { deny: `The harness-rules guard could not read the input.` }
  if (tool !== `Bash` && tool !== `apply_patch`) return ALLOW
  if (typeof command !== `string`) {
    return { deny: `The harness-rules guard could not read the ${tool} command.` }
  }
  if (tool === `apply_patch`) return patchVerdict(command)
  const age = ageVerdict(command)
  if (age.deny) return age
  const cwd = typeof input.cwd === `string` ? input.cwd : undefined
  return bashVerdict(command, { cwd, home })
}

/** Reads a file's text, or undefined when it cannot (missing, unreadable). */
export type ReadText = (path: string) => Promise<string | undefined>

/** The arguments each guarded Antigravity tool must carry, all strings. */
const ANTIGRAVITY_ARGS: Record<string, string[]> = {
  run_command: [`CommandLine`],
  read_file: [`Path`],
  write_file: [`Path`, `Content`],
  edit_file: [`Path`, `Target`, `Replacement`],
}

/** `path` resolved against `cwd` when relative and a cwd is known. */
function resolved(path: string, cwd: string | undefined): string {
  if (path.startsWith(`/`) || !cwd) return path
  return `${cwd.replace(/\/+$/, ``)}/${path}`
}

/**
 * Judges one Antigravity PreToolUse input. Shell commands, file reads, writes and edits get the
 * mod's rules; other tools pass. A write is judged like Claude Code's Write: against the file it
 * replaces (or, with `Append`, the file plus the new text), so a call the file already had is no
 * refusal. Input it cannot read is refused: this is a security guard, so it fails closed.
 */
export async function antigravityVerdict(
  stdin: string,
  home: string | undefined,
  read: ReadText,
): Promise<Verdict> {
  let input: { toolCall?: { name?: unknown; args?: Record<string, unknown> }; cwd?: unknown }
  try {
    input = JSON.parse(stdin)
  } catch {
    input = {}
  }
  const tool = input?.toolCall?.name
  if (typeof tool !== `string`) return { deny: `The harness-rules guard could not read the input.` }
  if (!Object.hasOwn(ANTIGRAVITY_ARGS, tool)) return ALLOW
  const required = ANTIGRAVITY_ARGS[tool]
  const args = input.toolCall?.args ?? {}
  if (required.some((name) => typeof args[name] !== `string`)) {
    return { deny: `The harness-rules guard could not read the ${tool} arguments.` }
  }
  const arg = (name: string) => args[name] as string
  const cwd = typeof input.cwd === `string` ? input.cwd : undefined
  if (tool === `run_command`) {
    const age = ageVerdict(arg(`CommandLine`))
    return age.deny ? age : bashVerdict(arg(`CommandLine`), { cwd, home })
  }
  const path = arg(`Path`)
  const age = ageVerdict(path)
  if (age.deny || tool === `read_file`) return age
  if (tool === `edit_file`) return uuidVerdict(path, arg(`Target`), arg(`Replacement`))
  const existing = (await read(resolved(path, cwd))) ?? ``
  const after = args.Append === true ? existing + arg(`Content`) : arg(`Content`)
  return uuidVerdict(path, existing, after)
}

if (import.meta.main) {
  const stdin = await new Response(Deno.stdin.readable).text()
  const home = Deno.env.get(`HOME`)
  if (Deno.args.includes(`--antigravity`)) {
    const read: ReadText = (path) => Deno.readTextFile(path).catch(() => undefined)
    const verdict = await antigravityVerdict(stdin, home, read)
    const decision = verdict.deny
      ? { decision: `deny`, reason: verdict.deny }
      : { decision: `allow` }
    console.log(JSON.stringify(decision))
  } else {
    const verdict = guardVerdict(stdin, home)
    if (verdict.deny) {
      console.error(verdict.deny)
      Deno.exit(2)
    }
  }
}
