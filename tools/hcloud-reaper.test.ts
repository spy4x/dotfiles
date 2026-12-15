import { assertEquals } from "jsr:@std/assert@1.0.19"

const SCRIPT = new URL(`./hcloud-reaper.sh`, import.meta.url).pathname
const HOUR = 3600

interface Server {
  name: string
  labels: Record<string, string>
  createdSecondsAgo: number
}

/** Runs the reaper against a fake hcloud that lists `servers` for both selectors. */
async function reap(servers: Server[]) {
  const home = await Deno.makeTempDir()
  try {
    const bin = `${home}/.local/bin`
    await Deno.mkdir(bin, { recursive: true })
    const now = Math.floor(Date.now() / 1000)
    const list = servers.map((s) => ({
      name: s.name,
      labels: s.labels,
      created: new Date((now - s.createdSecondsAgo) * 1000).toISOString().replace(
        /\.\d+Z$/,
        `+00:00`,
      ),
    }))
    await Deno.writeTextFile(`${home}/list.json`, JSON.stringify(list))
    await Deno.writeTextFile(
      `${bin}/hcloud`,
      `#!/usr/bin/env bash
case "$2" in
  list) cat "${home}/list.json" ;;
  delete) echo "$3" >>"${home}/deleted" ;;
esac
`,
    )
    await Deno.writeTextFile(`${bin}/curl`, `#!/usr/bin/env bash\necho sent >>"${home}/notified"\n`)
    await Deno.chmod(`${bin}/hcloud`, 0o755)
    await Deno.chmod(`${bin}/curl`, 0o755)
    await Deno.writeTextFile(
      `${home}/accounts`,
      `NTFY_URL=https://ntfy.example.com\nNTFY_TOPIC=t\nNTFY_TOKEN=x\n`,
    )
    const { code } = await new Deno.Command(`bash`, {
      args: [SCRIPT],
      env: { HOME: home, HCLOUD_REAPER_ACCOUNTS: `${home}/accounts` },
      stdout: `null`,
      stderr: `null`,
    }).output()
    const read = (f: string) =>
      Deno.readTextFile(`${home}/${f}`).then((t) => t.trim().split(`\n`)).catch(() => [])
    return { code, deleted: await read(`deleted`), notified: (await read(`notified`)).length }
  } finally {
    await Deno.remove(home, { recursive: true })
  }
}

Deno.test(`keeps a server without expires for 24 hours, then deletes it`, async () => {
  const r = await reap([
    { name: `young`, labels: { temporary: `true` }, createdSecondsAgo: HOUR },
    { name: `old`, labels: { temporary: `true` }, createdSecondsAgo: 25 * HOUR },
  ])
  assertEquals(r.deleted, [`old`])
  assertEquals(r.code, 0)
})

Deno.test(`deletes a server once its expires has passed, and only once`, async () => {
  const now = Math.floor(Date.now() / 1000)
  const r = await reap([
    {
      name: `due`,
      labels: { purpose: `ci-burst`, temporary: `true`, expires: String(now - 60) },
      createdSecondsAgo: HOUR,
    },
    {
      name: `later`,
      labels: { purpose: `ci-burst`, expires: String(now + HOUR) },
      createdSecondsAgo: 30 * HOUR,
    },
  ])
  assertEquals(r.deleted, [`due`])
  assertEquals(r.code, 0)
})

Deno.test(`keeps and reports a server whose expires is not unix seconds`, async () => {
  const r = await reap([
    { name: `odd`, labels: { temporary: `true`, expires: `8h` }, createdSecondsAgo: 30 * HOUR },
    {
      name: `date`,
      labels: { temporary: `true`, expires: `2027-12-16` },
      createdSecondsAgo: 30 * HOUR,
    },
  ])
  assertEquals(r.deleted, [])
  assertEquals(r.notified, 2)
  assertEquals(r.code, 1)
})
