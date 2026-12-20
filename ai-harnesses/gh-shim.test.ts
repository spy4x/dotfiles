// Runs the harness-rules mod's gh shim through `sh` with a fake gitleaks and a fake gh on PATH.
// CI has neither tool, and the real gh must never post from a test. It lives outside the mod
// because `claude plugin test` loads every `*.test.ts` under a mod with its own kit only.
import { withGhShim } from "./settings/claude/mods/harness-rules/hooks/rules.ts"
import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { fromFileUrl } from "jsr:@std/path@^1.0.0"

/** The directory that holds the shim, as the hook puts it on PATH. */
const SHIM_DIR = fromFileUrl(new URL(`settings/claude/mods/harness-rules/bin`, import.meta.url))

/** Flags a scan whose input holds SECRETX; `GITLEAKS_EXIT` forces another exit code. */
const FAKE_GITLEAKS = `#!/bin/sh
echo call >> "$LOG_DIR/gitleaks.calls"
input=$(cat)
[ -n "$GITLEAKS_EXIT" ] && exit "$GITLEAKS_EXIT"
case $input in *SECRETX*) exit 1 ;; esac
exit 0
`

/**
 * Records its arguments, one per line, and its standard input; refuses to run nested. A head
 * lookup (`api repos/…/pulls/<n> --jq .head.sha`) prints FAKE_HEAD_SHA and `alias list` prints
 * FAKE_ALIASES, both logged to `gh.reads` instead.
 */
const FAKE_GH = `#!/bin/sh
case "$1 $2 $3 $4" in
  "api repos/"*"/pulls/"*" --jq .head.sha" | "alias list"*)
    echo "$*" >> "$LOG_DIR/gh.reads"
    [ "$1" = alias ] && { printf '%s\\n' "$FAKE_ALIASES"; exit 0; }
    [ -n "$FAKE_HEAD_SHA" ] || exit 1
    echo "$FAKE_HEAD_SHA"
    exit 0
    ;;
esac
case "$*" in
  *"--json isCrossRepository --jq .isCrossRepository")
    echo "$*" >> "$LOG_DIR/gh.reads"
    # Only PR 5 is known: a lookup of any other target fails, as one of a PR never named would.
    [ -n "$FAKE_CROSS" ] && [ "$3" = 5 ] || exit 1
    echo "$FAKE_CROSS"
    exit 0
    ;;
esac
[ -n "$FAKE_GH_DEPTH" ] && exit 99
export FAKE_GH_DEPTH=1
printf '%s\\n' "$@" > "$LOG_DIR/gh.args"
cat > "$LOG_DIR/gh.stdin"
`

interface Run {
  code: number
  stderr: string
  /** The fake gh's arguments, one per line; undefined when it never ran. */
  ghArgs?: string
  ghStdin?: string
  gitleaksCalls: number
}

interface Options {
  /** Leave the fake gitleaks off PATH. */
  noGitleaks?: boolean
  /** Leave the fake gh off PATH. */
  noGh?: boolean
  gitleaksExit?: number
  stdin?: string
  /** PATH entries before the rest, instead of the shim directory once. */
  front?: string[]
  /** The head commit the fake gh reports for any PR. */
  headSha?: string
  /** What the fake `gh alias list` prints. */
  aliases?: string
  /** What the fake gh reports as a PR's isCrossRepository: `true` or `false`. */
  cross?: string
}

