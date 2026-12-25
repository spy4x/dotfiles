import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { fromFileUrl, join } from "jsr:@std/path@^1.0.0"

const TOOLS = fromFileUrl(new URL(`./`, import.meta.url))
const ROOT = await Deno.makeTempDir({ prefix: `merge-on-green-` })
globalThis.addEventListener(`unload`, () => Deno.removeSync(ROOT, { recursive: true }))

const URL_RED = `https://ci.example.com/repos/1/pipeline/7/1`

/** A combined commit status, as `repos/<repo>/commits/<sha>/status` returns it. */
interface Combined {
  state: `success` | `failure` | `pending`
  statuses: { context: string; state: string; target_url: string }[]
}

/** The combined status of a head with one Woodpecker check in `state`. */
function one(state: Combined[`state`]): Combined {
  return {
    state,
    statuses: [{ context: `ci/woodpecker/pr/woodpecker`, state, target_url: URL_RED }],
  }
}

/** A GitHub Actions check run, as `repos/<repo>/commits/<sha>/check-runs` lists it. */
interface CheckRun {
  name: string
  status: string
  conclusion: string | null
  html_url: string
}

const RUNNING: CheckRun = {
  name: `check`,
  status: `in_progress`,
  conclusion: null,
  html_url: `https://github.com/o/r/actions/runs/1/job/1`,
}

/** No statuses at all: the head of a repository without CI, or one whose CI has not reported. */
const NONE: Combined = { state: `pending`, statuses: [] }

/** One PR of o/r as the fake GitHub serves it. */
interface Pr {
  number: number
  title?: string
  /** Status reads in order; the last one repeats. */
  polls: Combined[]
  /** How many check runs the head has, all still in progress. */
  checkRuns?: number
  /** The head's check runs, in place of checkRuns. */
  checks?: CheckRun[]
  protected?: boolean
  /** Paths of CI config present at the head. */
  ci?: string[]
  /** A path whose contents read fails with a server error instead of a 404. */
  contentsError?: string
  deleteFails?: boolean
  /** The result of each pr-is-mine.sh run, in order; runs past the list pass. */
  mine?: (`pass` | `fail`)[]
  /** GitHub's `mergeable` until conflictAfter; null, still being computed, unless set. */
  mergeable?: boolean
  /** The PR has a merge conflict once its head's status was read this many times. */
  conflictAfter?: number
  /** The PR's head is another commit once the first head's status was read this many times. */
  movesAfter?: number
  /** What gh prints for each refused merge call, in order; the call after them merges. */
  refusals?: string[]
}

const sha = (n: number) => String(n).repeat(40).slice(0, 40)

const MOVED = `b`.repeat(40)

/** The fake serves a PR by how often its head's status was read; reads past this one repeat it. */
const LAST_PULL = 4

const PENDING_CHECK = `gh: Required status check "ci/woodpecker/pr/ci" is pending. (HTTP 405)`

/**
 * Runs merge-on-green.sh, copied with the real ci-wait.sh and a fake pr-is-mine.sh into a temp
 * dir, against a fake `gh` that logs each call and answers from JSON files named after the
 * endpoint through the real `jq`. A missing file is a 404, as GitHub answers.
 */
