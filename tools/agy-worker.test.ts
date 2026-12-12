import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { fromFileUrl, join } from "jsr:@std/path@^1.0.0"

const SCRIPT = fromFileUrl(new URL(`./agy-worker.sh`, import.meta.url))

interface RunResult {
  code: number
  stdout: string
  stderr: string
}

async function runScript(
  args: string[],
  env: Record<string, string> = {},
): Promise<RunResult> {
  const cmd = new Deno.Command(`bash`, {
    args: [SCRIPT, ...args],
    env: { ...Deno.env.toObject(), ...env },
    stdout: `piped`,
    stderr: `piped`,
  })
  const out = await cmd.output()
  return {
    code: out.code,
    stdout: new TextDecoder().decode(out.stdout),
    stderr: new TextDecoder().decode(out.stderr),
  }
}

async function withFakeBin(
  fn: (dir: string, binDir: string, logPath: string) => Promise<void>,
): Promise<void> {
  const dir = await Deno.makeTempDir({ prefix: `agy-worker-test-` })
  const binDir = join(dir, `bin`)
  const logPath = join(dir, `calls.log`)
  await Deno.mkdir(binDir, { recursive: true })

  // Stub systemctl that records its invocation.
  const systemctl = join(binDir, `systemctl`)
  await Deno.writeTextFile(
    systemctl,
    `#!/usr/bin/env bash
printf 'systemctl %s\n' "$*" >> "${logPath}"
exit 0
`,
  )
  await Deno.chmod(systemctl, 0o755)

  // Stub systemd-run that records its arguments without actually spawning a unit.
  const systemdRun = join(binDir, `systemd-run`)
  await Deno.writeTextFile(
    systemdRun,
    `#!/usr/bin/env bash
printf 'systemd-run %s\n' "$*" >> "${logPath}"
exit 0
`,
  )
  await Deno.chmod(systemdRun, 0o755)

  try {
    await fn(dir, binDir, logPath)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

Deno.test(`agy-worker prints usage and exits 0 on --help`, async () => {
  const res = await runScript([`--help`])
  assertEquals(res.code, 0)
  assertStringIncludes(res.stdout, `Usage:`)
  assertStringIncludes(res.stdout, `--memory`)
  assertStringIncludes(res.stdout, `--runtime`)
  assertStringIncludes(res.stdout, `--log-dir`)
})

Deno.test(`agy-worker rejects missing required args or missing prompt file`, async () => {
  const missing = await runScript([`only-one`])
  assertEquals(missing.code, 2)

  await withFakeBin(async (dir, binDir) => {
    const res = await runScript(
      [`demo`, `gemini-4-neon-high`, dir, join(dir, `nope.md`)],
      { PATH: `${binDir}:${Deno.env.get(`PATH`) ?? ``}` },
    )
    assertEquals(res.code, 1)
    assertStringIncludes(res.stderr, `Prompt file not found`)
  })
})

Deno.test(`agy-worker rejects invalid worker names`, async () => {
  await withFakeBin(async (dir, binDir) => {
    const prompt = join(dir, `prompt.md`)
    await Deno.writeTextFile(prompt, `hello`)
    const res = await runScript(
      [`bad/name`, `gemini-4-neon-high`, dir, prompt],
      { PATH: `${binDir}:${Deno.env.get(`PATH`) ?? ``}` },
    )
    assertEquals(res.code, 2)
    assertStringIncludes(res.stderr, `Invalid worker name`)
  })
})

Deno.test(`agy-worker launches a transient systemd unit with cgroup caps and logs`, async () => {
  await withFakeBin(async (dir, binDir, logPath) => {
    const prompt = join(dir, `brief.md`)
    const logDir = join(dir, `logs`)
    await Deno.writeTextFile(prompt, `Fix bug #1`)

    const res = await runScript(
      [
        `--unit-prefix`,
        `demo`,
        `--memory`,
        `4G`,
        `--runtime`,
        `1800`,
        `--log-dir`,
        logDir,
        `fix-1`,
        `gemini-4-neon-xhigh`,
        dir,
        prompt,
      ],
      { PATH: `${binDir}:${Deno.env.get(`PATH`) ?? ``}` },
    )

    assertEquals(res.code, 0, res.stderr)
    assertStringIncludes(res.stdout, `Started demo-fix-1.service`)

    const calls = await Deno.readTextFile(logPath)
    assertStringIncludes(calls, `systemctl --user reset-failed demo-fix-1.service`)
    assertStringIncludes(calls, `--unit=demo-fix-1`)
    assertStringIncludes(calls, `RuntimeMaxSec=1800`)
    assertStringIncludes(calls, `MemoryMax=4G`)
    assertStringIncludes(calls, `KillMode=control-group`)
    assertStringIncludes(calls, `--model gemini-4-neon-xhigh`)
    assertStringIncludes(calls, `timeout 1740 agy -p`)
    assertStringIncludes(calls, join(logDir, `fix-1.json`))
    assertStringIncludes(calls, join(logDir, `fix-1.txt`))
  })
})

Deno.test(`agy-worker rejects runtime below 120 seconds`, async () => {
  await withFakeBin(async (dir, binDir) => {
    const prompt = join(dir, `brief.md`)
    await Deno.writeTextFile(prompt, `hello`)
    const res = await runScript(
      [`--runtime`, `60`, `short`, `gemini-4-neon-medium`, dir, prompt],
      { PATH: `${binDir}:${Deno.env.get(`PATH`) ?? ``}` },
    )
    assertEquals(res.code, 2)
    assertStringIncludes(res.stderr, `--runtime`)
  })
})
