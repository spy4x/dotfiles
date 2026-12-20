import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { type Api, apply, check, flattenPages, type GhRepo } from "./repo-protection.ts"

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

/** A state where every repo is already as wanted: one public repo with Actions, CI and protection. */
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
    "repos/spy4x/app/collaborators?affiliation=outside&per_page=100": [],
    "repos/spy4x/app/branches/main": { protected: true },
    "repos/1": CLEAN_WP_REPO,
    "repos/1/secrets": [],
    "orgs/7/secrets": [],
    "secrets": [],
  }
}

const APP: GhRepo = { nameWithOwner: `spy4x/app`, isPrivate: false, defaultBranch: `main` }

/** Fake `gh` and Woodpecker: GET reads `state[path]`, PUT and PATCH merge their body into it. */
function fake(repos: GhRepo[], state: State): Fake {
  const calls: string[] = []
  const call = (path: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? `GET`
    calls.push(`${method} ${path}`)
    if (method !== `GET`) {
      state[path] = { ...(state[path] as object), ...(init?.body as object) }
      return Promise.resolve(state[path])
    }
    if (path === `repos`) {
      return Promise.resolve(
        Object.keys(state).filter((k) => /^repos\/\d+$/.test(k)).map((k) => state[k]),
      )
    }
    if (!(path in state)) return Promise.reject(new Error(`fake: no ${path}`))
    return Promise.resolve(state[path])
  }
  const api: Api = {
    listRepos: () => Promise.resolve(repos),
    gh: call,
    wp: call,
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

Deno.test(`check treats every require_approval other than forks as drift`, async () => {
  for (const value of [`none`, `pull_requests`, `all_events`]) {
    const s = cleanState()
    s["repos/1"] = { ...CLEAN_WP_REPO, require_approval: value }
    const r = await check(fake([APP], s).api)
    assertEquals(r.success, false, value)
    assertStringIncludes(r.output, `require_approval is "${value}", want "forks"`)
  }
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
  const priv: GhRepo = { nameWithOwner: `spy4x/priv`, isPrivate: true, defaultBranch: `main` }
  const s = cleanState()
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
  s["repos/spy4x/priv/collaborators?affiliation=outside&per_page=100"] = []
  const r = await check(fake([APP, priv], s).api)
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

Deno.test(`check reports outside collaborators and unprotected public CI branches`, async () => {
  const s = cleanState()
  s["repos/spy4x/app/collaborators?affiliation=outside&per_page=100"] = [
    { login: `mallory`, role_name: `write` },
  ]
  s["repos/spy4x/app/branches/main"] = { protected: false }
  const r = await check(fake([APP], s).api)
  assert(r.success, r.output)
  assertStringIncludes(r.output, `spy4x/app: outside collaborator mallory has write`)
  assertStringIncludes(r.output, `spy4x/app: default branch main is not protected`)
})

Deno.test(`check does not ask about branch protection of a repo with no CI`, async () => {
  const lonely: GhRepo = { nameWithOwner: `spy4x/lonely`, isPrivate: false, defaultBranch: `main` }
  const s = cleanState()
  s["repos/spy4x/lonely/actions/permissions"] = { enabled: false }
  s["repos/spy4x/lonely/collaborators?affiliation=outside&per_page=100"] = []
  const f = fake([APP, lonely], s)
  const r = await check(f.api)
  assert(r.success, r.output)
  assertEquals(f.calls.filter((c) => c.includes(`lonely/branches`)), [])
})

Deno.test(`apply fixes every drift, changes nothing on a second run, and ends with a clean check`, async () => {
  const priv: GhRepo = { nameWithOwner: `spy4x/priv`, isPrivate: true, defaultBranch: `main` }
  const s = cleanState()
  s["repos/1"] = { ...CLEAN_WP_REPO, require_approval: `none`, approval_allowed_users: [`x`] }
  s["repos/spy4x/app/actions/permissions/fork-pr-contributor-approval"] = {
    approval_policy: `first_time_contributors`,
  }
  s["repos/spy4x/app/actions/permissions/workflow"] = {
    default_workflow_permissions: `write`,
    can_approve_pull_request_reviews: true,
  }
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
  s["repos/spy4x/priv/collaborators?affiliation=outside&per_page=100"] = []
  const f = fake([APP, priv], s)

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