async function run(
  prs: Pr[],
  { args = prs.map((p) => `o/r:${p.number}:/wt`), env = {} }: {
    args?: string[]
    env?: Record<string, string>
  } = {},
) {
  const dir = await Deno.makeTempDir({ dir: ROOT })
  const bin = join(dir, `bin`)
  const api = join(dir, `api`)
  await Deno.mkdir(bin)
  await Deno.mkdir(api)
  const put = (path: string, body: unknown) =>
    Deno.writeTextFile(join(api, path.replaceAll(`/`, `_`)), JSON.stringify(body))
  for (const p of prs) {
    const head = sha(p.number)
    for (let reads = 0; reads <= LAST_PULL; reads++) {
      await put(`repos/o/r/pulls/${p.number}.${reads}`, {
        title: p.title ?? `feat: ${p.number}`,
        head: {
          sha: reads >= (p.movesAfter ?? Infinity) ? MOVED : head,
          ref: `feat/x-${p.number}`,
        },
        base: { ref: `main` },
        mergeable: reads >= (p.conflictAfter ?? Infinity) ? false : p.mergeable ?? null,
      })
    }
    for (const [i, poll] of p.polls.entries()) {
      await put(`repos/o/r/commits/${head}/status.${i}`, poll)
    }
    await Deno.writeTextFile(join(api, `${head}.polls`), String(p.polls.length - 1))
    const runs = p.checks ?? Array.from({ length: p.checkRuns ?? 0 }, () => RUNNING)
    await put(`repos/o/r/commits/${head}/check-runs`, {
      total_count: runs.length,
      check_runs: runs,
    })
    await put(`repos/o/r/actions/runs`, { workflow_runs: [] })
    await put(`repos/o/r/branches/main`, { protected: p.protected ?? false })
    for (const path of p.ci ?? []) await put(`repos/o/r/contents/${path}`, {})
    if (p.contentsError) {
      await Deno.writeTextFile(
        join(api, `repos/o/r/contents/${p.contentsError}`.replaceAll(`/`, `_`) + `.fail`),
        `gh: Server Error (HTTP 502)`,
      )
    }
    const refusals = p.refusals ?? []
    for (const [i, message] of refusals.entries()) {
      await Deno.writeTextFile(join(api, `repos_o_r_pulls_${p.number}_merge.${i}.fail`), message)
    }
    await put(`repos/o/r/pulls/${p.number}/merge.${refusals.length}`, { merged: true })
    if (!p.deleteFails) await put(`repos/o/r/git/refs/heads/feat/x-${p.number}`, {})
    await Deno.writeTextFile(join(dir, `mine.${p.number}`), (p.mine ?? []).join(`\n`) + `\n`)
  }
  // Without jq every read with --jq exits non-zero, so every test that reaches one fails loudly.
  await Deno.writeTextFile(
    join(bin, `gh`),
    `#!/bin/sh\necho "$*" >>"${dir}/gh.args"\n` +
      `[ "$1" = api ] || exit 2\n` +
      `ep= jq= silent= prev=\n` +
      `for a; do\n` +
      `  case $prev in --jq) jq=$a ;; esac\n` +
      `  case $a in repos/*) [ -n "$ep" ] || ep=$a ;; --silent) silent=1 ;; esac\n` +
      `  prev=$a\n` +
      `done\n` +
      `f="${api}/$(printf %s "\${ep%%\\?*}" | tr / _)"\n` +
      `case $ep in */status*)\n` +
      `  sha=\${ep#repos/o/r/commits/}; sha=\${sha%%/*}\n` +
      `  n=$(cat "${dir}/$sha.n" 2>/dev/null || echo 0); echo $((n + 1)) >"${dir}/$sha.n"\n` +
      `  last=$(cat "${api}/$sha.polls"); [ "$n" -le "$last" ] || n=$last\n` +
      `  f="$f.$n" ;;\n` +
      `repos/o/r/pulls/*/merge)\n` +
      `  n=$(cat "$f.n" 2>/dev/null || echo 0); echo $((n + 1)) >"$f.n"\n` +
      `  f="$f.$n" ;;\n` +
      `repos/o/r/pulls/*)\n` +
      `  n=$(cat "${dir}/$(printf "%040d" 0 | tr 0 "\${ep##*/}").n" 2>/dev/null || echo 0)\n` +
      `  [ "$n" -le ${LAST_PULL} ] || n=${LAST_PULL}\n` +
      `  f="$f.$n" ;;\n` +
      `esac\n` +
      `[ -f "$f.fail" ] && { cat "$f.fail" >&2; exit 1; }\n` +
      `[ -f "$f" ] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }\n` +
      `[ -n "$silent" ] && exit 0\n` +
      `[ -n "$jq" ] && exec jq -r "$jq" "$f"\n` +
      `cat "$f"\n`,
    { mode: 0o755 },
  )
  const tools = join(dir, `tools`)
  await Deno.mkdir(tools)
  for (const name of [`merge-on-green.sh`, `ci-wait.sh`]) {
    await Deno.copyFile(join(TOOLS, name), join(tools, name))
    await Deno.chmod(join(tools, name), 0o755)
  }
  await Deno.writeTextFile(
    join(tools, `pr-is-mine.sh`),
    `#!/bin/sh\necho "$*" >>"${dir}/mine.args"\n` +
      `c=$(grep -c " $2 " "${dir}/mine.args")\n` +
      `[ "$(sed -n "\${c}p" "${dir}/mine.$2" 2>/dev/null)" = fail ] &&` +
      ` { echo "pr-is-mine: PR #$2 is not this lane's own." >&2; exit 1; }\n` +
      `echo "PR #$2 is this lane's own."\n`,
    { mode: 0o755 },
  )
  const out = await new Deno.Command(join(tools, `merge-on-green.sh`), {
    args,
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      MERGE_ON_GREEN_INTERVAL: `0`,
      MERGE_ON_GREEN_DEADLINE: `0`,
      ...env,
    },
    stdout: `piped`,
    stderr: `piped`,
    // A run that ignores its deadline is killed here, so its test fails instead of hanging.
    signal: AbortSignal.timeout(20_000),
  }).output()
  const gh = await Deno.readTextFile(join(dir, `gh.args`)).catch(() => ``)
  return {
    code: out.code,
    stdout: new TextDecoder().decode(out.stdout),
    stderr: new TextDecoder().decode(out.stderr),
    gh: gh.trim().split(`\n`).filter(Boolean),
    mine: (await Deno.readTextFile(join(dir, `mine.args`)).catch(() => ``)).trim().split(`\n`)
      .filter(Boolean),
  }
}

