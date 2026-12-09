// Runs the spawn guard and the direction hook from `settings/codex/hooks/` the way each harness
// runs them: rendered into a cold home, the command line from the rendered `hooks.json` through
// the shell, one JSON on stdin.
import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { dirname, fromFileUrl, join } from "jsr:@std/path@^1.0.0"
import { ADAPTERS, loadConfig } from "./engine.ts"
import type { HarnessName } from "./schema.ts"
import { loadSource } from "./source.ts"

const ROOT = fromFileUrl(new URL(`.`, import.meta.url))
const config = await loadConfig(join(ROOT, `config.jsonc`))
const source = await loadSource(ROOT)

interface Ran {
  code: number
  stdout: string
  stderr: string
}

/** Renders `harness` into a temp home and a temp `$HOME`, runs `test`, then deletes both. */
async function withHomes(
  harness: HarnessName,
  test: (homes: { harness: string; user: string; hooks: Record<string, unknown> }) => Promise<void>,
) {
  const harnessHome = await Deno.makeTempDir()
  const user = await Deno.makeTempDir()
  try {
    for (const file of ADAPTERS[harness].render(source, config.harnesses[harness])) {
      if (!file.path.startsWith(`hooks`)) continue
      await Deno.mkdir(dirname(join(harnessHome, file.path)), { recursive: true })
      await Deno.writeTextFile(join(harnessHome, file.path), file.content)
    }
    const hooks = JSON.parse(await Deno.readTextFile(join(harnessHome, `hooks.json`)))
    await test({ harness: harnessHome, user, hooks })
  } finally {
    await Deno.remove(harnessHome, { recursive: true })
    await Deno.remove(user, { recursive: true })
  }
}

/** Runs a hook's command line through the shell with `stdin`, deno on PATH. */
async function run(command: string, stdin: string, env: Record<string, string>): Promise<Ran> {
  const child = new Deno.Command(`sh`, {
    args: [`-lc`, command],
    stdin: `piped`,
    stdout: `piped`,
    stderr: `piped`,
    env: { ...env, PATH: `${dirname(Deno.execPath())}:${Deno.env.get(`PATH`)}` },
  }).spawn()
  const writer = child.stdin.getWriter()
  await writer.write(new TextEncoder().encode(stdin))
  await writer.close()
  const { code, stdout, stderr } = await child.output()
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
  return { code, stdout: decode(stdout), stderr: decode(stderr) }
}

/** What Codex 0.174 calls `spawn_agent` in a hook: the `collaboration` namespace, then the tool. */
const SPAWN_TOOL = `collaborationspawn_agent`

/** A PreToolUse input for `spawn_agent` with these arguments. */
const spawn = (args: Record<string, unknown>) =>
  JSON.stringify({ hook_event_name: `PreToolUse`, tool_name: SPAWN_TOOL, tool_input: args })

interface Group {
  matcher: string
  hooks: { command: string; onFailure?: string; additionalContextLimit?: number }[]
}

/** Runs the rendered Codex spawn guard on each input and hands the results to `check`. */
function spawnGuard(stdins: string[], check: (ran: Ran[]) => void) {
  return withHomes(`codex`, async ({ harness, hooks }) => {
    const groups = (hooks.hooks as { PreToolUse: Group[] }).PreToolUse
    const group = groups.find((g) => new RegExp(g.matcher).test(SPAWN_TOOL))!
    assertEquals(group.hooks[0].onFailure, `block`)
    const ran = []
    for (const stdin of stdins) {
      ran.push(await run(group.hooks[0].command, stdin, { CODEX_HOME: harness }))
    }
    check(ran)
  })
}

Deno.test(`the spawn guard matches spawn_agent, namespaced or bare, and no shell command`, async () => {
  await withHomes(`codex`, ({ hooks }) => {
    const groups = (hooks.hooks as { PreToolUse: Group[] }).PreToolUse
    const matching = (tool: string) => groups.filter((g) => new RegExp(g.matcher).test(tool))
    const spawnGroup = matching(SPAWN_TOOL)
    assertEquals(spawnGroup.length, 1)
    assertEquals(matching(`spawn_agent`), spawnGroup)
    assertEquals(matching(`Agent`), spawnGroup)
    assertEquals(matching(`Bash`).includes(spawnGroup[0]), false)
    return Promise.resolve()
  })
})

Deno.test(`the spawn guard refuses a spawn that forks the conversation, by default or by "all"`, async () => {
  await spawnGuard(
    [spawn({ agent_type: `reviewer`, message: `x` }), spawn({ fork_turns: `all`, message: `x` })],
    (ran) => {
      for (const r of ran) {
        assertEquals(r.code, 2)
        assertStringIncludes(r.stderr, `fork_turns: "none"`)
      }
    },
  )
})

