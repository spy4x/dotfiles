import { assert, assertEquals, assertRejects, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { fromFileUrl, join } from "jsr:@std/path@^1.0.0"

const SCRIPT = fromFileUrl(new URL(`./ship.sh`, import.meta.url))
const URL_1 = `https://github.com/example/repo/pull/1`
const HEAVY = fromFileUrl(new URL(`./heavy.sh`, import.meta.url))

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const exists = (path: string) => Deno.stat(path).then(() => true, () => false)

/**
 * A fake `gh` first on PATH that answers only the REST calls ship.sh makes through `gh api`; any
 * other call, `gh pr` included, fails. It logs each call to `calls`. Like the GitHub API, the pull
 * list returns the PR in `pr-url` only when the query's `head={owner}:<branch>` names the branch
 * in `pr-head` and its `state` (default `open`) matches `pr-state`. The repository's default
 * branch is `trunk`, so a hard-coded `main` shows. Creating a PR copies the `body=@file` into
 * `body` and fills those files with a new open PR. While `rate-limited` holds a count above zero,
 * each call except `rate_limit` fails with GitHub's rate-limit message and lowers it by one.
 * `rate_limit` answers as ship.sh's `--jq` asks: core's requests left (`core-remaining`, default 0)
 * and a reset 30 seconds from now. While `not-found` holds a count above zero, each call fails
 * with a 404 the same way. While `server-error` holds a count above zero, each call (or only calls
 * whose endpoint equals `server-error-on`) fails with `server-error-msg` (default 500) and lowers
 * it by one. The list also answers the call that asks for `.head.sha` with the PR's number, head
 * sha and title (`pr-number`, `pr-sha`, `pr-title`) tab-separated. A PATCH to `pulls/<n>` stores
 * its title in `pr-title` and the remote's `feat/x` sha at that moment in `patch-remote-sha`; it
 * fails with a 422 while `patch-fails` exists. The real `gh` is never reached.
 */
const FAKE_GH = `#!/bin/sh
d=$FAKE_GH_DIR
echo "$*" >>"$d/calls"
[ "$1" = api ] || exit 1
[ "$2" = rate_limit ] && {
  echo "$(cat "$d/core-remaining" 2>/dev/null || echo 0) $(($(date +%s) + 30))"
  exit 0
}
n=$(cat "$d/not-found" 2>/dev/null || echo 0)
if [ "$n" -gt 0 ]; then
  echo $((n - 1)) >"$d/not-found"
  echo 'gh: Not Found (HTTP 404)' >&2
  exit 1
fi
n=$(cat "$d/server-error" 2>/dev/null || echo 0)
on=$(cat "$d/server-error-on" 2>/dev/null || true)
if [ "$n" -gt 0 ] && { [ -z "$on" ] || [ "$2" = "$on" ]; }; then
  echo $((n - 1)) >"$d/server-error"
  if [ -f "$d/server-error-msg" ]; then
    cat "$d/server-error-msg" >&2
  else
    echo 'gh: Internal Server Error (HTTP 500)' >&2
  fi
  exit 1
fi
n=$(cat "$d/rate-limited" 2>/dev/null || echo 0)
if [ "$n" -gt 0 ]; then
  echo $((n - 1)) >"$d/rate-limited"
  echo 'gh: API rate limit exceeded for user ID 1. (HTTP 403)' >&2
  exit 1
fi
case "$2" in
  'repos/{owner}/{repo}') echo trunk ;;
  'repos/{owner}/{repo}/pulls?'*)
    q="&\${2#*\\?}&"
    [ -s "$d/pr-url" ] || exit 0
    case "$q" in *"&head={owner}:$(cat "$d/pr-head")&"*) ;; *) exit 0 ;; esac
    case "$q" in
      *'&state=all&'*) ;;
      *'&state=closed&'*) [ "$(cat "$d/pr-state")" != OPEN ] || exit 0 ;;
      *) [ "$(cat "$d/pr-state")" = OPEN ] || exit 0 ;;
    esac
    case "$*" in
      *'.head.sha'*) printf '%s\\t%s\\t%s\\n' "$(cat "$d/pr-number")" "$(cat "$d/pr-sha")" "$(cat "$d/pr-title")" ;;
      *) cat "$d/pr-url" ;;
    esac
    ;;
  'repos/{owner}/{repo}/pulls/'*)
    [ "$3" = -X ] && [ "$4" = PATCH ] || exit 1
    if [ -f "$d/patch-fails" ]; then
      echo 'gh: Validation Failed (HTTP 422)' >&2
      exit 1
    fi
    echo "\${6#title=}" >"$d/pr-title"
    git --git-dir="$d/../remote.git" rev-parse feat/x >"$d/patch-remote-sha" 2>/dev/null || echo none >"$d/patch-remote-sha"
    ;;
  'repos/{owner}/{repo}/pulls')
    while [ $# -gt 0 ]; do
      case "$1" in
        head=*) echo "\${1#head=}" >"$d/pr-head" ;;
        body=@*) cat "\${1#body=@}" >"$d/body" ;;
      esac
      shift
    done
    echo "${URL_1}" >"$d/pr-url"
    echo OPEN >"$d/pr-state"
    cat "$d/pr-url"
    ;;
  *) exit 1 ;;
esac
`

/** A fake `sleep` for ship.sh's SHIP_SLEEP: logs the seconds it was asked to wait, waits none. */
const FAKE_SLEEP = `#!/bin/sh
echo "$1" >>"$FAKE_GH_DIR/sleeps"
`

/** Whether a logged fake `gh` call is the REST call that creates a PR. */
const isCreate = (call: string) => call.startsWith(`api repos/{owner}/{repo}/pulls `)

/** Git without the machine's global config, so hooks paths or signing never leak into a test. */
const GIT_ENV = { GIT_CONFIG_GLOBAL: `/dev/null`, GIT_CONFIG_NOSYSTEM: `1` }

interface Result {
  code: number
  stdout: string
  stderr: string
}

async function run(cmd: string, args: string[], cwd: string, env = {}): Promise<Result> {
  const out = await new Deno.Command(cmd, { args, cwd, env: { ...GIT_ENV, ...env } }).output()
  const dec = new TextDecoder()
  return { code: out.code, stdout: dec.decode(out.stdout), stderr: dec.decode(out.stderr) }
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await run(`git`, args, cwd)
  if (r.code !== 0) throw new Error(`git ${args.join(` `)}: ${r.stderr}`)
  return r.stdout.trim()
}

interface Repo {
  root: string
  work: string
  ship: (...args: string[]) => Promise<Result>
  /** `ship` run from `cwd` with `extra` env on top of the usual. */
  shipIn: (cwd: string, extra: Record<string, string>, ...args: string[]) => Promise<Result>
  calls: () => Promise<string[]>
  write: (path: string, text: string) => Promise<void>
}

/**
 * A temp clone on branch `feat/x` with tracked `a.txt` and `b.txt`, a local bare `origin`, and the
 * fake `gh`. `prUrl` pre-fills an existing PR in `prState`. Every `ship` call gets `TMPDIR` inside
 * the temp root, so a log ship.sh keeps on failure is removed with it. Removed after `body`.
 */
async function withRepo(
  body: (r: Repo) => Promise<void>,
  prUrl = ``,
  prState = `OPEN`,
): Promise<void> {
  const root = await Deno.realPath(await Deno.makeTempDir({ prefix: `ship-test-` }))
  try {
    const work = join(root, `work`)
    await Deno.mkdir(join(root, `bin`))
    await Deno.mkdir(join(root, `gh`))
    await Deno.writeTextFile(join(root, `bin`, `gh`), FAKE_GH, { mode: 0o755 })
    await Deno.writeTextFile(join(root, `bin`, `fake-sleep`), FAKE_SLEEP, { mode: 0o755 })
    await Deno.mkdir(join(root, `tmp`))
    await Deno.writeTextFile(join(root, `gh`, `pr-url`), prUrl)
    await Deno.writeTextFile(join(root, `gh`, `pr-state`), prState)
    await Deno.writeTextFile(join(root, `gh`, `pr-head`), `feat/x`)
    await Deno.writeTextFile(join(root, `gh`, `pr-number`), `1`)
    await Deno.writeTextFile(join(root, `gh`, `pr-sha`), `0000000000000000000000000000000000000000`)
    await Deno.writeTextFile(join(root, `gh`, `pr-title`), `feat: x`)
    await git(root, `init`, `-q`, `--bare`, `-b`, `main`, `remote.git`)
    await git(root, `init`, `-q`, `-b`, `main`, `work`)
    await git(work, `config`, `user.name`, `Test`)
    await git(work, `config`, `user.email`, `test@example.com`)
    await git(work, `remote`, `add`, `origin`, join(root, `remote.git`))
    const write = (path: string, text: string) => Deno.writeTextFile(join(work, path), text)
    await write(`a.txt`, `a\n`)
    await write(`b.txt`, `b\n`)
    await git(work, `add`, `.`)
    await git(work, `commit`, `-q`, `-m`, `init`)
    await git(work, `push`, `-q`, `origin`, `main`)
    await git(work, `checkout`, `-q`, `-b`, `feat/x`)
    const env = {
      PATH: `${join(root, `bin`)}:${Deno.env.get(`PATH`)}`,
      FAKE_GH_DIR: join(root, `gh`),
      TMPDIR: join(root, `tmp`),
      SHIP_SLEEP: join(root, `bin`, `fake-sleep`),
      // heavy.sh's slots live in the test's root, never in the machine's ~/.cache, and a test
      // runner started inside a slot does not make every push here skip the slot.
      HEAVY_LOCK_DIR: join(root, `slots`),
      HEAVY_SLOT: ``,
      HEAVY_SLOTS: ``,
    }
    await body({
      root,
      work,
      write,
      ship: (...args) => run(`bash`, [SCRIPT, ...args], work, env),
      shipIn: (cwd, extra, ...args) => run(`bash`, [SCRIPT, ...args], cwd, { ...env, ...extra }),
      calls: async () => {
        const text = await Deno.readTextFile(join(root, `gh`, `calls`)).catch(() => ``)
        return text.split(`\n`).filter(Boolean)
      },
    })
  } finally {
    await Deno.remove(root, { recursive: true })
  }
}

/** The files the branch's commits changed against `main`, and how many commits it has. */
async function branchChanges(work: string): Promise<{ files: string[]; commits: number }> {
  const files = (await git(work, `diff`, `--name-only`, `main..HEAD`)).split(`\n`).filter(Boolean)
  const commits = Number(await git(work, `rev-list`, `--count`, `main..HEAD`))
  return { files, commits }
}

async function hook(work: string, script: string): Promise<void> {
  await Deno.writeTextFile(join(work, `.git`, `hooks`, `pre-push`), `#!/bin/sh\n${script}`, {
    mode: 0o755,
  })
}

async function shipCheck(dir: string, log: string, script: string): Promise<Result> {
  return await run(`bash`, [SCRIPT, `check`, log, `bash`, `-c`, script], dir)
}

Deno.test(`check prints exit 0 and the summary lines, with no added NO_COLOR, on success`, async () => {
  const dir = await Deno.makeTempDir({ prefix: `ship-check-` })
  try {
    const log = join(dir, `nested`, `check.log`)
    const r = await run(
      `env`,
      [
        `-u`,
        `NO_COLOR`,
        `bash`,
        SCRIPT,
        `check`,
        log,
        `bash`,
        `-c`,
        `echo noise; echo one; echo two; echo "summary NO_COLOR=\${NO_COLOR-unset}"`,
      ],
      dir,
    )
    assertEquals(r.code, 0)
    assertEquals(r.stdout, `exit 0\none\ntwo\nsummary NO_COLOR=unset\nlog: ${log}\n`)
    assertStringIncludes(await Deno.readTextFile(log), `noise`)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test(`check prints the failing line count and the log's tail, keeping the exit code`, async () => {
  const dir = await Deno.makeTempDir({ prefix: `ship-check-` })
  try {
    const log = join(dir, `check.log`)
    const r = await shipCheck(
      dir,
      log,
      `echo noise; echo "FAIL one"; echo noise; echo "error: two" >&2; echo noise; exit 3`,
    )
    assertEquals(r.code, 3)
    assertEquals(
      r.stdout,
      `exit 3\nfailing lines: 2\nlast 40 lines:\nnoise\nFAIL one\nnoise\nerror: two\nnoise\n` +
        `log: ${log}\n`,
    )
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test(`check shows the closing summary, not errors that passing tests logged early`, async () => {
  const dir = await Deno.makeTempDir({ prefix: `ship-check-` })
  try {
    const log = join(dir, `check.log`)
    const r = await shipCheck(
      dir,
      log,
      `for i in $(seq 100); do echo "error: logged by a passing test $i"; done
       for i in $(seq 50); do echo "ok $i"; done
       echo "FAIL real test"; echo "Push refused: check is red in: test."; exit 1`,
    )
    assertEquals(r.code, 1)
    assertStringIncludes(r.stdout, `exit 1\nfailing lines: 101\nlast 40 lines:\n`)
    assertStringIncludes(r.stdout, `\nFAIL real test\nPush refused: check is red in: test.\n`)
    assert(!r.stdout.includes(`logged by a passing test`), r.stdout)
    assert(r.stdout.endsWith(`\nlog: ${log}\n`), r.stdout)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test(`check adds the first 20 failing lines when none is in the log's tail`, async () => {
  const dir = await Deno.makeTempDir({ prefix: `ship-check-` })
  try {
    const log = join(dir, `check.log`)
    const r = await shipCheck(
      dir,
      log,
      `for i in $(seq 30); do echo "error: early $i"; done
       for i in $(seq 50); do echo "ok $i"; done; exit 1`,
    )
    assertEquals(r.code, 1)
    const lines = r.stdout.split(`\n`)
    assertEquals(lines.slice(0, 3), [`exit 1`, `failing lines: 30`, `last 40 lines:`])
    assertEquals(lines.slice(3, 43), Array.from({ length: 40 }, (_, i) => `ok ${i + 11}`))
    assertEquals(lines[43], `first failing lines:`)
    assertEquals(
      lines.slice(44, 64),
      Array.from({ length: 20 }, (_, i) => `${i + 1}:error: early ${i + 1}`),
    )
    assertEquals(lines.slice(64), [`log: ${log}`, ``])
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test(`check writes its log without colour codes`, async () => {
  const dir = await Deno.makeTempDir({ prefix: `ship-check-` })
  try {
    const log = join(dir, `check.log`)
    const r = await shipCheck(
      dir,
      log,
      `printf '\\033[31mFAIL\\033[0m one\\n\\033[?25lok\\n'; exit 1`,
    )
    assertEquals(r.code, 1)
    const text = await Deno.readTextFile(log)
    assertEquals(text, `FAIL one\nok\n`)
    assert(!text.includes(`\x1b[`), text)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test(`check prints the last 40 lines when a failure matches no pattern`, async () => {
  const dir = await Deno.makeTempDir({ prefix: `ship-check-` })
  try {
    const r = await shipCheck(
      dir,
      join(dir, `c.log`),
      `for i in $(seq 1 50); do echo "l$i"; done; exit 1`,
    )
    assertEquals(r.code, 1)
    const lines = r.stdout.split(`\n`)
    assert(lines.includes(`l11`) && lines.includes(`l50`), r.stdout)
    assert(!lines.includes(`l10`), r.stdout)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test(`pr commits modified tracked files only and names untracked ones`, async () => {
  await withRepo(async ({ work, ship, write }) => {
    await write(`a.txt`, `changed\n`)
    await write(`new.txt`, `new\n`)
    const r = await ship(`pr`, `feat: x`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assertStringIncludes(r.stdout, `untracked, not committed: 1\nnew.txt\n`)
    assertStringIncludes(r.stdout, `ship.sh pr "<subject>" <path>`)
    assertEquals(await branchChanges(work), { files: [`a.txt`], commits: 1 })
    assertEquals(await git(work, `status`, `--porcelain`), `?? new.txt`)
  })
})

Deno.test(`pr refuses to commit during a merge with unresolved conflicts`, async () => {
  await withRepo(async ({ work, ship, write, calls }) => {
    await write(`a.txt`, `branch\n`)
    await git(work, `commit`, `-qam`, `branch`)
    await git(work, `checkout`, `-q`, `main`)
    await write(`a.txt`, `main\n`)
    await git(work, `commit`, `-qam`, `main`)
    await git(work, `checkout`, `-q`, `feat/x`)
    await run(`git`, [`merge`, `-q`, `main`], work)
    const head = await git(work, `rev-parse`, `HEAD`)
    const r = await ship(`pr`, `feat: x`)
    assertEquals(r.code, 1, r.stdout + r.stderr)
    assertStringIncludes(r.stderr, `unresolved merge conflicts, nothing committed:\na.txt\n`)
    assertEquals(await git(work, `rev-parse`, `HEAD`), head)
    assertEquals(await calls(), [])
  })
})

Deno.test(`pr with explicit paths commits only those paths`, async () => {
  await withRepo(async ({ work, ship, write }) => {
    await write(`a.txt`, `changed\n`)
    await write(`b.txt`, `changed\n`)
    const r = await ship(`pr`, `feat: x`, `b.txt`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assertEquals(await branchChanges(work), { files: [`b.txt`], commits: 1 })
    assertEquals(await git(work, `status`, `--porcelain`), `M a.txt`)
  })
})

Deno.test(`pr run twice makes one commit and still prints the PR URL`, async () => {
  await withRepo(async ({ work, ship, write }) => {
    await write(`a.txt`, `changed\n`)
    assertEquals((await ship(`pr`, `feat: x`)).code, 0)
    const r = await ship(`pr`, `feat: x`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assertEquals(r.stdout, `nothing to commit\npushed feat/x\nPR: ${URL_1}\n`)
    assertEquals((await branchChanges(work)).commits, 1)
  })
})

Deno.test(`pr creates a WIP PR whose body starts with the agent marker`, async () => {
  await withRepo(async ({ root, work, ship, write, calls }) => {
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `feat: x`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    const sha = await git(work, `rev-parse`, `--short`, `HEAD`)
    assertEquals(r.stdout, `committed ${sha} feat: x\npushed feat/x\nPR: ${URL_1}\n`)
    assertEquals(
      await git(join(root, `remote.git`), `rev-parse`, `feat/x`),
      await git(work, `rev-parse`, `HEAD`),
    )
    const create = (await calls()).filter(isCreate)
    assertEquals(create.length, 1)
    assert(
      create[0].startsWith(
        `api repos/{owner}/{repo}/pulls -f head=feat/x -f base=trunk -f title=[WIP] feat: x -F body=@`,
      ),
      create[0],
    )
    const body = await Deno.readTextFile(join(root, `gh`, `body`))
    assertEquals(body.split(`\n`)[0], `<!-- agent -->`)
  })
})

Deno.test(`pr with an existing PR prints its URL and creates none`, async () => {
  const existing = `https://github.com/example/repo/pull/7`
  await withRepo(async ({ ship, write, calls }) => {
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `feat: x`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assertStringIncludes(r.stdout, `PR: ${existing}\n`)
    assert(!(await calls()).some(isCreate))
  }, existing)
})

for (const state of [`MERGED`, `CLOSED`]) {
  Deno.test(`pr whose only PR is ${state} creates a new one and prints its URL`, async () => {
    const old = `https://github.com/example/repo/pull/7`
    await withRepo(
      async ({ ship, write, calls }) => {
        await write(`a.txt`, `changed\n`)
        const r = await ship(`pr`, `feat: x`)
        assertEquals(r.code, 0, r.stdout + r.stderr)
        assertStringIncludes(r.stdout, `PR: ${URL_1}\n`)
        assert(!r.stdout.includes(old), r.stdout)
        assertEquals((await calls()).filter(isCreate).length, 1)
      },
      old,
      state,
    )
  })
}

const PUT_BACK =
  `put [WIP] back on the PR title: remove it once the reviewer gate passes on the new head`
const isPatch = (call: string) => call.includes(` -X PATCH `)
const prFile = (root: string, name: string) => Deno.readTextFile(join(root, `gh`, name))

/** Commits a Woodpecker file that checks the title for `[WIP]`, unless `wip` is false. */
async function withWoodpecker(work: string, wip: boolean) {
  if (!wip) return
  await Deno.mkdir(join(work, `.woodpecker`))
  await Deno.writeTextFile(join(work, `.woodpecker`, `ci.yaml`), `when: "[WIP]"\n`)
  await git(work, `add`, `.`)
  await git(work, `commit`, `-q`, `-m`, `ci`)
}

Deno.test(`pr puts [WIP] back on the title before it pushes to an open PR that lost it`, async () => {
  await withRepo(async ({ root, work, ship, write, calls }) => {
    await withWoodpecker(work, true)
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `fix: y`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assertStringIncludes(r.stdout, `${PUT_BACK}\npushed feat/x\n`)
    const patches = (await calls()).filter(isPatch)
    assertEquals(patches, [`api repos/{owner}/{repo}/pulls/1 -X PATCH -f title=[WIP] feat: x`])
    assertEquals((await prFile(root, `pr-title`)).trim(), `[WIP] feat: x`)
    // At PATCH time the remote branch did not exist yet: the title changed before the push.
    assertEquals((await prFile(root, `patch-remote-sha`)).trim(), `none`)
    assertEquals(
      await git(join(root, `remote.git`), `rev-parse`, `feat/x`),
      await git(work, `rev-parse`, `HEAD`),
    )
  }, URL_1)
})

Deno.test(`pr leaves a title that has [WIP] alone`, async () => {
  await withRepo(async ({ root, work, ship, write, calls }) => {
    await withWoodpecker(work, true)
    await Deno.writeTextFile(join(root, `gh`, `pr-title`), `[WIP] feat: x`)
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `fix: y`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assertEquals((await calls()).filter(isPatch), [])
  }, URL_1)
})

Deno.test(`pr leaves the title alone when the PR already has the local head`, async () => {
  await withRepo(async ({ root, work, ship, calls }) => {
    await withWoodpecker(work, true)
    await Deno.writeTextFile(join(root, `gh`, `pr-sha`), await git(work, `rev-parse`, `HEAD`))
    const r = await ship(`pr`, `fix: y`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assertStringIncludes(r.stdout, `nothing to commit`)
    assertEquals((await calls()).filter(isPatch), [])
  }, URL_1)
})

Deno.test(`pr without an open PR makes no title edit and creates the PR`, async () => {
  await withRepo(async ({ work, ship, write, calls }) => {
    await withWoodpecker(work, true)
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `fix: y`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assertStringIncludes(r.stdout, `PR: ${URL_1}\n`)
    assertEquals((await calls()).filter(isPatch), [])
    assertEquals((await calls()).filter(isCreate).length, 1)
  })
})

Deno.test(`pr in a repository without the [WIP] check makes no extra gh call`, async () => {
  await withRepo(async ({ work, ship, write, calls }) => {
    await withWoodpecker(work, false)
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `fix: y`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assertEquals(await calls(), [
      `api repos/{owner}/{repo}/pulls?head={owner}:feat/x&state=open --jq .[0].html_url // empty`,
    ])
  }, URL_1)
})

Deno.test(`pr warns on stderr and still pushes when the title edit fails`, async () => {
  await withRepo(async ({ root, work, ship, write }) => {
    await withWoodpecker(work, true)
    await Deno.writeTextFile(join(root, `gh`, `patch-fails`), ``)
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `fix: y`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assertStringIncludes(r.stderr, `warning: could not put [WIP] back on the PR title`)
    assertEquals(
      await git(join(root, `remote.git`), `rev-parse`, `feat/x`),
      await git(work, `rev-parse`, `HEAD`),
    )
  }, URL_1)
})

Deno.test(`pr warns on stderr and still pushes when the PR lookup fails`, async () => {
  await withRepo(async ({ root, work, ship, write, calls }) => {
    await withWoodpecker(work, true)
    // Only the first call, the lookup before the push, gets the 404.
    await Deno.writeTextFile(join(root, `gh`, `not-found`), `1`)
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `fix: y`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assertStringIncludes(r.stderr, `warning: could not look up the PR title, pushing as is`)
    assertStringIncludes(r.stdout, `PR: ${URL_1}\n`)
    assertEquals((await calls()).filter(isPatch), [])
  }, URL_1)
})

Deno.test(`pr never sleeps on a rate limit in the lookup before the push`, async () => {
  await withRepo(async ({ root, work, ship, write }) => {
    await withWoodpecker(work, true)
    // Only the first call, the lookup before the push, is rate limited.
    await Deno.writeTextFile(join(root, `gh`, `rate-limited`), `1`)
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `fix: y`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assertStringIncludes(r.stderr, `warning: could not look up the PR title, pushing as is`)
    assertStringIncludes(r.stdout, `PR: ${URL_1}\n`)
    await assertRejects(() => Deno.stat(join(root, `gh`, `sleeps`)), Deno.errors.NotFound)
  }, URL_1)
})

Deno.test(`pr stops with the log's tail and no gh call when the pre-push hook fails`, async () => {
  await withRepo(async ({ root, work, ship, write, calls }) => {
    await hook(work, `echo noise; echo "FAIL: check broke"; exit 1\n`)
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `feat: x`)
    assert(r.code !== 0)
    assertStringIncludes(r.stdout, `exit 1\n`)
    assertStringIncludes(r.stdout, `FAIL: check broke`)
    // The kept push log lands in the test's TMPDIR, never in the machine's /tmp.
    assertStringIncludes(r.stdout, `log: ${join(root, `tmp`)}/`)
    assert(!r.stdout.includes(`pushed`), r.stdout)
    assertEquals(await calls(), [])
  })
})

Deno.test(`pr prints and logs a long coloured hook failure without colour codes`, async () => {
  await withRepo(async ({ work, ship, write, calls }) => {
    // 5000 matching lines, so the output shows only the log's tail, never all of them.
    await hook(
      work,
      `for i in $(seq 5000); do printf '\\033[31mFAIL\\033[0m: noisy\\n'; done\nexit 1\n`,
    )
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `feat: x`)
    assertEquals(r.code, 1, r.stdout + r.stderr)
    // 5000 hook lines plus git's own "error: failed to push some refs".
    assertStringIncludes(r.stdout, `failing lines: 5001\nlast 40 lines:\n`)
    const noisy = r.stdout.split(`\n`).filter((l) => l.endsWith(`FAIL: noisy`))
    assert(noisy.length > 0 && noisy.length < 40, r.stdout)
    assert(noisy.every((l) => l === `FAIL: noisy`), `the tail has no line numbers`)
    assert(!r.stdout.includes(`\x1b`), r.stdout)
    assert(r.stdout.endsWith(`\n`) && r.stdout.includes(`\nlog: `), r.stdout)
    const log = await Deno.readTextFile(r.stdout.match(/log: (.*)/)![1])
    assertStringIncludes(log, `\nFAIL: noisy\n`)
    assert(!log.includes(`\x1b[`), `the push log keeps colour codes`)
    assertEquals(await calls(), [])
  })
})

Deno.test(`pr shows the hook's closing summary after many early error lines`, async () => {
  await withRepo(async ({ work, ship, write, calls }) => {
    await hook(
      work,
      `for i in $(seq 100); do echo "error: noise $i"; done
echo "Push refused: check is red in: test."
exit 1
`,
    )
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `feat: x`)
    assertEquals(r.code, 1, r.stdout + r.stderr)
    assertStringIncludes(r.stdout, `\nPush refused: check is red in: test.\n`)
    // git's own "error: failed to push some refs" puts a match in the tail: no early-match block.
    assert(!r.stdout.includes(`first failing lines:`), r.stdout)
    assert(!r.stdout.includes(`error: noise 1\n`), r.stdout)
    assertEquals(await calls(), [])
  })
})

Deno.test(`pr waits out a GitHub rate limit, then opens the PR`, async () => {
  await withRepo(async ({ root, ship, write, calls }) => {
    // The PR lookup fails twice, then every call succeeds.
    await Deno.writeTextFile(join(root, `gh`, `rate-limited`), `2`)
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `feat: x`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assert(r.stdout.endsWith(`pushed feat/x\nPR: ${URL_1}\n`), r.stdout)
    assertEquals(r.stderr.match(/GitHub rate limit exceeded; retrying in \d+s/g)?.length, 2)
    // Each wait runs until the reset the fake reports, 30 seconds ahead, plus one.
    const sleeps = (await Deno.readTextFile(join(root, `gh`, `sleeps`))).trim().split(`\n`)
    assertEquals(sleeps.length, 2)
    for (const s of sleeps) assert(Number(s) >= 29 && Number(s) <= 31, s)
    assertEquals((await calls()).filter(isCreate).length, 1)
  })
})

Deno.test(`pr stops with a clear message once rate limits outlast the wait cap`, async () => {
  await withRepo(async ({ root, work, shipIn, write }) => {
    await Deno.writeTextFile(join(root, `gh`, `rate-limited`), `100`)
    await write(`a.txt`, `changed\n`)
    const r = await shipIn(work, { SHIP_RATE_LIMIT_MAX_WAIT: `45` }, `pr`, `feat: x`)
    assertEquals(r.code, 1, r.stdout + r.stderr)
    assertStringIncludes(r.stdout, `pushed feat/x\n`)
    assertStringIncludes(r.stderr, `API rate limit exceeded`)
    assertStringIncludes(r.stderr, `pushed feat/x, but opening its PR failed; rerun ship.sh pr`)
    // The 45 seconds are spread over all calls of the run, never waited again per call.
    const sleeps = (await Deno.readTextFile(join(root, `gh`, `sleeps`))).trim().split(`\n`)
    assertEquals(sleeps.reduce((sum, s) => sum + Number(s), 0), 45)
  })
})

Deno.test(`pr waits 60 seconds on a secondary rate limit while core has requests left`, async () => {
  await withRepo(async ({ root, ship, write }) => {
    await Deno.writeTextFile(join(root, `gh`, `rate-limited`), `1`)
    await Deno.writeTextFile(join(root, `gh`, `core-remaining`), `4999`)
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `feat: x`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assert(r.stdout.endsWith(`PR: ${URL_1}\n`), r.stdout)
    assertEquals(await Deno.readTextFile(join(root, `gh`, `sleeps`)), `60\n`)
  })
})

Deno.test(`pr does not retry a GitHub error that is not a rate limit`, async () => {
  await withRepo(async ({ root, ship, write }) => {
    // The PR lookup answers 404 once; ship.sh goes on to create the PR without waiting.
    await Deno.writeTextFile(join(root, `gh`, `not-found`), `1`)
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `feat: x`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assertStringIncludes(r.stderr, `Not Found (HTTP 404)`)
    assert(!r.stderr.includes(`retrying`), r.stderr)
    await assertRejects(() => Deno.stat(join(root, `gh`, `sleeps`)), Deno.errors.NotFound)
  })
})

Deno.test(`pr retries a GitHub 500 error twice and opens the PR (#546)`, async () => {
  await withRepo(async ({ root, ship, write, calls }) => {
    await Deno.writeTextFile(join(root, `gh`, `server-error`), `2`)
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `feat: x`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assert(r.stdout.endsWith(`pushed feat/x\nPR: ${URL_1}\n`), r.stdout)
    assertEquals(r.stderr.match(/GitHub server error \(HTTP 500\); retrying in \d+s/g)?.length, 2)
    const sleeps = (await Deno.readTextFile(join(root, `gh`, `sleeps`))).trim().split(`\n`)
    assertEquals(sleeps, [`2`, `4`])
    assertEquals((await calls()).filter(isCreate).length, 1)
  })
})

Deno.test(`pr stops with the status code after three GitHub server errors (#546)`, async () => {
  await withRepo(async ({ root, ship, write, calls }) => {
    await Deno.writeTextFile(join(root, `gh`, `server-error`), `3`)
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `feat: x`)
    assertEquals(r.code, 1, r.stdout + r.stderr)
    assertStringIncludes(r.stdout, `pushed feat/x\n`)
    assertStringIncludes(r.stderr, `HTTP 500`)
    assertStringIncludes(r.stderr, `Internal Server Error`)
    assertStringIncludes(r.stderr, `pushed feat/x, but opening its PR failed; rerun ship.sh pr`)
    const sleeps = (await Deno.readTextFile(join(root, `gh`, `sleeps`))).trim().split(`\n`)
    assertEquals(sleeps, [`2`, `4`])
    assertEquals((await calls()).length, 3)
  })
})

Deno.test(`pr retries when gh cannot parse a GitHub response (#546)`, async () => {
  await withRepo(async ({ root, ship, write, calls }) => {
    await Deno.writeTextFile(join(root, `gh`, `server-error`), `2`)
    await Deno.writeTextFile(
      join(root, `gh`, `server-error-msg`),
      `unexpected end of JSON input\n`,
    )
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `feat: x`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assert(r.stdout.endsWith(`pushed feat/x\nPR: ${URL_1}\n`), r.stdout)
    assertEquals(
      r.stderr.match(/GitHub server error \(unparseable response\); retrying in \d+s/g)?.length,
      2,
    )
    const sleeps = (await Deno.readTextFile(join(root, `gh`, `sleeps`))).trim().split(`\n`)
    assertEquals(sleeps, [`2`, `4`])
    assertEquals((await calls()).filter(isCreate).length, 1)
  })
})

Deno.test(`pr stops with gh's message after three unparseable GitHub responses (#546)`, async () => {
  await withRepo(async ({ root, ship, write, calls }) => {
    await Deno.writeTextFile(join(root, `gh`, `server-error`), `3`)
    await Deno.writeTextFile(
      join(root, `gh`, `server-error-msg`),
      `unexpected end of JSON input\n`,
    )
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `feat: x`)
    assertEquals(r.code, 1, r.stdout + r.stderr)
    assertStringIncludes(r.stderr, `GitHub server error`)
    assertStringIncludes(r.stderr, `unexpected end of JSON input`)
    assertStringIncludes(r.stderr, `pushed feat/x, but opening its PR failed; rerun ship.sh pr`)
    assertEquals((await calls()).length, 3)
  })
})

Deno.test(`pr retries a 5xx error while creating the PR (#546)`, async () => {
  await withRepo(async ({ root, ship, write, calls }) => {
    await Deno.writeTextFile(join(root, `gh`, `server-error`), `2`)
    await Deno.writeTextFile(join(root, `gh`, `server-error-on`), `repos/{owner}/{repo}/pulls`)
    await Deno.writeTextFile(join(root, `gh`, `server-error-msg`), `gh: Bad Gateway (HTTP 502)\n`)
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `feat: x`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    assert(r.stdout.endsWith(`pushed feat/x\nPR: ${URL_1}\n`), r.stdout)
    assertEquals(r.stderr.match(/GitHub server error \(HTTP 502\); retrying in \d+s/g)?.length, 2)
    assertEquals((await calls()).filter(isCreate).length, 3)
  })
})

Deno.test(`pr warns and still commits and pushes when the hook install fails`, async () => {
  await withRepo(async ({ root, work, ship, write, calls }) => {
    await write(`deno.jsonc`, JSON.stringify({ tasks: { "hooks:install": `echo broke; exit 3` } }))
    await git(work, `add`, `.`)
    await git(work, `commit`, `-qm`, `hooks`)
    await write(`a.txt`, `changed\n`)
    const r = await ship(`pr`, `feat: x`)
    assertEquals(r.code, 0, r.stdout + r.stderr)
    const log = r.stdout.match(/^warning: deno task hooks:install failed \(exit 3\).*; log: (.*)$/m)
    assert(log, r.stdout)
    assertStringIncludes(await Deno.readTextFile(log[1]), `broke`)
    assertStringIncludes(r.stdout, `pushed feat/x\nPR: ${URL_1}\n`)
    assertEquals(
      await git(join(root, `remote.git`), `rev-parse`, `feat/x`),
      await git(work, `rev-parse`, `HEAD`),
    )
    assertEquals((await calls()).filter(isCreate).length, 1)
  })
})

Deno.test(`pr in a new worktree installs the repository's hook and refuses a red check`, async () => {
  await withRepo(async ({ root, work, shipIn, write, calls }) => {
    await write(
      `deno.jsonc`,
      JSON.stringify({
        tasks: {
          "check": `echo "FAIL: check is red" && exit 1`,
          "hooks:install": `git config core.hooksPath .githooks`,
        },
      }),
    )
    await Deno.mkdir(join(work, `.githooks`))
    await Deno.writeTextFile(join(work, `.githooks`, `pre-push`), `#!/bin/sh\ndeno task check\n`, {
      mode: 0o755,
    })
    await git(work, `add`, `.`)
    await git(work, `commit`, `-qm`, `hooks`)
    // The git-flow skill's command: a linked worktree on a new branch, with no hook set up.
    const wt = join(root, `wt`)
    await git(work, `worktree`, `add`, `-q`, `-b`, `feat/y`, wt)
    await Deno.writeTextFile(join(wt, `a.txt`), `changed\n`)
    const r = await shipIn(wt, {}, `pr`, `feat: y`)
    assertEquals(r.code, 1, r.stdout + r.stderr)
    assertStringIncludes(r.stdout, `installed hooks (deno task hooks:install)\n`)
    assertStringIncludes(r.stdout, `FAIL: check is red`)
    assert(!r.stdout.includes(`pushed`), r.stdout)
    assertEquals(
      (await run(`git`, [`ls-remote`, join(root, `remote.git`), `feat/y`], root)).stdout,
      ``,
    )
    assertEquals(await calls(), [])
  })
})

Deno.test(`pr pushes with CI=true, no added NO_COLOR, and a throwaway DENO_DIR`, async () => {
  await withRepo(async ({ root, work, ship, write }) => {
    const seen = join(root, `seen`)
    await hook(
      work,
      `[ -d "$DENO_DIR" ] && echo "$CI $DENO_DIR \${NO_COLOR-unset}" >"${seen}"\n`,
    )
    await write(`a.txt`, `changed\n`)
    assertEquals((await ship(`pr`, `feat: x`)).code, 0)
    const [ci, denoDir, noColor] = (await Deno.readTextFile(seen)).trim().split(` `)
    assertEquals(ci, `true`)
    // The hook sees the caller's NO_COLOR, if any; ship.sh adds none (Seed's tests need colour).
    assertEquals(noColor, Deno.env.get(`NO_COLOR`) ?? `unset`)
    await assertRejects(() => Deno.stat(denoDir), Deno.errors.NotFound)
  })
})

Deno.test(`pr runs a push with a pre-push hook in a heavy slot`, async () => {
  await withRepo(async ({ root, work, ship, write }) => {
    const seen = join(root, `seen`)
    // Through core.hooksPath, as Seed installs its hooks, so a fixed .git/hooks lookup fails here.
    const hooks = join(work, `githooks`)
    await Deno.mkdir(hooks)
    await git(work, `config`, `core.hooksPath`, hooks)
    await Deno.writeTextFile(
      join(hooks, `pre-push`),
      `#!/bin/sh\necho "$HEAVY_SLOT" >"${seen}"\n`,
      {
        mode: 0o755,
      },
    )
    await write(`a.txt`, `changed\n`)
    assertEquals((await ship(`pr`, `feat: x`)).code, 0)
    assertEquals((await Deno.readTextFile(seen)).trim(), `1`)
  })
})

/**
 * Holds slot 1 of a single heavy.sh slot in `root/slots` until `release` (or `kill`); resolves
 * once the holder runs, and fails after 30 s.
 */
async function holdSlot(root: string): Promise<{ release: () => Promise<void>; kill: () => void }> {
  const fifo = join(root, `release`)
  const started = join(root, `started`)
  await run(`mkfifo`, [fifo], root)
  const holder = new Deno.Command(HEAVY, {
    args: [`sh`, `-c`, `touch "$1"; exec cat "$2" >/dev/null`, `sh`, started, fifo],
    env: { HEAVY_LOCK_DIR: join(root, `slots`), HEAVY_SLOT: ``, HEAVY_SLOTS: `1` },
    stdout: `null`,
    stderr: `null`,
  }).spawn()
  const kill = () => {
    try {
      holder.kill(`SIGKILL`)
    } catch { /* already ended */ }
  }
  for (let i = 0; i < 600 && !(await exists(started)); i++) await delay(50)
  if (!(await exists(started))) {
    kill()
    await holder.status
    throw new Error(`holder never took the slot`)
  }
  return {
    release: async () => {
      await Deno.writeTextFile(fifo, ``)
      await holder.status
    },
    kill,
  }
}

Deno.test(`pr without a pre-push hook pushes at once while every heavy slot is held`, async () => {
  await withRepo(async ({ root, work, shipIn, write }) => {
    const holder = await holdSlot(root)
    try {
      await write(`a.txt`, `changed\n`)
      const r = await shipIn(work, { HEAVY_SLOTS: `1`, HEAVY_MAX_WAIT: `1` }, `pr`, `feat: x`)
      assertEquals(r.code, 0, r.stdout + r.stderr)
      assertStringIncludes(r.stdout, `pushed feat/x`)
    } finally {
      holder.kill()
    }
  })
})

Deno.test(`pr prints heavy.sh's waiting line while a hooked push waits for a slot`, async () => {
  await withRepo(async ({ root, work, write }) => {
    await hook(work, `exit 0\n`)
    const holder = await holdSlot(root)
    try {
      await write(`a.txt`, `changed\n`)
      const child = new Deno.Command(`bash`, {
        args: [SCRIPT, `pr`, `feat: x`],
        cwd: work,
        env: {
          ...GIT_ENV,
          PATH: `${join(root, `bin`)}:${Deno.env.get(`PATH`)}`,
          FAKE_GH_DIR: join(root, `gh`),
          TMPDIR: join(root, `tmp`),
          HEAVY_LOCK_DIR: join(root, `slots`),
          HEAVY_SLOT: ``,
          HEAVY_SLOTS: `1`,
          HEAVY_POLL: `0.1`,
          HEAVY_MAX_WAIT: `120`,
        },
        stdout: `piped`,
        stderr: `null`,
      }).spawn()
      const dec = new TextDecoder()
      let stdout = ``
      const reading = (async () => {
        for await (const chunk of child.stdout) stdout += dec.decode(chunk, { stream: true })
      })()
      let exited = false
      const status = child.status.then((s) => {
        exited = true
        return s
      })
      const want = `heavy: all 1 slots busy, waiting`
      for (let i = 0; i < 600 && !stdout.includes(want) && !exited; i++) await delay(50)
      assert(!exited, `ship.sh ended while the slot was held:\n${stdout}`)
      assertStringIncludes(stdout, want)
      await holder.release()
      const { code } = await status
      await reading
      assertEquals(code, 0, stdout)
      assertStringIncludes(stdout, `pushed feat/x`)
    } finally {
      holder.kill()
    }
  })
})

Deno.test(`bad arguments exit 2 with usage`, async () => {
  for (const args of [[], [`nope`], [`check`, `only.log`], [`pr`], [`pr`, ``]]) {
    const r = await run(`bash`, [SCRIPT, ...args], Deno.cwd())
    assertEquals(r.code, 2, args.join(` `))
    assertStringIncludes(r.stderr, `usage: ship.sh check`)
  }
})