const puts = (gh: string[]) => gh.filter((call) => call.includes(`-X PUT`))
const statusReads = (gh: string[], n: number) =>
  gh.filter((call) => call.includes(`commits/${sha(n)}/status`)).length

Deno.test(`merges a green PR at its head with squash and deletes its branch`, async () => {
  const r = await run([{ number: 5, polls: [one(`success`)] }])
  assertEquals(r.code, 0, r.stderr)
  assertEquals(r.stdout, `merged o/r#5 ${sha(5)}\n`)
  assertEquals(puts(r.gh), [
    `api -X PUT repos/o/r/pulls/5/merge -f merge_method=squash -f sha=${sha(5)} --silent`,
  ])
  assert(r.gh.includes(`api -X DELETE repos/o/r/git/refs/heads/feat/x-5 --silent`), r.gh.join(`\n`))
  assertEquals(r.gh.filter((call) => !call.startsWith(`api `)), [])
  assertEquals(r.mine, [`o/r 5 /wt`, `o/r 5 /wt`])
})

Deno.test(`merges with the method MERGE_ON_GREEN_METHOD names`, async () => {
  const r = await run([{ number: 5, polls: [one(`success`)] }], {
    env: { MERGE_ON_GREEN_METHOD: `rebase` },
  })
  assertEquals(r.code, 0, r.stderr)
  assertStringIncludes(puts(r.gh)[0], `-f merge_method=rebase `)
})

Deno.test(`reports a red PR with its pipeline URL and does not merge it`, async () => {
  const r = await run([{ number: 5, polls: [one(`failure`)] }])
  assertEquals(r.code, 1, r.stderr)
  assertEquals(r.stdout, `red o/r#5 ${URL_RED}\n`)
  assertEquals(puts(r.gh), [])
})

Deno.test(`reports a PR still pending at the deadline without a poll past it`, async () => {
  const r = await run([{ number: 5, polls: [one(`pending`)] }], {
    // A deadline of 0 with a 1-second interval leaves room for exactly one poll however slow the
    // machine is, so the count below depends on the script, never on the clock.
    env: { MERGE_ON_GREEN_INTERVAL: `1`, MERGE_ON_GREEN_DEADLINE: `0` },
  })
  assertEquals(r.code, 1, r.stderr)
  assertEquals(r.stdout, `pending o/r#5: CI still pending at the deadline\n`)
  assertEquals(puts(r.gh), [])
  // One read to look for CI, then ci-wait's one poll; a poll past the deadline makes it three.
  assertEquals(statusReads(r.gh, 5), 2)
})

