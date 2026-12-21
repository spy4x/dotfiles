import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { fromFileUrl, join } from "jsr:@std/path@^1.0.0"

const SCRIPT = fromFileUrl(new URL(`./neatsoft-check.sh`, import.meta.url))
const BRIEF = fromFileUrl(new URL(`./neatsoft-check.md`, import.meta.url))
const ROOT = await Deno.makeTempDir({ prefix: `neatsoft-check-` })
globalThis.addEventListener(`unload`, () => Deno.removeSync(ROOT, { recursive: true }))
const MONTH = `2026-12`

interface Case {
  /** The pressure file's text; `null` leaves the file out. */
  pressure?: string | null
  /** The fake `engine:run start` exit code. */
  startExit?: number
  /** Whether this month's marker exists before the run. */
  marked?: boolean
  /** Whether the ai-memory folder exists. */
  memory?: boolean
}

/** Runs in a fresh HOME with a fake deployment that records the launch and brief. */
async function check(c: Case) {
  const dir = await Deno.makeTempDir({ dir: ROOT })
  const bin = join(dir, `bin`)
  const state = join(dir, `state`)
  const memory = join(dir, `ai-memory`)
  await Deno.mkdir(bin)
  if (c.memory ?? true) await Deno.mkdir(memory)
  if (c.marked) {
    await Deno.mkdir(state)
    await Deno.writeTextFile(join(state, MONTH), `earlier\n`)
  }
  if (c.pressure !== null) {
    await Deno.writeTextFile(
      join(dir, `pressure`),
      c.pressure ?? `some avg10=6.76 avg60=4.58 avg300=16.77 total=1\nfull avg10=0 avg60=0\n`,
    )
  }
  const scripts = join(dir, `apps/issuemill/infra/scripts`)
  await Deno.mkdir(scripts, { recursive: true })
  await Deno.writeTextFile(
    join(scripts, `engine-db-env.sh`),
    `echo "$PWD $*" >>"$HOME/calls"\ncat >"$HOME/brief"\nexit ${c.startExit ?? 0}\n`,
  )
  await Deno.writeTextFile(
    join(bin, `deno`),
    `#!/bin/sh\necho bypass >>"$HOME/calls"\nexit 99\n`,
    { mode: 0o755 },
  )
  const out = await new Deno.Command(SCRIPT, {
    clearEnv: true,
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: dir,
      NEATSOFT_CHECK_STATE: state,
      NEATSOFT_CHECK_MEMORY: memory,
      NEATSOFT_CHECK_PRESSURE: join(dir, `pressure`),
      NEATSOFT_CHECK_MONTH: MONTH,
    },
    stdout: `piped`,
    stderr: `piped`,
  }).output()
  const calls = await Deno.readTextFile(join(dir, `calls`)).then(
    (t) => t.split(`\n`).filter(Boolean),
    (): string[] => [],
  )
  return {
    dir,
    code: out.code,
    output: new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr),
    calls,
    marked: await Deno.stat(join(state, MONTH)).then(() => true, () => false),
  }
}

Deno.test(`does nothing when this month's check already started`, async () => {
  const r = await check({ marked: true })
  assertEquals([r.code, r.calls], [0, []])
})

Deno.test(`holds without a marker while the user CPU pressure is above 40`, async () => {
  const r = await check({ pressure: `some avg10=90.00 avg60=41.20 avg300=30.00 total=1\n` })
  assertEquals([r.code, r.calls, r.marked], [0, [], false])
  assertStringIncludes(r.output, `avg60=41.20`)
})

Deno.test(`carries on when the pressure file is missing`, async () => {
  const r = await check({ pressure: null })
  assertEquals([r.code, r.calls.length, r.marked], [0, 1, true])
})

Deno.test(`fails clearly when the ai-memory folder is missing`, async () => {
  const r = await check({ memory: false })
  assertEquals([r.code, r.calls, r.marked], [1, [], false])
  assertStringIncludes(r.output, `no ai-memory folder`)
})

Deno.test(`writes no marker when Issuemill refuses the start`, async () => {
  const r = await check({ startExit: 2 })
  assertEquals([r.code === 0, r.calls.length, r.marked], [false, 1, false])
})

Deno.test(`starts one NeatSoft write run from the workspace and marks the month`, async () => {
  const r = await check({})
  assertEquals([r.code, r.marked], [0, true])
  assertEquals(r.calls, [
    `${r.dir}/apps/issuemill deno task engine:run start --cwd ${r.dir}/sync/code ` +
    `--model opus --effort medium --mode write --account neatsoft ` +
    `--name neatsoft-check-${MONTH} --deadline 1h --budget-usd 10 --brief -`,
  ])
  const brief = await Deno.readTextFile(join(r.dir, `brief`))
  assertStringIncludes(brief, `${r.dir}/ai-memory`)
  assertStringIncludes(brief, await Deno.readTextFile(BRIEF))
})
