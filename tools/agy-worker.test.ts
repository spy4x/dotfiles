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
  cwd?: string,
): Promise<RunResult> {
  const cmd = new Deno.Command(`bash`, {
    args: [SCRIPT, ...args],
    cwd,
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

  const systemctl = join(binDir, `systemctl`)
  await Deno.writeTextFile(
    systemctl,
    `#!/usr/bin/env bash
printf 'systemctl %s\n' "$*" >> "${logPath}"
exit 0
`,
  )
  await Deno.chmod(systemctl, 0o755)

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

Deno.test(`agy-worker rejects missing args, missing workdir, or missing prompt file`, async () => {
  const missing = await runScript([`only-one`])
  assertEquals(missing.code, 2)

  await withFakeBin(async (dir, binDir) => {
    const prompt = join(dir, `brief.md`)
    await Deno.writeTextFile(prompt, `hello`)

    const badWorkdir = await runScript(
      [`demo`, `gemini-4-neon-high`, join(dir, `no-such-dir`), prompt],
      { PATH: `${binDir}:${Deno.env.get(`PATH`) ?? ``}` },
    )
    assertEquals(badWorkdir.code, 1)
    assertStringIncludes(badWorkdir.stderr, `Working directory not found`)

    const badPrompt = await runScript(
      [`demo`, `gemini-4-neon-high`, dir, join(dir, `nope.md`)],
      { PATH: `${binDir}:${Deno.env.get(`PATH`) ?? ``}` },
    )
    assertEquals(badPrompt.code, 1)
    assertStringIncludes(badPrompt.stderr, `Prompt file not found`)
  })
})

Deno.test(`agy-worker validates worker name, unit prefix, model, runtime, and memory`, async () => {
  await withFakeBin(async (dir, binDir, logPath) => {
    const prompt = join(dir, `prompt.md`)
    await Deno.writeTextFile(prompt, `hello`)
    const env = { PATH: `${binDir}:${Deno.env.get(`PATH`) ?? ``}` }

    const badName = await runScript([`bad/name`, `gemini-4-neon-high`, dir, prompt], env)
    assertEquals(badName.code, 2)
    assertStringIncludes(badName.stderr, `Invalid worker name`)

    const badPrefix = await runScript(
      [`--unit-prefix`, `bad/prefix`, `ok`, `gemini-4-neon-high`, dir, prompt],
      env,
    )
    assertEquals(badPrefix.code, 2)
    assertStringIncludes(badPrefix.stderr, `Invalid unit prefix`)

    const emptyModel = await runScript([`ok`, ``, dir, prompt], env)
    assertEquals(emptyModel.code, 2)
    assertStringIncludes(emptyModel.stderr, `Invalid model`)

    const shortRuntime = await runScript(
      [`--runtime`, `60`, `ok`, `gemini-4-neon-high`, dir, prompt],
      env,
    )
    assertEquals(shortRuntime.code, 2)
    assertStringIncludes(shortRuntime.stderr, `--runtime`)

    const octalRuntime = await runScript(
      [`--runtime`, `0800`, `ok`, `gemini-4-neon-high`, dir, prompt],
      env,
    )
    assertEquals(octalRuntime.code, 2)
    assertStringIncludes(octalRuntime.stderr, `--runtime`)

    for (const badMem of [``, `6GB`, `0G`, `unlimited`]) {
      const res = await runScript(
        [`--memory`, badMem, `ok`, `gemini-4-neon-high`, dir, prompt],
        env,
      )
      assertEquals(res.code, 2)
      assertStringIncludes(res.stderr, `--memory`)
    }

    // None of the rejected invocations should have called systemctl or systemd-run.
    const exists = await Deno.stat(logPath).then(() => true, () => false)
    assertEquals(exists, false)
  })
})

Deno.test(`agy-worker canonicalizes relative paths and launches a transient unit`, async () => {
  await withFakeBin(async (dir, binDir, logPath) => {
    const wtDir = join(dir, `wt`)
    await Deno.mkdir(wtDir)
    const prompt = join(dir, `brief.md`)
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
        `rel-logs`,
        `fix-1`,
        `gemini-4-neon-xhigh`,
        `.`,
        `../brief.md`,
      ],
      { PATH: `${binDir}:${Deno.env.get(`PATH`) ?? ``}` },
      wtDir,
    )

    assertEquals(res.code, 0, res.stderr)
    assertStringIncludes(res.stdout, `Started demo-fix-1.service`)

    const realWt = await Deno.realPath(wtDir)
    const realPrompt = await Deno.realPath(prompt)
    const realLogs = await Deno.realPath(join(wtDir, `rel-logs`))

    const calls = await Deno.readTextFile(logPath)
    assertStringIncludes(calls, `systemctl --user reset-failed demo-fix-1.service`)
    assertStringIncludes(calls, `--unit=demo-fix-1.service`)
    assertStringIncludes(calls, `RuntimeMaxSec=1800`)
    assertStringIncludes(calls, `MemoryMax=4G`)
    assertStringIncludes(calls, `KillMode=control-group`)
    assertStringIncludes(calls, `cd ${realWt}`)
    assertStringIncludes(calls, `cat ${realPrompt}`)
    assertStringIncludes(calls, `--model gemini-4-neon-xhigh`)
    assertStringIncludes(calls, `timeout 1740 agy -p`)
    assertStringIncludes(calls, join(realLogs, `fix-1.json`))
    assertStringIncludes(calls, join(realLogs, `fix-1.err`))
    assertStringIncludes(calls, join(realLogs, `fix-1.txt`))
  })
})

Deno.test(`agy-worker extracts response text and clears stale logs on failed rerun`, async () => {
  await withFakeBin(async (dir, binDir) => {
    // Replace systemd-run stub with one that actually executes the inner bash -lc command.
    const systemdRun = join(binDir, `systemd-run`)
    await Deno.writeTextFile(
      systemdRun,
      `#!/usr/bin/env bash
while [ "$#" -gt 0 ]; do
  if [ "$1" = "/usr/bin/bash" ]; then
    exec "$@"
  fi
  shift
done
exit 99
`,
    )
    await Deno.chmod(systemdRun, 0o755)

    // Stub agy that writes JSON on success or invalid output on failure.
    const agyStub = join(binDir, `agy`)
    await Deno.writeTextFile(
      agyStub,
      `#!/usr/bin/env bash
if [ "\${AGY_FAIL:-0}" = "1" ]; then
  echo "boom" >&2
  exit 1
fi
printf '{"status":"SUCCESS","response":"all green"}\n'
`,
    )
    await Deno.chmod(agyStub, 0o755)

    const prompt = join(dir, `brief.md`)
    const logDir = join(dir, `logs`)
    await Deno.writeTextFile(prompt, `do work`)
    const basePath = `${binDir}:${Deno.env.get(`PATH`) ?? ``}`

    // First run succeeds and writes extracted response text.
    const ok = await runScript(
      [`--log-dir`, logDir, `job`, `gemini-4-neon-high`, dir, prompt],
      { PATH: basePath },
    )
    assertEquals(ok.code, 0, ok.stderr)
    assertEquals(await Deno.readTextFile(join(logDir, `job.txt`)), `all green`)

    // Second run fails and must NOT leave stale "all green" in job.txt.
    const fail = await runScript(
      [`--log-dir`, logDir, `job`, `gemini-4-neon-high`, dir, prompt],
      { PATH: basePath, AGY_FAIL: `1` },
    )
    assertEquals(fail.code, 1)
    assertEquals(await Deno.readTextFile(join(logDir, `job.txt`)), ``)
    assertStringIncludes(await Deno.readTextFile(join(logDir, `job.err`)), `boom`)
  })
})
