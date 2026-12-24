import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { fromFileUrl, join } from "jsr:@std/path@^1.0.0"

const SCRIPT = fromFileUrl(new URL(`./heavy.sh`, import.meta.url))
const GIB_KB = 1024 * 1024

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const exists = (path: string) => Deno.stat(path).then(() => true, () => false)

interface Result {
  code: number
  stdout: string
  stderr: string
}

/** A process holding a slot until `release`, which ends it; `kill` ends it at once. */
interface Holder {
  release: () => Promise<void>
  kill: () => Promise<void>
}

interface Slots {
  root: string
  /** heavy.sh run to completion from `cwd` (default the temp root) with `extra` env on top. */
  heavy: (args: string[], extra?: Record<string, string>, cwd?: string) => Promise<Result>
  /** heavy.sh started in the background; resolves once its command runs, so it holds a slot. */
  hold: (name: string, extra?: Record<string, string>, cwd?: string) => Promise<Holder>
  /** heavy.sh started in the background, its stderr read as it comes. */
  start: (args: string[], extra?: Record<string, string>) => Started
}

interface Started {
  /** Resolves once stderr contains `text`; rejects after 30 s. */
  stderrHas: (text: string) => Promise<void>
  /** The pid of heavy.sh's bash, until it execs the command. */
  pid: number
  done: Promise<Result>
}

/**
 * A temp root with its own lock dir, a short poll and no inherited slot, so a test never touches
 * the machine's ~/.cache and a runner started inside a slot changes nothing. Holders block on a
 * FIFO (`cat` is one process, so a SIGKILL leaves no child holding the lock). Every holder still
 * running after `body` is killed, and the root is removed.
 */
async function withSlots(body: (s: Slots) => Promise<void>): Promise<void> {
  const root = await Deno.realPath(await Deno.makeTempDir({ prefix: `heavy-test-` }))
  const env = (extra: Record<string, string> = {}) => ({
    HEAVY_LOCK_DIR: join(root, `slots`),
    HEAVY_SLOT: ``,
    HEAVY_SLOTS: ``,
    HEAVY_POLL: `0.1`,
    ...extra,
  })
  const children: Deno.ChildProcess[] = []
  const spawn = (
    args: string[],
    extra: Record<string, string>,
    cwd: string,
    stdio: `piped` | `null`,
  ) => {
    const child = new Deno.Command(SCRIPT, {
      args,
      cwd,
      env: env(extra),
      stdout: stdio,
      stderr: stdio,
    }).spawn()
    children.push(child)
    return child
  }
  const dec = new TextDecoder()
  try {
    await body({
      root,
      heavy: async (args, extra = {}, cwd = root) => {
        // A deadline, so a heavy.sh that waits forever fails the test instead of hanging it.
        const signal = AbortSignal.timeout(30_000)
        const out = await new Deno.Command(SCRIPT, { args, cwd, env: env(extra), signal }).output()
        return { code: out.code, stdout: dec.decode(out.stdout), stderr: dec.decode(out.stderr) }
      },
      hold: async (name, extra = {}, cwd = root) => {
        const fifo = join(root, `${name}.fifo`)
        const started = join(root, `${name}.started`)
        const mk = await new Deno.Command(`mkfifo`, { args: [fifo] }).output()
        assertEquals(mk.code, 0, `mkfifo failed`)
        const child = spawn(
          [`sh`, `-c`, `touch "$1"; exec cat "$2" >/dev/null`, `sh`, started, fifo],
          extra,
          cwd,
          `null`,
        )
        for (let i = 0; i < 600 && !(await exists(started)); i++) await delay(50)
        assert(await exists(started), `holder ${name} never took a slot`)
        return {
          release: async () => {
            await Deno.writeTextFile(fifo, ``)
            await child.status
          },
          kill: async () => {
            child.kill(`SIGKILL`)
            await child.status
          },
        }
      },
      start: (args, extra = {}) => {
        const child = spawn(args, extra, root, `piped`)
        let stderr = ``
        const reading = (async () => {
          for await (const chunk of child.stderr) stderr += dec.decode(chunk, { stream: true })
        })()
        const stdout = new Response(child.stdout).text()
        return {
          pid: child.pid,
          stderrHas: async (text) => {
            for (let i = 0; i < 600 && !stderr.includes(text); i++) await delay(50)
            assertStringIncludes(stderr, text)
          },
          done: (async () => {
            const { code } = await child.status
            await reading
            return { code, stdout: await stdout, stderr }
          })(),
        }
      },
    })
  } finally {
    for (const child of children) {
      try {
        child.kill(`SIGKILL`)
      } catch { /* already ended */ }
      await child.status
    }
    await Deno.remove(root, { recursive: true })
  }
}

