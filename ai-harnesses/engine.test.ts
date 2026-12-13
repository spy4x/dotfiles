import { assertEquals, assertRejects } from "jsr:@std/assert@1.0.19"
import { copy } from "jsr:@std/fs@^1.0.0/copy"
import { join } from "jsr:@std/path@^1.0.0"
import { parse as parseToml } from "jsr:@std/toml@1.0.11"
import {
  apply,
  detect,
  type Env,
  loadConfig,
  MANIFEST,
  mergeSettings,
  type Op,
  plan,
  resolveHome,
  type Target,
} from "./engine.ts"
import { loadSource, type Source } from "./source.ts"

const FIXTURES = join(import.meta.dirname!, `fixtures`)

async function write(path: string, text: string): Promise<void> {
  await Deno.mkdir(join(path, `..`), { recursive: true })
  await Deno.writeTextFile(path, text)
}

function envOf(vars: Record<string, string>): Env {
  return { get: (key) => vars[key] }
}

interface Fixture {
  root: string
  home: string
  source: Source
  targets: Target[]
  cleanup: () => Promise<void>
}

/** The fixture source against an empty home in a temp dir, so a test never touches real config. */
async function fixture(): Promise<Fixture> {
  const root = await Deno.realPath(await Deno.makeTempDir({ prefix: `ai-harnesses-` }))
  const home = join(root, `home`)
  await Deno.mkdir(home)
  const config = await loadConfig(join(FIXTURES, `config.jsonc`))
  return {
    root,
    home,
    source: await loadSource(join(FIXTURES, `source`)),
    targets: await detect(config, envOf({ HOME: home })),
    cleanup: () => Deno.remove(root, { recursive: true }),
  }
}

const pending = (ops: Op[]) => ops.filter((op) => op.action !== `skip`)

Deno.test(`mergeSettings owns tracked keys one level deep and keeps the rest`, () => {
  const live = {
    theme: `dark`,
    permissions: { allow: [`Bash(ls *)`], ask: [`old`] },
    hooks: { Stop: [1] },
  }
  const tracked = {
    permissions: { ask: [`new`] },
    hooks: { PreToolUse: [2] },
    attribution: { commit: `` },
  }
  assertEquals(mergeSettings(live, tracked), {
    theme: `dark`,
    permissions: { allow: [`Bash(ls *)`], ask: [`new`] },
    hooks: { Stop: [1], PreToolUse: [2] },
    attribution: { commit: `` },
  })
  assertEquals(live.permissions.ask, [`old`]) // input not mutated
})

Deno.test(`mergeSettings keeps app-saved keys inside nested tracked objects`, () => {
  const live = {
    modelSettings: {
      "claude-opus-5-5": { effortLevel: `high`, extraAppKey: true },
      "other-model": { effortLevel: `low` },
    },
  }
  const tracked = {
    modelSettings: {
      "claude-opus-5-5": { effortLevel: `medium` },
    },
  }
  assertEquals(mergeSettings(live, tracked), {
    modelSettings: {
      "claude-opus-5-5": { effortLevel: `medium`, extraAppKey: true },
      "other-model": { effortLevel: `low` },
    },
  })
  assertEquals(live.modelSettings[`claude-opus-5-5`].effortLevel, `high`)
})

Deno.test(`resolveHome prefers a set variable, then falls back to a path under HOME`, () => {
  const spec = `$CODEX_HOME|~/.codex`
  assertEquals(resolveHome(spec, envOf({ HOME: `/h`, CODEX_HOME: `/x/codex` })), `/x/codex`)
  assertEquals(resolveHome(spec, envOf({ HOME: `/h` })), `/h/.codex`)
})

Deno.test(`auto detection renders only the harnesses installed on this machine`, async () => {
  const { home, cleanup } = await fixture()
  try {
    const config = await loadConfig(join(FIXTURES, `config.jsonc`))
    for (const harness of Object.values(config.harnesses)) harness.enabled = `auto`
    await Deno.mkdir(join(home, `.claude`))
    const bin = join(home, `bin`)
    await write(join(bin, `agy`), ``)
    const found = await detect(config, envOf({ HOME: home, PATH: bin }))
    assertEquals(found.map((target) => target.name), [`claude`, `antigravity`])
  } finally {
    await cleanup()
  }
})

