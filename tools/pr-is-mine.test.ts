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

/**
 * Runs the script for PR 5 of o/r against a worktree on `feat/x` at SHA. The fake `gh` prints the
 * PR's fields as the script's `--jq` would and logs its arguments; the fake `git` answers for the
 * worktree. Returns the exit code, stderr and whether the check was recorded.
 */
async function check(pr: Pr, args = [`o/r`, `5`, `/wt`]) {
  const dir = await Deno.makeTempDir({ dir: ROOT })
  const bin = join(dir, `bin`)
  await Deno.mkdir(bin)
  await Deno.writeTextFile(
    join(bin, `gh`),
    `#!/bin/sh\necho "$*" >>"${dir}/gh.args"\n` +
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
