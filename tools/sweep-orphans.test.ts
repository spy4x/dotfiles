import { assert, assertEquals } from "jsr:@std/assert@1.0.19"
import { fromFileUrl, join } from "jsr:@std/path@^1.0.0"

const SCRIPT = fromFileUrl(new URL(`./sweep-orphans.sh`, import.meta.url))
const ME = `sweep-test-me`
const SIBLING = `sweep-test-sibling`

/**
 * A fake `docker` first on PATH for every sweep this file runs, so `--all` and `--stale --kill`
 * never reach the machine's real volumes. It answers from the files in FAKE_DOCKER_DIR and logs
 * each call to `calls`: `volumes` (dangling) and `in-use` volumes and `networks` hold `NAME CREATED`
 * lines, `named` the volumes that are not anonymous, `used` the networks a container joins. It never calls the real `docker`, and exits non-zero when it finds itself nested.
 */
const FAKE_DOCKER = await Deno.realPath(await Deno.makeTempDir({ prefix: `sweep-docker-` }))
await Deno.mkdir(join(FAKE_DOCKER, `bin`))
await Deno.writeTextFile(
  join(FAKE_DOCKER, `bin`, `docker`),
  `#!/bin/sh
[ -z "$FAKE_DOCKER_DEPTH" ] || exit 99
export FAKE_DOCKER_DEPTH=1
d=$FAKE_DOCKER_DIR
echo "$*" >>"$d/calls"
case "$1 $2" in
  "volume ls")
    {
      cut -d' ' -f1 "$d/volumes"
      case " $* " in *" dangling=true "*) ;; *) cut -d' ' -f1 "$d/in-use" ;; esac
    } | case " $* " in
      *" label=com.docker.volume.anonymous "*) grep -vxF -f "$d/named" ;;
      *) cat ;;
    esac
    ;;
  "network ls") cut -d' ' -f1 "$d/networks" ;;
  "volume inspect")
    shift 4
    for n; do grep -h "^$n " "$d/volumes" "$d/in-use" || exit 1; done
    ;;
  "network inspect")
    shift 4
    for n; do grep "^$n " "$d/networks" || exit 1; done
    ;;
  "ps -aq") [ -s "$d/used" ] && echo container-1 ;;
  "inspect --format") cat "$d/used" ;;
  "volume rm" | "network rm")
    shift 2
    for n; do echo "$n"; done
    ;;
  *) exit 1 ;;
esac
exit 0
`,
  { mode: 0o755 },
)
Deno.env.set(`PATH`, `${join(FAKE_DOCKER, `bin`)}:${Deno.env.get(`PATH`)}`)
const NO_DOCKER = join(FAKE_DOCKER, `none`)
await Deno.mkdir(NO_DOCKER)
for (const file of [`volumes`, `in-use`, `named`, `networks`, `used`, `calls`]) {
  await Deno.writeTextFile(join(NO_DOCKER, file), ``)
}
Deno.env.set(`FAKE_DOCKER_DIR`, NO_DOCKER)
globalThis.addEventListener(`unload`, () => Deno.removeSync(FAKE_DOCKER, { recursive: true }))

/** Gives the fake `docker` a fresh state for `body`: these volumes, networks and used networks. */
async function withDocker(
  state: {
    volumes?: string[]
    inUse?: string[]
    named?: string[]
    networks?: string[]
    used?: string[]
  },
  body: (calls: () => Promise<string[]>) => Promise<void>,
): Promise<void> {
  const dir = await Deno.makeTempDir({ dir: FAKE_DOCKER })
  const files = { volumes: state.volumes, "in-use": state.inUse, named: state.named }
  for (
    const [file, lines] of Object.entries({ ...files, networks: state.networks, used: state.used })
  ) {
    await Deno.writeTextFile(join(dir, file), (lines ?? []).map((l) => `${l}\n`).join(``))
  }
  await Deno.writeTextFile(join(dir, `calls`), ``)
  Deno.env.set(`FAKE_DOCKER_DIR`, dir)
  try {
    await body(async () =>
      (await Deno.readTextFile(join(dir, `calls`))).split(`\n`).filter(Boolean)
    )
  } finally {
    Deno.env.set(`FAKE_DOCKER_DIR`, NO_DOCKER)
    await Deno.remove(dir, { recursive: true })
  }
}