Deno.test(`apply is idempotent and keeps settings keys the app saved`, async () => {
  const { home, source, targets, cleanup } = await fixture()
  try {
    await write(join(home, `.claude`, `settings.json`), JSON.stringify({ theme: `dark-ansi` }))
    await apply(await plan(source, targets))

    assertEquals(pending(await plan(source, targets)), [])
    assertEquals(
      await Deno.readTextFile(join(home, `.claude`, `CLAUDE.md`)),
      `# Rules\n\nBe brief.\n`,
    )
    assertEquals(JSON.parse(await Deno.readTextFile(join(home, `.claude`, `settings.json`))), {
      theme: `dark-ansi`,
      permissions: { ask: [`Bash(rm *)`] },
    })
  } finally {
    await cleanup()
  }
})

Deno.test(`a settings file that does not exist yet is written as tracked, byte for byte`, async () => {
  const { home, source, targets, cleanup } = await fixture()
  try {
    await apply(await plan(source, targets))
    const live = await Deno.readTextFile(join(home, `.claude`, `settings.json`))
    assertEquals(live, `{\n  "permissions": { "ask": ["Bash(rm *)"] }\n}\n`)
  } finally {
    await cleanup()
  }
})

Deno.test(`a file removed from the source is removed from the home; foreign files stay`, async () => {
  const { home, source, targets, cleanup } = await fixture()
  try {
    await apply(await plan(source, targets))
    await write(join(home, `.claude`, `skills`, `mine`, `SKILL.md`), `hand-made\n`)
    const fewer = { ...source, skills: source.skills.filter((s) => s.meta.name !== `lookup`) }

    const ops = await plan(fewer, targets)
    assertEquals(ops.filter((op) => op.action === `remove`).map((op) => op.label), [
      `claude skills/lookup/SKILL.md`,
      `codex[.codex] skills/lookup/SKILL.md`,
      `antigravity skills/lookup/SKILL.md`,
    ])
    await apply(ops)
    assertEquals(
      await Deno.lstat(join(home, `.claude`, `skills`, `lookup`)).catch(() => null),
      null,
    )
    assertEquals((await Deno.lstat(join(home, `.claude`, `skills`))).isDirectory, true)
    assertEquals(
      await Deno.readTextFile(join(home, `.claude`, `skills`, `mine`, `SKILL.md`)),
      `hand-made\n`,
    )
    assertEquals(pending(await plan(fewer, targets)), [])
  } finally {
    await cleanup()
  }
})

Deno.test(`drift in a copied file or in a tracked settings key is detected`, async () => {
  const { home, source, targets, cleanup } = await fixture()
  try {
    await apply(await plan(source, targets))
    await Deno.writeTextFile(join(home, `.gemini`, `config`, `agents`, `checker.md`), `edited\n`)
    await write(
      join(home, `.claude`, `settings.json`),
      JSON.stringify({ permissions: { ask: [] } }),
    )
    assertEquals(pending(await plan(source, targets)).map((op) => op.reason), [
      `tracked keys differ`,
      `content drift`,
    ])
  } finally {
    await cleanup()
  }
})

Deno.test(`a symlinked CLAUDE.md is replaced by a real file, its target untouched`, async () => {
  const { home, source, targets, cleanup } = await fixture()
  try {
    const elsewhere = join(home, `elsewhere.md`)
    await write(elsewhere, `old\n`)
    await Deno.mkdir(join(home, `.claude`))
    await Deno.symlink(elsewhere, join(home, `.claude`, `CLAUDE.md`))
    await apply(await plan(source, targets))
    assertEquals((await Deno.lstat(join(home, `.claude`, `CLAUDE.md`))).isSymlink, false)
    assertEquals(await Deno.readTextFile(elsewhere), `old\n`)
  } finally {
    await cleanup()
  }
})

Deno.test(`refuses to overwrite a live settings file it cannot parse`, async () => {
  const { home, source, targets, cleanup } = await fixture()
  try {
    await write(join(home, `.claude`, `settings.json`), `{ not json`)
    await assertRejects(() => plan(source, targets), Error, `does not parse`)
  } finally {
    await cleanup()
  }
})

