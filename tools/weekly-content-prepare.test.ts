import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { fromFileUrl, join } from "jsr:@std/path@^1.0.0"

const SCRIPT = fromFileUrl(new URL(`./weekly-content-prepare.sh`, import.meta.url))
const ROOT = await Deno.makeTempDir({ prefix: `weekly-content-prepare-` })
globalThis.addEventListener(`unload`, () => Deno.removeSync(ROOT, { recursive: true }))
const WEEK = `2026-W48`
const ID = `01940000-0000-7000-8000-000000000001`

/** A private home, checkout and engine. Only the fake DB wrapper can invoke the fake Deno. */
async function fixture(project = `Seed`) {
  const dir = await Deno.makeTempDir({ dir: ROOT })
  const engine = join(dir, `apps/issuemill`)
  const state = join(dir, `state`)
  const marker = join(state, WEEK)
  const folder = join(dir, `code`, project.toLowerCase())
  const write = (name: string, text = `x`) => Deno.writeTextFile(join(dir, name), text)
  await Deno.mkdir(join(engine, `infra/scripts`), { recursive: true })
  await Deno.mkdir(folder, { recursive: true })
  await Deno.mkdir(state)
  await write(`skill`, `1. ${project}, now.\n`)
  await write(`calls`, ``)
  await write(`apps/issuemill/infra/scripts/engine-db-env.sh`, `export WRAPPED=yes; exec "$@"\n`)
  await write(
    `deno`,
    `#!/bin/bash
set -eu
if [[ $1 == run ]]; then shift 3; echo "$*" >> "$HOME/calls"; exit 0; fi
[[ -z \${FAKE_DEPTH:-} && \${WRAPPED:-} == yes && $PWD == "$HOME/apps/issuemill" ]]
export FAKE_DEPTH=1
[[ "$1 $2" == "task engine:run" ]]
shift 2
echo "$*" >> "$HOME/calls"
week="$HOME/state/${WEEK}"
case $1 in
 start)
   cat > "$HOME/brief"
   case $RESULT in
     refused) echo '{"success":false,"error":"No sign-in for account personal: missing"}'; exit 1 ;;
     lost) echo '{"success":false,"error":"the run could not start: connection lost"}'; exit 1 ;;
     concurrent) "$SCRIPT" ;;
   esac
   echo '{"success":true,"output":{"id":"${ID}"}}' ;;
 wait)
   [[ $2 == ${ID} && $3 == --timeout && $4 == 125m ]]
   status=done
   code=0
   case $RESULT in
     running) exit 124 ;;
     failed) status=failed; code=4 ;;
     draft|notified|slug) touch "$week.$RESULT"; status=timeout; code=4 ;;
     missing) ;;
     *)
       echo demo > "$week.slug"
       touch "$week.draft" "$week.notified"
       mkdir -p "$HOME/recordings/demo"
       echo "record demo-extra" > "$HOME/recordings/demo/kit.md"
       if [[ $RESULT != wrong ]]; then echo "record demo" >> "$HOME/recordings/demo/kit.md"; fi
       if [[ $RESULT != stale ]]; then echo "${WEEK}" >> "$HOME/recordings/demo/kit.md"; fi ;;
   esac
   echo '{"success":true,"output":{"id":"${ID}","status":"'"$status"'"}}'
   exit "$code" ;;
 *) exit 8 ;;
esac
`,
  )
  await Deno.chmod(join(dir, `deno`), 0o700)
  const run = async (result = `done`) => {
    const out = await new Deno.Command(`timeout`, {
      args: [`5`, SCRIPT],
      clearEnv: true,
      env: {
        HOME: dir,
        PATH: `${dir}:/usr/bin:/bin`,
        SCRIPT,
        RESULT: result,
        WEEKLY_CONTENT_STATE: state,
        WEEKLY_CONTENT_CODE: join(dir, `code`),
        WEEKLY_CONTENT_WEEK: WEEK,
        WEEKLY_CONTENT_SKILL: join(dir, `skill`),
        WEEKLY_CONTENT_PRESSURE: join(dir, `pressure`),
      },
    }).output()
    const calls = (await Deno.readTextFile(join(dir, `calls`))).trim().split(`\n`).filter(Boolean)
    return {
      code: out.code,
      output: new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr),
      calls,
      starts: calls.filter((c) => c.startsWith(`start `)).length,
      marked: await Deno.stat(marker).then(() => true, () => false),
    }
  }
  return { run, write, folder, dir }
}