/** Runs the sweep as session `ME` and returns its stdout lines, stderr and exit code. */
async function sweepLines(
  ...args: string[]
): Promise<{ lines: string[]; stderr: string; code: number }> {
  const { code, stdout, stderr } = await new Deno.Command(`bash`, {
    args: [SCRIPT, ...args],
    env: { CLAUDE_CODE_SESSION_ID: ME },
    stdout: `piped`,
    stderr: `piped`,
  }).output()
  const lines = new TextDecoder().decode(stdout).split(`\n`).filter(Boolean)
  return { lines, stderr: new TextDecoder().decode(stderr), code }
}

/**
 * Starts a `sleep` that is orphaned the way a leaked agent process is: its parent exits, so it is
 * reparented to the user manager, and it stays in this test's cgroup. It runs in `cwd`, tagged
 * with `session` as its CLAUDE_CODE_SESSION_ID, and ends by itself after two minutes.
 */
async function orphan(cwd: string, session: string): Promise<number> {
  const pidFile = join(cwd, `pid`)
  const { success } = await new Deno.Command(`setsid`, {
    args: [`sh`, `-c`, `sleep 120 & echo $! > "$1"`, `sh`, pidFile],
    cwd,
    env: { CLAUDE_CODE_SESSION_ID: session },
    stdout: `null`,
    stderr: `null`,
  }).output()
  assert(success, `could not start the orphan`)
  return Number((await Deno.readTextFile(pidFile)).trim())
}

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path)
    return true
  } catch {
    return false
  }
}

/** Runs the sweep as session `ME` and returns the PIDs it lists and its exit code. */
async function sweep(...args: string[]): Promise<{ pids: number[]; code: number }> {
  const { code, stdout } = await new Deno.Command(`bash`, {
    args: [SCRIPT, ...args],
    env: { CLAUDE_CODE_SESSION_ID: ME },
    stdout: `piped`,
    stderr: `null`,
  }).output()
  const pids = new TextDecoder().decode(stdout).split(`\n`).filter(Boolean)
    .map((line) => Number(line.trim().split(/\s+/)[0]))
  return { pids, code }
}

/** Temp directories and orphans for one test, removed and killed even when it fails. */
async function withOrphans(
  body: (dir: (name: string) => Promise<string>, spawned: number[]) => Promise<void>,
): Promise<void> {
  const root = await Deno.realPath(await Deno.makeTempDir({ prefix: `sweep-orphans-` }))
  const spawned: number[] = []
  const dir = async (name: string) => {
    const path = join(root, name)
    await Deno.mkdir(path)
    return path
  }
  try {
    await body(dir, spawned)
  } finally {
    for (const pid of spawned) {
      try {
        Deno.kill(pid, `SIGKILL`)
      } catch {
        // Already gone.
      }
    }
    await Deno.remove(root, { recursive: true })
  }
}

Deno.test(`lists an orphan of the current session`, async () => {
  await withOrphans(async (dir, spawned) => {
    const pid = await orphan(await dir(`lane`), ME)
    spawned.push(pid)
    assert((await sweep()).pids.includes(pid))
  })
})

Deno.test(`hides another session's orphan unless --all is given`, async () => {
  await withOrphans(async (dir, spawned) => {
    const pid = await orphan(await dir(`lane`), SIBLING)
    spawned.push(pid)
    assert(!(await sweep()).pids.includes(pid))
    assert((await sweep(`--all`)).pids.includes(pid))
  })
})

Deno.test(`--under keeps only orphans inside the given directories`, async () => {
  await withOrphans(async (dir, spawned) => {
    const mine = await dir(`mine`)
    const theirs = await dir(`theirs`)
    const inside = await orphan(mine, ME)
    const outside = await orphan(theirs, ME)
    spawned.push(inside, outside)
    const { pids } = await sweep(`--under`, mine)
    assert(pids.includes(inside))
    assert(!pids.includes(outside))
  })
})