Deno.test(`the CLI applies from a main checkout, refuses in a linked worktree, and checks`, async () => {
  const { root, home, cleanup } = await fixture()
  try {
    // A copy of the code with the fixture source, inside a fake checkout.
    const repo = join(root, `repo`)
    const dir = join(repo, `ai-harnesses`)
    await copy(join(FIXTURES, `source`), dir)
    await copy(join(FIXTURES, `config.jsonc`), join(dir, `config.jsonc`))
    for (const file of [`manage.ts`, `engine.ts`, `schema.ts`, `source.ts`]) {
      await copy(join(import.meta.dirname!, file), join(dir, file))
    }
    await copy(join(import.meta.dirname!, `adapters`), join(dir, `adapters`))
    // The scripts import the shared libraries through the import map of the repo root, and its
    // lockfile: without it, Deno refuses a library release younger than its minimum age.
    for (const file of [`deno.jsonc`, `deno.lock`]) {
      await copy(join(import.meta.dirname!, `..`, file), join(repo, file))
    }

    const run = async (...flags: string[]) => {
      const { code } = await new Deno.Command(Deno.execPath(), {
        args: [`run`, `-A`, join(dir, `manage.ts`), ...flags],
        clearEnv: true,
        env: {
          HOME: home,
          PATH: Deno.env.get(`PATH`) ?? ``,
          DENO_DIR: Deno.env.get(`DENO_DIR`) ?? ``,
        },
        stdout: `null`,
        stderr: `null`,
      }).output()
      return code
    }

    await write(join(repo, `.git`), `gitdir: /nowhere\n`) // a linked worktree
    assertEquals(await run(), 1)
    assertEquals(await Deno.lstat(join(home, `.claude`)).catch(() => null), null)
    assertEquals(await run(`--check`), 1) // checking from a worktree is allowed, and finds drift

    await Deno.remove(join(repo, `.git`))
    await Deno.mkdir(join(repo, `.git`)) // the main checkout
    assertEquals(await run(), 0)
    assertEquals(
      await Deno.readTextFile(join(home, `.claude`, `CLAUDE.md`)),
      `# Rules\n\nBe brief.\n`,
    )
    assertEquals(await run(`--check`), 0)
  } finally {
    await cleanup()
  }
})

const CLAUDE_JSON = (home: string) => join(home, `.claude.json`)

Deno.test(`resolveHome appends the rest of a $VAR/path alternative to the variable`, () => {
  const spec = `$CLAUDE_CONFIG_DIR/.claude.json|~/.claude.json`
  assertEquals(resolveHome(spec, envOf({ HOME: `/h`, CLAUDE_CONFIG_DIR: `/c` })), `/c/.claude.json`)
  assertEquals(resolveHome(spec, envOf({ HOME: `/h` })), `/h/.claude.json`)
})

Deno.test(`MCP servers are added to ~/.claude.json and the servers already there are kept`, async () => {
  const { home, source, targets, cleanup } = await fixture()
  try {
    await write(
      CLAUDE_JSON(home),
      JSON.stringify({
        userID: `abc`,
        mcpServers: { mine: { type: `stdio`, command: `mine`, args: [], env: {} } },
      }),
    )
    await apply(await plan(source, targets))
    const live = JSON.parse(await Deno.readTextFile(CLAUDE_JSON(home)))
    assertEquals(live.userID, `abc`)
    assertEquals(live.mcpServers, {
      mine: { type: `stdio`, command: `mine`, args: [], env: {} },
      lookup: {
        type: `stdio`,
        command: join(home, `bin`, `lookup`),
        args: [`--stdio`],
        env: { TOKEN_FILE: join(home, `token`) },
      },
    })
    assertEquals(pending(await plan(source, targets)), [])
  } finally {
    await cleanup()
  }
})

Deno.test(`MCP servers go to Codex with ~ expanded, and a disabled server stays off`, async () => {
  const { home, source, targets, cleanup } = await fixture()
  try {
    await apply(await plan(source, targets))
    const live = parseToml(await Deno.readTextFile(join(home, `.codex`, `config.toml`)))
    const servers = live.mcp_servers as Record<string, Record<string, unknown>>
    assertEquals(live.model, `vendor/big`)
    assertEquals(servers.lookup.command, join(home, `bin`, `lookup`))
    assertEquals(servers.lookup.env, { TOKEN_FILE: join(home, `token`) })
    assertEquals(servers.paused.enabled, false)
  } finally {
    await cleanup()
  }
})

Deno.test(`a ~/.claude.json saved after the plan is not overwritten when the plan is applied`, async () => {
  const { home, source, targets, cleanup } = await fixture()
  try {
    await write(CLAUDE_JSON(home), JSON.stringify({ numStartups: 1 }))
    const ops = await plan(source, targets)
    // A running Claude Code saves while the plan waits.
    await write(CLAUDE_JSON(home), JSON.stringify({ numStartups: 2 }))
    await apply(ops)
    const live = JSON.parse(await Deno.readTextFile(CLAUDE_JSON(home)))
    assertEquals(live.numStartups, 2)
    assertEquals(Object.keys(live.mcpServers), [`lookup`])
  } finally {
    await cleanup()
  }
})

