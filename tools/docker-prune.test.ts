import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { fromFileUrl, join } from "jsr:@std/path@^1.0.0"

const SCRIPT = fromFileUrl(new URL(`./docker-prune.sh`, import.meta.url))
const SERVICE = fromFileUrl(
  new URL(`../.config/systemd/user/docker-prune.service`, import.meta.url),
)
const TIMER = fromFileUrl(
  new URL(`../.config/systemd/user/docker-prune.timer`, import.meta.url),
)

const OLD = `2020-01-01T00:00:00+00:00`
const NANO = `2020-01-01T09:15:42.123456789Z`
const OLD_UNIX = 1577836800

/** A timestamp `seconds` ago formatted like `docker volume inspect` (`CreatedAt`). */
const ago = (seconds: number): string =>
  new Date(Date.now() - seconds * 1000).toISOString().replace(/\.\d+Z$/, `+00:00`)

/** A Unix timestamp `seconds` ago formatted like `docker network inspect` (`Created.Unix`). */
const agoUnix = (seconds: number): number => Math.floor(Date.now() / 1000) - seconds

/**
 * A fake `docker` binary for testing `docker-prune.sh` without touching the host daemon.
 * State lives in `FAKE_DOCKER_DIR`:
 * - `volumes`: `NAME CREATED_AT` (dangling volumes)
 * - `in-use`: `NAME CREATED_AT` (volumes attached to containers)
 * - `named`: `NAME` (volumes without `com.docker.volume.anonymous`)
 * - `networks`: `NAME CREATED_UNIX ACTIVE_CONTAINERS` (custom networks)
 * - `builtin-networks`: `NAME CREATED_UNIX ACTIVE_CONTAINERS` (non-custom networks)
 * - `ps-networks`: one line per container, comma-separated network names (`docker ps -a --format '{{.Networks}}'`)
 * - `fail`: optional command prefix to fail (e.g. `volume rm`, `network rm`, `builder prune`)
 *
 * When `volume rm` or `network rm` succeeds, it removes the deleted items from `volumes` /
 * `networks` so back-to-back runs test real idempotency. Never invokes the host `docker`.
 */
const FAKE_BIN_ROOT = await Deno.realPath(await Deno.makeTempDir({ prefix: `docker-prune-test-` }))
const FAKE_BIN = join(FAKE_BIN_ROOT, `bin`)
await Deno.mkdir(FAKE_BIN)
await Deno.writeTextFile(
  join(FAKE_BIN, `docker`),
  `#!/bin/sh
[ -z "\${FAKE_DOCKER_DEPTH:-}" ] || exit 99
export FAKE_DOCKER_DEPTH=1
d=$FAKE_DOCKER_DIR
echo "$*" >>"$d/calls"
if [ -s "$d/fail" ]; then
  while IFS= read -r pat; do
    case "$*" in
      "$pat"*) echo "fake docker error: $*" >&2; exit 1 ;;
    esac
  done <"$d/fail"
fi
case "$1 $2" in
  "volume ls")
    {
      cut -d' ' -f1 "$d/volumes"
      case " $* " in *" dangling=true "*) ;; *) cut -d' ' -f1 "$d/in-use" ;; esac
    } | case " $* " in
      *" label=com.docker.volume.anonymous "*) grep -vxF -f "$d/named" || true ;;
      *) cat ;;
    esac
    ;;
  "volume inspect")
    shift 4
    for n; do grep -h "^$n " "$d/volumes" "$d/in-use" || exit 1; done
    ;;
  "volume rm")
    shift 2
    for n; do
      if grep -q "^$n " "$d/volumes"; then
        grep -v "^$n " "$d/volumes" >"$d/volumes.tmp" || true
        mv "$d/volumes.tmp" "$d/volumes"
        echo "$n"
      else
        echo "Error response from daemon: no such volume: $n" >&2
        exit 1
      fi
    done
    ;;
  "network ls")
    cut -d' ' -f1 "$d/networks"
    case " $* " in *" type=custom "*) ;; *) cut -d' ' -f1 "$d/builtin-networks" ;; esac
    ;;
  "network inspect")
    shift 4
    for n; do grep -h "^$n " "$d/networks" "$d/builtin-networks" || exit 1; done
    ;;
  "network rm")
    shift 2
    for n; do
      if grep -q "^$n " "$d/networks"; then
        grep -v "^$n " "$d/networks" >"$d/networks.tmp" || true
        mv "$d/networks.tmp" "$d/networks"
        echo "$n"
      else
        echo "Error response from daemon: no such network: $n" >&2
        exit 1
      fi
    done
    ;;
  "ps -a")
    cat "$d/ps-networks"
    ;;
  "builder prune")
    echo "Total reclaimed space: 0B"
    ;;
  *)
    echo "unexpected fake docker call: $*" >&2
    exit 1
    ;;
esac
exit 0
`,
  { mode: 0o755 },
)
globalThis.addEventListener(`unload`, () => Deno.removeSync(FAKE_BIN_ROOT, { recursive: true }))

