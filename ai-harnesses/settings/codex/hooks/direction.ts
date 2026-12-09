// Session-start hook for Codex and, with `--antigravity`, Antigravity (README → "Codex"): gives
// the lead the owner's direction, as Claude Code's harness-rules mod does. Fail-open: without a
// readable file it adds nothing.

/**
 * Where the owner's direction lives, relative to home (global rules, "Direction"). The adapters
 * keep a copy in `adapters/shared.ts` for the read permission they grant.
 */
export const DIRECTION_PATH = `sync/code/ai-memory/direction.md`

/** The context a session starts with, or undefined when the direction is missing or empty. */
export function directionContext(text: string | undefined): string | undefined {
  const direction = text?.replace(/<!--[\s\S]*?-->\n*/g, ``).trim()
  if (!direction) return undefined
  return `Contents of ~/${DIRECTION_PATH}, the owner's current direction ("Direction" in the ` +
    `global rules):\n\n${direction}`
}

/**
 * Whether a Codex transcript belongs to a subagent: its first line, the session's metadata, names
 * a spawn. Subagents get their direction in the brief ("Direction"), so they skip the hook. An
 * unreadable transcript counts as a lead's.
 */
export function isSubagent(firstLine: string | undefined): boolean {
  try {
    return JSON.parse(firstLine ?? ``)?.payload?.source?.subagent !== undefined
  } catch {
    return false
  }
}

/** The first line of the transcript the hook input names, or undefined. */
async function transcriptHead(stdin: string): Promise<string | undefined> {
  try {
    const path = JSON.parse(stdin)?.transcript_path
    if (typeof path !== `string`) return undefined
    return (await Deno.readTextFile(path)).split(`\n`, 1)[0]
  } catch {
    return undefined
  }
}

/** The hook's stdout: plain text for Codex, a system message step for Antigravity. */
export function hookOutput(context: string | undefined, antigravity: boolean): string {
  if (!antigravity) return context ?? ``
  if (!context) return `{}`
  return JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: context } }] })
}

if (import.meta.main) {
  const antigravity = Deno.args.includes(`--antigravity`)
  const stdin = await new Response(Deno.stdin.readable).text()
  if (!antigravity && isSubagent(await transcriptHead(stdin))) Deno.exit(0)
  const home = Deno.env.get(`HOME`)
  const text = home
    ? await Deno.readTextFile(`${home}/${DIRECTION_PATH}`).catch(() => undefined)
    : undefined
  const out = hookOutput(directionContext(text), antigravity)
  if (out) console.log(out)
}
