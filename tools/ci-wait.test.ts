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

/** A GitHub Actions check run, as `repos/<repo>/commits/<sha>/check-runs` lists it. */
interface CheckRun {
  id: number
  name: string
  check_suite: { id: number }
  status: string
  conclusion: string | null
  html_url: string
}

const URL_RUN = `https://github.com/o/r/actions/runs/9/job/9`

let runId = 0

/** A check run named `name` in `status`, ended with `conclusion` once completed, in `suite`. */
function run(
  status: string,
  conclusion: string | null = null,
  name = `check`,
  suite = 1,
): CheckRun {
  return { id: ++runId, name, status, conclusion, html_url: URL_RUN, check_suite: { id: suite } }
}

/** A GitHub Actions workflow run, as `repos/<repo>/actions/runs` lists it. */
interface WorkflowRun {
  id: number
  workflow_id: number
  event: string
  check_suite_id: number
}

/** No statuses: the head of a repository whose only CI is GitHub Actions. */
const NONE: Combined = { state: `pending`, statuses: [] }

/**
 * Runs the script for PR 5 of o/r. The fake `gh` logs its arguments, prints SHA for the PR read,
 * and answers the n-th status read with `polls[n]` and the n-th check-runs read with `checks[n]`
 * (the last one of each repeats) through the real `jq` and the script's own `--jq`. Every
 * workflow-runs read answers `workflowRuns`. `broken` makes every gh call fail.
 */
async function wait(
  polls: Combined[],
  { args = [`o/r`, `5`], env = {}, broken = false, checks = [[]], workflowRuns = [] }: {
    args?: string[]
    checks?: CheckRun[][]
    workflowRuns?: WorkflowRun[]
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
  for (const [i, runs] of checks.entries()) {
    await Deno.writeTextFile(join(dir, `checks.${i}.json`), JSON.stringify({ check_runs: runs }))
  }
  await Deno.writeTextFile(
    join(dir, `runs.json`),
    JSON.stringify({ workflow_runs: workflowRuns }),
  )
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
      `repos/o/r/actions/runs?head_sha=${SHA}*) exec jq -r "$4" "${dir}/runs.json" ;;\n` +
      `repos/o/r/commits/${SHA}/check-runs*)\n` +
      `  n=$(cat "${dir}/c" 2>/dev/null || echo 0); echo $((n + 1)) >"${dir}/c"\n` +
      `  f="${dir}/checks.$n.json"; [ -f "$f" ] || f="${dir}/checks.${checks.length - 1}.json"\n` +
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
    // A deadline of 0 with a 1-second interval leaves room for exactly one poll however slow the
    // machine is, so the count below depends on the script, never on the clock.
    env: { CI_WAIT_INTERVAL: `1`, CI_WAIT_DEADLINE: `0` },
  })
  assertEquals(r.code, 2, r.stderr)
  assertStringIncludes(r.stderr, `still pending after 0s`)
  assertEquals(r.ghArgs.match(/\/status/g)?.length, 1)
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

Deno.test(`returns 0 when the only CI is a green check run and prints its URL`, async () => {
  const r = await wait([NONE], { checks: [[run(`completed`, `success`)]] })
  assertEquals(r.code, 0, r.stderr)
  assertStringIncludes(r.stdout, `head ${SHA}\nsuccess\ncheck success ${URL_RUN}`)
})

Deno.test(`WIP with only a skipped cla stays pending (spy4x/dotfiles#603)`, async () => {
  const wip = one(`pending`)
  wip.statuses[0].context = `ci/woodpecker/pr/wip`
  const r = await wait([wip], {
    checks: [[run(`completed`, `skipped`, `cla`)]],
    env: { CI_WAIT_INTERVAL: `1` },
  })
  assertEquals(r.code, 2)
  assertStringIncludes(r.stdout, `head ${SHA}\npending\ncla skipped ${URL_RUN}`)
})

Deno.test(`a skipped cla leaves a successful Woodpecker status green`, async () => {
  const r = await wait([one(`success`)], {
    checks: [[run(`completed`, `skipped`, `cla`)]],
    env: { CI_WAIT_INTERVAL: `1` },
  })
  assertEquals(r.code, 0)
  assertStringIncludes(r.stdout, `cla skipped ${URL_RUN}`)
})

Deno.test(`neutral checks alone stay pending`, async () => {
  const r = await wait([NONE], {
    checks: [[run(`completed`, `neutral`)]],
    env: { CI_WAIT_INTERVAL: `1` },
  })
  assertEquals(r.code, 2)
})

Deno.test(`returns 1 when a check run ends red, even beside a green status`, async () => {
  for (const conclusion of [`failure`, `cancelled`, `timed_out`, `action_required`]) {
    const r = await wait([one(`success`)], {
      checks: [[run(`completed`, conclusion), run(`completed`, `success`, `lint`)]],
    })
    assertEquals(r.code, 1, `${conclusion}: ${r.stderr}`)
    assertStringIncludes(r.stdout, `check ${conclusion} ${URL_RUN}`)
  }
})