Deno.test(`prints only one PID per line, in the first column`, async () => {
  await withOrphans(async (dir, spawned) => {
    const pid = await orphan(await dir(`lane`), ME)
    spawned.push(pid)
    const { stdout } = await new Deno.Command(`bash`, {
      args: [SCRIPT],
      env: { CLAUDE_CODE_SESSION_ID: ME },
      stdout: `piped`,
    }).output()
    const line = new TextDecoder().decode(stdout).split(`\n`).find((l) => l.startsWith(`${pid} `))
    assert(line, `the orphan is not listed`)
    // PID, elapsed time, CPU percent, then the command: no parent PID to mistake for a target.
    assert(/^\d+ [\d:-]+ [\d.]+ sleep 120$/.test(line), line)
  })
})

Deno.test(`--kill stops the listed orphans and nothing outside --under`, async () => {
  await withOrphans(async (dir, spawned) => {
    const mine = await dir(`mine`)
    const inside = await orphan(mine, ME)
    const outside = await orphan(await dir(`theirs`), ME)
    spawned.push(inside, outside)
    const { pids, code } = await sweep(`--kill`, `--under`, mine)
    assertEquals(code, 0)
    assertEquals(pids, [inside])
    await new Promise((r) => setTimeout(r, 200))
    assert(!(await exists(`/proc/${inside}`)), `the listed orphan still runs`)
    assert(await exists(`/proc/${outside}`), `an orphan outside --under was killed`)
  })
})

Deno.test(`still lists an orphan when USER is unset, as in a CI container`, async () => {
  await withOrphans(async (dir, spawned) => {
    const pid = await orphan(await dir(`lane`), ME)
    spawned.push(pid)
    const { stdout } = await new Deno.Command(`bash`, {
      args: [`-c`, `unset USER; exec bash "$1"`, `bash`, SCRIPT],
      env: { CLAUDE_CODE_SESSION_ID: ME },
      stdout: `piped`,
      stderr: `null`,
    }).output()
    assert(new TextDecoder().decode(stdout).split(`\n`).some((l) => l.startsWith(`${pid} `)))
  })
})

Deno.test(`never lists its own ancestors, even when they are orphans`, async () => {
  await withOrphans(async (dir, spawned) => {
    const lane = await dir(`lane`)
    const out = join(lane, `out`)
    // The outer sh exits at once, so the inner sh (the sweep's parent) is itself an orphan.
    const { success } = await new Deno.Command(`setsid`, {
      args: [
        `sh`,
        `-c`,
        `sh -c 'sleep 0.3; bash "$1" --under "$2" > "$3.tmp"; mv "$3.tmp" "$3"' sh "$1" "$2" "$3" & echo $! > "$2/pid"`,
        `sh`,
        SCRIPT,
        lane,
        out,
      ],
      cwd: lane,
      env: { CLAUDE_CODE_SESSION_ID: ME },
    }).output()
    assert(success)
    const parent = Number((await Deno.readTextFile(join(lane, `pid`))).trim())
    spawned.push(parent)
    for (let i = 0; i < 50 && !(await exists(out)); i++) {
      await new Promise((r) => setTimeout(r, 100))
    }
    const listed = (await Deno.readTextFile(out)).split(`\n`).filter(Boolean)
      .map((line) => Number(line.split(` `)[0]))
    assert(!listed.includes(parent), `the sweep listed its own parent`)
  })
})

Deno.test(`rejects an unknown flag`, async () => {
  assertEquals((await sweep(`--bogus`)).code, 2)
})

Deno.test(`refuses to kill other sessions' orphans`, async () => {
  await withOrphans(async (dir) => {
    // An empty --under directory: if the refusal ever breaks, there is still nothing to kill.
    assertEquals((await sweep(`--all`, `--kill`, `--under`, await dir(`empty`))).code, 2)
  })
})

Deno.test(`--stale --kill refuses a --min-age below a day without --under`, async () => {
  // One second short of a day: if the refusal ever breaks, it can only stop what is nearly a day
  // old, which the rule stops anyway. A lower age would stop other sessions' live work.
  assertEquals((await sweep(`--stale`, `--kill`, `--min-age`, `86399`)).code, 2)
})

Deno.test(`--stale leaves another session's orphan alone until it is a day old`, async () => {
  await withOrphans(async (dir, spawned) => {
    const lane = await dir(`lane`)
    const pid = await orphan(lane, SIBLING)
    spawned.push(pid)
    const { pids, code } = await sweep(`--stale`, `--kill`, `--under`, lane)
    assertEquals(code, 0)
    assertEquals(pids, [])
    assert(await exists(`/proc/${pid}`), `a fresh orphan of another session was killed`)
  })
})