Deno.test(`~/.claude.json keeps its permissions and leaves no temp file behind`, async () => {
  const { home, source, targets, cleanup } = await fixture()
  try {
    await write(CLAUDE_JSON(home), `{}`)
    await Deno.chmod(CLAUDE_JSON(home), 0o600)
    await apply(await plan(source, targets))
    assertEquals((await Deno.stat(CLAUDE_JSON(home))).mode! & 0o777, 0o600)
    const names: string[] = []
    for await (const entry of Deno.readDir(home)) names.push(entry.name)
    assertEquals(names.filter((name) => name.includes(`.tmp`)), [])
  } finally {
    await cleanup()
  }
})

Deno.test(`CLAUDE_CONFIG_DIR moves the file that holds the MCP servers`, async () => {
  const { home, source, cleanup } = await fixture()
  try {
    const config = await loadConfig(join(FIXTURES, `config.jsonc`))
    const moved = join(home, `elsewhere`)
    const targets = await detect(config, envOf({ HOME: home, CLAUDE_CONFIG_DIR: moved }))
    await apply(await plan(source, targets))
    assertEquals(
      Object.keys(JSON.parse(await Deno.readTextFile(join(moved, `.claude.json`))).mcpServers),
      [`lookup`],
    )
    assertEquals(await Deno.lstat(CLAUDE_JSON(home)).catch(() => null), null)
  } finally {
    await cleanup()
  }
})

const codexHomes = (targets: Target[]) =>
  targets.filter((target) => target.name === `codex`).map((target) => [target.label, target.home])

Deno.test(`a glob home becomes one target per matching directory, and a file is no home`, async () => {
  const { home, cleanup } = await fixture()
  try {
    const config = await loadConfig(join(FIXTURES, `config.jsonc`))
    const dotConfig = join(home, `.config`)
    await Deno.mkdir(join(dotConfig, `codex-work`), { recursive: true })
    await Deno.mkdir(join(dotConfig, `codex-alt`))
    await Deno.mkdir(join(dotConfig, `other-app`))
    await write(join(dotConfig, `codex-notes`), `a file, not an account\n`)
    assertEquals(codexHomes(await detect(config, envOf({ HOME: home }))), [
      [`codex[.codex]`, join(home, `.codex`)],
      [`codex[codex-alt]`, join(dotConfig, `codex-alt`)],
      [`codex[codex-work]`, join(dotConfig, `codex-work`)],
    ])
  } finally {
    await cleanup()
  }
})

Deno.test(`a glob home that matches nothing adds no target; the binary enables ~/.codex`, async () => {
  const { home, cleanup } = await fixture()
  try {
    const config = await loadConfig(join(FIXTURES, `config.jsonc`))
    config.harnesses.codex.enabled = `auto`
    const bin = join(home, `bin`)
    await write(join(bin, `codex`), ``)
    assertEquals(codexHomes(await detect(config, envOf({ HOME: home, PATH: bin }))), [
      [`codex[.codex]`, join(home, `.codex`)],
    ])
  } finally {
    await cleanup()
  }
})

Deno.test(`a set CODEX_HOME wins over the glob as the one home`, async () => {
  const { home, cleanup } = await fixture()
  try {
    const config = await loadConfig(join(FIXTURES, `config.jsonc`))
    await Deno.mkdir(join(home, `.config`, `codex-work`), { recursive: true })
    const chosen = join(home, `.config`, `codex-alt`)
    assertEquals(codexHomes(await detect(config, envOf({ HOME: home, CODEX_HOME: chosen }))), [
      [`codex[codex-alt]`, chosen],
    ])
  } finally {
    await cleanup()
  }
})