Deno.test(`ignores the check runs of a workflow run that a newer run replaced`, async () => {
  const workflowRuns = [
    { id: 10, workflow_id: 7, event: `pull_request`, check_suite_id: 100 },
    { id: 11, workflow_id: 7, event: `pull_request`, check_suite_id: 101 },
    { id: 12, workflow_id: 8, event: `pull_request`, check_suite_id: 102 },
  ]
  const template = run(`completed`, `cancelled`, `shard \${{ matrix.shard }}`, 100)
  const r = await wait([NONE], {
    workflowRuns,
    checks: [[template, run(`completed`, `success`, `shard 1`, 101)]],
  })
  assertEquals(r.code, 0, r.stderr)
  assertEquals(r.stdout.includes(`matrix`), false, r.stdout)
  const pending = await wait([NONE], {
    workflowRuns,
    checks: [[template, run(`in_progress`, null, `shard 1`, 101)], [
      template,
      run(`completed`, `success`, `shard 1`, 101),
    ]],
    env: { CI_WAIT_DEADLINE: `60` },
  })
  assertEquals(pending.code, 0, pending.stderr)
  assertEquals(pending.ghArgs.match(/\/check-runs/g)?.length, 2)
  const other = await wait([NONE], {
    workflowRuns,
    checks: [[
      run(`completed`, `failure`, `lint`, 102),
      run(`completed`, `success`, `shard 1`, 101),
    ]],
  })
  assertEquals(other.code, 1, `another workflow's red run still counts: ${other.stderr}`)
  const push = await wait([NONE], {
    workflowRuns: [
      { id: 20, workflow_id: 9, event: `push`, check_suite_id: 200 },
      { id: 21, workflow_id: 9, event: `pull_request`, check_suite_id: 201 },
    ],
    checks: [[run(`completed`, `failure`, `ci`, 200), run(`completed`, `success`, `ci`, 201)]],
  })
  assertEquals(push.code, 1, `a pull_request run replaces no push run: ${push.stderr}`)
})

Deno.test(`returns 1 on a red status while a check run still runs`, async () => {
  const r = await wait([one(`failure`)], { checks: [[run(`in_progress`)]] })
  assertEquals(r.code, 1, r.stderr)
})

Deno.test(`waits while either source is pending`, async () => {
  for (
    const [status, checks] of [
      [one(`pending`), [run(`completed`, `success`)]],
      [one(`success`), [run(`in_progress`)]],
      [NONE, [run(`completed`, `success`), run(`queued`)]],
      [NONE, [run(`completed`, `stale`)]],
    ] as const
  ) {
    const r = await wait([status], { checks: [[...checks]] })
    assertEquals(r.code, 2, `${JSON.stringify(checks)}: ${r.stderr}`)
  }
})

Deno.test(`waits through running check runs until green`, async () => {
  const r = await wait([NONE], {
    checks: [[run(`queued`)], [run(`in_progress`)], [run(`completed`, `success`)]],
    env: { CI_WAIT_DEADLINE: `60` },
  })
  assertEquals(r.code, 0, r.stderr)
  assertEquals(r.ghArgs.match(/\/check-runs/g)?.length, 3)
})

Deno.test(`returns 3 when the check runs cannot be read`, async () => {
  const r = await wait([one(`success`)], { checks: [] })
  assertEquals(r.code, 3, r.stderr)
  assertStringIncludes(r.stderr, `cannot read the check runs of ${SHA} in o/r`)
})

Deno.test(`ignores ci/woodpecker/pr/wip so WIP alone stays pending (spy4x/dotfiles#542)`, async () => {
  const wip = (state: Combined[`state`]) => ({
    context: `ci/woodpecker/pr/wip`,
    state,
    target_url: URL_GREEN,
  })
  const full = (state: Combined[`state`]) => ({
    context: `ci/woodpecker/pr/ci`,
    state,
    target_url: URL_GREEN,
  })

  const wipOnly = await wait([{ state: `success`, statuses: [wip(`success`)] }])
  assertEquals(wipOnly.code, 2, wipOnly.stderr)
  assertStringIncludes(wipOnly.stderr, `still pending`)
  assertEquals(wipOnly.stdout.includes(`pr/wip`), false, wipOnly.stdout)

  const waited = await wait([
    { state: `success`, statuses: [wip(`success`)] },
    { state: `pending`, statuses: [wip(`success`), full(`pending`)] },
    { state: `success`, statuses: [wip(`success`), full(`success`)] },
  ], { env: { CI_WAIT_DEADLINE: `60` } })
  assertEquals(waited.code, 0, waited.stderr)
  assertEquals(waited.ghArgs.match(/\/status/g)?.length, 3)
  assertEquals(waited.stdout.includes(`pr/wip`), false, waited.stdout)
  assertStringIncludes(waited.stdout, `ci/woodpecker/pr/ci success ${URL_GREEN}`)

  // A failed or cancelled pr/wip status must not mask a green full pipeline.
  const redWipGreenFull = await wait([{
    state: `error`,
    statuses: [wip(`error`), full(`success`)],
  }])
  assertEquals(redWipGreenFull.code, 0, redWipGreenFull.stderr)
  assertEquals(redWipGreenFull.stdout.includes(`pr/wip`), false, redWipGreenFull.stdout)
})