Deno.test(`--stale --kill stops another session's orphan older than --min-age`, async () => {
  await withOrphans(async (dir, spawned) => {
    const lane = await dir(`lane`)
    const old = await orphan(lane, SIBLING)
    const outside = await orphan(await dir(`theirs`), SIBLING)
    spawned.push(old, outside)
    await new Promise((r) => setTimeout(r, 1100))
    const { pids, code } = await sweep(`--stale`, `--kill`, `--min-age`, `1`, `--under`, lane)
    assertEquals(code, 0)
    assertEquals(pids, [old])
    await new Promise((r) => setTimeout(r, 200))
    assert(!(await exists(`/proc/${old}`)), `the stale orphan still runs`)
    assert(await exists(`/proc/${outside}`), `an orphan outside --under was killed`)
  })
})

/** Whether a systemd user manager answers; `systemctl` itself may be missing. */
async function hasUserManager(): Promise<boolean> {
  try {
    return (await new Deno.Command(`systemctl`, {
      args: [`--user`, `show-environment`],
      stdout: `null`,
      stderr: `null`,
    }).output()).success
  } catch {
    return false
  }
}

// A CI container has no systemd user manager, so it cannot start a scope. Anywhere else a missing
// manager fails these tests instead of skipping them.
const noScopes = !(await hasUserManager()) && Boolean(Deno.env.get(`CI`))

/** Runs the sweep as session `ME` and returns the first column of each line and its exit code. */
async function sweepNames(...args: string[]): Promise<{ names: string[]; code: number }> {
  const { code, stdout } = await new Deno.Command(`bash`, {
    args: [SCRIPT, ...args],
    env: { CLAUDE_CODE_SESSION_ID: ME },
    stdout: `piped`,
    stderr: `null`,
  }).output()
  const names = new TextDecoder().decode(stdout).split(`\n`).filter(Boolean)
    .map((line) => line.split(` `)[0])
  return { names, code }
}

async function active(unit: string): Promise<boolean> {
  const { stdout } = await new Deno.Command(`systemctl`, {
    args: [`--user`, `is-active`, unit],
    stdout: `piped`,
  }).output()
  return new TextDecoder().decode(stdout).trim() === `active`
}

/**
 * Starts `sleep 120` in a `run-sweep-test-*.scope` user unit, the way `systemd-run --user --scope`
 * caps a test run, in `cwd` and tagged with `session`. The unit is stopped when the test ends.
 */
async function withScope(
  cwd: string,
  session: string,
  scopes: { unit: string; child: Deno.ChildProcess }[],
  command = [`sleep`, `120`],
  unit = `run-sweep-test-${crypto.randomUUID()}.scope`,
): Promise<string> {
  const child = new Deno.Command(`systemd-run`, {
    args: [`--user`, `--scope`, `--collect`, `--quiet`, `--unit`, unit, ...command],
    cwd,
    env: { CLAUDE_CODE_SESSION_ID: session },
    stdout: `null`,
    stderr: `null`,
  }).spawn()
  scopes.push({ unit, child })
  for (let i = 0; i < 50 && !(await active(unit)); i++) {
    await new Promise((r) => setTimeout(r, 100))
  }
  assert(await active(unit), `the scope did not start`)
  return unit
}

/** Temp directories and scopes for one test, removed and stopped even when it fails. */
async function withScopes(
  body: (
    dir: (name: string) => Promise<string>,
    scopes: { unit: string; child: Deno.ChildProcess }[],
  ) => Promise<void>,
): Promise<void> {
  const scopes: { unit: string; child: Deno.ChildProcess }[] = []
  await withOrphans(async (dir) => {
    try {
      await body(dir, scopes)
    } finally {
      for (const { unit, child } of scopes) {
        await new Deno.Command(`systemctl`, { args: [`--user`, `stop`, unit], stderr: `null` })
          .output()
        await child.status
      }
    }
  })
}