Deno.test(`reports every PR after the deadline as pending without reading it`, async () => {
  const r = await run([{ number: 5, polls: [one(`pending`)] }, {
    number: 6,
    polls: [one(`success`)],
  }])
  assertEquals(r.code, 1, r.stderr)
  assertEquals(
    r.stdout,
    `pending o/r#5: CI still pending at the deadline\npending o/r#6: deadline reached\n`,
  )
  assertEquals(r.gh.filter((call) => call.includes(`pulls/6`) || call.includes(sha(6))), [])
  assertEquals(r.mine, [`o/r 5 /wt`])
})

Deno.test(`merges a PR in a repository with no CI and no protection`, async () => {
  const r = await run([{ number: 5, polls: [NONE] }])
  assertEquals(r.code, 0, r.stderr)
  assertStringIncludes(r.stdout, `merged o/r#5 ${sha(5)} (no statuses, no check runs`)
  assertEquals(puts(r.gh).length, 1)
  assertEquals(r.mine.length, 2)
})

Deno.test(`waits instead of merging when the base branch is protected`, async () => {
  const r = await run([{ number: 5, polls: [NONE], protected: true }])
  assertEquals(r.code, 1, r.stderr)
  assertEquals(r.stdout, `pending o/r#5: CI still pending at the deadline\n`)
  assertEquals(puts(r.gh), [])
})

Deno.test(`waits instead of merging when the head has check runs`, async () => {
  const r = await run([{ number: 5, polls: [NONE], checkRuns: 1 }])
  assertEquals(r.stdout, `pending o/r#5: CI still pending at the deadline\n`)
  assertEquals(puts(r.gh), [])
})

Deno.test(`merges a PR whose only CI is a green check run`, async () => {
  const r = await run([{
    number: 5,
    polls: [NONE],
    checks: [{ ...RUNNING, status: `completed`, conclusion: `success` }],
  }])
  assertEquals(r.stdout, `merged o/r#5 ${sha(5)}\n`)
  assertEquals(puts(r.gh).length, 1)
})

Deno.test(`reports a cancelled check run as red with its URL`, async () => {
  const r = await run([{
    number: 5,
    polls: [NONE],
    checks: [{ ...RUNNING, status: `completed`, conclusion: `cancelled` }],
  }])
  assertEquals(r.stdout, `red o/r#5 ${RUNNING.html_url}\n`)
  assertEquals(puts(r.gh), [])
})

Deno.test(`waits instead of merging when the head has CI config`, async () => {
  for (const path of [`.woodpecker.yml`, `.woodpecker.yaml`, `.woodpecker`, `.github/workflows`]) {
    const r = await run([{ number: 5, polls: [NONE], ci: [path] }])
    assertEquals(r.stdout, `pending o/r#5: CI still pending at the deadline\n`, path)
    assertEquals(puts(r.gh), [], path)
  }
})

Deno.test(`skips a PR when a CI config read fails with anything but a 404`, async () => {
  const r = await run([{ number: 5, polls: [NONE], contentsError: `.woodpecker.yaml` }])
  assertEquals(r.code, 1, r.stderr)
  assertEquals(r.stdout, `skipped o/r#5: cannot tell whether o/r has CI.\n`)
  assertEquals(puts(r.gh), [])
})

Deno.test(`skips a [WIP] PR without running pr-is-mine`, async () => {
  const r = await run([{ number: 5, title: `[WIP] feat: x`, polls: [one(`success`)] }])
  assertEquals(r.code, 1, r.stderr)
  assertEquals(r.stdout, `skipped o/r#5: the title still has [WIP]\n`)
  assertEquals(r.mine, [])
  assertEquals(puts(r.gh), [])
})

Deno.test(`skips a PR that pr-is-mine refuses, with its reason`, async () => {
  const r = await run([{ number: 5, polls: [one(`success`)], mine: [`fail`] }])
  assertEquals(r.code, 1, r.stderr)
  assertEquals(r.stdout, `skipped o/r#5: pr-is-mine: PR #5 is not this lane's own.\n`)
  assertEquals(statusReads(r.gh, 5), 0)
  assertEquals(puts(r.gh), [])
})

