// Runs the harness-rules mod's guard the way Antigravity runs a PreToolUse hook: one JSON on
// stdin, a JSON verdict on stdout with `decision` set to `deny` or `allow`, exit 0. It lives
// outside the mod because `claude plugin test` loads every `*.test.ts` under a mod with its own
// kit only.
import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { dirname, fromFileUrl, join } from "jsr:@std/path@^1.0.0"
import { antigravity } from "./adapters/antigravity.ts"
import { loadConfig } from "./engine.ts"
import { loadSource } from "./source.ts"

const GUARD = fromFileUrl(
  new URL(`settings/claude/mods/harness-rules/hooks/guard.ts`, import.meta.url),
)

/** A version 4 UUID call, built from parts so this file holds none. */
const V4_CALL = `crypto.random` + `UUID()`

/** A path inside a `.age` folder, built as a string only: the guard judges text. */
const AGE_PATH = `/home/x/` + `.age/key.txt`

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

/** The verdict Antigravity reads: exit 0 and one JSON object on stdout with a decision. */
interface Decision {
  decision: `allow` | `deny`
  reason?: string
}

/** The guard on this stdin, with the permissions the rendered hook grants; checks exit 0. */
async function guard(stdin: string): Promise<Decision> {
  const ran = await run(
    [
      Deno.execPath(),
      `run`,
      `--quiet`,
      `--no-prompt`,
      `--no-config`,
      `--allow-env=HOME`,
      `--allow-read`,
      GUARD,
      `--antigravity`,
    ],
    stdin,
    { HOME: `/home/x` },
  )
  assertEquals(ran.code, 0, ran.stderr)
  return JSON.parse(ran.stdout)
}

/** A PreToolUse input as Antigravity writes it. */
const input = (name: string, args: Record<string, unknown>, cwd = `/home/x/code/app`) =>
  JSON.stringify({
    toolCall: { id: `t1`, name, args },
    hookEventName: `PreToolUse`,
    cwd,
    stepIdx: 3,
    conversationId: `c1`,
    workspacePaths: [cwd],
  })

/** Asserts a refusal whose reason names `part`. */
function assertDeny(verdict: Decision, part: string): void {
  assertEquals(verdict.decision, `deny`)
  assertStringIncludes(verdict.reason ?? ``, part)
}

const ALLOWED: Decision = { decision: `allow` }

Deno.test(`antigravity guard refuses read_file of a path inside a .age folder`, async () => {
  assertDeny(await guard(input(`read_file`, { Path: AGE_PATH })), `env-key-copy.ts`)
})

Deno.test(`antigravity guard lets read_file of an ordinary path through`, async () => {
  assertEquals(await guard(input(`read_file`, { Path: `/home/x/code/app/a.ts` })), ALLOWED)
})

Deno.test(`antigravity guard refuses run_command rm of a variable path`, async () => {
  assertDeny(await guard(input(`run_command`, { CommandLine: `rm -rf "$EMPTY"/` })), `variable`)
})

Deno.test(`antigravity guard refuses run_command reading inside a .age folder`, async () => {
  const verdict = await guard(input(`run_command`, { CommandLine: `cat ~/x/` + `.age/key` }))
  assertDeny(verdict, `env-key-copy.ts`)
})

Deno.test(`antigravity guard refuses run_command gh pr merge --admin`, async () => {
  const verdict = await guard(
    input(`run_command`, { CommandLine: `gh pr merge 1 --admin --repo a/b` }),
  )
  assertDeny(verdict, `--admin`)
})

Deno.test(`antigravity guard lets a plain run_command through`, async () => {
  assertEquals(await guard(input(`run_command`, { CommandLine: `ls` })), ALLOWED)
})

Deno.test(`antigravity guard refuses write_file that adds a version 4 UUID call`, async () => {
  const args = { Path: `src/a.ts`, Content: `export const id = ${V4_CALL}\n` }
  assertDeny(await guard(input(`write_file`, args)), `version 7`)
})