Deno.test({
  name: `lists a stale scope of the current session with its age, CPU and command`,
  ignore: noScopes,
  fn: () =>
    withScopes(async (dir, scopes) => {
      const unit = await withScope(await dir(`lane`), ME, scopes)
      const { stdout } = await new Deno.Command(`bash`, {
        args: [SCRIPT, `--min-age`, `0`],
        env: { CLAUDE_CODE_SESSION_ID: ME },
        stdout: `piped`,
      }).output()
      const line = new TextDecoder().decode(stdout).split(`\n`).find((l) =>
        l.startsWith(`${unit} `)
      )
      assert(line, `the scope is not listed`)
      assert(/^\S+ [\d:-]+ [\d.]+ \S*sleep 120$/.test(line), line)
    }),
})

Deno.test({
  name: `does not list a scope younger than --min-age`,
  ignore: noScopes,
  fn: () =>
    withScopes(async (dir, scopes) => {
      const unit = await withScope(await dir(`lane`), ME, scopes)
      assert(!(await sweepNames()).names.includes(unit))
      assert(!(await sweepNames(`--min-age`, `600`)).names.includes(unit))
    }),
})

Deno.test({
  name: `hides another session's scope unless --all is given`,
  ignore: noScopes,
  fn: () =>
    withScopes(async (dir, scopes) => {
      const unit = await withScope(await dir(`lane`), SIBLING, scopes)
      assert(!(await sweepNames(`--min-age`, `0`)).names.includes(unit))
      assert((await sweepNames(`--all`, `--min-age`, `0`)).names.includes(unit))
    }),
})

Deno.test({
  name: `--stale --kill stops another session's scope only past --min-age`,
  ignore: noScopes,
  fn: () =>
    withScopes(async (dir, scopes) => {
      const lane = await dir(`lane`)
      const unit = await withScope(lane, SIBLING, scopes)
      assertEquals((await sweepNames(`--stale`, `--kill`, `--under`, lane)).names, [])
      assert(await active(unit), `a fresh scope of another session was stopped`)
      const { names, code } = await sweepNames(
        `--stale`,
        `--kill`,
        `--min-age`,
        `0`,
        `--under`,
        lane,
      )
      assertEquals(code, 0)
      assertEquals(names, [unit])
      assert(!(await active(unit)), `the stale scope is still active`)
    }),
})

Deno.test({
  name: `lists a scope without a session ID only with --all or --under`,
  ignore: noScopes,
  fn: () =>
    withScopes(async (dir, scopes) => {
      const lane = await dir(`lane`)
      // Started outside Claude Code, the way the owner or another harness would.
      const unit = await withScope(lane, ME, scopes, [
        `env`,
        `-u`,
        `CLAUDE_CODE_SESSION_ID`,
        `sleep`,
        `120`,
      ])
      assert(!(await sweepNames(`--min-age`, `0`)).names.includes(unit))
      assert((await sweepNames(`--all`, `--min-age`, `0`)).names.includes(unit))
      assert((await sweepNames(`--min-age`, `0`, `--under`, lane)).names.includes(unit))
    }),
})

Deno.test({
  name: `never lists its own scope or a scope holding one of its ancestors`,
  ignore: noScopes,
  fn: () =>
    withScopes(async (dir, scopes) => {
      const lane = await dir(`lane`)
      const out = join(lane, `out`)
      const inner = `run-sweep-test-${crypto.randomUUID()}.scope`
      // The outer scope holds `sh`, the sweep's parent; the inner scope holds the sweep itself.
      const outer = await withScope(lane, ME, scopes, [
        `sh`,
        `-c`,
        `systemd-run --user --scope --collect --quiet --unit "$1" bash "$2" --min-age 0 > "$3.tmp"; mv "$3.tmp" "$3"; sleep 120`,
        `sh`,
        inner,
        SCRIPT,
        out,
      ])
      for (let i = 0; i < 50 && !(await exists(out)); i++) {
        await new Promise((r) => setTimeout(r, 100))
      }
      const names = (await Deno.readTextFile(out)).split(`\n`).filter(Boolean)
        .map((line) => line.split(` `)[0])
      assert(!names.includes(inner), `the sweep listed its own scope`)
      assert(!names.includes(outer), `the sweep listed its parent's scope`)
    }),
})

