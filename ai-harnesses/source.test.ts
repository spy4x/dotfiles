import { assert, assertEquals, assertRejects, assertThrows } from "jsr:@std/assert@1.0.19"
import { copy } from "jsr:@std/fs@^1.0.0/copy"
import { walk } from "jsr:@std/fs@^1.0.0/walk"
import { extract } from "jsr:@std/front-matter@1.0.9/yaml"
import { join, relative } from "jsr:@std/path@^1.0.0"
import { ADAPTERS, loadConfig } from "./engine.ts"
import { Config, HARNESSES, validate } from "./schema.ts"
import {
  type Role,
  slimInstructions,
  slimSkillListing,
} from "./settings/claude/mods/harness-rules/hooks/context-arm.ts"
import { loadSource } from "./source.ts"

const ROOT = import.meta.dirname!

Deno.test(`the real source validates and renders for every harness`, async () => {
  const source = await loadSource(ROOT)
  const config = await loadConfig(join(ROOT, `config.jsonc`))
  for (const harness of HARNESSES) {
    const rendered = ADAPTERS[harness].render(source, config.harnesses[harness])
    const paths = rendered.map((file) => file.path)
    assertEquals(new Set(paths).size, paths.length, `${harness}: two items render one path`)
  }
  // The diverged skill exists once.
  assertEquals(source.skills.filter((skill) => skill.meta.name === `audit`).length, 1)
  const reviewer = source.agents.find((agent) => agent.meta.name === `reviewer`)
  assertEquals(reviewer?.meta.targets, undefined)
})

/** The global rules' budget (the `writing-rules` skill, "Size"): every turn of every session pays it. */
const RULES_MAX_LINES = 460
const RULES_MAX_BYTES = 29_000

Deno.test(`the global rules stay within their size budget`, async () => {
  const rules = await Deno.readFile(join(ROOT, `AGENTS.md`))
  const lines = new TextDecoder().decode(rules).split(`\n`).length
  assert(lines <= RULES_MAX_LINES, `AGENTS.md has ${lines} lines; the budget is ${RULES_MAX_LINES}`)
  assert(
    rules.byteLength <= RULES_MAX_BYTES,
    `AGENTS.md has ${rules.byteLength} bytes; the budget is ${RULES_MAX_BYTES}`,
  )
})

/** The house column limit for prose; `deno fmt` keeps prose as written, so this test holds it. */
const PROSE_MAX_COLUMNS = 100
/** `[label]: url`, one destination and nothing after it. */
const LINK_DEFINITION = /^\[[^\]]*\]:\s*\S+$/

/**
 * The prose lines of a Markdown text longer than `max` code points, with 1-based line numbers.
 * Front matter (a `---` block opened on line 1), fenced code (``` or ~~~, closed by a fence of the
 * same character at least as long), table rows (a line starting with `|`), a line holding one
 * token and a link reference definition (`[label]: url`) are skipped: no rewrap can shorten the last
 * two, and `deno fmt` refuses a definition split across lines. One pass, no backtracking: O(n) in
 * the text's length.
 */
