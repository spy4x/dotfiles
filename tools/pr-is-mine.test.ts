import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { fromFileUrl, join } from "jsr:@std/path@^1.0.0"

const SCRIPT = fromFileUrl(new URL(`./pr-is-mine.sh`, import.meta.url))
const ROOT = await Deno.makeTempDir({ prefix: `pr-is-mine-` })
globalThis.addEventListener(`unload`, () => Deno.removeSync(ROOT, { recursive: true }))

const SHA = `a`.repeat(40)

interface Pr {
  /** The PR's head repository, as the script's `--jq` names it. */
  from: string
  base: string
  ref: string
  sha: string
}

/** The lane's own PR: same repository, the worktree's branch, the worktree's HEAD. */
const OWN: Pr = { from: `o/r`, base: `o/r`, ref: `feat/x`, sha: SHA }

/** One commit status, as GitHub's combined status lists it. */
interface Status {
  context: string
  state: `success` | `failure` | `pending` | `error`
  target_url: string
}

/** A Woodpecker check of repository 1's `pipeline`, as Woodpecker reports it to GitHub. */
function woodpecker(context: string, pipeline: number, state: Status[`state`] = `success`): Status {
  return {
    context: `ci/woodpecker/pr/${context}`,
    state,
    target_url: `https://ci.example.com/repos/1/pipeline/${pipeline}/1`,
  }
}

/**
 * Runs the script for PR 5 of o/r against a worktree on `feat/x` at SHA. The fake `gh` prints the
 * PR's fields as the script's `--jq` would, answers the head's combined status by running the
 * script's own `--jq` through the real `jq` on `statuses`, and logs its arguments; the fake `git`
 * answers for the worktree. Returns the exit code, stderr and whether the check was recorded.
 */
async function check(pr: Pr, args = [`o/r`, `5`, `/wt`], statuses: Status[] = []) {
  const dir = await Deno.makeTempDir({ dir: ROOT })
  const bin = join(dir, `bin`)
  await Deno.mkdir(bin)
  await Deno.writeTextFile(join(dir, `status.json`), JSON.stringify({ statuses }))
  // Without jq the status branch exits non-zero, so every test that reaches it fails loudly.
  await Deno.writeTextFile(
    join(bin, `gh`),
    `#!/bin/sh\necho "$*" >>"${dir}/gh.args"\n` +
      `case $2 in */status*) shift 2; [ "$1" = --jq ] || exit 2; ` +
      `exec jq -r "$2" "${dir}/status.json" ;; esac\n` +
      `printf '%s\\t%s\\t%s\\t%s\\n' '${pr.from}' '${pr.base}' '${pr.ref}' '${pr.sha}'\n`,
    { mode: 0o755 },
  )
  await Deno.writeTextFile(
    join(bin, `git`),
    `#!/bin/sh\n[ "$1 $2" = "-C /wt" ] || exit 2\n` +
      `case $3 in symbolic-ref) echo feat/x ;; rev-parse) echo ${SHA} ;; *) exit 2 ;; esac\n`,
    { mode: 0o755 },
  )
  const state = join(dir, `state`)
  const out = await new Deno.Command(SCRIPT, {
    args,
    env: { PATH: `${bin}:/usr/bin:/bin`, PR_IS_MINE_STATE: state },
    stdout: `piped`,
    stderr: `piped`,
  }).output()
  return {
    code: out.code,
    stderr: new TextDecoder().decode(out.stderr),
    ghArgs: await Deno.readTextFile(join(dir, `gh.args`)).catch(() => ``),
    recorded: await Deno.stat(join(state, `o/r/5`, pr.sha)).then(() => true, () => false),
  }
}

/** Asserts the check failed with `says`, recording nothing. */
function refused(r: Awaited<ReturnType<typeof check>>, says: string) {
  assertEquals([r.code === 0, r.recorded], [false, false], r.stderr)
  assertStringIncludes(r.stderr, says)
}

Deno.test(`passes the lane's own PR and records its head for the merge lock`, async () => {
  const r = await check(OWN)
  assertEquals([r.code, r.recorded], [0, true], r.stderr)
  assertStringIncludes(r.ghArgs, `api repos/o/r/pulls/5 `)
})

Deno.test(`refuses a PR from a fork, a deleted fork included`, async () => {
  refused(await check({ ...OWN, from: `stranger/r` }), `comes from another repository`)
  refused(await check({ ...OWN, from: `(a deleted fork)` }), `a deleted fork`)
})

Deno.test(`refuses a PR on another branch than the worktree's`, async () => {
  refused(await check({ ...OWN, ref: `feat/y` }), `on the branch feat/y`)
})

Deno.test(`refuses a PR whose head differs from the worktree's HEAD`, async () => {
  refused(await check({ ...OWN, sha: `b`.repeat(40) }), `but the worktree's HEAD is`)
})

Deno.test(`refuses a repository or number that could escape the state folder`, async () => {
  refused(await check(OWN, [`o/..`, `5`, `/wt`]), `owner/repo`)
  refused(await check(OWN, [`o/r`, `5/../6`, `/wt`]), `positive integer`)
})

Deno.test(`passes when every Woodpecker check on the head comes from one pipeline`, async () => {
  const r = await check(OWN, undefined, [
    woodpecker(`ci`, 7),
    woodpecker(`ci-browser`, 7, `pending`),
  ])
  assertEquals([r.code, r.recorded], [0, true], r.stderr)
  assertStringIncludes(r.ghArgs, `api repos/o/r/commits/${SHA}/status`)
})

Deno.test(`refuses when the Woodpecker checks on the head come from different pipelines`, async () => {
  refused(
    await check(OWN, undefined, [woodpecker(`ci`, 8), woodpecker(`ci-browser`, 7, `failure`)]),
    `come from different pipelines (ci/woodpecker/pr/ci from pipeline 8, ` +
      `ci/woodpecker/pr/ci-browser from pipeline 7)`,
  )
})

Deno.test(`ignores the [WIP] check from another pipeline`, async () => {
  const r = await check(OWN, undefined, [
    woodpecker(`wip`, 6),
    woodpecker(`ci`, 7),
    woodpecker(`ci-browser`, 7),
  ])
  assertEquals([r.code, r.recorded], [0, true], r.stderr)
})

Deno.test(`ignores a cancelled check from another pipeline`, async () => {
  const r = await check(OWN, undefined, [woodpecker(`ci`, 6, `error`), woodpecker(`ci-browser`, 7)])
  assertEquals([r.code, r.recorded], [0, true], r.stderr)
})

Deno.test(`passes a head with no checks at all`, async () => {
  const r = await check(OWN, undefined, [])
  assertEquals([r.code, r.recorded], [0, true], r.stderr)
})

Deno.test(`ignores a check that is not Woodpecker's`, async () => {
  const other: Status = {
    context: `other-ci`,
    state: `success`,
    target_url: `https://ci.example.org/pipeline/9/1`,
  }
  const r = await check(OWN, undefined, [other, woodpecker(`ci`, 7)])
  assertEquals([r.code, r.recorded], [0, true], r.stderr)
})