Deno.test(`the spawn guard refuses the built-in worker and names implementer`, async () => {
  await spawnGuard([spawn({ agent_type: `worker`, fork_turns: `none` })], ([ran]) => {
    assertEquals(ran.code, 2)
    assertStringIncludes(ran.stderr, `implementer`)
  })
})

Deno.test(`the spawn guard lets a fresh implementer, explorer or untyped agent through`, async () => {
  const fresh = [`implementer`, `explorer`, undefined].map((agent_type) =>
    spawn({ agent_type, fork_turns: `none`, message: `x` })
  )
  await spawnGuard(fresh, (ran) => {
    for (const r of ran) assertEquals(r, { code: 0, stdout: ``, stderr: `` })
  })
})

Deno.test(`the spawn guard refuses input it cannot read`, async () => {
  await spawnGuard([`not json`], ([ran]) => {
    assertEquals(ran.code, 2)
    assertStringIncludes(ran.stderr, `could not read`)
  })
})

const DIRECTION = `<!-- owner only -->\n# Direction\n\nShip small.\n`

/** Writes the direction into the temp `$HOME`. */
async function writeDirection(user: string) {
  await Deno.mkdir(join(user, `sync/code/ai-memory`), { recursive: true })
  await Deno.writeTextFile(join(user, `sync/code/ai-memory/direction.md`), DIRECTION)
}

/** The rendered Codex SessionStart group. */
const sessionStart = (hooks: Record<string, unknown>) =>
  (hooks.hooks as { SessionStart: Group[] }).SessionStart[0]

Deno.test(`a Codex lead starts with the direction, its comments left out`, async () => {
  await withHomes(`codex`, async ({ harness, user, hooks }) => {
    await writeDirection(user)
    const group = sessionStart(hooks)
    for (const source of [`startup`, `clear`, `compact`]) {
      assertEquals(new RegExp(group.matcher).test(source), true, source)
    }
    assertEquals(new RegExp(group.matcher).test(`resume`), false)
    // The direction is over Codex's default 2,500-token cap on hook output.
    assertEquals(group.hooks[0].additionalContextLimit! > 2500, true)
    const ran = await run(group.hooks[0].command, `{}`, { CODEX_HOME: harness, HOME: user })
    assertEquals(ran.code, 0, ran.stderr)
    assertStringIncludes(ran.stdout, `Contents of ~/sync/code/ai-memory/direction.md`)
    assertStringIncludes(ran.stdout, `# Direction\n\nShip small.`)
    assertEquals(ran.stdout.includes(`owner only`), false)
  })
})

Deno.test(`the Codex direction hook adds nothing when the direction is missing`, async () => {
  await withHomes(`codex`, async ({ harness, user, hooks }) => {
    const ran = await run(sessionStart(hooks).hooks[0].command, `{}`, {
      CODEX_HOME: harness,
      HOME: user,
    })
    assertEquals(ran, { code: 0, stdout: ``, stderr: `` })
  })
})

Deno.test(`a Codex subagent starts without the direction, and a lead's transcript keeps it`, async () => {
  await withHomes(`codex`, async ({ harness, user, hooks }) => {
    await writeDirection(user)
    await Deno.mkdir(join(harness, `sessions`))
    const transcript = async (name: string, source: unknown) => {
      const path = join(harness, `sessions`, name)
      const meta = { type: `session_meta`, payload: { id: name, source } }
      await Deno.writeTextFile(path, JSON.stringify(meta) + `\n`)
      return JSON.stringify({ hook_event_name: `SessionStart`, transcript_path: path })
    }
    const spawned = { subagent: { thread_spawn: { parent_thread_id: `p`, agent_role: `x` } } }
    const command = sessionStart(hooks).hooks[0].command
    const env = { CODEX_HOME: harness, HOME: user }
    const sub = await run(command, await transcript(`sub.jsonl`, spawned), env)
    assertEquals(sub, { code: 0, stdout: ``, stderr: `` })
    const lead = await run(command, await transcript(`lead.jsonl`, `exec`), env)
    assertStringIncludes(lead.stdout, `Ship small.`)
  })
})

Deno.test(`an Antigravity session starts with the direction as a system message`, async () => {
  await withHomes(`antigravity`, async ({ harness, user, hooks }) => {
    await writeDirection(user)
    // The rendered command names `$HOME/.gemini/config`; link it to the temp home.
    await Deno.mkdir(join(user, `.gemini`))
    await Deno.symlink(harness, join(user, `.gemini/config`))
    const [handler] = (hooks.direction as { SessionStart: { command: string }[] }).SessionStart
    const ran = await run(handler.command, `{}`, { HOME: user })
    assertEquals(ran.code, 0, ran.stderr)
    const [step] = JSON.parse(ran.stdout).injectSteps
    assertStringIncludes(step.systemMessage.systemMessage, `# Direction\n\nShip small.`)
  })
})