Deno.test(`runs the command with its args and keeps its exit code`, async () => {
  await withSlots(async ({ heavy }) => {
    const r = await heavy([`sh`, `-c`, `echo "$1 $2"; exit 3`, `sh`, `a b`, `c`])
    assertEquals(r.code, 3)
    assertEquals(r.stdout, `a b c\n`)
  })
})

Deno.test(`two commands from two repositories run at once and a third waits`, async () => {
  await withSlots(async ({ root, hold, start }) => {
    const repoA = join(root, `repo-a`)
    const repoB = join(root, `repo-b`)
    await Deno.mkdir(repoA)
    await Deno.mkdir(repoB)
    const two = { HEAVY_SLOTS: `2` }
    // hold resolves only once its command runs, so both commands run at the same time here.
    const a = await hold(`a`, two, repoA)
    const b = await hold(`b`, two, repoB)
    const ran = join(root, `third-ran`)
    const third = start([`sh`, `-c`, `touch "$1"; echo "$HEAVY_SLOT"`, `sh`, ran], two)
    await third.stderrHas(`heavy: all 2 slots busy, waiting (at most 1800 s)`)
    assert(!(await exists(ran)), `the third command ran while both slots were held`)
    await a.release()
    const r = await third.done
    assertEquals(r.code, 0)
    assertEquals(r.stdout, `1\n`)
    assertStringIncludes(r.stderr, `heavy: slot 1 of 2 after `)
    await b.release()
  })
})

Deno.test(`a call inside a slot runs at once while every slot is busy`, async () => {
  await withSlots(async ({ hold, heavy }) => {
    const one = { HEAVY_SLOTS: `1` }
    await hold(`a`, one)
    const r = await heavy([`sh`, `-c`, `echo "$HEAVY_SLOT"`], {
      ...one,
      HEAVY_SLOT: `1`,
      HEAVY_MAX_WAIT: `0`,
    })
    assertEquals(r.code, 0, r.stderr)
    assertEquals(r.stdout, `1\n`)
    assertEquals(r.stderr, ``)
  })
})

Deno.test(`the wait for a slot does not count against a later timeout`, async () => {
  await withSlots(async ({ hold, start }) => {
    const one = { HEAVY_SLOTS: `1` }
    const a = await hold(`a`, one)
    const late = start([`timeout`, `2`, `sh`, `-c`, `sleep 1; echo done`], one)
    await late.stderrHas(`waiting`)
    await delay(3000)
    await a.release()
    const r = await late.done
    assertEquals(r.code, 0, r.stderr)
    assertEquals(r.stdout, `done\n`)
    // At least 3 s waited; a loaded machine may report more.
    const waited = Number(r.stderr.match(/heavy: slot 1 of 1 after (\d+) s/)?.[1])
    assert(waited >= 3, r.stderr)
  })
})

Deno.test(`gives up after HEAVY_MAX_WAIT with exit 75 and never runs the command`, async () => {
  await withSlots(async ({ root, hold, heavy }) => {
    const one = { HEAVY_SLOTS: `1` }
    await hold(`a`, one)
    const ran = join(root, `ran`)
    const r = await heavy([`touch`, ran], { ...one, HEAVY_MAX_WAIT: `1` })
    assertEquals(r.code, 75)
    assertStringIncludes(r.stderr, `heavy: failed to get a slot in 1 s; the machine is overloaded`)
    assert(!(await exists(ran)), `the command ran without a slot`)
  })
})

Deno.test(`a SIGKILLed holder frees its slot for the next caller at once`, async () => {
  await withSlots(async ({ hold, heavy }) => {
    const one = { HEAVY_SLOTS: `1` }
    const a = await hold(`a`, one)
    await a.kill()
    const r = await heavy([`true`], { ...one, HEAVY_MAX_WAIT: `0` })
    assertEquals(r.code, 0, r.stderr)
    assertEquals(r.stderr, ``)
  })
})

Deno.test(`a waiter closes the busy slot's lock file after each poll`, async () => {
  await withSlots(async ({ hold, start }) => {
    const one = { HEAVY_SLOTS: `1` }
    const a = await hold(`a`, one)
    const waiter = start([`true`], one)
    await waiter.stderrHas(`waiting`)
    // At 0.1 s a poll, 1.5 s is well over 10 polls; a leak would leave one open fd per poll.
    await delay(1500)
    const fds = `/proc/${waiter.pid}/fd`
    let open = 0
    for await (const e of Deno.readDir(fds)) {
      const target = await Deno.readLink(join(fds, e.name)).catch(() => ``)
      if (target.endsWith(`/slot-1.lock`)) open++
    }
    assert(open <= 1, `${open} fds open on slot-1.lock`)
    await a.release()
    assertEquals((await waiter.done).code, 0)
  })
})

