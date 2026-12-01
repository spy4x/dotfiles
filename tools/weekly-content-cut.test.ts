import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { fromFileUrl, join } from "jsr:@std/path@^1.0.0"

const SCRIPT = fromFileUrl(new URL(`./weekly-content-cut.sh`, import.meta.url))
const BRIEF = fromFileUrl(new URL(`./weekly-content-cut.md`, import.meta.url))
const ROOT = await Deno.makeTempDir({ prefix: `weekly-content-cut-` })
globalThis.addEventListener(`unload`, () => Deno.removeSync(ROOT, { recursive: true }))

interface Fire {
  /** The pressure file's text; `null` leaves the file out. */
  pressure?: string | null
  /** The fake `agent-run start` exit code. */
  startExit?: number
  /** Slugs whose raw.mkv grows while the script waits, like a copy still being written. */
  growing?: string[]
  /** Whether `AGENT_RUN` is set; unset runs the script's default command through a fake `deno`. */
  agentRun?: boolean
  /** The branch Seed's checkout is on, as the fake `git symbolic-ref` prints it. */
  branch?: string
  /** The fake `git merge` exit code: non-zero is a checkout that cannot fast-forward. */
  mergeExit?: number
}

/**
 * A fresh HOME with `recordings/<name>/raw.mkv` for each name, fake `agent-run`, `sleep`, `git`
 * and `deno` first on PATH, and `fire`, which runs the script once and returns what the fakes
 * logged since the last fire. The fake `agent-run` logs each call's arguments to `calls` and a
 * start's stdin to `briefs`; the fake `sleep` logs its argument and appends a byte to each growing
 * recording; the fake `git` logs its arguments to `calls` too, so their order shows.
 */
async function home(recordings: string[]) {
  const dir = await Deno.makeTempDir({ dir: ROOT })
  const bin = join(dir, `bin`)
  const rec = join(dir, `recordings`)
  await Deno.mkdir(bin)
  await Deno.mkdir(join(dir, `code`, `seed`), { recursive: true })
  for (const name of recordings) {
    await Deno.mkdir(join(rec, name), { recursive: true })
    await Deno.writeTextFile(join(rec, name, `raw.mkv`), `video`)
  }
  await Deno.writeTextFile(join(dir, `start-exit`), `0`)
  await Deno.writeTextFile(join(dir, `growing`), ``)
  await Deno.writeTextFile(
    join(bin, `agent-run`),
    `#!/bin/sh\necho "$*" >>"${dir}/calls"\n` +
      `[ "$1" = start ] && { cat >>"${dir}/briefs"; exit "$(cat "${dir}/start-exit")"; }\nexit 0\n`,
    { mode: 0o755 },
  )
  await Deno.writeTextFile(
    join(bin, `sleep`),
    `#!/bin/sh\necho "$*" >>"${dir}/sleeps"\n` +
      `while read -r s; do printf x >>"${rec}/$s/raw.mkv"; done <"${dir}/growing"\n`,
    { mode: 0o755 },
  )
  await Deno.writeTextFile(
    join(bin, `git`),
    `#!/bin/sh\necho "git $*" >>"${dir}/calls"\n` +
      `case "$3" in symbolic-ref) cat "${dir}/branch" ;; merge) exit "$(cat "${dir}/merge-exit")" ;;` +
      ` esac\nexit 0\n`,
    { mode: 0o755 },
  )
  await Deno.writeTextFile(
    join(bin, `deno`),
    `#!/bin/sh\necho "$*" >>"${dir}/deno-calls"\nshift 3\nexec agent-run "$@"\n`,
    { mode: 0o755 },
  )
  const take = async (name: string) => {
    const text = await Deno.readTextFile(join(dir, name)).catch(() => ``)
    await Deno.remove(join(dir, name)).catch(() => {})
    return text
  }
  const lines = async (name: string) => (await take(name)).split(`\n`).filter(Boolean)

  async function fire(f: Fire = {}) {
    await Deno.writeTextFile(join(dir, `start-exit`), String(f.startExit ?? 0))
    await Deno.writeTextFile(join(dir, `merge-exit`), String(f.mergeExit ?? 0))
    await Deno.writeTextFile(join(dir, `branch`), `${f.branch ?? `main`}\n`)
    await Deno.writeTextFile(join(dir, `growing`), (f.growing ?? []).map((s) => `${s}\n`).join(``))
    if (f.pressure === null) await Deno.remove(join(dir, `pressure`)).catch(() => {})
    else {
      await Deno.writeTextFile(
        join(dir, `pressure`),
        f.pressure ?? `some avg10=6.76 avg60=4.58 avg300=16.77 total=1\nfull avg10=0 avg60=0\n`,
      )
    }
    const out = await new Deno.Command(SCRIPT, {
      clearEnv: true,
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        HOME: dir,
        LANG: `en_US.UTF-8`,
        ...(f.agentRun ?? true ? { AGENT_RUN: `agent-run` } : {}),
        WEEKLY_CONTENT_STATE: join(dir, `state`),
        WEEKLY_CONTENT_RECORDINGS: rec,
        WEEKLY_CONTENT_CODE: join(dir, `code`),
        WEEKLY_CONTENT_PRESSURE: join(dir, `pressure`),
      },
      stdout: `piped`,
      stderr: `piped`,
    }).output()
    const all = await lines(`calls`)
    return {
      code: out.code,
      output: new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr),
      /** `agent-run` and `git` calls in order. */
      all,
      /** `agent-run` calls only. */
      calls: all.filter((c) => !c.startsWith(`git `)),
      sleeps: await lines(`sleeps`),
      denoCalls: await lines(`deno-calls`),
      briefs: await take(`briefs`),
    }
  }
  const marked = (slug: string) =>
    Deno.stat(join(dir, `state`, `cut`, slug)).then(() => true, () => false)
  return { dir, rec, fire, marked }
}