Deno.test({
  name: `--kill stops the listed scope and no scope outside --under`,
  ignore: noScopes,
  fn: () =>
    withScopes(async (dir, scopes) => {
      const mine = await dir(`mine`)
      const inside = await withScope(mine, ME, scopes)
      const outside = await withScope(await dir(`theirs`), ME, scopes)
      const { names, code } = await sweepNames(`--kill`, `--min-age`, `0`, `--under`, mine)
      assertEquals(code, 0)
      assert(names.includes(inside))
      assert(!names.includes(outside), `a scope outside --under is listed`)
      assert(!(await active(inside)), `the listed scope still runs`)
      assert(await active(outside), `a scope outside --under was stopped`)
    }),
})

Deno.test(`rejects --min-age without a number of seconds`, async () => {
  assertEquals((await sweepNames(`--min-age`, `soon`)).code, 2)
  assertEquals((await sweepNames(`--min-age`)).code, 2)
})

Deno.test({
  name: `reads --min-age with a leading zero as decimal`,
  ignore: noScopes,
  fn: () =>
    withScopes(async (dir, scopes) => {
      // The age is compared only when a scope exists.
      await withScope(await dir(`lane`), ME, scopes)
      const { code, stdout, stderr } = await new Deno.Command(`bash`, {
        args: [SCRIPT, `--min-age`, `08`, `--under`, await dir(`empty`)],
        stdout: `piped`,
        stderr: `piped`,
      }).output()
      assertEquals(new TextDecoder().decode(stderr), ``)
      assertEquals(code, 0)
      assertEquals(new TextDecoder().decode(stdout), ``)
    }),
})

const OLD = `2020-01-01T00:00:00+00:00`
const OLD_UNIX = 1577836800
/** A date `seconds` ago as `docker volume inspect` prints it here: whole seconds and an offset. */
const ago = (seconds: number) =>
  new Date(Date.now() - seconds * 1000).toISOString().replace(/\.\d+Z$/, `+00:00`)
/** A day-old date with nanoseconds, the precision Docker's Go time values can carry. */
const NANO = `2020-01-01T09:15:42.123456789Z`

Deno.test(`--all lists the Docker volumes and networks no container uses`, async () => {
  const hour = Math.floor(Date.now() / 1000) - 7200
  await withDocker({
    volumes: [
      `old-vol ${OLD}`,
      `nano-vol ${NANO}`,
      `new-vol ${ago(60)}`,
      `new-nano-vol ${new Date(Date.now() - 60_000).toISOString().replace(/Z$/, `456789Z`)}`,
    ],
    networks: [`old-net ${OLD_UNIX}`, `joined-net ${OLD_UNIX}`, `new-net ${hour + 7140}`],
    used: [`joined-net bridge`],
  }, async () => {
    const { lines, code } = await sweepLines(`--all`)
    assertEquals(code, 0)
    const docker = lines.filter((l) => l.startsWith(`docker-`))
    assertEquals(docker.map((l) => l.split(` `)[0]), [
      `docker-volume/old-vol`,
      `docker-volume/nano-vol`,
      `docker-network/old-net`,
    ])
    for (const line of docker) {
      assert(/^docker-(volume|network)\/\S+ [\d:-]+ 0\.0 docker \w+$/.test(line), line)
    }
  })
})

Deno.test(`lists no Docker leftovers without --all`, async () => {
  await withDocker(
    { volumes: [`old-vol ${OLD}`], networks: [`old-net ${OLD_UNIX}`] },
    async (calls) => {
      const { lines } = await sweepLines()
      assert(!lines.some((l) => l.startsWith(`docker-`)), lines.join(`\n`))
      assertEquals(await calls(), [])
    },
  )
})

Deno.test(`fails loudly when Docker cannot list its volumes`, async () => {
  // `ghost` is listed but has no line `docker volume inspect` can find, so the fake fails.
  await withDocker({ volumes: [`old-vol ${OLD}`, `ghost`] }, async () => {
    const { code } = await sweepLines(`--all`)
    assertEquals(code, 1)
  })
})

Deno.test(`fails loudly, naming the volume, when a volume's date cannot be read`, async () => {
  await withDocker({ volumes: [`old-vol ${OLD}`, `odd-vol not-a-date`] }, async () => {
    const { code, stderr } = await sweepLines(`--all`)
    assertEquals(code, 1)
    assert(stderr.includes(`odd-vol`), stderr)
  })
})