/** Each test's own folder: `fakes/` for the two fakes, `tools/` for cat and xargs, its files. */
async function withDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await Deno.makeTempDir()
  try {
    await Deno.mkdir(`${dir}/fakes`)
    await Deno.mkdir(`${dir}/tools`)
    // Only cat and xargs beside the fakes, so this machine's own gh and gitleaks stay off PATH.
    for (const tool of [`cat`, `xargs`]) {
      await Deno.symlink(`/usr/bin/${tool}`, `${dir}/tools/${tool}`)
    }
    for (const [name, text] of [[`gitleaks`, FAKE_GITLEAKS], [`gh`, FAKE_GH]]) {
      await Deno.writeTextFile(`${dir}/fakes/${name}`, text, { mode: 0o755 })
    }
    await fn(dir)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

/** Runs `script` with `sh -c` in `dir`, PATH holding the shim, the fakes and cat. */
async function run(dir: string, script: string, options: Options = {}): Promise<Run> {
  const fakes = `${dir}/fakes`
  if (options.noGitleaks) await Deno.remove(`${fakes}/gitleaks`)
  if (options.noGh) await Deno.remove(`${fakes}/gh`)
  const path = [...(options.front ?? [SHIM_DIR]), fakes, `${dir}/tools`].join(`:`)
  const child = new Deno.Command(`/bin/sh`, {
    args: [`-c`, script],
    cwd: dir,
    clearEnv: true,
    env: {
      PATH: path,
      LOG_DIR: dir,
      T: dir,
      PR_IS_MINE_STATE: `${dir}/locks`,
      ...(options.headSha === undefined ? {} : { FAKE_HEAD_SHA: options.headSha }),
      ...(options.aliases === undefined ? {} : { FAKE_ALIASES: options.aliases }),
      ...(options.cross === undefined ? {} : { FAKE_CROSS: options.cross }),
      ...(options.gitleaksExit === undefined ? {} : { GITLEAKS_EXIT: `${options.gitleaksExit}` }),
    },
    stdin: `piped`,
    stdout: `null`,
    stderr: `piped`,
  }).spawn()
  const writer = child.stdin.getWriter()
  await writer.write(new TextEncoder().encode(options.stdin ?? ``))
  await writer.close()
  const done = await child.output()
  const read = (name: string) => Deno.readTextFile(`${dir}/${name}`).catch(() => undefined)
  const calls = await read(`gitleaks.calls`)
  return {
    code: done.code,
    stderr: new TextDecoder().decode(done.stderr),
    ghArgs: await read(`gh.args`),
    ghStdin: await read(`gh.stdin`),
    gitleaksCalls: calls === undefined ? 0 : calls.trim().split(`\n`).length,
  }
}

/** Writes the test's files: `.env` holds the secret, `t.txt` a title made of it. */
async function secrets(dir: string): Promise<void> {
  await Deno.writeTextFile(`${dir}/.env`, `TOKEN=SECRETX\n`)
  await Deno.writeTextFile(`${dir}/t.txt`, `SECRETX`)
}

/** Asserts the shim refused: a non-zero exit, and the fake gh never ran. */
function refused(result: Run, says: string): void {
  assertEquals(result.code === 0, false, `exit ${result.code}: ${result.stderr}`)
  assertEquals(result.ghArgs, undefined)
  assertStringIncludes(result.stderr, says)
}

const LEAK = `gitleaks found a secret in what this gh post would send`

for (
  const [name, command, stdin] of [
    [
      `a body file the command builds from .env`,
      `printf '<!-- agent -->\\n' > $T/b.md && cat $T/.env >> $T/b.md && gh issue comment 1 --body-file $T/b.md`,
    ],
    [
      `an inline body filled by $(cat .env)`,
      `gh issue comment 1 --body "<!-- agent --> $(cat $T/.env)"`,
    ],
    [`a title read from a file`, `gh pr edit 1 --title "$(cat $T/t.txt)"`],
    [`a title passed through xargs`, `echo SECRETX | xargs gh pr edit 1 -t`],
    [`a body read from standard input`, `gh issue comment 1 --body-file - < $T/.env`],
    [
      `a body piped into --body-file -`,
      `gh issue comment 1 --body-file -`,
      `<!-- agent -->\nSECRETX\n`,
    ],
  ]
) {
  Deno.test(`refuses ${name} when it holds a secret, through the hook's rewrite`, async () => {
    await withDir(async (dir) => {
      await secrets(dir)
      refused(await run(dir, withGhShim(command, SHIM_DIR), { stdin }), LEAK)
    })
  })
}

Deno.test(`reads body files named by -F, -F=, an attached -F and --body-file=`, async () => {
  await withDir(async (dir) => {
    await secrets(dir)
    for (const flag of [`-F .env`, `-F=.env`, `-F.env`, `--body-file=.env`]) {
      refused(await run(dir, `gh pr comment 1 ${flag}`), LEAK)
    }
  })
})

Deno.test(`passes a clean post to gh with the same arguments and standard input`, async () => {
  await withDir(async (dir) => {
    await Deno.writeTextFile(`${dir}/b.md`, `<!-- agent -->\nclean\n`)
    const plain = await run(dir, `gh issue comment 1 --body "two  spaces" -F b.md`)
    assertEquals(plain.code, 0, plain.stderr)
    assertEquals(plain.ghArgs, `issue\ncomment\n1\n--body\ntwo  spaces\n-F\nb.md\n`)
    assertEquals(plain.gitleaksCalls, 1)
  })
  await withDir(async (dir) => {
    const body = `<!-- agent -->\nclean\n\n`
    const piped = await run(dir, `gh pr comment 1 --body-file -`, { stdin: body })
    assertEquals(piped.code, 0, piped.stderr)
    assertEquals(piped.ghStdin, body)
  })
})

Deno.test(`passes other nouns and read-only verbs to gh untouched, without a scan`, async () => {
  await withDir(async (dir) => {
    for (
      const command of [`gh pr view 1`, `gh api repos/a/b -f body=SECRETX`, `gh -R a/b issue list`]
    ) {
      const result = await run(dir, command, { stdin: `kept` })
      assertEquals(result.code, 0, result.stderr)
      assertEquals(result.ghArgs, command.slice(3).split(` `).join(`\n`) + `\n`)
      assertEquals(result.ghStdin, `kept`)
    }
    assertEquals((await run(dir, `true`)).gitleaksCalls, 0)
  })
})

Deno.test(`scans a post whose noun follows global repo flags`, async () => {
  await withDir(async (dir) => {
    for (const repo of [`-R a/b`, `--repo a/b`, `--repo=a/b`, `-Ra/b`]) {
      refused(await run(dir, `gh ${repo} issue comment 1 -b SECRETX`), LEAK)
    }
  })
})

Deno.test(`refuses a post when gitleaks is missing or fails`, async () => {
  await withDir(async (dir) => {
    refused(await run(dir, `gh pr comment 1 -b x`, { gitleaksExit: 2 }), `check failed (exit 2`)
  })
  await withDir(async (dir) => {
    refused(await run(dir, `gh pr comment 1 -b x`, { noGitleaks: true }), `check failed (exit 127`)
  })
})

Deno.test(`refuses a post whose body file it cannot read`, async () => {
  await withDir(async (dir) => {
    refused(await run(dir, `gh pr comment 1 --body-file missing.md`), `cannot read the body file`)
  })
})

Deno.test(`finds the real gh when the shim's directory is on PATH twice`, async () => {
  await withDir(async (dir) => {
    const result = await run(dir, `gh pr comment 1 -b x`, { front: [SHIM_DIR, SHIM_DIR] })
    assertEquals(result.code, 0, result.stderr)
    assertEquals(result.ghArgs, `pr\ncomment\n1\n-b\nx\n`)
  })
})

Deno.test(`exits 127 when no real gh is on PATH`, async () => {
  await withDir(async (dir) => {
    const result = await run(dir, `gh pr view 1`, { noGh: true })
    assertEquals(result.code, 127)
    assertStringIncludes(result.stderr, `no gh found`)
  })
})

const SHA = `a`.repeat(40)
const MOVED = `b`.repeat(40)
const UNCHECKED = `has not passed tools/pr-is-mine.sh at this head`

/** Records a passed tools/pr-is-mine.sh check, in the layout that script writes. */
async function checked(dir: string, repo: string, n: number, sha: string): Promise<void> {
  await Deno.mkdir(`${dir}/locks/${repo}/${n}`, { recursive: true })
  await Deno.writeTextFile(`${dir}/locks/${repo}/${n}/${sha}`, ``)
}

Deno.test(`refuses a merge of a PR that has not passed pr-is-mine`, async () => {
  await withDir(async (dir) => {
    refused(await run(dir, `gh pr merge 5 --repo a/b --squash`, { headSha: SHA }), UNCHECKED)
  })
})

Deno.test(`finds the merge verb behind a repo flag between pr and the verb`, async () => {
  await withDir(async (dir) => {
    for (const repo of [`-R a/b`, `--repo a/b`, `--repo=a/b`]) {
      refused(await run(dir, `gh pr ${repo} merge 5`, { headSha: SHA }), UNCHECKED)
    }
  })
})

Deno.test(`a merge loop like the lead's merges a recorded head over REST, not another`, async () => {
  await withDir(async (dir) => {
    await checked(dir, `a/b`, 5, SHA)
    // The shape of the lead's merge-long.sh: REST merge with the head as `sha`, then a verdict.
    const loop = `for p in 5:${SHA} 6:${SHA} 5:${MOVED}; do n=\${p%%:*}; sha=\${p#*:}; ` +
      `if gh api -X PUT repos/a/b/pulls/$n/merge -f merge_method=squash -f sha=$sha ` +
      `>/dev/null 2>&1; then echo "$n MERGED" >> $T/out; else echo "$n refused" >> $T/out; fi; ` +
      `done`
    const result = await run(dir, loop)
    assertEquals(result.code, 0, result.stderr)
    assertEquals(await Deno.readTextFile(`${dir}/out`), `5 MERGED\n6 refused\n5 refused\n`)
    for (const field of [`-F sha=${SHA}`, `--field sha=${SHA}`, `--raw-field=sha=${SHA}`]) {
      const one = await run(dir, `gh api -X PUT 'repos/a/b/pulls/5/merge?x=1' ${field}`)
      assertEquals(one.code, 0, `${field}: ${one.stderr}`)
    }
  })
})

Deno.test(`refuses a merge after the PR's head moved past the checked commit`, async () => {
  await withDir(async (dir) => {
    await checked(dir, `a/b`, 5, SHA)
    refused(await run(dir, `gh pr merge 5 --repo a/b --squash`, { headSha: MOVED }), UNCHECKED)
  })
})

Deno.test(`merges a checked PR at its checked head only, in every way to name it`, async () => {
  await withDir(async (dir) => {
    await checked(dir, `a/b`, 5, SHA)
    for (
      const command of [
        `gh pr merge 5 --repo a/b --squash --delete-branch`,
        `gh -R a/b pr merge 5 --squash`,
        `gh pr -R a/b merge 5 --squash`,
        `gh pr merge --repo=a/b -t subject 5`,
        `gh pr merge https://github.com/a/b/pull/5 --squash`,
      ]
    ) {
      const result = await run(dir, command, { headSha: SHA })
      assertEquals(result.code, 0, `${command}: ${result.stderr}`)
      assertStringIncludes(result.ghArgs ?? ``, `\n--match-head-commit\n${SHA}\n`)
    }
  })
})

Deno.test(`refuses a merge whose PR or repository it cannot pin down`, async () => {
  await withDir(async (dir) => {
    await checked(dir, `a/b`, 5, SHA)
    for (
      const [command, says] of [
        [`gh pr merge 5 --squash`, `Name the repository as owner/repo, not ""`],
        [`gh pr merge --repo a/b --squash`, `number or URL`],
        [`gh pr merge feat/x --repo a/b`, `number or URL`],
        [`gh pr merge 5 6 --repo a/b`, `takes one PR`],
        [`gh pr merge 5 --repo a/../b`, `Name the repository as owner/repo, not "a/../b"`],
        [`gh pr merge https://github.com/c/d/pull/5 --repo a/b`, UNCHECKED],
      ]
    ) {
      refused(await run(dir, command, { headSha: SHA }), says)
    }
    refused(await run(dir, `gh pr merge 5 --repo a/b`), `Cannot read the head`)
  })
})

Deno.test(`refuses a REST merge without one recorded sha, and any GraphQL merge`, async () => {
  await withDir(async (dir) => {
    await checked(dir, `a/b`, 5, SHA)
    await Deno.writeTextFile(`${dir}/q.graphql`, `mutation { mergePullRequest(input: {}) { x } }`)
    const mutation = `-f query='mutation { enablePullRequestAutoMerge(input: {}) { x } }'`
    for (
      const [command, says, stdin] of [
        [`gh api -X PUT repos/a/b/pulls/5/merge`, `exactly one`],
        [`gh api -X PUT 'repos/a/b/pulls/5/merge?k=v' -f merge_method=squash`, `exactly one`],
        [`gh api -X PUT 'repos/a/b/pulls/5/merge#x' -f merge_method=squash`, `exactly one`],
        [`gh api -X PUT repos/a/b/pulls/5/merge -f sha=${SHA} -f sha=${MOVED}`, `exactly one`],
        [`gh api --method=PUT /repos/a/b/pulls/5/merge -f sha=${MOVED}`, UNCHECKED],
        [`gh api -X PUT repos/a/b/pulls/6/merge -f sha=${SHA}`, UNCHECKED],
        [`gh api -X PUT repos/a/b/pulls/5/merge -F sha=@f`, `not a commit id`],
        [`gh api -X PUT repos/a/b/pulls/5/merge --input b.json`, `not through --input`],
        [`gh api -X PUT 'repos/{owner}/{repo}/pulls/5/merge' -f sha=${SHA}`, `Merge only through`],
        [`gh api graphql ${mutation}`, `GraphQL`],
        [`gh api https://api.github.com/graphql ${mutation}`, `GraphQL`],
        [`gh api graphql/ ${mutation}`, `GraphQL`],
        [`gh api 'graphql?x=1' ${mutation}`, `GraphQL`],
        [`gh api 'graphql#x' ${mutation}`, `GraphQL`],
        [`gh api graphql -F query=@q.graphql`, `GraphQL`],
        [`gh api graphql --input -`, `GraphQL`, `{"query":"mutation { mergePullRequest }"}`],
      ]
    ) {
      refused(await run(dir, command, { headSha: SHA, stdin }), says)
    }
    const read = await run(dir, `gh api graphql -f query='{ viewer { login } }'`)
    assertEquals(read.code, 0, read.stderr)
  })
})

Deno.test(`sends a REST post whose body only mentions a merge`, async () => {
  await withDir(async (dir) => {
    await Deno.writeTextFile(`${dir}/b.md`, `Refuses mergePullRequest and pulls/5/merge.`)
    for (
      const command of [
        `gh api repos/a/b/pulls -F body=@b.md`,
        `gh api repos/a/b/issues/5/comments -f body='see repos/a/b/pulls/5/merge'`,
      ]
    ) {
      const result = await run(dir, command)
      assertEquals(result.code, 0, `${command}: ${result.stderr}`)
    }
  })
})

Deno.test(`refuses to check out a fork PR and checks out one from the same repository`, async () => {
  await withDir(async (dir) => {
    for (
      const command of [
        `gh pr checkout 5`,
        `gh pr co 5`,
        `gh pr checkout -R a/b 5`,
        `gh pr checkout 5 -b x`,
      ]
    ) {
      refused(await run(dir, command, { cross: `true` }), `outside-contributions`)
    }
    refused(await run(dir, `gh pr checkout 5`), `outside-contributions`)
    for (const command of [`gh pr checkout -R a/b 5`, `gh pr co 5 --detach`]) {
      const result = await run(dir, command, { cross: `false` })
      assertEquals(result.code, 0, result.stderr)
      assertEquals(result.ghArgs, command.slice(3).split(` `).join(`\n`) + `\n`)
    }
  })
})

Deno.test(`refuses a checkout with no explicit PR or with more than one`, async () => {
  await withDir(async (dir) => {
    for (const command of [`gh pr checkout`, `gh pr checkout --detach`, `gh pr checkout 5 6`]) {
      refused(await run(dir, command, { cross: `false` }), `exactly one explicit PR`)
    }
  })
})

Deno.test(`refuses a checkout with a combined or attached short flag`, async () => {
  await withDir(async (dir) => {
    for (
      const command of [
        `gh pr checkout -fRother/repo 5`,
        `gh pr checkout -fb 5`,
        `gh pr checkout -Rother/repo 5`,
        `gh pr checkout -R=other/repo 5`,
      ]
    ) {
      refused(await run(dir, command, { cross: `false` }), `exactly one explicit PR`)
    }
  })
})

Deno.test(`refuses a flag other than --repo before the noun or a pr verb`, async () => {
  await withDir(async (dir) => {
    // gh skips `-b view` here and runs `checkout`; the shim must not take `view` for the verb.
    for (
      const command of [
        `gh pr -b view checkout 5`,
        `gh pr -b view merge 5`,
        `gh -b repo pr checkout 5`,
        `gh -b repo pr merge 5`,
        `gh pr -b -R merge`,
        `gh -b -R pr -b -R merge --squash`,
        `gh issue -F view comment 5`,
      ]
    ) {
      refused(await run(dir, command, { cross: `true` }), `before the verb`)
    }
  })
})

Deno.test(`looks up the PR it checks out, never a flag's value`, async () => {
  await withDir(async (dir) => {
    // The fake knows PR 5 only: a lookup of `/tmp/wt` or of a branch name would fail and refuse.
    for (
      const command of [
        `gh pr checkout --worktree /tmp/wt 5`,
        `gh pr checkout 5 --worktree /tmp/wt`,
        `gh pr checkout -b mine 5 --repo a/b`,
      ]
    ) {
      const result = await run(dir, command, { cross: `false` })
      assertEquals(result.code, 0, `${command}: ${result.stderr}`)
    }
  })
  await withDir(async (dir) => {
    refused(await run(dir, `gh pr checkout --worktree /tmp/wt 6`, { cross: `false` }), `explicit`)
  })
})

Deno.test(`refuses a gh alias that merges and runs one that does not`, async () => {
  await withDir(async (dir) => {
    const aliases = `m: pr merge --squash\nco: pr checkout`
    refused(await run(dir, `gh m 5 --repo a/b`, { aliases }), `alias m can merge`)
    const result = await run(dir, `gh co 5`, { aliases })
    assertEquals(result.code, 0, result.stderr)
  })
})