const start = (dir: string, slug: string) =>
  `start --cwd ${dir}/code/seed --model opus --effort medium --mode read ` +
  `--name weekly-content-cut-${slug} --deadline 3h --budget-usd 15 --brief -`

Deno.test(`does nothing when no recording waits for a cut`, async () => {
  const h = await home([])
  const r = await h.fire()
  assertEquals([r.code, r.calls, r.sleeps, r.output], [0, [], [], ``])
})

Deno.test(`starts one cut run for a new recording and marks its folder`, async () => {
  const h = await home([`week-48-talk`])
  const r = await h.fire()
  assertEquals([r.code, r.calls, r.sleeps], [0, [start(h.dir, `week-48-talk`)], [`60`]])
  assert(await h.marked(`week-48-talk`))
  assertEquals(
    r.briefs,
    `${await Deno.readTextFile(BRIEF)}\nThe recording: \`${h.rec}/week-48-talk/raw.mkv\`.\n`,
  )
})

Deno.test(`a second fire on the same folder starts no second run`, async () => {
  const h = await home([`week-48-talk`])
  assertEquals((await h.fire()).calls.length, 1)
  const r = await h.fire()
  assertEquals([r.code, r.calls, r.sleeps], [0, [], []])
})

Deno.test(`skips a folder that already has cut/`, async () => {
  const h = await home([`week-48-talk`])
  await Deno.mkdir(join(h.rec, `week-48-talk`, `cut`))
  const r = await h.fire()
  assertEquals([r.code, r.calls, await h.marked(`week-48-talk`)], [0, [], false])
})

Deno.test(`starts no run while raw.mkv is still being written`, async () => {
  const h = await home([`week-48-talk`])
  const r = await h.fire({ growing: [`week-48-talk`] })
  assertEquals([r.code, r.calls, await h.marked(`week-48-talk`)], [0, [], false])
  assertStringIncludes(r.output, `still being written`)
  const done = await h.fire()
  assertEquals(done.calls, [start(h.dir, `week-48-talk`)])
})

