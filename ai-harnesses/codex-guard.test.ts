// Runs the harness-rules mod's Codex guard the way Codex runs a PreToolUse hook: one JSON on
// stdin, exit 2 with a reason on stderr to refuse. It lives outside the mod because
// `claude plugin test` loads every `*.test.ts` under a mod with its own kit only.
import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { dirname, fromFileUrl, join } from "jsr:@std/path@^1.0.0"
import { codex } from "./adapters/codex.ts"
import { loadConfig } from "./engine.ts"
import { loadSource } from "./source.ts"

const GUARD = fromFileUrl(
  new URL(`settings/claude/mods/harness-rules/hooks/guard.ts`, import.meta.url),
)

/** A version 4 UUID call, built from parts so this file holds none. */
const V4_CALL = `crypto.random` + `UUID()`

interface Ran {
  code: number
  stdout: string
  stderr: string
}

/** Runs `command` with `stdin` and the given environment additions. */
async function run(
  command: string[],
  stdin: string,
  env: Record<string, string> = {},
): Promise<Ran> {
  const child = new Deno.Command(command[0], {
    args: command.slice(1),
    stdin: `piped`,
    stdout: `piped`,
    stderr: `piped`,
    env,
  }).spawn()
  const writer = child.stdin.getWriter()
  await writer.write(new TextEncoder().encode(stdin))
  await writer.close()
  const { code, stdout, stderr } = await child.output()
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
  return { code, stdout: decode(stdout), stderr: decode(stderr) }
}

/** The guard on this stdin, with the permissions the rendered hook grants. */
const guard = (stdin: string) =>
  run(
    [Deno.execPath(), `run`, `--quiet`, `--no-prompt`, `--no-config`, `--allow-env=HOME`, GUARD],
    stdin,
    {
      HOME: `/home/x`,
    },
  )

/** A PreToolUse input as Codex writes it. */
const input = (tool_name: string, command: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    session_id: `s`,
    hook_event_name: `PreToolUse`,
    cwd: `/home/x/code/app`,
    tool_name,
    tool_input: { command },
    ...extra,
  })

/** An apply_patch body that changes one file. */
const patch = (header: string, lines: string[]) =>
  [`*** Begin Patch`, header, `@@`, ...lines, `*** End Patch`].join(`\n`)

Deno.test(`codex guard refuses rm of a variable path with exit 2 and a reason`, async () => {
  const ran = await guard(input(`Bash`, `rm -rf "$EMPTY"/`))
  assertEquals(ran.code, 2)
  assertStringIncludes(ran.stderr, `variable`)
})

Deno.test(`codex guard refuses a shell read inside a .age folder`, async () => {
  const ran = await guard(input(`Bash`, `cat /home/x/.age/key.txt`))
  assertEquals(ran.code, 2)
  assertStringIncludes(ran.stderr, `env-key-copy.ts`)
})

Deno.test(`codex guard refuses gh pr merge --admin`, async () => {
  const ran = await guard(input(`Bash`, `gh pr merge 1 --repo a/b --squash --admin`))
  assertEquals(ran.code, 2)
  assertStringIncludes(ran.stderr, `--admin`)
})

Deno.test(`codex guard lets a plain shell command through silently`, async () => {
  assertEquals(await guard(input(`Bash`, `ls`)), { code: 0, stdout: ``, stderr: `` })
})

Deno.test(`codex guard judges a shell command that comes without a cwd`, async () => {
  const stdin = JSON.stringify({ tool_name: `Bash`, tool_input: { command: `rm -rf "$D"` } })
  assertEquals((await guard(stdin)).code, 2)
})

Deno.test(`codex guard refuses a patch that adds a version 4 UUID call to code`, async () => {
  const body = patch(`*** Update File: src/a.ts`, [`-const id = x`, `+const id = ${V4_CALL}`])
  const ran = await guard(input(`apply_patch`, body))
  assertEquals(ran.code, 2)
  assertStringIncludes(ran.stderr, `version 7`)
})