interface FakeDockerState {
  volumes?: string[]
  inUse?: string[]
  named?: string[]
  networks?: string[]
  builtinNetworks?: string[]
  psNetworks?: string[]
  fail?: string[]
}

/** Runs `body` against an isolated fake `docker` state directory, cleaning it up afterward. */
async function withDocker(
  state: FakeDockerState,
  body: (
    run: (...args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>,
    calls: () => Promise<string[]>,
  ) => Promise<void>,
): Promise<void> {
  const dir = await Deno.makeTempDir({ dir: FAKE_BIN_ROOT })
  const files: Record<string, string[] | undefined> = {
    volumes: state.volumes,
    "in-use": state.inUse,
    named: state.named,
    networks: state.networks,
    "builtin-networks": state.builtinNetworks,
    "ps-networks": state.psNetworks,
    fail: state.fail,
  }
  for (const [file, lines] of Object.entries(files)) {
    await Deno.writeTextFile(join(dir, file), (lines ?? []).map((l) => `${l}\n`).join(``))
  }
  await Deno.writeTextFile(join(dir, `calls`), ``)

  const env = {
    ...Deno.env.toObject(),
    PATH: `${FAKE_BIN}:${Deno.env.get(`PATH`) ?? ``}`,
    FAKE_DOCKER_DIR: dir,
  }
  const run = async (...args: string[]) => {
    const { code, stdout, stderr } = await new Deno.Command(`bash`, {
      args: [SCRIPT, ...args],
      env,
      stdout: `piped`,
      stderr: `piped`,
    }).output()
    return {
      code,
      stdout: new TextDecoder().decode(stdout),
      stderr: new TextDecoder().decode(stderr),
    }
  }
  const calls = async () =>
    (await Deno.readTextFile(join(dir, `calls`))).split(`\n`).filter(Boolean)

  try {
    await body(run, calls)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

Deno.test(`prunes only old unused anonymous volumes, old unused custom networks and old build cache`, async () => {
  await withDocker(
    {
      volumes: [
        `old-anon ${ago(25 * 3600)}`,
        `nano-anon ${NANO}`,
        `fresh-anon ${ago(23 * 3600)}`,
        `named-old ${OLD}`,
      ],
      inUse: [`busy-anon ${OLD}`],
      named: [`named-old`],
      networks: [
        `old-net ${agoUnix(25 * 3600)} 0`,
        `fresh-net ${agoUnix(23 * 3600)} 0`,
        `running-net ${OLD_UNIX} 1`,
        `stopped-net ${OLD_UNIX} 0`,
        `raced-net ${OLD_UNIX} 2`,
      ],
      builtinNetworks: [`bridge ${OLD_UNIX} 0`],
      psNetworks: [`bridge,running-net`, `stopped-net`],
    },
    async (run, calls) => {
      const { code, stderr } = await run()
      assertEquals(code, 0, stderr)
      const log = await calls()

      const volLs = log.find((c) => c.startsWith(`volume ls `))
      assert(volLs, `expected volume ls call`)
      assertStringIncludes(volLs, `dangling=true`)
      assertStringIncludes(volLs, `label=com.docker.volume.anonymous`)

      const volRm = log.filter((c) => c.startsWith(`volume rm `))
      assertEquals(volRm, [`volume rm old-anon nano-anon`])

      const netLs = log.find((c) => c.startsWith(`network ls `))
      assert(netLs, `expected network ls call`)
      assertStringIncludes(netLs, `type=custom`)

      const netRm = log.filter((c) => c.startsWith(`network rm `))
      assertEquals(netRm, [`network rm old-net`])

      const builderPrune = log.filter((c) => c.startsWith(`builder prune `))
      assertEquals(builderPrune, [`builder prune --force --filter until=168h`])
    },
  )
})

Deno.test(`is idempotent across consecutive runs`, async () => {
  await withDocker(
    {
      volumes: [`old-anon ${OLD}`, `fresh-anon ${ago(3600)}`],
      networks: [`old-net ${OLD_UNIX} 0`, `fresh-net ${agoUnix(3600)} 0`],
    },
    async (run, calls) => {
      assertEquals((await run()).code, 0)
      const afterFirst = (await calls()).length
      assertEquals((await run()).code, 0)
      const secondRun = (await calls()).slice(afterFirst)

      assert(!secondRun.some((c) => c.startsWith(`volume rm `)), secondRun.join(`\n`))
      assert(!secondRun.some((c) => c.startsWith(`network rm `)), secondRun.join(`\n`))
      assertEquals(
        secondRun.filter((c) => c.startsWith(`builder prune `)),
        [`builder prune --force --filter until=168h`],
      )
    },
  )
})

Deno.test(`skips inspect and removal when there are no unused volumes or custom networks`, async () => {
  await withDocker({}, async (run, calls) => {
    const { code, stderr } = await run()
    assertEquals(code, 0, stderr)
    const log = await calls()
    assert(!log.some((c) => c.startsWith(`volume inspect`)), log.join(`\n`))
    assert(!log.some((c) => c.startsWith(`volume rm`)), log.join(`\n`))
    assert(!log.some((c) => c.startsWith(`network inspect`)), log.join(`\n`))
    assert(!log.some((c) => c.startsWith(`network rm`)), log.join(`\n`))
    assertEquals(
      log.filter((c) => c.startsWith(`builder prune `)),
      [`builder prune --force --filter until=168h`],
    )
  })
})

Deno.test(`rejects unknown arguments without calling docker`, async () => {
  await withDocker({}, async (run, calls) => {
    const { code, stderr } = await run(`--dry-run`)
    assertEquals(code, 2)
    assertStringIncludes(stderr, `--dry-run`)
    assertEquals(await calls(), [])
  })
})

Deno.test(`fails loudly on empty volume date without deleting volumes, but still prunes networks and cache`, async () => {
  await withDocker(
    {
      volumes: [`old-anon ${OLD}`, `blank-vol `],
      networks: [`old-net ${OLD_UNIX} 0`],
    },
    async (run, calls) => {
      const { code, stderr } = await run()
      assertEquals(code, 1)
      assertStringIncludes(stderr, `blank-vol`)
      const log = await calls()
      assert(!log.some((c) => c.startsWith(`volume rm `)), log.join(`\n`))
      assertEquals(log.filter((c) => c.startsWith(`network rm `)), [`network rm old-net`])
      assertEquals(
        log.filter((c) => c.startsWith(`builder prune `)),
        [`builder prune --force --filter until=168h`],
      )
    },
  )
})

Deno.test(`fails loudly on unparseable volume date without deleting volumes`, async () => {
  await withDocker(
    {
      volumes: [`old-anon ${OLD}`, `odd-vol not-a-date`],
    },
    async (run, calls) => {
      const { code, stderr } = await run()
      assertEquals(code, 1)
      assertStringIncludes(stderr, `odd-vol`)
      assert(!(await calls()).some((c) => c.startsWith(`volume rm `)))
    },
  )
})

Deno.test(`fails loudly on invalid network metadata without deleting networks, but still prunes volumes and cache`, async () => {
  await withDocker(
    {
      volumes: [`old-anon ${OLD}`],
      networks: [`old-net ${OLD_UNIX} 0`, `odd-net bad-ts 0`],
    },
    async (run, calls) => {
      const { code, stderr } = await run()
      assertEquals(code, 1)
      assertStringIncludes(stderr, `odd-net`)
      const log = await calls()
      assertEquals(log.filter((c) => c.startsWith(`volume rm `)), [`volume rm old-anon`])
      assert(!log.some((c) => c.startsWith(`network rm `)), log.join(`\n`))
      assertEquals(
        log.filter((c) => c.startsWith(`builder prune `)),
        [`builder prune --force --filter until=168h`],
      )
    },
  )
})

Deno.test(`still prunes networks and build cache when volume removal fails`, async () => {
  await withDocker(
    {
      volumes: [`old-anon ${OLD}`],
      networks: [`old-net ${OLD_UNIX} 0`],
      fail: [`volume rm`],
    },
    async (run, calls) => {
      const { code } = await run()
      assertEquals(code, 1)
      const log = await calls()
      assertEquals(log.filter((c) => c.startsWith(`network rm `)), [`network rm old-net`])
      assertEquals(
        log.filter((c) => c.startsWith(`builder prune `)),
        [`builder prune --force --filter until=168h`],
      )
    },
  )
})

Deno.test(`still prunes build cache when network removal fails`, async () => {
  await withDocker(
    {
      networks: [`old-net ${OLD_UNIX} 0`],
      fail: [`network rm`],
    },
    async (run, calls) => {
      const { code } = await run()
      assertEquals(code, 1)
      const log = await calls()
      assertEquals(
        log.filter((c) => c.startsWith(`builder prune `)),
        [`builder prune --force --filter until=168h`],
      )
    },
  )
})

Deno.test(`skips network removal when docker ps -a fails so no in-use network can be deleted`, async () => {
  await withDocker(
    {
      volumes: [`old-anon ${OLD}`],
      networks: [`old-net ${OLD_UNIX} 0`],
      fail: [`ps -a`],
    },
    async (run, calls) => {
      const { code, stderr } = await run()
      assertEquals(code, 1)
      assertStringIncludes(stderr, `container networks`)
      const log = await calls()
      assertEquals(log.filter((c) => c.startsWith(`volume rm `)), [`volume rm old-anon`])
      assert(!log.some((c) => c.startsWith(`network rm `)), log.join(`\n`))
      assertEquals(
        log.filter((c) => c.startsWith(`builder prune `)),
        [`builder prune --force --filter until=168h`],
      )
    },
  )
})

Deno.test(`fails loudly when build cache prune fails`, async () => {
  await withDocker({ fail: [`builder prune`] }, async (run) => {
    const { code, stderr } = await run()
    assertEquals(code, 1)
    assertStringIncludes(stderr, `build cache`)
  })
})

Deno.test(`defines age limits in one place and configures a daily systemd user timer`, async () => {
  const script = await Deno.readTextFile(SCRIPT)
  assertStringIncludes(script, `LEFTOVER_AGE_HOURS=24`)
  assertStringIncludes(script, `CACHE_AGE_HOURS=168`)
  // No duplicated hardcoded cutoffs elsewhere in the script.
  assert(!/\b86400\b/.test(script), `age cutoff 86400 should derive from LEFTOVER_AGE_HOURS`)
  assert(!/\b168h\b/.test(script), `cache cutoff 168h should derive from CACHE_AGE_HOURS`)

  const service = await Deno.readTextFile(SERVICE)
  assertStringIncludes(service, `Type=oneshot`)
  assertStringIncludes(service, `ExecStart=%h/sync/code/dotfiles/tools/docker-prune.sh`)

  const timer = await Deno.readTextFile(TIMER)
  assert(/OnCalendar=\*-\*-\* \d{2}:\d{2}/.test(timer), timer)
  assertStringIncludes(timer, `Persistent=true`)
  assertStringIncludes(timer, `WantedBy=timers.target`)
})