Deno.test(`fast-forwards Seed's checkout to origin/main before the start`, async () => {
  const h = await home([`week-48-talk`])
  const r = await h.fire()
  const seed = `${h.dir}/code/seed`
  assertEquals(r.all, [
    `git -C ${seed} symbolic-ref --short HEAD`,
    `git -C ${seed} fetch --quiet origin main`,
    `git -C ${seed} merge --ff-only --quiet origin/main`,
    start(h.dir, `week-48-talk`),
  ])
})

Deno.test(`starts nothing and writes no marker when Seed cannot fast-forward`, async () => {
  const h = await home([`week-48-talk`])
  const r = await h.fire({ mergeExit: 128 })
  assertEquals([r.code, r.calls, await h.marked(`week-48-talk`)], [1, [], false])
  assertStringIncludes(r.output, `cannot fast-forward to origin/main`)
  const next = await h.fire()
  assertEquals([next.code, next.calls], [0, [start(h.dir, `week-48-talk`)]])
})

Deno.test(`starts nothing when Seed's checkout is not on main`, async () => {
  const h = await home([`week-48-talk`])
  const r = await h.fire({ branch: `feat/other` })
  assertEquals([r.code, r.calls, await h.marked(`week-48-talk`)], [1, [], false])
  assertEquals(r.all.filter((c) => / (fetch|merge) /.test(c)), [])
  assertStringIncludes(r.output, `on the branch feat/other, not main`)
})

Deno.test(`holds without a marker while the user CPU pressure is above 40`, async () => {
  const h = await home([`week-48-talk`])
  const r = await h.fire({ pressure: `some avg10=90.00 avg60=41.20 avg300=30.00 total=1\n` })
  assertEquals([r.code, r.calls, r.sleeps, await h.marked(`week-48-talk`)], [0, [], [], false])
  assertStringIncludes(r.output, `avg60=41.20`)
})

Deno.test(`carries on when the pressure file is missing`, async () => {
  const h = await home([`week-48-talk`])
  const r = await h.fire({ pressure: null })
  assertEquals([r.code, r.calls.length], [0, 1])
})

Deno.test(`writes no marker when agent-run refuses the start`, async () => {
  const h = await home([`week-48-talk`])
  const r = await h.fire({ startExit: 2 })
  assertEquals([r.code === 0, r.calls.length, await h.marked(`week-48-talk`)], [false, 1, false])
  assertEquals((await h.fire()).calls.length, 1)
})

Deno.test(`starts one run per fire when several recordings wait, in name order`, async () => {
  const h = await home([`b-second`, `a-first`])
  assertEquals((await h.fire()).calls, [start(h.dir, `a-first`)])
  assertEquals((await h.fire()).calls, [start(h.dir, `b-second`)])
  assertEquals((await h.fire()).calls, [])
})

Deno.test(`moves on to the next recording when the first is still being written`, async () => {
  const h = await home([`a-first`, `b-second`])
  const r = await h.fire({ growing: [`a-first`] })
  assertEquals([r.calls, r.sleeps], [[start(h.dir, `b-second`)], [`60`, `60`]])
})

Deno.test(`never starts a run for a folder name that is not a slug`, async () => {
  const names = [`has space`, `$(touch pwned)`, `quo'te`, `Upper`, `-dash`, `semi;colon`, `café`]
  const h = await home(names)
  const r = await h.fire()
  assertEquals([r.code, r.calls, r.sleeps], [0, [], []])
  assertEquals(r.output.split(`\n`).filter((l) => l.startsWith(`skipping `)).length, names.length)
  for (const at of [h.dir, h.rec, Deno.cwd()]) {
    assertEquals(await Deno.stat(join(at, `pwned`)).then(() => true, () => false), false)
  }
})

Deno.test(`runs ringmaster-prototype's agent-run with deno when AGENT_RUN is unset`, async () => {
  const h = await home([`week-48-talk`])
  const r = await h.fire({ agentRun: false })
  const command = `run -A ${h.dir}/sync/code/ringmaster-prototype/src/agent-run.ts`
  assertEquals(r.calls, [start(h.dir, `week-48-talk`)])
  assertEquals(r.denoCalls, r.calls.map((call) => `${command} ${call}`))
})