Deno.test(`codex guard refuses a new file or a move whose code adds the call`, async () => {
  const added = patch(`*** Add File: src/b.ts`, [`+export const id = ${V4_CALL}`])
  assertEquals((await guard(input(`apply_patch`, added))).code, 2)
  const moved = patch(`*** Update File: notes.txt\n*** Move to: src/c.ts`, [`+${V4_CALL}`])
  assertEquals((await guard(input(`apply_patch`, moved))).code, 2)
})

Deno.test(`codex guard refuses a patch that touches a file inside a .age folder`, async () => {
  const ran = await guard(input(`apply_patch`, patch(`*** Update File: .age/key.txt`, [`+x`])))
  assertEquals(ran.code, 2)
  assertStringIncludes(ran.stderr, `.age`)
})

Deno.test(`codex guard reads an indented file header, as Codex's parser trims it`, async () => {
  const age = patch(`  *** Add File: .age/key.txt`, [`+x`])
  assertEquals((await guard(input(`apply_patch`, age))).code, 2)
  const v4 = patch(`\t*** Add File: src/d.ts`, [`+${V4_CALL}`])
  assertEquals((await guard(input(`apply_patch`, v4))).code, 2)
})

Deno.test(`codex guard keeps an indented header inside an update as context, as Codex does`, async () => {
  const body = patch(`*** Update File: src/a.ts`, [` *** Add File: notes.md`, `+${V4_CALL}`])
  assertEquals((await guard(input(`apply_patch`, body))).code, 2)
})

Deno.test(`codex guard lets a plain patch through, .age named in its text included`, async () => {
  const body = patch(`*** Update File: .gitignore`, [`-dist/`, `+dist/`, `+.age/`])
  assertEquals(await guard(input(`apply_patch`, body)), { code: 0, stdout: ``, stderr: `` })
})

Deno.test(`codex guard lets other tools through`, async () => {
  const ran = await guard(input(`mcp__x__y`, `rm -rf "$D"`))
  assertEquals(ran, { code: 0, stdout: ``, stderr: `` })
})

Deno.test(`codex guard refuses input it cannot read, since it guards security`, async () => {
  for (const stdin of [`not json`, `{"tool_name":"Bash","tool_input":{}}`]) {
    const ran = await guard(stdin)
    assertEquals(ran.code, 2, stdin)
    assertStringIncludes(ran.stderr, `could not read`)
  }
})

Deno.test(`the rendered Codex hook refuses rm of a variable path from a cold home`, async () => {
  const root = fromFileUrl(new URL(`.`, import.meta.url))
  const config = await loadConfig(join(root, `config.jsonc`))
  const files = codex.render(await loadSource(root), config.harnesses.codex)
  const home = await Deno.makeTempDir()
  try {
    for (const file of files.filter((f) => f.path.startsWith(`hooks`))) {
      await Deno.mkdir(dirname(join(home, file.path)), { recursive: true })
      await Deno.writeTextFile(join(home, file.path), file.content)
    }
    const hooks = JSON.parse(await Deno.readTextFile(join(home, `hooks.json`)))
    const [group] = hooks.hooks.PreToolUse
    assertEquals(new RegExp(group.matcher).test(`Bash`), true)
    assertEquals(new RegExp(group.matcher).test(`apply_patch`), true)
    assertEquals(new RegExp(group.matcher).test(`mcp__bash`), false)
    const [handler] = group.hooks
    assertEquals(handler.onFailure, `block`)
    // Codex runs a hook's command line through the shell with -lc; deno comes from PATH.
    const ran = await run([`sh`, `-lc`, handler.command], input(`Bash`, `rm -rf "$EMPTY"/`), {
      CODEX_HOME: home,
      PATH: `${dirname(Deno.execPath())}:${Deno.env.get(`PATH`)}`,
    })
    assertEquals(ran.code, 2, ran.stderr)
    assertStringIncludes(ran.stderr, `variable`)
  } finally {
    await Deno.remove(home, { recursive: true })
  }
})
