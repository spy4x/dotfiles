import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { fromFileUrl, join } from "jsr:@std/path@^1.0.0"

const AGENT_SCRIPT = fromFileUrl(new URL(`./agent-worker.sh`, import.meta.url))
const CODEX_SCRIPT = fromFileUrl(new URL(`./codex-worker.sh`, import.meta.url))
const CLAUDE_SCRIPT = fromFileUrl(new URL(`./claude-worker.sh`, import.meta.url))

interface RunResult {
  code: number
  stdout: string
  stderr: string
}

async function runScript(
  script: string,
  args: string[],
  env: Record<string, string> = {},
  cwd?: string,
): Promise<RunResult> {
  const cmd = new Deno.Command(`bash`, {
    args: [script, ...args],
    cwd,
    clearEnv: true,
    env: { HOME: `/nonexistent`, ...env },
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
  const dir = await Deno.makeTempDir({ prefix: `agent-worker-test-` })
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

async function installExecSystemdRun(binDir: string): Promise<void> {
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
}

Deno.test(`agent-worker validates --harness and --effort`, async () => {
  await withFakeBin(async (dir, binDir, logPath) => {
    const prompt = join(dir, `prompt.md`)
    await Deno.writeTextFile(prompt, `hello`)
    const env = { PATH: `${binDir}:/usr/bin:/bin` }

    const badHarness = await runScript(
      AGENT_SCRIPT,
      [`--harness`, `unknown`, `job`, `m`, dir, prompt],
      env,
    )
    assertEquals(badHarness.code, 2)
    assertStringIncludes(badHarness.stderr, `--harness`)

    const badEffort = await runScript(
      AGENT_SCRIPT,
      [`--harness`, `codex`, `--effort`, `bad/val`, `job`, `gpt-6.2-sol`, dir, prompt],
      env,
    )
    assertEquals(badEffort.code, 2)
    assertStringIncludes(badEffort.stderr, `--effort`)

    const agyEffort = await runScript(
      AGENT_SCRIPT,
      [`--harness`, `agy`, `--effort`, `high`, `job`, `gemini-4-neon-high`, dir, prompt],
      env,
    )
    assertEquals(agyEffort.code, 2)
    assertStringIncludes(agyEffort.stderr, `--effort`)

    const exists = await Deno.stat(logPath).then(() => true, () => false)
    assertEquals(exists, false)
  })
})

Deno.test(`codex-worker launches codex exec with defaults and optional effort`, async () => {
  await withFakeBin(async (dir, binDir, logPath) => {
    const prompt = join(dir, `brief.md`)
    await Deno.writeTextFile(prompt, `Fix #743`)
    const logDir = join(dir, `logs`)

    const res = await runScript(
      CODEX_SCRIPT,
      [`--effort`, `medium`, `--log-dir`, logDir, `lane1`, `gpt-6.2-sol`, dir, prompt],
      { PATH: `${binDir}:/usr/bin:/bin` },
    )
    assertEquals(res.code, 0, res.stderr)
    assertStringIncludes(res.stdout, `Started codex-lane1.service`)

    const calls = await Deno.readTextFile(logPath)
    assertStringIncludes(calls, `systemctl --user reset-failed codex-lane1.service`)
    assertStringIncludes(calls, `--unit=codex-lane1.service`)
    assertStringIncludes(calls, `Codex worker: codex-lane1 (gpt-6.2-sol)`)
    assertStringIncludes(calls, `codex exec -C `)
    assertStringIncludes(calls, `--model gpt-6.2-sol`)
    assertStringIncludes(calls, `-c model_reasoning_effort=medium`)
    assertStringIncludes(calls, `--dangerously-bypass-approvals-and-sandbox`)
    assertStringIncludes(calls, `--json`)
    assertStringIncludes(calls, `-o ${join(logDir, `lane1.txt`)}`)
  })
})

Deno.test(`#628 Claude requires an explicit account before scheduling a unit`, async () => {
  await withFakeBin(async (dir, binDir, logPath) => {
    const prompt = join(dir, `brief.md`)
    await Deno.writeTextFile(prompt, `Review`)
    for (const flags of [[], [`--account`, ``]]) {
      const res = await runScript(CLAUDE_SCRIPT, [
        ...flags,
        `--log-dir`,
        dir,
        `job`,
        `opus`,
        dir,
        prompt,
      ], {
        PATH: `${binDir}:/usr/bin:/bin`,
      })
      assertEquals(res.code, 2)
      assertStringIncludes(res.stderr, `--account`)
      assertEquals(await Deno.stat(logPath).catch(() => null), null)
    }
  })
})

Deno.test(`claude-worker launches claude-as personal with optional effort`, async () => {
  await withFakeBin(async (dir, binDir, logPath) => {
    const prompt = join(dir, `brief.md`)
    await Deno.writeTextFile(prompt, `Review PR`)
    const logDir = join(dir, `logs`)

    const res = await runScript(
      CLAUDE_SCRIPT,
      [
        `--account`,
        `personal`,
        `--effort`,
        `high`,
        `--log-dir`,
        logDir,
        `rev1`,
        `opus`,
        dir,
        prompt,
      ],
      { PATH: `${binDir}:/usr/bin:/bin` },
    )
    assertEquals(res.code, 0, res.stderr)
    assertStringIncludes(res.stdout, `Started claude-rev1.service`)

    const calls = await Deno.readTextFile(logPath)
    assertStringIncludes(calls, `systemctl --user reset-failed claude-rev1.service`)
    assertStringIncludes(calls, `--unit=claude-rev1.service`)
    assertStringIncludes(calls, `Claude worker: claude-rev1 (opus)`)
    assertStringIncludes(calls, `claude-as personal -p --dangerously-skip-permissions --model opus`)
    assertStringIncludes(calls, `--effort high`)
    assertStringIncludes(calls, `--output-format json`)
  })
})

Deno.test(`claude-worker runs claude-as on the account --account names`, async () => {
  await withFakeBin(async (dir, binDir, logPath) => {
    const prompt = join(dir, `brief.md`)
    await Deno.writeTextFile(prompt, `Fix it`)

    const res = await runScript(
      CLAUDE_SCRIPT,
      [`--account`, `neatsoft`, `--log-dir`, join(dir, `logs`), `w1`, `opus`, dir, prompt],
      { PATH: `${binDir}:/usr/bin:/bin` },
    )
    assertEquals(res.code, 0, res.stderr)
    const calls = await Deno.readTextFile(logPath)
    assertStringIncludes(calls, `claude-as neatsoft -p --dangerously-skip-permissions --model opus`)
  })
})

Deno.test(`agent-worker refuses --account for a harness other than claude`, async () => {
  await withFakeBin(async (dir, binDir) => {
    const prompt = join(dir, `brief.md`)
    await Deno.writeTextFile(prompt, `Fix it`)

    const res = await runScript(
      CLAUDE_SCRIPT,
      [`--harness`, `codex`, `--account`, `neatsoft`, `w1`, `gpt`, dir, prompt],
      { PATH: `${binDir}:/usr/bin:/bin` },
    )
    assertEquals(res.code, 2)
    assertStringIncludes(res.stderr, `works only with --harness claude`)
  })
})

Deno.test(`claude-worker refuses an account name that is no claude-as profile`, async () => {
  await withFakeBin(async (dir, binDir, logPath) => {
    const prompt = join(dir, `brief.md`)
    await Deno.writeTextFile(prompt, `Fix it`)

    const res = await runScript(
      CLAUDE_SCRIPT,
      [`--account`, `x;touch y`, `w1`, `opus`, dir, prompt],
      { PATH: `${binDir}:/usr/bin:/bin` },
    )
    assertEquals(res.code, 2)
    assertStringIncludes(res.stderr, `Invalid --account`)
    assertEquals(await Deno.readTextFile(logPath).catch(() => ``), ``)
  })
})

Deno.test(`codex-worker writes last message to txt and clears stale logs on failure`, async () => {
  await withFakeBin(async (dir, binDir) => {
    await installExecSystemdRun(binDir)
    const codexStub = join(binDir, `codex`)
    await Deno.writeTextFile(
      codexStub,
      `#!/usr/bin/env bash
out=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-o" ]; then out=$2; shift 2; continue; fi
  shift
done
if [ "\${CODEX_FAIL:-0}" = "1" ]; then
  echo "codex boom" >&2
  exit 1
fi
printf '{"type":"turn.completed"}\n'
printf 'codex done' > "$out"
`,
    )
    await Deno.chmod(codexStub, 0o755)

    const prompt = join(dir, `brief.md`)
    const logDir = join(dir, `logs`)
    await Deno.writeTextFile(prompt, `do work`)
    const basePath = `${binDir}:/usr/bin:/bin`

    const ok = await runScript(
      CODEX_SCRIPT,
      [`--log-dir`, logDir, `job`, `gpt-6.2-sol`, dir, prompt],
      { PATH: basePath },
    )
    assertEquals(ok.code, 0, ok.stderr)
    assertEquals(await Deno.readTextFile(join(logDir, `job.txt`)), `codex done`)
    assertStringIncludes(await Deno.readTextFile(join(logDir, `job.json`)), `turn.completed`)

    const fail = await runScript(
      CODEX_SCRIPT,
      [`--log-dir`, logDir, `job`, `gpt-6.2-sol`, dir, prompt],
      { PATH: basePath, CODEX_FAIL: `1` },
    )
    assertEquals(fail.code, 1)
    assertEquals(await Deno.readTextFile(join(logDir, `job.txt`)), ``)
    assertStringIncludes(await Deno.readTextFile(join(logDir, `job.err`)), `codex boom`)
  })
})

Deno.test(`claude-worker extracts .result text and clears stale logs on failure`, async () => {
  await withFakeBin(async (dir, binDir) => {
    await installExecSystemdRun(binDir)
    await Deno.writeTextFile(join(binDir, `claude`), `#!/bin/sh\nexit 99\n`, { mode: 0o755 })
    const claudeStub = join(binDir, `claude-as`)
    await Deno.writeTextFile(
      claudeStub,
      `#!/usr/bin/env bash
[ "$1" = neatsoft ] && [ "$2" = -p ] || exit 98
if [ "\${CLAUDE_FAIL:-0}" = "1" ]; then
  echo "claude boom" >&2
  exit 1
fi
printf '{"type":"result","subtype":"success","result":"claude ok"}\n'
`,
    )
    await Deno.chmod(claudeStub, 0o755)

    const prompt = join(dir, `brief.md`)
    const logDir = join(dir, `logs`)
    await Deno.writeTextFile(prompt, `do work`)
    const basePath = `${binDir}:/usr/bin:/bin`

    const ok = await runScript(
      CLAUDE_SCRIPT,
      [`--account`, `neatsoft`, `--log-dir`, logDir, `job`, `opus`, dir, prompt],
      { PATH: basePath },
    )
    assertEquals(ok.code, 0, ok.stderr)
    assertEquals(await Deno.readTextFile(join(logDir, `job.txt`)), `claude ok`)

    const fail = await runScript(
      CLAUDE_SCRIPT,
      [`--account`, `neatsoft`, `--log-dir`, logDir, `job`, `opus`, dir, prompt],
      { PATH: basePath, CLAUDE_FAIL: `1` },
    )
    assertEquals(fail.code, 1)
    assertEquals(await Deno.readTextFile(join(logDir, `job.txt`)), ``)
    assertStringIncludes(await Deno.readTextFile(join(logDir, `job.err`)), `claude boom`)
  })
})