Deno.test(`#627 a started run without a kit never completes the week`, async () => {
  const { run } = await fixture()
  const r = await run(`missing`)
  assertEquals([r.starts, r.marked], [1, false])
  assert(r.code !== 0)
})

Deno.test(`uses the project's explicit account and marks a verified kit only once`, async () => {
  for (const [project, account] of [[`Seed`, `personal`], [`Pursekin`, `neatsoft`]]) {
    const { run, folder, dir } = await fixture(project)
    const r = await run()
    assertEquals([r.code, r.marked], [0, true])
    assertEquals(r.calls, [
      `start --account ${account} --cwd ${folder} --model opus --effort medium --mode write --name weekly-content-${WEEK} --deadline 2h --budget-usd 20 --brief -`,
      `wait ${ID} --timeout 125m`,
    ])
    const brief = await Deno.readTextFile(join(dir, `brief`))
    assertStringIncludes(brief, join(dir, `state`, WEEK))
    assertStringIncludes(brief, `"engine:agent-run" push`)
    assertEquals((await run()).calls, r.calls)
  }
})

Deno.test(`resumes a pending run and excludes concurrent starts`, async () => {
  for (const result of [`running`, `concurrent`]) {
    const { run } = await fixture()
    const r = await run(result)
    assertEquals([r.starts, r.marked], [1, result === `concurrent`])
    const next = await run()
    assertEquals([next.starts, next.marked], [1, true])
  }
})

Deno.test(`never repeats possible side effects or an uncertain start`, async () => {
  for (const result of [`lost`, `draft`, `notified`, `slug`, `stale`, `wrong`]) {
    const { run } = await fixture()
    const r = await run(result)
    assertEquals([r.starts, r.marked], [1, false])
    assertEquals((await run()).starts, 1)
  }
})

Deno.test(`clean failures and refusals get at most three attempts`, async () => {
  for (const result of [`failed`, `refused`]) {
    const { run } = await fixture()
    for (const n of [1, 2, 3, 3]) {
      const r = await run(result)
      assertEquals([r.starts, r.marked], [n, false])
      assert(r.code !== 0)
    }
  }
})

Deno.test(`legacy marker requires reconciliation before recovery`, async () => {
  const { run, write } = await fixture()
  await write(`state/${WEEK}`, `earlier\n`)
  const r = await run()
  assertEquals([r.starts, r.marked], [0, false])
  assert(r.code !== 0)
  assertEquals((await run()).starts, 0)
  await write(`state/${WEEK}.cleared`, WEEK)
  assertEquals((await run()).marked, true)
})

Deno.test(`holds above 40 and proceeds with missing pressure data`, async () => {
  const { run, write } = await fixture()
  await write(`pressure`, `some avg10=90 avg60=41.20 avg300=30\n`)
  const r = await run()
  assertEquals([r.code, r.calls, r.marked], [0, [], false])
  assertStringIncludes(r.output, `avg60=41.20`)
  assertEquals((await (await fixture()).run()).starts, 1)
})

Deno.test(`rejects unmapped projects, missing turns and missing folders`, async () => {
  for (
    const [skill, reason] of [[`1. Other, now.`, `account`], [`1. Seed, later.`, `cannot tell`], [
      `1. Seed, now.`,
      `has no folder`,
    ]]
  ) {
    const { run, write } = await fixture(`Other`)
    await write(`skill`, skill)
    const r = await run()
    assertEquals([r.code, r.calls, r.marked], [1, [], false])
    assertStringIncludes(r.output, reason)
  }
})

Deno.test(`a kit outside the receipt log prevents a clean retry`, async () => {
  const { run, write, dir } = await fixture()
  assertEquals((await run(`failed`)).starts, 1)
  await Deno.mkdir(join(dir, `recordings/demo`), { recursive: true })
  await write(`recordings/demo/kit.md`, WEEK)
  const r = await run()
  assertEquals([r.starts, r.marked], [1, false])
})