Deno.test(`fails loudly, naming the volume, when a volume's date is empty`, async () => {
  // `date -d ""` would read the empty date as today's midnight and keep the volume silently.
  await withDocker({ volumes: [`old-vol ${OLD}`, `blank-vol `] }, async () => {
    const { code, stderr } = await sweepLines(`--all`)
    assertEquals(code, 1)
    assert(stderr.includes(`blank-vol`), stderr)
  })
})

Deno.test(`--stale --kill removes only unused anonymous Docker leftovers a day old`, async () => {
  await withOrphans(async (dir) => {
    await withDocker({
      volumes: [`old-vol ${OLD}`, `hour-vol ${ago(7200)}`, `pgdata ${OLD}`],
      inUse: [`busy-vol ${OLD}`],
      named: [`pgdata`],
      networks: [`old-net ${OLD_UNIX}`, `hour-net ${Math.floor(Date.now() / 1000) - 7200}`],
    }, async (calls) => {
      // --under an empty directory keeps every real orphan and scope of the machine out of reach,
      // and --min-age 0 must not lower the day Docker leftovers need. `pgdata` is named, as a volume
      // `docker compose down` keeps, and `busy-vol` belongs to a container: both stay.
      const { code } = await sweepLines(
        `--stale`,
        `--kill`,
        `--min-age`,
        `0`,
        `--under`,
        await dir(`empty`),
      )
      assertEquals(code, 0)
      const removed = (await calls()).filter((c) => / rm /.test(` ${c} `))
      assertEquals(removed, [`volume rm old-vol`, `network rm old-net`])
    })
  })
})

/** Resolves a binary's absolute path before a test prepends a fake directory to PATH. */
async function which(name: string): Promise<string> {
  const out = await new Deno.Command(`sh`, {
    args: [`-c`, `command -v "$1"`, `sh`, name],
    stdout: `piped`,
  }).output()
  assert(out.success, `could not find ${name} on PATH`)
  return new TextDecoder().decode(out.stdout).trim()
}

Deno.test(`skips an orphaned shell that parents gitstatusd (spy4x/dotfiles#542)`, async () => {
  await withOrphans(async (dir, spawned) => {
    const lane = await dir(`lane`)
    const bin = await dir(`bin`)
    const gitstatusd = join(bin, `gitstatusd-linux-x86_64`)
    await Deno.symlink(await which(`sleep`), gitstatusd)

    // Spawn an orphaned shell that parents gitstatusd, and a regular orphaned shell beside it.
    const helperPidFile = join(lane, `helper.pid`)
    const daemonPidFile = join(lane, `daemon.pid`)
    const plainPidFile = join(lane, `plain.pid`)
    const sleepPidFile = join(lane, `sleep.pid`)

    const start = async (shellCmd: string, pidFile: string, childPidFile: string) => {
      const { success } = await new Deno.Command(`setsid`, {
        args: [
          `sh`,
          `-c`,
          `sh -c '${shellCmd}' sh "$1" "$2" & echo $! > "$3"`,
          `sh`,
          gitstatusd,
          childPidFile,
          pidFile,
        ],
        cwd: lane,
        env: { CLAUDE_CODE_SESSION_ID: ME },
        stdout: `null`,
        stderr: `null`,
      }).output()
      assert(success, `could not start orphaned shell`)
      for (let i = 0; i < 50 && !(await exists(childPidFile)); i++) {
        await new Promise((r) => setTimeout(r, 50))
      }
      const parentPid = Number((await Deno.readTextFile(pidFile)).trim())
      const childPid = Number((await Deno.readTextFile(childPidFile)).trim())
      spawned.push(parentPid, childPid)
      return parentPid
    }

    const helper = await start(`"$1" 120 & echo $! > "$2"; wait`, helperPidFile, daemonPidFile)
    const plain = await start(`sleep 120 & echo $! > "$2"; wait`, plainPidFile, sleepPidFile)

    const { pids, code } = await sweep(`--under`, lane)
    assertEquals(code, 0)
    assert(!pids.includes(helper), `the shell parenting gitstatusd was listed`)
    assert(pids.includes(plain), `the regular orphaned shell was not listed`)
  })
})