Deno.test(`two codex homes each get the files and a manifest of their own`, async () => {
  const { home, source, cleanup } = await fixture()
  try {
    const config = await loadConfig(join(FIXTURES, `config.jsonc`))
    const homes = [`codex-alt`, `codex-work`].map((name) => join(home, `.config`, name))
    for (const dir of homes) await Deno.mkdir(dir, { recursive: true })
    const targets = (await detect(config, envOf({ HOME: home })))
      .filter((target) => target.name === `codex` && target.home !== join(home, `.codex`))
    const ops = await plan(source, targets)
    assertEquals(
      ops.filter((op) => op.label.endsWith(`AGENTS.md`)).map((op) => op.label),
      [`codex[codex-alt] AGENTS.md`, `codex[codex-work] AGENTS.md`],
    )
    await apply(ops)
    for (const dir of homes) {
      const manifest = JSON.parse(await Deno.readTextFile(join(dir, MANIFEST)))
      assertEquals(manifest.files.includes(`agents/checker.toml`), true)
      assertEquals(manifest.files.includes(`skills/deploy/agents/openai.yaml`), true)
    }
    await Deno.remove(join(homes[0], `AGENTS.md`))
    assertEquals(pending(await plan(source, targets)).map((op) => op.label), [
      `codex[codex-alt] AGENTS.md`,
    ])
  } finally {
    await cleanup()
  }
})

Deno.test(`a list of homes adds ~/.codex to the per-account folders`, async () => {
  const { home, cleanup } = await fixture()
  try {
    const config = await loadConfig(join(FIXTURES, `config.jsonc`))
    await Deno.mkdir(join(home, `.codex`))
    await Deno.mkdir(join(home, `.config`, `codex-work`), { recursive: true })
    assertEquals(codexHomes(await detect(config, envOf({ HOME: home }))), [
      [`codex[.codex]`, join(home, `.codex`)],
      [`codex[codex-work]`, join(home, `.config`, `codex-work`)],
    ])
  } finally {
    await cleanup()
  }
})

Deno.test(`antigravity hooks.json adds the guard and keeps ringmaster's hook entry`, async () => {
  const { home, source, targets, cleanup } = await fixture()
  try {
    const agyHome = join(home, `.gemini`, `config`)
    const ringmaster = {
      PreInvocation: [{ hooks: [{ type: `command`, command: `ringmaster-hook` }] }],
    }
    await write(join(agyHome, `hooks.json`), JSON.stringify({ ringmaster }))
    const mine = targets.filter((target) => target.home === agyHome)
    assertEquals(mine.length, 1)
    await apply(await plan(source, mine))
    const live = JSON.parse(await Deno.readTextFile(join(agyHome, `hooks.json`)))
    assertEquals(live.ringmaster, ringmaster)
    assertEquals(Object.keys(live).sort(), [`direction`, `harness-rules`, `ringmaster`])
    assertEquals(pending(await plan(source, mine)), [])
  } finally {
    await cleanup()
  }
})

Deno.test(`antigravity settings.json merges into ~/.gemini/antigravity-cli and keeps live keys`, async () => {
  const { home, source, targets, cleanup } = await fixture()
  try {
    const agyHome = join(home, `.gemini`, `config`)
    const cliSettings = join(home, `.gemini`, `antigravity-cli`, `settings.json`)
    await write(
      cliSettings,
      JSON.stringify({ trustedWorkspaces: [`/work`], model: `Gemini 4 Pro` }),
    )
    const mine = targets.filter((target) => target.home === agyHome)
    await apply(await plan(source, mine))
    const live = JSON.parse(await Deno.readTextFile(cliSettings))
    assertEquals(live.toolPermission, `always-proceed`)
    assertEquals(live.trustedWorkspaces, [`/work`])
    assertEquals(live.model, `Gemini 4 Pro`)
    assertEquals(await Deno.lstat(join(agyHome, `settings.json`)).catch(() => null), null)
    assertEquals(pending(await plan(source, mine)), [])
  } finally {
    await cleanup()
  }
})

Deno.test(`config.toml merges tracked keys and keeps what Codex saved itself`, async () => {
  const { home, source, cleanup } = await fixture()
  try {
    const config = await loadConfig(join(FIXTURES, `config.jsonc`))
    const codexHome = join(home, `.codex`)
    await write(
      join(codexHome, `config.toml`),
      `approval_policy = "on-request"\n\n[projects."/work"]\ntrust_level = "trusted"\n\n` +
        `[mcp_servers.mine]\ncommand = "mine"\n`,
    )
    const targets = (await detect(config, envOf({ HOME: home })))
      .filter((target) => target.home === codexHome)
    await apply(await plan(source, targets))
    const live = parseToml(await Deno.readTextFile(join(codexHome, `config.toml`)))
    assertEquals(live.approval_policy, `never`)
    assertEquals(live.projects, { "/work": { trust_level: `trusted` } })
    const names = Object.keys(live.mcp_servers as object).sort()
    assertEquals(names, [`lookup`, `mine`, `paused`, `web`])
    assertEquals(pending(await plan(source, targets)), [])
  } finally {
    await cleanup()
  }
})
