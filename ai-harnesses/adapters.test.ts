import { assertEquals, assertThrows } from "jsr:@std/assert@1.0.19"
import { dirname, join, relative } from "jsr:@std/path@^1.0.0"
import { extract } from "jsr:@std/front-matter@1.0.9/yaml"
import { parse as parseToml } from "jsr:@std/toml@1.0.11"
import { ADAPTERS, loadConfig } from "./engine.ts"
import { rulesFiles } from "./adapters/antigravity.ts"
import { HARNESSES } from "./schema.ts"
import { listFiles, loadSource } from "./source.ts"

/**
 * Golden files: each adapter renders `fixtures/source` and must match `fixtures/golden/<harness>`
 * byte for byte, file list included. After an intended change, regenerate with
 * `deno test -A ai-harnesses/adapters.test.ts -- --update` and review the diff.
 */
const FIXTURES = join(import.meta.dirname!, `fixtures`)
const UPDATE = Deno.args.includes(`--update`)

const config = await loadConfig(join(FIXTURES, `config.jsonc`))
const source = await loadSource(join(FIXTURES, `source`))

for (const harness of HARNESSES) {
  Deno.test(`${harness} renders the fixture source exactly as the golden files`, async () => {
    const rendered = ADAPTERS[harness].render(source, config.harnesses[harness])
    const golden = join(FIXTURES, `golden`, harness)
    if (UPDATE) {
      await Deno.remove(golden, { recursive: true }).catch(() => {})
      for (const file of rendered) {
        await Deno.mkdir(dirname(join(golden, file.path)), { recursive: true })
        await Deno.writeTextFile(join(golden, file.path), file.content)
      }
    }
    const expected = await listFiles(golden)
    assertEquals(
      rendered.map((file) => file.path).sort(),
      expected.map((path) => relative(golden, path)),
      `rendered file list differs from golden`,
    )
    for (const file of rendered) {
      assertEquals(file.content, await Deno.readTextFile(join(golden, file.path)), file.path)
    }
  })
}

Deno.test(`settings named in merge are merged, everything else is copied`, () => {
  const kinds = (harness: typeof HARNESSES[number]) =>
    Object.fromEntries(
      ADAPTERS[harness].render(source, config.harnesses[harness])
        .filter((file) => file.path.endsWith(`.json`) || file.path === `config.toml`)
        .map((file) => [file.path, file.merge ?? `copy`]),
    )
  assertEquals(kinds(`claude`), { "settings.json": `json`, ".claude.json": `json` })
  assertEquals(kinds(`codex`), { "config.toml": `toml`, "hooks.json": `json` })
  assertEquals(kinds(`antigravity`), {
    "settings.json": `json`,
    "keybindings.json": `copy`,
    "hooks.json": `json`,
  })
})

/** Frontmatter of each agent Antigravity gets, by agent name. */
const antigravityAgents = () =>
  Object.fromEntries(
    ADAPTERS.antigravity.render(source, config.harnesses.antigravity)
      .filter((file) => file.path.startsWith(`agents/`))
      .map((file) => {
        const meta = extract<Record<string, unknown>>(file.content).attrs
        return [meta.name, meta]
      }),
  )

Deno.test(`antigravity makes a subagent invokable only and a primary agent selectable only`, () => {
  const agents = antigravityAgents()
  assertEquals([agents.checker.mainAgent, agents.checker.subagent], [false, true])
  assertEquals([agents[`lead-dev`].mainAgent, agents[`lead-dev`].subagent], [true, false])
})

Deno.test(`antigravity cuts rules over the cap at the last heading that fits, else refuses`, () => {
  const section = (title: string, bytes: number) => `# ${title}\n${`x`.repeat(bytes)}\n`
  const rules = section(`A`, 10_000) + section(`B`, 10_000) + section(`C`, 10_000)
  assertEquals(rulesFiles(rules).map((file) => [file.path, file.content]), [
    [`AGENTS.md`, section(`A`, 10_000) + section(`B`, 10_000)],
    [`GEMINI.md`, section(`C`, 10_000)],
  ])
  assertEquals(rulesFiles(section(`A`, 100)).map((file) => file.path), [`AGENTS.md`])
  assertThrows(
    () => rulesFiles(section(`A`, 10_000) + section(`B`, 30_000)),
    Error,
    `the rules do not fit two Antigravity files`,
  )
})