function longProseLines(
  text: string,
  max = PROSE_MAX_COLUMNS,
): { line: number; length: number }[] {
  const long: { line: number; length: number }[] = []
  const lines = text.split(`\n`)
  let frontMatter = lines[0] === `---`
  let fence = ``
  lines.forEach((line, index) => {
    const trimmed = line.trim()
    if (frontMatter) {
      if (index > 0 && trimmed === `---`) frontMatter = false
      return
    }
    const marker = /^(`{3,}|~{3,})/.exec(trimmed)?.[1]
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && marker === trimmed) {
        fence = ``
      }
      return
    }
    if (marker) {
      fence = marker
      return
    }
    if (trimmed.startsWith(`|`) || !/\s/.test(trimmed) || LINK_DEFINITION.test(trimmed)) return
    const length = [...line].length
    if (length > max) long.push({ line: index + 1, length })
  })
  return long
}

/** A prose line of `length` code points: words of `a` separated by spaces. */
function prose(length: number): string {
  return `a `.repeat(length).slice(0, length)
}

Deno.test(`longProseLines passes a line of exactly the limit and flags one past it`, () => {
  assertEquals(longProseLines(`${prose(100)}\n${prose(101)}`), [{ line: 2, length: 101 }])
})

Deno.test(`longProseLines counts code points, not UTF-16 units`, () => {
  assertEquals(longProseLines(`→ `.repeat(50)), [])
  assertEquals(longProseLines(`😀 `.repeat(50)), [])
  assertEquals(longProseLines(`${`😀 `.repeat(50)}😀`), [{ line: 1, length: 101 }])
})

Deno.test(`longProseLines skips front matter opened on line 1 and checks after it closes`, () => {
  const long = prose(101)
  assertEquals(longProseLines(`---\n${long}\n---\n${long}`), [{ line: 4, length: 101 }])
})

Deno.test(`longProseLines treats a later --- line as prose, not front matter`, () => {
  const long = prose(101)
  assertEquals(longProseLines(`text\n---\n${long}\n---`), [{ line: 3, length: 101 }])
})

Deno.test(`longProseLines skips backtick and tilde fences and checks again after they close`, () => {
  const long = prose(101)
  for (const fence of ["```", `~~~`]) {
    assertEquals(
      longProseLines(`${fence}ts\n${long}\n${fence}\n${long}`),
      [{ line: 4, length: 101 }],
      fence,
    )
  }
})

Deno.test(`longProseLines keeps a fence open past a shorter fence or one of the other character`, () => {
  const long = prose(101)
  assertEquals(longProseLines("````\n~~~\n" + `${long}\n` + "```\n" + `${long}\n` + "````"), [])
})

Deno.test(`longProseLines skips a single token and a link definition, not prose with a URL`, () => {
  const url = `https://example.com/${`a`.repeat(100)}`
  assertEquals(
    longProseLines(`  ${url}\n[x]: ${url}\nSee ${url}`),
    [{ line: 3, length: 124 }],
  )
})

Deno.test(`longProseLines skips table rows, indented or not`, () => {
  const row = `| ${prose(101)} |`
  assertEquals(longProseLines(`${row}\n  ${row}`), [])
})

Deno.test(`every prose line of the harness Markdown fits in ${PROSE_MAX_COLUMNS} columns`, async () => {
  const long: string[] = []
  const fixtures = join(ROOT, `fixtures`)
  for await (const entry of walk(ROOT, { exts: [`.md`], includeDirs: false })) {
    if (entry.path.startsWith(fixtures)) continue
    for (const { line, length } of longProseLines(await Deno.readTextFile(entry.path))) {
      long.push(`${relative(ROOT, entry.path)}:${line} (${length})`)
    }
  }
  assertEquals(long, [], `prose lines past ${PROSE_MAX_COLUMNS} columns:\n${long.join(`\n`)}`)
})

/** The skill listing is read on every turn, so each description is one sentence saying when. */
const DESCRIPTION_MAX_CHARS = 200

/** Why a skill description breaks the listing budget, or `undefined` when it fits. */
function descriptionProblem(description: string): string | undefined {
  const length = [...description].length
  if (length > DESCRIPTION_MAX_CHARS) return `${length} characters`
  if (!/^[^.!?]*(?:[.!?](?!\s)[^.!?]*)*\.$/.test(description)) return `not one sentence`
}

Deno.test(`descriptionProblem passes one sentence at the limit and flags a longer or second one`, () => {
  assertEquals(descriptionProblem(`${`a`.repeat(DESCRIPTION_MAX_CHARS - 1)}.`), undefined)
  assertEquals(descriptionProblem(`Load for ai-memory/x.md, v1.2 or more.`), undefined)
  assertEquals(descriptionProblem(`${`a`.repeat(DESCRIPTION_MAX_CHARS)}.`), `201 characters`)
  assertEquals(descriptionProblem(`Does X. Load it for Y.`), `not one sentence`)
  assertEquals(descriptionProblem(`Load it for Y`), `not one sentence`)
})

Deno.test(`every skill description is one sentence of at most ${DESCRIPTION_MAX_CHARS} characters`, async () => {
  const problems: string[] = []
  for (const skill of (await loadSource(ROOT)).skills) {
    const problem = descriptionProblem(String(skill.meta.description))
    if (problem) problems.push(`${skill.meta.name}: ${problem}`)
  }
  assertEquals(problems, [])
})

/** A copy of the fixture source with one file replaced. */
async function brokenSource(path: string, text: string): Promise<string> {
  const dir = await Deno.makeTempDir({ prefix: `ai-source-` })
  await copy(join(ROOT, `fixtures`, `source`), dir, { overwrite: true })
  await Deno.writeTextFile(join(dir, path), text)
  return dir
}

for (
  const [name, path, text, message] of [
    [
      `an undeclared frontmatter key`,
      `agents/checker.md`,
      `---\nname: checker\ndescription: x\nmodle: opus\n---\nbody\n`,
      `modle`,
    ],
    [
      `a name that does not match its file`,
      `agents/checker.md`,
      `---\nname: other\ndescription: x\n---\nbody\n`,
      `must match`,
    ],
    [
      `a body-from that names no agent`,
      `agents/variant.md`,
      `---\nname: variant\ndescription: x\nbody-from: missing\n---\n`,
      `names no agent`,
    ],
    [
      `a body-from variant with a body of its own`,
      `agents/variant.md`,
      `---\nname: variant\ndescription: x\nbody-from: checker\n---\nown body\n`,
      `needs an empty body`,
    ],
    [
      `frontmatter that is not valid YAML`,
      `skills/lookup/SKILL.md`,
      `---\nname: lookup\ndescription: a: b\n---\nbody\n`,
      `not valid YAML`,
    ],
    [
      `an opencode harness block`,
      `agents/checker.md`,
      `---\nname: checker\ndescription: x\nharness:\n  opencode: { mode: subagent }\n---\nbody\n`,
      `opencode`,
    ],
    [
      `an opencode target`,
      `agents/checker.md`,
      `---\nname: checker\ndescription: x\ntargets: [opencode]\n---\nbody\n`,
      `opencode`,
    ],
    [
      `the removed model invocation value`,
      `skills/lookup/SKILL.md`,
      `---\nname: lookup\ndescription: x\ninvocation: model\n---\nbody\n`,
      `invocation`,
    ],
  ]
) {
  Deno.test(`loadSource rejects ${name}`, async () => {
    const dir = await brokenSource(path, text)
    try {
      await assertRejects(() => loadSource(dir), Error, message)
    } finally {
      await Deno.remove(dir, { recursive: true })
    }
  })
}

Deno.test(`a body-from variant renders the body of the agent it names`, async () => {
  const dir = await brokenSource(
    `agents/variant.md`,
    `---\nname: variant\ndescription: x\neffort: max\nbody-from: checker\n---\n`,
  )
  try {
    const source = await loadSource(dir)
    const body = (name: string) => source.agents.find((agent) => agent.meta.name === name)?.body
    assertEquals(body(`variant`), body(`checker`))
    assertEquals(source.agents.find((agent) => agent.meta.name === `variant`)?.meta.effort, `max`)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test(`loadSource rejects a body-from that points at another variant`, async () => {
  const dir = await brokenSource(
    `agents/variant.md`,
    `---\nname: variant\ndescription: x\nbody-from: checker\n---\n`,
  )
  try {
    await Deno.writeTextFile(
      join(dir, `agents/second.md`),
      `---\nname: second\ndescription: x\nbody-from: variant\n---\n`,
    )
    await assertRejects(() => loadSource(dir), Error, `is itself a variant`)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

for (
  const [name, text, message] of [
    [`an undeclared key`, `{ "a": { "command": "x", "cmd": "y" } }`, `cmd`],
    [`a server without a command`, `{ "a": {} }`, `command`],
    [`a server name that is not lowercase`, `{ "Lookup": { "command": "x" } }`, `lowercase`],
  ]
) {
  Deno.test(`loadSource rejects mcp.jsonc with ${name}`, async () => {
    const dir = await brokenSource(`mcp.jsonc`, text)
    try {
      await assertRejects(() => loadSource(dir), Error, message)
    } finally {
      await Deno.remove(dir, { recursive: true })
    }
  })
}

Deno.test(`the real mcp.jsonc lists no MCP server`, async () => {
  assertEquals((await loadSource(ROOT)).mcp, {})
})

Deno.test(`Config rejects an opencode harness block`, async () => {
  const config = await loadConfig(join(ROOT, `config.jsonc`))
  const withOpencode = {
    harnesses: {
      ...config.harnesses,
      opencode: config.harnesses.claude,
    },
  }
  assertThrows(() => validate(Config, withOpencode, `config.jsonc`), Error, `opencode`)
})

Deno.test(`the psychologist agent runs at high effort`, async () => {
  const agent = (await loadSource(ROOT)).agents.find((a) => a.meta.name === `psychologist`)
  assertEquals(
    agent?.meta.effort,
    `high`,
    `agents/psychologist.md must set effort: high (global rules, "Effort")`,
  )
})

Deno.test(`Antigravity agents with a shell in their tools can run commands (#590, #1444)`, async () => {
  const source = await loadSource(ROOT)
  const config = await loadConfig(join(ROOT, `config.jsonc`))
  const files = ADAPTERS.antigravity.render(source, config.harnesses.antigravity)
  const checked: string[] = []
  for (const file of files) {
    const name = file.path.match(/^agents\/(.+)\.md$/)?.[1]
    const tools = source.agents.find((agent) => agent.meta.name === name)?.meta.tools
    if (!name || !tools?.includes(`shell`)) continue
    checked.push(name)
    const { attrs } = extract<{ tools?: unknown }>(file.content)
    assert(Array.isArray(attrs.tools), `${name} has no tools`)
    const wanted = [
      `read_file`,
      `run_command`,
      ...(tools.includes(`edit`) ? [`write_file`, `edit_file`] : []),
    ]
    for (const tool of wanted) assert(attrs.tools.includes(tool), `${name} lacks ${tool}`)
  }
  for (const name of [`implementer`, `reviewer`, `design-reviewer`]) {
    assert(checked.includes(name), `${name} not checked`)
  }
})

Deno.test(`implementer renders on standard models while escalations and reviewers stay strong`, async () => {
  const source = await loadSource(ROOT)
  const config = await loadConfig(join(ROOT, `config.jsonc`))
  const claudeFiles = ADAPTERS.claude.render(source, config.harnesses.claude)
  const agyFiles = ADAPTERS.antigravity.render(source, config.harnesses.antigravity)
  const codexFiles = ADAPTERS.codex.render(source, config.harnesses.codex)

  const find = (files: { path: string; content: string }[], path: string) =>
    files.find((f) => f.path === path)?.content ?? ``

  assert(find(claudeFiles, `agents/implementer.md`).includes(`\nmodel: sonnet\n`))
  assert(find(agyFiles, `agents/implementer.md`).includes(`\nmodel: Gemini Helium (Medium)\n`))
  assertEquals(config.harnesses.antigravity.tiers.cheap, `Gemini Helium (Low)`)
  assert(find(codexFiles, `agents/implementer.toml`).includes(`model = "gpt-6.3-astra"`))

  for (const claudeStrong of [`implementer-xhigh`, `reviewer`, `design-reviewer`]) {
    assert(
      find(claudeFiles, `agents/${claudeStrong}.md`).includes(`\nmodel: opus\n`),
      `claude ${claudeStrong} must stay on opus`,
    )
  }
  for (const sharedStrong of [`reviewer`, `design-reviewer`]) {
    assert(
      find(codexFiles, `agents/${sharedStrong}.toml`).includes(`model = "gpt-6.3-astra"`),
      `codex ${sharedStrong} must stay on gpt-6.3-astra`,
    )
    assert(
      find(agyFiles, `agents/${sharedStrong}.md`).includes(`\nmodel: pro\n`),
      `antigravity ${sharedStrong} must stay on pro (Neon)`,
    )
  }
})

/** Antigravity cuts each rules file after this many bytes, on a line boundary, and says nothing. */
const ANTIGRAVITY_RULES_FILE_MAX_BYTES = 24_000

Deno.test(`every rules file Antigravity gets fits its cap and together they hold the whole rules`, async () => {
  const source = await loadSource(ROOT)
  const config = await loadConfig(join(ROOT, `config.jsonc`))
  const rules = ADAPTERS.antigravity.render(source, config.harnesses.antigravity)
    .filter((file) => !file.path.includes(`/`) && file.path.endsWith(`.md`))
  for (const file of rules) {
    const bytes = new TextEncoder().encode(file.content).byteLength
    assert(
      bytes <= ANTIGRAVITY_RULES_FILE_MAX_BYTES,
      `${file.path} has ${bytes} bytes; Antigravity cuts after ${ANTIGRAVITY_RULES_FILE_MAX_BYTES}`,
    )
  }
  assertEquals(rules.map((file) => file.content).join(``), source.rules)
})

Deno.test(`the real Antigravity settings render at settingsFile as a merged JSON file`, async () => {
  const source = await loadSource(ROOT)
  const config = await loadConfig(join(ROOT, `config.jsonc`))
  const rendered = ADAPTERS.antigravity.render(source, config.harnesses.antigravity)
    .filter((file) => file.at === `settingsFile`)
  assertEquals(rendered.length, 1)
  assertEquals(rendered[0].path, `settings.json`)
  assertEquals(rendered[0].merge, `json`)
  assertEquals(JSON.parse(rendered[0].content), {
    $schema: `https://antigravity.google/schemas/v1/settings.json`,
    allowNonWorkspaceAccess: true,
    artifactReviewPolicy: `always-proceed`,
    showFeedbackSurvey: false,
    showTips: false,
    toolPermission: `always-proceed`,
  })
})

/** Synced claude.ai skill bare names that ignore `skillOverrides` (spy4x/dotfiles#543). */
const SYNCED_CLAUDE_SKILLS = new Set([
  `chrome-browser`,
  `computer-use`,
  `docx`,
  `google-workspace`,
  `import-memory`,
  `morning`,
  `pptx`,
  `xlsx`,
])

Deno.test(`Claude Code settings.json has no skillOverrides entry for a synced skill`, async () => {
  const settings = JSON.parse(
    await Deno.readTextFile(join(ROOT, `settings`, `claude`, `settings.json`)),
  ) as { skillOverrides?: Record<string, string> }
  const dead = Object.keys(settings.skillOverrides ?? {}).filter((name) =>
    name.startsWith(`anthropic-skills:`) || SYNCED_CLAUDE_SKILLS.has(name)
  )
  assertEquals(
    dead,
    [],
    `ai-harnesses/settings/claude/settings.json has skillOverrides for synced skills (${
      dead.join(`, `)
    }), which Claude Code ignores; remove them.`,
  )
})

Deno.test(`no slim role's real kept rules name a skill missing from its listing (spy4x/dotfiles#543)`, async () => {
  const source = await loadSource(ROOT)
  const wrapped =
    `Contents of /home/test/.claude/CLAUDE.md (user's private global instructions):\n\n` +
    source.rules
  const listing = [
    `The following skills are available for use with the Skill tool:`,
    ``,
    ...source.skills
      .filter((skill) => skill.meta.invocation !== `user`)
      .map((skill) => `- ${skill.meta.name}: ${skill.meta.description}`),
    ``,
    `Footer.`,
  ].join(`\n`)
  const roles: Role[] = [`lead`, `implementer`, `reviewer`, `design-reviewer`, `adviser`]
  const missing: string[] = []
  for (const role of roles) {
    const keptRules = slimInstructions(wrapped, role)
    const keptSkills = new Set(
      [...slimSkillListing(listing, role).matchAll(/^- (\S+): /gm)].map((match) => match[1]),
    )
    for (const skill of source.skills) {
      if (!keptRules.includes(`\`${skill.meta.name}\``)) continue
      if (skill.meta.invocation === `user`) {
        if (!keptRules.includes(`# Layering`)) {
          missing.push(
            `${role} keeps user-invoked skill \`${skill.meta.name}\` without \`# Layering\`: ` +
              `update context-arm.ts`,
          )
        }
      } else if (!keptSkills.has(skill.meta.name)) {
        missing.push(
          `${role}'s kept rules name \`${skill.meta.name}\`, which its skill listing drops: ` +
            `add it to ${role}'s skills or drop the heading in context-arm.ts`,
        )
      }
    }
  }
  assertEquals(missing, [])
})

Deno.test(`loadSource merges overlay skills and agents, skips missing overlays, and resolves body-from`, async () => {
  const dir = await Deno.makeTempDir()
  try {
    const base = join(dir, `base`)
    const overlay = join(dir, `overlay`)
    await Deno.mkdir(join(base, `skills`, `base-skill`), { recursive: true })
    await Deno.mkdir(join(base, `agents`), { recursive: true })
    await Deno.writeTextFile(join(base, `AGENTS.md`), `# Rules\n`)
    await Deno.writeTextFile(
      join(base, `skills`, `base-skill`, `SKILL.md`),
      `---\nname: base-skill\ndescription: Base skill\n---\nBase body.\n`,
    )
    await Deno.writeTextFile(
      join(base, `agents`, `base-agent.md`),
      `---\nname: base-agent\ndescription: Base agent\n---\nShared agent body.\n`,
    )

    await Deno.mkdir(join(overlay, `skills`, `private-skill`), { recursive: true })
    await Deno.mkdir(join(overlay, `agents`), { recursive: true })
    await Deno.writeTextFile(
      join(overlay, `skills`, `private-skill`, `SKILL.md`),
      `---\nname: private-skill\ndescription: Private skill\n---\nPrivate body.\n`,
    )
    await Deno.writeTextFile(
      join(overlay, `skills`, `private-skill`, `rubric.md`),
      `Extra reference.\n`,
    )
    await Deno.writeTextFile(
      join(overlay, `agents`, `private-variant.md`),
      `---\nname: private-variant\ndescription: Private variant\nbody-from: base-agent\n---\n`,
    )

    const source = await loadSource(base, [overlay, join(dir, `does-not-exist`)])
    assertEquals(source.skills.map((s) => s.meta.name), [`base-skill`, `private-skill`])
    assertEquals(
      source.skills.find((s) => s.meta.name === `private-skill`)?.files,
      [{ path: `rubric.md`, content: `Extra reference.\n` }],
    )
    assertEquals(source.agents.map((a) => a.meta.name), [`base-agent`, `private-variant`])
    assertEquals(
      source.agents.find((a) => a.meta.name === `private-variant`)?.body,
      `Shared agent body.\n`,
    )
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test(`loadSource rejects duplicate skill or agent names across base and overlay`, async () => {
  const dir = await Deno.makeTempDir()
  try {
    const base = join(dir, `base`)
    const skillDup = join(dir, `skill-dup`)
    const agentDup = join(dir, `agent-dup`)
    await Deno.mkdir(join(base, `skills`, `dup`), { recursive: true })
    await Deno.mkdir(join(base, `agents`), { recursive: true })
    await Deno.writeTextFile(join(base, `AGENTS.md`), `# Rules\n`)
    await Deno.writeTextFile(
      join(base, `skills`, `dup`, `SKILL.md`),
      `---\nname: dup\ndescription: Base\n---\nBody.\n`,
    )
    await Deno.writeTextFile(
      join(base, `agents`, `dup.md`),
      `---\nname: dup\ndescription: Base\n---\nBody.\n`,
    )

    await Deno.mkdir(join(skillDup, `skills`, `dup`), { recursive: true })
    await Deno.writeTextFile(
      join(skillDup, `skills`, `dup`, `SKILL.md`),
      `---\nname: dup\ndescription: Overlay\n---\nBody.\n`,
    )
    await assertRejects(() => loadSource(base, [skillDup]), Error, `duplicate skill "dup"`)

    await Deno.mkdir(join(agentDup, `agents`), { recursive: true })
    await Deno.writeTextFile(
      join(agentDup, `agents`, `dup.md`),
      `---\nname: dup\ndescription: Overlay\n---\nBody.\n`,
    )
    await assertRejects(() => loadSource(base, [agentDup]), Error, `duplicate agent "dup"`)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test(`Config accepts optional extraSources and rejects empty entries`, async () => {
  const baseConfig = await loadConfig(join(ROOT, `config.jsonc`))
  const parsed = validate(Config, { ...baseConfig, extraSources: [`~/sync/code/private`] }, `test`)
  assertEquals(parsed.extraSources, [`~/sync/code/private`])
  assertThrows(
    () => validate(Config, { ...baseConfig, extraSources: [``] }, `test`),
    Error,
  )
})
