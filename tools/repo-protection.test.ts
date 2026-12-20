import { assert, assertEquals, assertRejects, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { join } from "jsr:@std/path@^1.0.0/join"
import {
  type Api,
  apply,
  check,
  describe,
  flattenPages,
  type GhRepo,
  liveApi,
  run,
  WP_PAGE_SIZE,
} from "./repo-protection.ts"

Deno.test(`flattenPages joins every page of a paginated list, not only the first`, () => {
  assertEquals(flattenPages([[1, 2], [3], [4]]), [1, 2, 3, 4])
})

Deno.test(`flattenPages returns a single object response as it is`, () => {
  assertEquals(flattenPages([{ enabled: true }]), { enabled: true })
})

type State = Record<string, unknown>

interface Fake {
  api: Api
  state: State
  /** Every call as `METHOD path`, in order. */
  calls: string[]
}

const CLEAN_WP_REPO = {
  id: 1,
  full_name: `spy4x/app`,
  org_id: 7,
  require_approval: `forks`,
  approval_allowed_users: [],
  trusted: { network: false, volumes: false, security: false },
}

const OUTSIDE = `collaborators?affiliation=outside&per_page=100`

/** A state where every repo is already as wanted: one public repo with Actions and protection. */
function cleanState(): State {
  return {
    "repos/spy4x/app/actions/permissions": { enabled: true },
    "repos/spy4x/app/actions/permissions/fork-pr-contributor-approval": {
      approval_policy: `all_external_contributors`,
    },
    "repos/spy4x/app/actions/permissions/workflow": {
      default_workflow_permissions: `read`,
      can_approve_pull_request_reviews: false,
    },
    [`repos/spy4x/app/${OUTSIDE}`]: [],
    "repos/spy4x/app/branches/main": { protected: true },
    "repos/1": CLEAN_WP_REPO,
    "repos/1/secrets": [],
    "orgs/7/secrets": [],
    "secrets": [],
  }
}

/** A GitHub repo with Actions disabled, no outside collaborators and a protected `main`. */
function addRepo(s: State, name: string) {
  s[`repos/${name}/actions/permissions`] = { enabled: false }
  s[`repos/${name}/${OUTSIDE}`] = []
  s[`repos/${name}/branches/main`] = { protected: true }
}

const gh = (name: string, isPrivate = false): GhRepo => ({
  nameWithOwner: name,
  isPrivate,
  isArchived: false,
  defaultBranch: `main`,
})
const APP = gh(`spy4x/app`)

/**
 * Fake `gh` and Woodpecker. A GET reads `state[path]`; a Woodpecker list path (with `?page=`) is
 * cut into pages of `WP_PAGE_SIZE`; `repos` is every `repos/<id>` key unless `state.repos` is set;
 * PUT and PATCH merge their body into `state[path]`.
 */
function fake(repos: GhRepo[], state: State): Fake {
  const calls: string[] = []
  const call = (path: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? `GET`
    calls.push(`${method} ${path}`)
    if (method !== `GET`) {
      state[path] = { ...(state[path] as object), ...(init?.body as object) }
      return Promise.resolve(state[path])
    }
    if (!(path in state)) return Promise.reject(new Error(`fake: no ${path}`))
    return Promise.resolve(state[path])
  }
  const api: Api = {
    listRepos: () => Promise.resolve(repos),
    gh: call,
    wp: (path, init) => {
      const [base, query] = path.split(`?`)
      if (init || !query?.startsWith(`page=`)) return call(path, init)
      calls.push(`GET ${path}`)
      const list = base === `repos` && !(`repos` in state)
        ? Object.keys(state).filter((k) => /^repos\/\d+$/.test(k)).map((k) => state[k])
        : state[base]
      if (!Array.isArray(list)) return Promise.resolve(list)
      const page = Number(/page=(\d+)/.exec(query)![1])
      return Promise.resolve(list.slice((page - 1) * WP_PAGE_SIZE, page * WP_PAGE_SIZE))
    },
  }
  return { api, state, calls }
}

Deno.test(`check passes with no output of drift when everything is as wanted`, async () => {
  const f = fake([APP], cleanState())
  const r = await check(f.api)
  assert(r.success, r.output)
  assertStringIncludes(r.output, `== DRIFT (0) ==`)
  assertEquals(f.calls.filter((c) => !c.startsWith(`GET `)), [], `check must be read-only`)
})

Deno.test(`check fails and names the repo when Woodpecker does not require fork approval`, async () => {
  const s = cleanState()
  s["repos/1"] = { ...CLEAN_WP_REPO, require_approval: `none` }
  const r = await check(fake([APP], s).api)
  assertEquals(r.success, false)
  assertStringIncludes(r.output, `spy4x/app: woodpecker require_approval is "none", want "forks"`)
})

Deno.test(`check accepts a stricter require_approval and flags an unknown one`, async () => {
  for (const value of [`pull_requests`, `all_events`]) {
    const s = cleanState()
    s["repos/1"] = { ...CLEAN_WP_REPO, require_approval: value }
    const r = await check(fake([APP], s).api)
    assert(r.success, `${value}: ${r.output}`)
  }
  const s = cleanState()
  s["repos/1"] = { ...CLEAN_WP_REPO, require_approval: `bogus` }
  const r = await check(fake([APP], s).api)
  assertEquals(r.success, false)
  assertStringIncludes(r.output, `require_approval is unknown "bogus"`)
})

Deno.test(`check fails when Woodpecker lets named users skip fork approval`, async () => {
  const s = cleanState()
  s["repos/1"] = { ...CLEAN_WP_REPO, approval_allowed_users: [`friend`] }
  const r = await check(fake([APP], s).api)
  assertEquals(r.success, false)
  assertStringIncludes(r.output, `approval_allowed_users`)
})

Deno.test(`check reports trusted repos and still exits successfully`, async () => {
  const s = cleanState()
  const trusted = { ...CLEAN_WP_REPO, trusted: { network: false, volumes: true, security: false } }
  s["repos/1"] = trusted
  const r = await check(fake([APP], s).api)
  assert(r.success, r.output)
  assertStringIncludes(r.output, `REPORT`)
  assertStringIncludes(r.output, `spy4x/app: woodpecker repo is trusted (volumes)`)
})

Deno.test(`check lists repo, org and global secrets that pull requests can read, never values`, async () => {
  const s = cleanState()
  s["repos/1/secrets"] = [
    { name: `A_TOKEN`, events: [`push`, `pull_request`], value: `hunter2-repo` },
    { name: `SAFE`, events: [`push`] },
  ]
  s["orgs/7/secrets"] = [{ name: `ORG_TOKEN`, events: [`pull_request`], value: `hunter2-org` }]
  s["secrets"] = [{ name: `GLOBAL_TOKEN`, events: [`pull_request_closed`] }]
  const r = await check(fake([APP], s).api)
  assert(r.success, r.output)
  assertStringIncludes(r.output, `spy4x/app: repo secret A_TOKEN events push,pull_request`)
  assertStringIncludes(r.output, `org 7 secret ORG_TOKEN events pull_request`)
  assertStringIncludes(r.output, `global secret GLOBAL_TOKEN events pull_request_closed`)
  assertEquals(r.output.includes(`SAFE`), false)
  assertEquals(r.output.includes(`hunter2`), false)
})

Deno.test(`check reads the second page of Woodpecker repos and of every secret scope`, async () => {
  const s = cleanState()
  const filler = Array.from({ length: WP_PAGE_SIZE }, (_, i) => ({
    name: `S${i}`,
    events: [`push`],
  }))
  const late = { name: `LATE`, events: [`pull_request`] }
  s["secrets"] = [...filler, late]
  s["orgs/7/secrets"] = [...filler, late]
  s["repos/1/secrets"] = [...filler, late]
  const repos = Array.from({ length: WP_PAGE_SIZE }, (_, i) => ({
    ...CLEAN_WP_REPO,
    id: 100 + i,
    full_name: `spy4x/r${i}`,
  }))
  repos[0] = CLEAN_WP_REPO
  s["repos"] = [...repos, {
    ...CLEAN_WP_REPO,
    id: 200,
    full_name: `spy4x/second-page`,
    trusted: { network: true },
  }]
  for (const r of repos.slice(1)) s[`repos/${r.id}/secrets`] = []
  s["repos/200/secrets"] = []
  const r = await check(fake([APP], s).api)
  assert(r.success, r.output)
  assertStringIncludes(r.output, `spy4x/second-page: woodpecker repo is trusted (network)`)
  assertStringIncludes(r.output, `global secret LATE`)
  assertStringIncludes(r.output, `org 7 secret LATE`)
  assertStringIncludes(r.output, `spy4x/app: repo secret LATE`)
})

Deno.test(`check fails instead of reporting no drift on a response that lacks a judged field`, async () => {
  const withRepo = (patch: Record<string, unknown>) => (s: State) => {
    s["repos/1"] = { ...CLEAN_WP_REPO, ...patch }
  }
  const cases: Record<string, (s: State) => void> = {
    "missing approval_allowed_users": (s) => {
      const { approval_allowed_users: _, ...rest } = CLEAN_WP_REPO
      s["repos/1"] = rest
    },
    "missing require_approval": withRepo({ require_approval: undefined }),
    "missing trusted": withRepo({ trusted: undefined }),
    "string global secrets": (s) => (s["secrets"] = `oops`),
    "null repo list": (s) => (s["repos"] = null),
    "unknown approval policy": (
      s,
    ) => (s["repos/spy4x/app/actions/permissions/fork-pr-contributor-approval"] = {
      approval_policy: `mystery`,
    }),
    "missing workflow permission": (s) => (s["repos/spy4x/app/actions/permissions/workflow"] = {
      can_approve_pull_request_reviews: false,
    }),
    "unknown workflow permission": (s) => (s["repos/spy4x/app/actions/permissions/workflow"] = {
      default_workflow_permissions: `admin`,
      can_approve_pull_request_reviews: false,
    }),
    "non-array org secrets": (s) => (s["orgs/7/secrets"] = { name: `x` }),
    "secret without events": (s) => (s["repos/1/secrets"] = [{ name: `X` }]),
    "missing enabled": (s) => (s["repos/spy4x/app/actions/permissions"] = {}),
    "non-array collaborators": (s) => (s[`repos/spy4x/app/${OUTSIDE}`] = null),
    "missing protected": (s) => (s["repos/spy4x/app/branches/main"] = {}),
  }
  for (const [name, mutate] of Object.entries(cases)) {
    const s = cleanState()
    mutate(s)
    await assertRejects(() => check(fake([APP], s).api), Error, undefined, name)
  }
})

Deno.test(`check flags a public repo that does not gate fork workflows on approval`, async () => {
  const s = cleanState()
  s["repos/spy4x/app/actions/permissions/fork-pr-contributor-approval"] = {
    approval_policy: `first_time_contributors`,
  }
  const r = await check(fake([APP], s).api)
  assertEquals(r.success, false)
  assertStringIncludes(r.output, `approval_policy is "first_time_contributors"`)
})

Deno.test(`check flags a private repo that runs fork workflows or sends them secrets`, async () => {
  const s = cleanState()
  addRepo(s, `spy4x/priv`)
  s["repos/spy4x/priv/actions/permissions"] = { enabled: true }
  s["repos/spy4x/priv/actions/permissions/fork-pr-workflows-private-repos"] = {
    run_workflows_from_fork_pull_requests: true,
    send_write_tokens_to_workflows: false,
    send_secrets_and_variables: true,
  }
  s["repos/spy4x/priv/actions/permissions/workflow"] = {
    default_workflow_permissions: `write`,
    can_approve_pull_request_reviews: true,
  }
  const r = await check(fake([APP, gh(`spy4x/priv`, true)], s).api)
  assertEquals(r.success, false)
  assertStringIncludes(r.output, `spy4x/priv: run_workflows_from_fork_pull_requests is true`)
  assertStringIncludes(r.output, `spy4x/priv: send_secrets_and_variables is true`)
  assertStringIncludes(r.output, `spy4x/priv: default_workflow_permissions is "write"`)
  assertStringIncludes(r.output, `spy4x/priv: can_approve_pull_request_reviews is true`)
})

Deno.test(`check skips the Actions settings of a repo where Actions is disabled`, async () => {
  const s = cleanState()
  s["repos/spy4x/app/actions/permissions"] = { enabled: false }
  const f = fake([APP], s)
  const r = await check(f.api)
  assert(r.success, r.output)
  assertEquals(f.calls.filter((c) => c.includes(`fork-pr`) || c.includes(`/workflow`)), [])
})

Deno.test(`check reports outside collaborators and an unprotected default branch`, async () => {
  const s = cleanState()
  s[`repos/spy4x/app/${OUTSIDE}`] = [{ login: `mallory`, role_name: `write` }]
  s["repos/spy4x/app/branches/main"] = { protected: false }
  const r = await check(fake([APP], s).api)
  assert(r.success, r.output)
  assertStringIncludes(r.output, `spy4x/app: outside collaborator mallory has write`)
  assertStringIncludes(r.output, `spy4x/app: default branch main is not protected`)
})

Deno.test(`check reports an unprotected private repo with no CI, marked private`, async () => {
  const s = cleanState()
  addRepo(s, `spy4x/priv`)
  s["repos/spy4x/priv/branches/main"] = { protected: false }
  const r = await check(fake([APP, gh(`spy4x/priv`, true)], s).api)
  assert(r.success, r.output)
  assertStringIncludes(r.output, `spy4x/priv (private): default branch main is not protected`)
})

Deno.test(`check lists archived and empty repos as skipped and asks nothing about them`, async () => {
  const archived = { ...gh(`spy4x/old`), isArchived: true }
  const empty = { ...gh(`spy4x/empty`), defaultBranch: null }
  const f = fake([APP, archived, empty], cleanState())
  const r = await check(f.api)
  assert(r.success, r.output)
  assertStringIncludes(r.output, `github repos skipped (archived or empty): spy4x/old,spy4x/empty`)
  assertEquals(f.calls.filter((c) => c.includes(`old`) || c.includes(`empty`)), [])
})

Deno.test(`check and apply skip and report a Woodpecker repo outside spy4x`, async () => {
  const s = cleanState()
  s["repos/2"] = { ...CLEAN_WP_REPO, id: 2, full_name: `stranger/fork`, require_approval: `none` }
  const f = fake([APP], s)
  const r = await apply(f.api)
  assert(r.success, r.output)
  assertStringIncludes(r.output, `stranger/fork: woodpecker repo is not under spy4x/, skipped`)
  assertEquals(f.calls.filter((c) => !c.startsWith(`GET`)), [])
  assertEquals(f.calls.filter((c) => c.includes(`repos/2`)), [])
})

Deno.test(`apply raises none to forks, keeps a stricter policy and clears allowed users only`, async () => {
  const s = cleanState()
  s["repos/1"] = { ...CLEAN_WP_REPO, require_approval: `all_events`, approval_allowed_users: [`x`] }
  const r = await apply(fake([APP], s).api)
  assert(r.success, r.output)
  assertEquals(s["repos/1"], { ...CLEAN_WP_REPO, require_approval: `all_events` })
})

Deno.test(`apply does not write an unknown require_approval and still fails`, async () => {
  const s = cleanState()
  s["repos/1"] = { ...CLEAN_WP_REPO, require_approval: `bogus` }
  const f = fake([APP], s)
  const r = await apply(f.api)
  assertEquals(r.success, false)
  assertStringIncludes(r.output, `require_approval is unknown "bogus"`)
  assertEquals(f.calls.filter((c) => !c.startsWith(`GET`)), [])
})

Deno.test(`check accepts an explicit null secret list`, async () => {
  const s = cleanState()
  s["repos/1/secrets"] = null
  const r = await check(fake([APP], s).api)
  assert(r.success, r.output)
})

Deno.test(`apply makes no write when a GitHub policy is unknown or missing`, async () => {
  for (const have of [{ approval_policy: `mystery` }, {}]) {
    const s = cleanState()
    s["repos/1"] = { ...CLEAN_WP_REPO, require_approval: `none` }
    s["repos/spy4x/app/actions/permissions/fork-pr-contributor-approval"] = have
    const f = fake([APP], s)
    await assertRejects(() => apply(f.api), Error)
    assertEquals(f.calls.filter((c) => !c.startsWith(`GET`)), [])
  }
})

Deno.test(`apply writes one PUT when two settings of the same endpoint drift`, async () => {
  const s = cleanState()
  s["repos/spy4x/app/actions/permissions/workflow"] = {
    default_workflow_permissions: `write`,
    can_approve_pull_request_reviews: true,
  }
  const f = fake([APP], s)
  await apply(f.api)
  assertEquals(f.calls.filter((c) => c.startsWith(`PUT`)).length, 1)
})

Deno.test(`apply fixes every drift, changes nothing on a second run, and ends with a clean check`, async () => {
  const s = cleanState()
  s["repos/1"] = { ...CLEAN_WP_REPO, require_approval: `none`, approval_allowed_users: [`x`] }
  s["repos/spy4x/app/actions/permissions/fork-pr-contributor-approval"] = {
    approval_policy: `first_time_contributors`,
  }
  s["repos/spy4x/app/actions/permissions/workflow"] = {
    default_workflow_permissions: `write`,
    can_approve_pull_request_reviews: true,
  }
  addRepo(s, `spy4x/priv`)
  s["repos/spy4x/priv/actions/permissions"] = { enabled: true }
  s["repos/spy4x/priv/actions/permissions/fork-pr-workflows-private-repos"] = {
    run_workflows_from_fork_pull_requests: true,
    send_write_tokens_to_workflows: true,
    send_secrets_and_variables: true,
  }
  s["repos/spy4x/priv/actions/permissions/workflow"] = {
    default_workflow_permissions: `read`,
    can_approve_pull_request_reviews: false,
  }
  const f = fake([APP, gh(`spy4x/priv`, true)], s)

  const first = await apply(f.api)
  assert(first.success, first.output)
  assertStringIncludes(first.output, `CHANGED spy4x/app: woodpecker require_approval is "none"`)
  assertEquals(s["repos/1"], {
    ...CLEAN_WP_REPO,
    require_approval: `forks`,
    approval_allowed_users: [],
  })
  assertEquals(s["repos/spy4x/priv/actions/permissions/fork-pr-workflows-private-repos"], {
    run_workflows_from_fork_pull_requests: false,
    send_write_tokens_to_workflows: false,
    send_secrets_and_variables: false,
  })

  f.calls.length = 0
  const second = await apply(f.api)
  assert(second.success, second.output)
  assertEquals(second.output.includes(`CHANGED`), false)
  assertEquals(f.calls.filter((c) => !c.startsWith(`GET`)), [])
})

const LEAK = `ghp_tokenlikeSTRING0123456789`

/** Runs `body` with a fake `gh` running `script` first on PATH. */
async function withGh(script: string, body: () => Promise<void>) {
  const dir = await Deno.makeTempDir()
  const oldPath = Deno.env.get(`PATH`)!
  try {
    await Deno.writeTextFile(join(dir, `gh`), `#!/bin/sh\n${script}\n`, { mode: 0o755 })
    Deno.env.set(`PATH`, `${dir}:${oldPath}`)
    await body()
  } finally {
    Deno.env.set(`PATH`, oldPath)
    await Deno.remove(dir, { recursive: true })
  }
}

/** A fake `gh` that prints LEAK to stderr and exits 3. */
const withLeakyGh = (body: () => Promise<void>) => withGh(`echo ${LEAK} >&2\nexit 3`, body)

Deno.test(`listRepos fails when gh omits defaultBranchRef but accepts an explicit null`, async () => {
  const repo = `{"nameWithOwner":"spy4x/x","isPrivate":false,"isArchived":false`
  await withGh(`echo '[${repo}}]'`, async () => {
    await assertRejects(() => liveApi.listRepos(), Error, `no defaultBranchRef`)
  })
  await withGh(`echo '[${repo},"defaultBranchRef":{}}]'`, async () => {
    await assertRejects(() => liveApi.listRepos(), Error, `no defaultBranchRef`)
  })
  await withGh(`echo '[${repo},"defaultBranchRef":null}]'`, async () => {
    assertEquals((await liveApi.listRepos())[0].defaultBranch, null)
  })
})

Deno.test(`listRepos fails when gh returns as many repos as its limit`, async () => {
  const repo =
    `{"nameWithOwner":"spy4x/x","isPrivate":false,"isArchived":false,"defaultBranchRef":null}`
  await withGh(`yes '${repo}' | head -n 1000 | paste -sd, | sed 's/^/[/;s/$/]/'`, async () => {
    await assertRejects(() => liveApi.listRepos(), Error, `limit`)
  })
})

Deno.test(`run reports the command name and exit code, never the subprocess stderr`, async () => {
  await withLeakyGh(async () => {
    const r = await run(`gh`, [`api`, `x`])
    assertEquals(r, { success: false, output: ``, error: `gh exited 3` })
  })
})

Deno.test(`a failing gh call surfaces no stderr text through describe`, async () => {
  await withLeakyGh(async () => {
    const e = await liveApi.listRepos().catch((e) => e)
    assertEquals(describe(e), `gh exited 3`)
    assertEquals(JSON.stringify(e.message).includes(LEAK), false)
    assertEquals(describe(new Error(`token ${LEAK}`)), `unexpected error`)
  })
})