Deno.test(`antigravity guard lets write_file keep a call the file already had`, async () => {
  const dir = await Deno.makeTempDir()
  try {
    const text = `export const id = ${V4_CALL}\n`
    await Deno.writeTextFile(join(dir, `a.ts`), text)
    // Relative to cwd, as the existing file is found there.
    const keep = { Path: `a.ts`, Content: `// kept\n${text}` }
    assertEquals(await guard(input(`write_file`, keep, dir)), ALLOWED)
    // Appending a second call adds one.
    const append = { Path: join(dir, `a.ts`), Content: text, Append: true }
    assertDeny(await guard(input(`write_file`, append, dir)), `version 7`)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test(`antigravity guard refuses write_file inside a .age folder`, async () => {
  assertDeny(await guard(input(`write_file`, { Path: AGE_PATH, Content: `x` })), `.age`)
})

Deno.test(`antigravity guard refuses edit_file whose Replacement adds the call`, async () => {
  const args = { Path: `src/a.ts`, Target: `const id = x`, Replacement: `const id = ${V4_CALL}` }
  assertDeny(await guard(input(`edit_file`, args)), `version 7`)
})

Deno.test(`antigravity guard lets edit_file keep a call its Target already had`, async () => {
  const call = `const id = ${V4_CALL}`
  const args = { Path: `src/a.ts`, Target: call, Replacement: `${call} // kept` }
  assertEquals(await guard(input(`edit_file`, args)), ALLOWED)
})

Deno.test(`antigravity guard refuses edit_file inside a .age folder`, async () => {
  const args = { Path: AGE_PATH, Target: `a`, Replacement: `b` }
  assertDeny(await guard(input(`edit_file`, args)), `.age`)
})

Deno.test(`antigravity guard lets other tools through`, async () => {
  assertEquals(await guard(input(`search_web`, { query: `rm -rf "$D"` })), ALLOWED)
})

Deno.test(`antigravity guard refuses input it cannot read, since it guards security`, async () => {
  const unreadable = [
    `not json`,
    `{"toolCall":{"args":{}}}`,
    input(`run_command`, {}),
    input(`read_file`, { Path: 1 }),
    input(`write_file`, { Path: `a.ts` }),
    input(`edit_file`, { Path: `a.ts`, Target: `a` }),
  ]
  for (const stdin of unreadable) assertDeny(await guard(stdin), `could not read`)
})

Deno.test(`the rendered Antigravity hook refuses rm of a variable path from a cold home`, async () => {
  const root = fromFileUrl(new URL(`.`, import.meta.url))
  const config = await loadConfig(join(root, `config.jsonc`))
  const files = antigravity.render(await loadSource(root), config.harnesses.antigravity)
  const home = await Deno.makeTempDir()
  try {
    const agy = join(home, `.gemini/config`)
    for (const file of files.filter((f) => f.path.startsWith(`hooks`))) {
      await Deno.mkdir(dirname(join(agy, file.path)), { recursive: true })
      await Deno.writeTextFile(join(agy, file.path), file.content)
    }
    const hooks = JSON.parse(await Deno.readTextFile(join(agy, `hooks.json`)))
    const [group] = hooks[`harness-rules`].PreToolUse
    for (const tool of [`run_command`, `read_file`, `write_file`, `edit_file`]) {
      assertEquals(new RegExp(group.matcher).test(tool), true, tool)
    }
    assertEquals(new RegExp(group.matcher).test(`run_command_x`), false)
    const [handler] = group.hooks
    // Whether agy runs the command through a shell is undocumented; this assumes it does.
    const ran = await run(
      [`sh`, `-c`, handler.command],
      input(`run_command`, { CommandLine: `rm -rf "$EMPTY"/` }),
      { HOME: home, PATH: `${dirname(Deno.execPath())}:${Deno.env.get(`PATH`)}` },
    )
    assertEquals(ran.code, 0, ran.stderr)
    assertDeny(JSON.parse(ran.stdout), `variable`)
  } finally {
    await Deno.remove(home, { recursive: true })
  }
})