Deno.test(`skips an orphaned shell started with the terminal shell on the same tty (spy4x/dotfiles#542)`, async () => {
  await withOrphans(async (dir, spawned) => {
    const lane = await dir(`lane`)
    const bin = await dir(`bin`)
    const realPs = await which(`ps`)

    // A live non-orphan terminal shell (kept alive as a direct child of this test).
    const leaderChild = new Deno.Command(`sh`, {
      args: [`-c`, `sleep 120`],
      cwd: lane,
      env: { CLAUDE_CODE_SESSION_ID: ME },
      stdout: `null`,
      stderr: `null`,
    }).spawn()
    const leaderPid = leaderChild.pid
    spawned.push(leaderPid)

    const promptHelper = await orphan(lane, ME)
    const lateShell = await orphan(lane, ME)
    const nonShell = await orphan(lane, ME)
    spawned.push(promptHelper, lateShell, nonShell)

    // Wrap the real `ps` to simulate a terminal (`pts/9`, same session) for these four real
    // processes, since headless CI has no controlling tty.
    await Deno.writeTextFile(
      join(bin, `ps`),
      `#!/bin/sh
[ -z "\${FAKE_PS_DEPTH:-}" ] || exit 99
export FAKE_PS_DEPTH=1
case " $* " in
  *"pid=,ppid=,sid=,tty=,etimes=,etime=,pcpu=,args="*)
    "$REAL_PS" "$@" | awk \\
      -v leader="$T_LEADER" -v helper="$T_HELPER" -v late="$T_LATE" -v other="$T_OTHER" '
      $1 == leader { printf "%s %s %s pts/9 1000 16:40 0.0 /usr/bin/zsh\\n", $1, $2, leader; next }
      $1 == helper { printf "%s %s %s pts/9 999 16:39 0.0 /usr/bin/zsh\\n", $1, $2, leader; next }
      $1 == late   { printf "%s %s %s pts/9 900 15:00 0.0 /usr/bin/zsh\\n", $1, $2, leader; next }
      $1 == other  { printf "%s %s %s pts/9 999 16:39 0.0 sleep 120\\n", $1, $2, leader; next }
      { print }'
    ;;
  *"pid=,ppid=,etime=,pcpu=,args="*)
    "$REAL_PS" "$@" | awk \\
      -v leader="$T_LEADER" -v helper="$T_HELPER" -v late="$T_LATE" -v other="$T_OTHER" '
      $1 == leader { printf "%s %s 16:40 0.0 /usr/bin/zsh\\n", $1, $2; next }
      $1 == helper { printf "%s %s 16:39 0.0 /usr/bin/zsh\\n", $1, $2; next }
      $1 == late   { printf "%s %s 15:00 0.0 /usr/bin/zsh\\n", $1, $2; next }
      $1 == other  { printf "%s %s 16:39 0.0 sleep 120\\n", $1, $2; next }
      { print }'
    ;;
  *)
    exec "$REAL_PS" "$@"
    ;;
esac
`,
      { mode: 0o755 },
    )

    try {
      const { code, stdout, stderr } = await new Deno.Command(`bash`, {
        args: [SCRIPT, `--under`, lane],
        env: {
          PATH: `${bin}:${Deno.env.get(`PATH`)}`,
          CLAUDE_CODE_SESSION_ID: ME,
          REAL_PS: realPs,
          T_LEADER: String(leaderPid),
          T_HELPER: String(promptHelper),
          T_LATE: String(lateShell),
          T_OTHER: String(nonShell),
        },
        stdout: `piped`,
        stderr: `piped`,
      }).output()
      const dec = new TextDecoder()
      assertEquals(code, 0, dec.decode(stderr))
      const pids = dec.decode(stdout).split(`\n`).filter(Boolean)
        .map((line) => Number(line.trim().split(/\s+/)[0]))
      assert(!pids.includes(promptHelper), `the prompt helper shell was listed`)
      assert(pids.includes(lateShell), `a later orphaned shell on the same tty was skipped`)
      assert(pids.includes(nonShell), `an orphaned non-shell started with the terminal was skipped`)
    } finally {
      try {
        leaderChild.kill(`SIGKILL`)
      } catch { /* already gone */ }
      await leaderChild.status
    }
  })
})
