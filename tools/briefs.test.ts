import { assertEquals } from "jsr:@std/assert@1.0.19"
import { fromFileUrl } from "jsr:@std/path@^1.0.0"

const TOOLS = fromFileUrl(new URL(`./`, import.meta.url))

/**
 * A bare `agent-run <subcommand>`: no command of that name is on the PATH of this machine or of a
 * headless run, so a brief must name the script (`.../src/agent-run.ts push`).
 */
const BARE = /(?<![\w./-])agent-run\s+[a-z]/

/** The `file:line` of each line in `text` that calls bare `agent-run`. */
export function bareCalls(name: string, text: string) {
  return text.split(`\n`).flatMap((line, i) => BARE.test(line) ? [`${name}:${i + 1}`] : [])
}

Deno.test(`flags a bare agent-run call`, () => {
  assertEquals(bareCalls(`b.md`, `x\nSend one push: \`agent-run push --title "t" b\`.`), [
    `b.md:2`,
  ])
})

Deno.test(`accepts the script path and a mention of the name`, () => {
  const text = [
    `deno run -A ~/sync/code/ringmaster-prototype/src/agent-run.ts push --title "t" b`,
    `\`agent-run\` is not on PATH, and ringmaster-prototype's \`agent-run\` starts runs.`,
  ].join(`\n`)
  assertEquals(bareCalls(`b.md`, text), [])
})

Deno.test(`no brief under tools/ calls bare agent-run`, async () => {
  const found: string[] = []
  for await (const entry of Deno.readDir(TOOLS)) {
    if (!entry.isFile || !entry.name.endsWith(`.md`)) continue
    found.push(...bareCalls(`tools/${entry.name}`, await Deno.readTextFile(TOOLS + entry.name)))
  }
  assertEquals(found, [])
})
