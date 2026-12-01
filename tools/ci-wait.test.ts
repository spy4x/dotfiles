import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { fromFileUrl, join } from "jsr:@std/path@^1.0.0"

const SCRIPT = fromFileUrl(new URL(`./ci-wait.sh`, import.meta.url))
const ROOT = await Deno.makeTempDir({ prefix: `ci-wait-` })
globalThis.addEventListener(`unload`, () => Deno.removeSync(ROOT, { recursive: true }))

const SHA = `a`.repeat(40)
const URL_GREEN = `https://ci.example.com/repos/1/pipeline/7/1`

/** A combined commit status, as `repos/<repo>/commits/<sha>/status` returns it. */
interface Combined {
  state: `success` | `failure` | `pending` | `error`
  statuses: { context: string; state: string; target_url: string }[]
}

/** The combined status of a head with one Woodpecker check in `state`. */
function one(state: Combined[`state`]): Combined {
  return {
    state,
    statuses: [{ context: `ci/woodpecker/pr/woodpecker`, state, target_url: URL_GREEN }],
  }
}

/**
 * Runs the script for PR 5 of o/r. The fake `gh` logs its arguments, prints SHA for the PR read,
 * and answers the n-th status read with `polls[n]` (the last one repeats) through the real `jq`
 * and the script's own `--jq`. `broken` makes every gh call fail.
 */
async function wait(
  polls: Combined[],
  { args = [`o/r`, `5`], env = {}, broken = false }: {
    args?: string[]
    env?: Record<string, string>
    broken?: boolean
  } = {},
) {
  const dir = await Deno.makeTempDir({ dir: ROOT })
  const bin = join(dir, `bin`)
  await Deno.mkdir(bin)
  for (const [i, poll] of polls.entries()) {
    await Deno.writeTextFile(join(dir, `poll.${i}.json`), JSON.stringify(poll))
  }
  // Without jq the status read exits non-zero, so every test that reaches it fails loudly.
  await Deno.writeTextFile(
    join(bin, `gh`),
    `#!/bin/sh\necho "$*" >>"${dir}/gh.args"\n` +
      (broken ? `exit 1\n` : ``) +
      `[ "$1" = api ] && [ "$3" = --jq ] || exit 2\n` +
      `case $2 in\n` +
      `repos/o/r/pulls/5) echo ${SHA} ;;\n` +
      `repos/o/r/commits/${SHA}/status*)\n` +
      `  n=$(cat "${dir}/n" 2>/dev/null || echo 0); echo $((n + 1)) >"${dir}/n"\n` +
      `  f="${dir}/poll.$n.json"; [ -f "$f" ] || f="${dir}/poll.${polls.length - 1}.json"\n` +
      `  exec jq -r "$4" "$f" ;;\n` +
      `*) exit 2 ;;\nesac\n`,
    { mode: 0o755 },
  )
  const out = await new Deno.Command(SCRIPT, {
    args,
    env: { PATH: `${bin}:/usr/bin:/bin`, CI_WAIT_INTERVAL: `0`, CI_WAIT_DEADLINE: `0`, ...env },
    stdout: `piped`,
    stderr: `piped`,
    // A wait that ignores its deadline is killed here, so its test fails instead of hanging.
    signal: AbortSignal.timeout(10_000),
  }).output()
  return {
    code: out.code,
    stdout: new TextDecoder().decode(out.stdout),
    stderr: new TextDecoder().decode(out.stderr),
    ghArgs: await Deno.readTextFile(join(dir, `gh.args`)).catch(() => ``),
  }
}

Deno.test(`returns 0 on green and prints the head and the pipeline URL`, async () => {
  const r = await wait([one(`success`)])
  assertEquals(r.code, 0, r.stderr)
  assertStringIncludes(r.stdout, `head ${SHA}\nsuccess\n`)
  assertStringIncludes(r.stdout, `ci/woodpecker/pr/woodpecker success ${URL_GREEN}`)
})

Deno.test(`returns 1 on failure and prints the pipeline URL`, async () => {
  const r = await wait([one(`failure`)])
  assertEquals(r.code, 1, r.stderr)
  assertStringIncludes(r.stdout, `ci/woodpecker/pr/woodpecker failure ${URL_GREEN}`)
})

Deno.test(`returns 1 on error`, async () => {
  const r = await wait([one(`error`)])
  assertEquals(r.code, 1, r.stderr)
})

Deno.test(`waits through pending until green`, async () => {
  const r = await wait([one(`pending`), one(`pending`), one(`success`)], {
    env: { CI_WAIT_DEADLINE: `60` },
  })
  assertEquals(r.code, 0, r.stderr)
  assertEquals(r.ghArgs.match(/\/status/g)?.length, 3)
})

Deno.test(`returns 2 at the deadline while pending, without a poll past it`, async () => {
  const r = await wait([one(`pending`)], {
    env: { CI_WAIT_INTERVAL: `1`, CI_WAIT_DEADLINE: `1` },
  })
  assertEquals(r.code, 2, r.stderr)
  assertStringIncludes(r.stderr, `still pending after 1s`)
  assertEquals(r.ghArgs.match(/\/status/g)?.length, 2)
})

Deno.test(`returns 2 when the head has no statuses`, async () => {
  const r = await wait([{ state: `pending`, statuses: [] }])
  assertEquals(r.code, 2, r.stderr)
  assertStringIncludes(r.stderr, `still pending`)
})

Deno.test(`returns 3 when gh fails twice in a row`, async () => {
  const r = await wait([one(`success`)], { broken: true })
  assertEquals(r.code, 3, r.stderr)
  assertStringIncludes(r.stderr, `cannot read PR #5 of o/r`)
  assertEquals(r.ghArgs.trim().split(`\n`).length, 2)
})

Deno.test(`rejects a bad repository and a bad PR number`, async () => {
  for (const args of [[`o/..`, `5`], [`o r`, `5`], [`o/r`, `5/../6`], [`o/r`, `0`], [`o/r`]]) {
    const r = await wait([one(`success`)], { args })
    assertEquals(r.code, 3, `${args}: ${r.stderr}`)
    assertEquals(r.ghArgs, ``)
  }
})

Deno.test(`uses only gh api`, async () => {
  const r = await wait([one(`pending`), one(`success`)], { env: { CI_WAIT_DEADLINE: `60` } })
  const calls = r.ghArgs.trim().split(`\n`)
  assertEquals(calls.filter((call) => !call.startsWith(`api `)), [])
  assertStringIncludes(calls[0], `api repos/o/r/pulls/5 `)
  assertEquals(r.code, 0, r.stderr)
})
