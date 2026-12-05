// The Codex side of this mod: a PreToolUse hook command. Codex writes one JSON to stdin; exit 2
// with the reason on stderr refuses the tool call, exit 0 with no output lets it run. It judges
// with the same rules.ts as register.ts, so a rule changed there changes for both harnesses.
// `deno task ai` copies this file and rules.ts into every Codex home (adapters/codex.ts). It
// imports nothing else, so it runs offline from a cold cache.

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

if (import.meta.main) {
  const stdin = await new Response(Deno.stdin.readable).text()
  const verdict = guardVerdict(stdin, Deno.env.get(`HOME`))
  if (verdict.deny) {
    console.error(verdict.deny)
    Deno.exit(2)
  }
}
