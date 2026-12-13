import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { fromFileUrl, join } from "jsr:@std/path@^1.0.0"

const SCRIPT = fromFileUrl(new URL(`./mod-tests.sh`, import.meta.url))
const DENO_JSONC = fromFileUrl(new URL(`../deno.jsonc`, import.meta.url))

/** Runs `tools/mod-tests.sh` with a controlled `PATH` and returns exit code, stdout and stderr. */
async function runModTests(path: string, extraEnv: Record<string, string> = {}) {
  const sh = await which(`sh`)
  const out = await new Deno.Command(sh, {
    args: [SCRIPT],
    env: { PATH: path, ...extraEnv },
    stdout: `piped`,
    stderr: `piped`,
  }).output()
  const dec = new TextDecoder()
  return { code: out.code, stdout: dec.decode(out.stdout), stderr: dec.decode(out.stderr) }
}

/** Resolves a binary from the current PATH so a test's minimal PATH can link to it cleanly. */
async function which(name: string): Promise<string> {
  const out = await new Deno.Command(`sh`, {
    args: [`-c`, `command -v "$1"`, `sh`, name],
    stdout: `piped`,
  }).output()
  assert(out.success, `could not find ${name} on PATH`)
  return new TextDecoder().decode(out.stdout).trim()
}

Deno.test(`runs claude plugin test for every mod when claude is on PATH (spy4x/dotfiles#542)`, async () => {
  const dir = await Deno.makeTempDir({ prefix: `mod-tests-` })
  try {
    const bin = join(dir, `bin`)
    const calls = join(dir, `calls`)
    await Deno.mkdir(bin)
    await Deno.writeTextFile(
      join(bin, `claude`),
      `#!/bin/sh
[ -z "\${FAKE_CLAUDE_DEPTH:-}" ] || exit 99
export FAKE_CLAUDE_DEPTH=1
echo "$*" >>"$FAKE_CLAUDE_CALLS"
exit "\${FAKE_CLAUDE_EXIT:-0}"
`,
      { mode: 0o755 },
    )
    const path = `${bin}:${Deno.env.get(`PATH`)}`

    const ok = await runModTests(path, { FAKE_CLAUDE_CALLS: calls })
    assertEquals(ok.code, 0, ok.stdout + ok.stderr)
    const logged = (await Deno.readTextFile(calls)).trim().split(`\n`)
    assert(
      logged.some((line) =>
        line === `plugin test ai-harnesses/settings/claude/mods/harness-rules/`
      ),
      logged.join(`\n`),
    )

    const fail = await runModTests(path, { FAKE_CLAUDE_CALLS: calls, FAKE_CLAUDE_EXIT: `1` })
    assertEquals(fail.code, 1)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test(`skips with a notice when claude is not on PATH (spy4x/dotfiles#542)`, async () => {
  const dir = await Deno.makeTempDir({ prefix: `mod-tests-no-claude-` })
  try {
    const bin = join(dir, `bin`)
    await Deno.mkdir(bin)
    await Deno.symlink(await which(`dirname`), join(bin, `dirname`))
    const r = await runModTests(bin)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assertStringIncludes(r.stderr, `claude is not on PATH`)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test(`deno task check includes mod-tests (spy4x/dotfiles#542)`, async () => {
  const text = await Deno.readTextFile(DENO_JSONC)
  const checkLine = text.split(`\n`).find((line) => line.includes(`"check":`))
  assert(checkLine, `missing check task in deno.jsonc`)
  assertStringIncludes(checkLine, `mod-tests`)
})
