// Codex PreToolUse hook on `spawn_agent` (README → "Codex"): refuses a spawn that copies the
// lead's conversation and a spawn of the built-in `worker`. Exit 2 with the reason on stderr
// refuses the call.

/** Why a spawn is refused, or undefined when it may run. */
export function spawnVerdict(stdin: string): string | undefined {
  let input: { tool_input?: { fork_turns?: unknown; agent_type?: unknown } }
  try {
    input = JSON.parse(stdin)
  } catch {
    return `The spawn guard could not read the input.`
  }
  const args = input?.tool_input
  if (args?.fork_turns !== `none`) {
    return `Pass \`fork_turns: "none"\`: any other value copies your conversation into the ` +
      `agent (global rules, "Subagents": never fork). Give it a complete brief instead.`
  }
  if (args.agent_type === `worker`) {
    return `Spawn \`implementer\` for a change, with a brief that names the worktree, the scope ` +
      `and when it is done, or \`explorer\` for a search. \`worker\` skips the implementer's ` +
      `procedure.`
  }
  return undefined
}

if (import.meta.main) {
  const deny = spawnVerdict(await new Response(Deno.stdin.readable).text())
  if (deny) {
    console.error(deny)
    Deno.exit(2)
  }
}