Deno.test(`skips a green PR that pr-is-mine refuses on the run after CI`, async () => {
  const r = await run([{ number: 5, polls: [one(`success`)], mine: [`pass`, `fail`] }])
  assertEquals(r.code, 1, r.stderr)
  assertEquals(r.stdout, `skipped o/r#5: pr-is-mine: PR #5 is not this lane's own.\n`)
  assertEquals(r.mine.length, 2)
  assertEquals(puts(r.gh), [])
})

Deno.test(`goes on to merge the next PR after a red one`, async () => {
  const r = await run([{ number: 5, polls: [one(`failure`)] }, {
    number: 6,
    polls: [one(`success`)],
  }])
  assertEquals(r.code, 1, r.stderr)
  assertEquals(r.stdout, `red o/r#5 ${URL_RED}\nmerged o/r#6 ${sha(6)}\n`)
  assertEquals(puts(r.gh).length, 1)
  assertStringIncludes(puts(r.gh)[0], `pulls/6/merge`)
})

Deno.test(`waits for the new run and merges when required checks are still pending at the merge`, async () => {
  const r = await run([{
    number: 5,
    // The read that looks for CI and the first poll see the previous run's green status.
    polls: [one(`success`), one(`success`), one(`pending`), one(`success`)],
    refusals: [PENDING_CHECK],
  }], { env: { MERGE_ON_GREEN_DEADLINE: `60` } })
  assertEquals(r.stdout, `merged o/r#5 ${sha(5)}\n`, r.stderr)
  assertEquals(r.code, 0)
  assertEquals(statusReads(r.gh, 5), 4)
  assertEquals(puts(r.gh).length, 2)
  assertEquals(r.mine.length, 3, `pr-is-mine runs once at the start and before each merge call`)
})

Deno.test(`waits on each way GitHub says that required checks are pending`, async () => {
  for (
    const message of [
      `Required status check "ci" is expected.`,
      `2 of 2 required status checks are expected.`,
      `2 of 3 required status checks have not succeeded: 1 expected.`,
      `Repository rule violations found\n\nRequired status check "ci" is expected.\n\n`,
    ]
  ) {
    const r = await run([{
      number: 5,
      polls: [one(`success`)],
      refusals: [`gh: ${message} (HTTP 405)`],
    }], { env: { MERGE_ON_GREEN_DEADLINE: `60` } })
    assertEquals(r.stdout, `merged o/r#5 ${sha(5)}\n`, message)
  }
})

Deno.test(`stops at the deadline while GitHub keeps refusing for pending checks`, async () => {
  const r = await run([
    { number: 5, polls: [one(`success`)], refusals: [PENDING_CHECK] },
    { number: 6, polls: [one(`success`)] },
  ], { env: { MERGE_ON_GREEN_INTERVAL: `1`, MERGE_ON_GREEN_DEADLINE: `0` } })
  assertEquals(r.code, 1, r.stderr)
  assertEquals(
    r.stdout,
    `pending o/r#5: CI still pending at the deadline\npending o/r#6: deadline reached\n`,
  )
  assertEquals(puts(r.gh).length, 1)
})

Deno.test(`runs pr-is-mine again before a second merge call and stops when it refuses`, async () => {
  const r = await run([{
    number: 5,
    polls: [one(`success`)],
    refusals: [PENDING_CHECK],
    mine: [`pass`, `pass`, `fail`],
  }], { env: { MERGE_ON_GREEN_DEADLINE: `60` } })
  assertEquals(r.stdout, `skipped o/r#5: pr-is-mine: PR #5 is not this lane's own.\n`)
  assertEquals(puts(r.gh).length, 1)
})