Deno.test(`antigravity ignores # lines inside fenced code blocks when cutting rules`, () => {
  const section = (title: string, body: string) => `# ${title}\n${body}\n`
  for (const fence of ["```", `~~~`]) {
    const fenced = `${fence}bash\n${`x`.repeat(8_000)}\n# a bash comment, not a heading\n${fence}\n`
    const a = section(`A`, `x`.repeat(10_000))
    const b = section(`B`, `${fenced}${`y`.repeat(10_000)}`)
    assertEquals(rulesFiles(a + b).map((file) => [file.path, file.content]), [
      [`AGENTS.md`, a],
      [`GEMINI.md`, b],
    ], fence)
  }
})

Deno.test(`antigravity runs the cheap tier on flash and the strong tier on pro`, () => {
  const agents = antigravityAgents()
  assertEquals([agents[`lead-dev`].model, agents.checker.model], [`flash`, `pro`])
})

Deno.test(`codex makes only user-invoked skills explicit-only, through agents/openai.yaml`, () => {
  const policies = ADAPTERS.codex.render(source, config.harnesses.codex)
    .filter((file) => file.path.endsWith(`/agents/openai.yaml`))
  assertEquals(policies.map((file) => file.path), [`skills/deploy/agents/openai.yaml`])
  assertEquals(policies[0].content, `policy:\n  allow_implicit_invocation: false\n`)
})

Deno.test(`codex renders max effort as xhigh and passes high through`, () => {
  const efforts = Object.fromEntries(
    ADAPTERS.codex.render(source, config.harnesses.codex)
      .filter((file) => file.path.startsWith(`agents/`))
      .map((file) => [file.path, parseToml(file.content).model_reasoning_effort]),
  )
  assertEquals(efforts, { "agents/checker.toml": `high`, "agents/deep-thinker.toml": `xhigh` })
})

Deno.test(`codex refuses a primary agent, which it cannot run`, () => {
  const primary = source.agents.find((agent) => agent.meta.mode === `primary`)!
  const lead = { ...primary, meta: { ...primary.meta, targets: undefined } }
  assertThrows(
    () => ADAPTERS.codex.render({ ...source, agents: [lead] }, config.harnesses.codex),
    Error,
    `Codex has no primary agents`,
  )
})

Deno.test(`hook scripts ship only while the tracked Claude settings wire them up`, () => {
  const paths = (settings: string) =>
    ADAPTERS.claude.render(
      {
        ...source,
        settings: {
          ...source.settings,
          claude: [
            { path: `settings.json`, content: settings },
            { path: `hooks/guard.ts`, content: `// hook\n` },
          ],
        },
      },
      config.harnesses.claude,
    ).map((file) => file.path)
  assertEquals(paths(`{}`).includes(`hooks/guard.ts`), false)
  assertEquals(paths(`{"hooks":{"PreToolUse":[]}}`).includes(`hooks/guard.ts`), true)
})

Deno.test(`codex ships the harness-rules guard byte for byte, wired as a PreToolUse hook`, async () => {
  const root = import.meta.dirname!
  const real = await loadSource(root)
  const rendered = ADAPTERS.codex.render(real, config.harnesses.codex)
  const mod = join(root, `settings/claude/mods/harness-rules/hooks`)
  for (const name of [`guard.ts`, `rules.ts`]) {
    const file = rendered.find((f) => f.path === `hooks/harness-rules/${name}`)
    assertEquals(file?.content, await Deno.readTextFile(join(mod, name)), name)
  }
  const hooks = JSON.parse(rendered.find((f) => f.path === `hooks.json`)!.content)
  assertEquals(
    hooks.hooks.PreToolUse[0].hooks[0].command,
    `deno run --quiet --no-prompt --no-config --allow-env=HOME ` +
      `"\${CODEX_HOME:-$HOME/.codex}/hooks/harness-rules/guard.ts"`,
  )
})

Deno.test(`antigravity ships the harness-rules guard byte for byte, wired as a PreToolUse hook`, async () => {
  const root = import.meta.dirname!
  const real = await loadSource(root)
  const rendered = ADAPTERS.antigravity.render(real, config.harnesses.antigravity)
  const mod = join(root, `settings/claude/mods/harness-rules/hooks`)
  for (const name of [`guard.ts`, `rules.ts`]) {
    const file = rendered.find((f) => f.path === `hooks/harness-rules/${name}`)
    assertEquals(file?.content, await Deno.readTextFile(join(mod, name)), name)
  }
  const hooks = JSON.parse(rendered.find((f) => f.path === `hooks.json`)!.content)
  assertEquals(
    hooks[`harness-rules`].PreToolUse[0].hooks[0].command,
    `deno run --quiet --no-prompt --no-config --allow-env=HOME --allow-read ` +
      `"$HOME/.gemini/config/hooks/harness-rules/guard.ts" --antigravity`,
  )
})