Deno.test(`a HEAVY_POLL of 2 or 0.1 runs the command`, async () => {
  await withSlots(async ({ heavy }) => {
    for (const poll of [`2`, `0.1`]) {
      const r = await heavy([`sh`, `-c`, `echo ok`], { HEAVY_POLL: poll })
      assertEquals(r.code, 0, `${poll}: ${r.stderr}`)
      assertEquals(r.stdout, `ok\n`, poll)
    }
  })
})

Deno.test(`a huge HEAVY_SLOTS creates lock files only up to the first free slot`, async () => {
  await withSlots(async ({ root, heavy }) => {
    assertEquals((await heavy([`true`], { HEAVY_SLOTS: `999999` })).code, 0)
    const names = []
    for await (const e of Deno.readDir(join(root, `slots`))) names.push(e.name)
    assertEquals(names, [`slot-1.lock`])
  })
})

Deno.test(`--slots is a third of the host's cores whatever the caller may use, lowered to one per 4 GiB available`, async () => {
  await withSlots(async ({ root, heavy }) => {
    const meminfo = async (gib: number) => {
      const path = join(root, `meminfo-${gib}`)
      await Deno.writeTextFile(path, `MemTotal: 1 kB\nMemAvailable:   ${gib * GIB_KB} kB\n`)
      return path
    }
    // Four CPUs allowed to the caller, as under a cgroup quota, on a host of HOST_CORES.
    const nproc = join(root, `bin`, `nproc`)
    await Deno.mkdir(join(root, `bin`))
    await Deno.writeTextFile(
      nproc,
      `#!/bin/sh\n[ "$1" = --all ] && echo "$HOST_CORES" || echo 4\n`,
      { mode: 0o755 },
    )
    const PATH = `${join(root, `bin`)}:${Deno.env.get(`PATH`)}`
    const cases: [string, Record<string, string>, string][] = [
      [`16 cores, 32 GiB`, { HOST_CORES: `16`, HEAVY_MEMINFO: await meminfo(32) }, `5`],
      [`16 cores, 11 GiB`, { HOST_CORES: `16`, HEAVY_MEMINFO: await meminfo(11) }, `2`],
      [`2 cores, 32 GiB`, { HOST_CORES: `2`, HEAVY_MEMINFO: await meminfo(32) }, `1`],
      [`16 cores, 1 GiB`, { HOST_CORES: `16`, HEAVY_MEMINFO: await meminfo(1) }, `1`],
      [`16 cores, no meminfo`, { HOST_CORES: `16`, HEAVY_MEMINFO: join(root, `no`) }, `5`],
      [`HEAVY_SLOTS=3`, { HOST_CORES: `16`, HEAVY_SLOTS: `3` }, `3`],
    ]
    for (const [name, extra, want] of cases) {
      const r = await heavy([`--slots`], { PATH, ...extra })
      assertEquals(r.code, 0, name)
      assertEquals(r.stdout, `${want}\n`, name)
    }
  })
})

Deno.test(`a bad HEAVY_SLOTS or no command exits 2 with usage`, async () => {
  await withSlots(async ({ root, heavy }) => {
    const ran = join(root, `ran`)
    const cases: [string[], Record<string, string>][] = [
      [[`touch`, ran], { HEAVY_SLOTS: `0` }],
      [[`touch`, ran], { HEAVY_SLOTS: `abc` }],
      [[`touch`, ran], { HEAVY_SLOTS: `1000000` }],
      [[`touch`, ran], { HEAVY_MAX_WAIT: `soon` }],
      [[`touch`, ran], { HEAVY_POLL: `abc` }],
      [[`touch`, ran], { HEAVY_POLL: `0` }],
      [[`touch`, ran], { HEAVY_POLL: `-1` }],
      [[`touch`, ran], { HEAVY_POLL: `1e3` }],
      [[], {}],
    ]
    for (const [args, extra] of cases) {
      const r = await heavy(args, extra)
      const name = `${args.join(` `)} ${JSON.stringify(extra)}`
      assertEquals(r.code, 2, name)
      assertStringIncludes(r.stderr, `usage: heavy.sh <command>`, name)
    }
    assert(!(await exists(ran)), `a command ran despite a usage error`)
  })
})