Deno.test(`stops with GitHub's reason when a merge is refused for anything but pending checks`, async () => {
  for (
    const message of [
      `gh: Pull Request is not mergeable (HTTP 405)`,
      `gh: Squash merges are not allowed on this repository. (HTTP 405)`,
      `gh: Required status check "pending" is failing. (HTTP 405)`,
      `gh: Waiting on code owner review from a.\n\nRequired status check "ci" is expected. (HTTP 405)`,
      `gh: Head branch was modified. Review and try the merge again. (HTTP 409)`,
    ]
  ) {
    const r = await run([{ number: 5, polls: [one(`success`)], refusals: [message] }], {
      env: { MERGE_ON_GREEN_DEADLINE: `60` },
    })
    assertEquals(r.code, 1, r.stderr)
    assertEquals(r.stdout, `skipped o/r#5: the merge failed: ${message}\n`)
    assertEquals(puts(r.gh).length, 1, message)
  }
})

Deno.test(`reports a merge conflict before CI finishes`, async () => {
  const conflict = `skipped o/r#5: merge conflict with main\n`
  const atStart = await run([{ number: 5, polls: [one(`pending`)], conflictAfter: 0 }], {
    env: { MERGE_ON_GREEN_DEADLINE: `60` },
  })
  assertEquals(atStart.stdout, conflict, atStart.stderr)
  assertEquals(atStart.code, 1)

  // One read looks for CI and one is the first poll, so the conflict appears during the wait.
  const later = await run([{
    number: 5,
    polls: [one(`pending`)],
    mergeable: true,
    conflictAfter: 2,
  }], { env: { MERGE_ON_GREEN_DEADLINE: `60` } })
  assertEquals(later.stdout, conflict, later.stderr)
  assertEquals(statusReads(later.gh, 5), 2)
})

Deno.test(`keeps waiting while GitHub has not computed whether the PR merges`, async () => {
  const r = await run([{
    number: 5,
    polls: [one(`pending`), one(`pending`), one(`pending`), one(`success`)],
  }], { env: { MERGE_ON_GREEN_DEADLINE: `60` } })
  assertEquals(r.stdout, `merged o/r#5 ${sha(5)}\n`, r.stderr)
  assertEquals(statusReads(r.gh, 5), 4)
})

Deno.test(`stops when the head moves during the wait`, async () => {
  const r = await run([{ number: 5, polls: [one(`pending`)], movesAfter: 2 }], {
    env: { MERGE_ON_GREEN_DEADLINE: `60` },
  })
  assertEquals(r.code, 1, r.stderr)
  assertEquals(r.stdout, `skipped o/r#5: the head moved from ${sha(5)} to ${MOVED}\n`)
  assertEquals(puts(r.gh), [])
})

Deno.test(`counts a PR as merged when its branch delete fails, and says so`, async () => {
  const r = await run([{ number: 5, polls: [one(`success`)], deleteFails: true }])
  assertEquals(r.code, 0, r.stderr)
  assertStringIncludes(r.stdout, `merged o/r#5 ${sha(5)} (the branch feat/x-5 was not deleted:`)
})

Deno.test(`skips a bad argument and goes on`, async () => {
  const good: Pr = { number: 5, polls: [one(`success`)] }
  for (const arg of [`o/..:5:/wt`, `o r:5:/wt`, `o/r:0:/wt`, `o/r:5/../6:/wt`, `o/r:5`]) {
    const r = await run([good], { args: [arg, `o/r:5:/wt`] })
    assertEquals(r.code, 1, `${arg}: ${r.stderr}`)
    assert(r.stdout.startsWith(`skipped ${arg}: `), `${arg}: ${r.stdout}`)
    assertStringIncludes(r.stdout, `\nmerged o/r#5 `)
  }
})

Deno.test(`exits 3 with no arguments or a bad environment`, async () => {
  const cases: [string[], Record<string, string>][] = [
    [[], {}],
    [[`o/r:5:/wt`], { MERGE_ON_GREEN_METHOD: `fast-forward` }],
    [[`o/r:5:/wt`], { MERGE_ON_GREEN_DEADLINE: `9m` }],
    [[`o/r:5:/wt`], { MERGE_ON_GREEN_INTERVAL: `-1` }],
  ]
  for (const [args, env] of cases) {
    const r = await run([{ number: 5, polls: [one(`success`)] }], { args, env })
    assertEquals(r.code, 3, `${args} ${JSON.stringify(env)}: ${r.stderr}`)
    assertEquals(r.gh, [])
  }
})