Deno.test(`antigravity refuses to render without the harness-rules guard it ships`, () => {
  const claude = source.settings.claude.filter((f) => !f.path.endsWith(`/rules.ts`))
  assertThrows(
    () =>
      ADAPTERS.antigravity.render(
        { ...source, settings: { ...source.settings, claude } },
        config.harnesses.antigravity,
      ),
    Error,
    `mods/harness-rules/hooks/rules.ts is missing: Antigravity`,
  )
})

Deno.test(`codex refuses to render without the harness-rules guard it ships`, () => {
  const claude = source.settings.claude.filter((f) => !f.path.endsWith(`/guard.ts`))
  assertThrows(
    () =>
      ADAPTERS.codex.render(
        { ...source, settings: { ...source.settings, claude } },
        config.harnesses.codex,
      ),
    Error,
    `mods/harness-rules/hooks/guard.ts`,
  )
})

Deno.test(`codex puts mcp.jsonc servers with their codex keys into config.toml, never the tracked file's own`, () => {
  const config_ = config.harnesses.codex
  const rendered = ADAPTERS.codex.render(source, config_).find((file) =>
    file.path === `config.toml`
  )
  const servers = parseToml(rendered!.content).mcp_servers as Record<string, unknown>
  assertEquals(Object.keys(servers), [`lookup`, `paused`, `web`])
  assertEquals(servers.web, { command: `npx`, args: [`web-mcp`], startup_timeout_sec: 5 })
  const own = {
    ...source,
    settings: {
      ...source.settings,
      codex: [{ path: `config.toml`, content: `[mcp_servers.x]\ncommand = "x"\n` }],
    },
  }
  assertThrows(() => ADAPTERS.codex.render(own, config_), Error, `list servers in mcp.jsonc`)
})

Deno.test(`with no MCP servers, claude writes no .claude.json and codex keeps config.toml as tracked`, () => {
  const none = { ...source, mcp: {} }
  const claude = ADAPTERS.claude.render(none, config.harnesses.claude)
  assertEquals(claude.filter((file) => file.at === `mcpFile`), [])
  const toml = ADAPTERS.codex.render(none, config.harnesses.codex)
    .find((file) => file.path === `config.toml`)
  const tracked = source.settings.codex.find((file) => file.path === `config.toml`)
  assertEquals(toml?.content, tracked?.content)
})

/** The real source and config, as `deno task ai` renders them. */
const ROOT = import.meta.dirname!
const real = await loadSource(ROOT)
const realConfig = await loadConfig(join(ROOT, `config.jsonc`))

Deno.test(`codex replaces its built-in explorer with one on the cheap tier, for codex only`, () => {
  const rendered = ADAPTERS.codex.render(real, realConfig.harnesses.codex)
  const explorer = parseToml(rendered.find((f) => f.path === `agents/explorer.toml`)!.content)
  assertEquals(explorer.name, `explorer`)
  assertEquals(explorer.model, realConfig.harnesses.codex.tiers.cheap)
  assertEquals(explorer.model_reasoning_effort, `low`)
  for (const harness of [`claude`, `antigravity`] as const) {
    const paths = ADAPTERS[harness].render(real, realConfig.harnesses[harness]).map((f) => f.path)
    assertEquals(paths.some((path) => path.includes(`explorer`)), false, harness)
  }
})

Deno.test(`codex switches off the app plugins no session called and leaves the used ones alone`, () => {
  const rendered = ADAPTERS.codex.render(real, realConfig.harnesses.codex)
  const toml = parseToml(rendered.find((f) => f.path === `config.toml`)!.content)
  assertEquals(toml.plugins, {
    "browser@openai-bundled": { enabled: false },
    "visualize@openai-bundled": { enabled: false },
    "documents@openai-primary-runtime": { enabled: false },
    "spreadsheets@openai-primary-runtime": { enabled: false },
    "presentations@openai-primary-runtime": { enabled: false },
    "template-creator@openai-primary-runtime": { enabled: false },
  })
})

Deno.test(`codex and antigravity refuse to render without the hooks they run`, () => {
  for (const path of [`hooks/spawn.ts`, `hooks/direction.ts`]) {
    const codex = source.settings.codex.filter((f) => f.path !== path)
    const without = { ...source, settings: { ...source.settings, codex } }
    assertThrows(
      () => ADAPTERS.codex.render(without, config.harnesses.codex),
      Error,
      `settings/codex/${path} is missing: Codex`,
    )
    if (path !== `hooks/direction.ts`) continue
    assertThrows(
      () => ADAPTERS.antigravity.render(without, config.harnesses.antigravity),
      Error,
      `settings/codex/${path} is missing: Antigravity`,
    )
  }
})
