#!/usr/bin/env -S deno run --allow-run --allow-read --allow-env
// Locks every `spy4x` repository down against outside contributions and reports what a
// person must decide.
//
// Commands:
//   check   Read-only. Prints DRIFT lines (a setting differs from the wanted one) and REPORT
//           lines (things only the owner may change). Exits 1 on drift, 0 otherwise.
//   apply   Fixes every drift, then runs `check`. A second run changes nothing.
//
// Wanted state:
//   Woodpecker, every repo: `require_approval` is `forks` (same-repo PRs run unprompted, every
//   fork PR waits for approval) and `approval_allowed_users` is empty (nobody skips approval).
//   GitHub, where Actions is enabled: public repos approve fork workflows of all external
//   contributors; private repos run no fork workflows and send them no secrets or write tokens;
//   the default token is read-only and cannot approve pull requests.
// Reported, never changed: trusted Woodpecker repos, secrets a pull request can read,
//   outside collaborators, unprotected default branches of public repos with CI.
//
// Auth goes through `gh` and `woodpecker-api.sh`; no secret value is read into output.
// Every command prints its text; failures go to stderr.

import { fromFileUrl } from "jsr:@std/path@^1.0.0"

/** A GitHub repository of the account. */
export interface GhRepo {
  nameWithOwner: string
  isPrivate: boolean
  defaultBranch: string
}

/** One API call: `GET` unless `method` is given. */
export interface Call {
  method?: string
  body?: unknown
}

/** The two forges and the repository list, injected so tests need no network. */
export interface Api {
  listRepos(): Promise<GhRepo[]>
  /** GitHub REST path, without a leading slash. */
  gh(path: string, init?: Call): Promise<unknown>
  /** Woodpecker API path, without `api/`. */
  wp(path: string, init?: Call): Promise<unknown>
}

/** The structured result of a command. */
export interface Result {
  success: boolean
  output: string
  error?: string
}

interface Drift {
  /** One line naming the repo and the setting. */
  line: string
  /** The call that fixes it. */
  fix: () => Promise<unknown>
}

interface Findings {
  drift: Drift[]
  report: string[]
}

interface WpRepo {
  id: number
  full_name: string
  org_id: number
  require_approval: string
  approval_allowed_users: string[] | null
  trusted: Record<string, boolean>
}

interface WpSecret {
  name: string
  events: string[]
}

const FORK_EVENTS = [`pull_request`, `pull_request_closed`]

/** Compares each wanted key of `have`, adding one drift per mismatch that `fix` repairs. */
function compare(
  repo: string,
  have: Record<string, unknown>,
  want: Record<string, unknown>,
  fix: () => Promise<unknown>,
  out: Drift[],
) {
  for (const [key, value] of Object.entries(want)) {
    if (have[key] !== value) {
      out.push({
        line: `${repo}: ${key} is ${JSON.stringify(have[key])}, want ${JSON.stringify(value)}`,
        fix,
      })
    }
  }
}

/** Checks Woodpecker repos, trusted flags and secrets (names and events only); returns repo names. */
async function woodpecker(api: Api, out: Findings): Promise<string[]> {
  const repos = await api.wp(`repos`) as WpRepo[]
  for (const r of repos) {
    const path = `repos/${r.id}`
    const fix = () =>
      api.wp(path, {
        method: `PATCH`,
        body: { require_approval: `forks`, approval_allowed_users: [] },
      })
    const label = `${r.full_name}: woodpecker`
    if (r.require_approval !== `forks`) {
      out.drift.push({
        line: `${label} require_approval is "${r.require_approval}", want "forks"`,
        fix,
      })
    }
    if (r.approval_allowed_users?.length) {
      out.drift.push({
        line: `${label} approval_allowed_users is [${r.approval_allowed_users}], want []`,
        fix,
      })
    }
    const trusted = Object.entries(r.trusted).filter(([, on]) => on).map(([k]) => k)
    if (trusted.length) out.report.push(`${label} repo is trusted (${trusted})`)
  }

  const secrets: [string, Promise<unknown>][] = [
    [`global`, api.wp(`secrets`)],
    ...[...new Set(repos.map((r) => r.org_id))].map((id) =>
      [`org ${id}`, api.wp(`orgs/${id}/secrets`)] as [string, Promise<unknown>]
    ),
    ...repos.map((r) =>
      [`${r.full_name}: repo`, api.wp(`repos/${r.id}/secrets`)] as [string, Promise<unknown>]
    ),
  ]
  for (const [scope, request] of secrets) {
    for (const s of ((await request) as WpSecret[] | null) ?? []) {
      if (s.events.some((e) => FORK_EVENTS.includes(e))) {
        out.report.push(`${scope} secret ${s.name} events ${s.events} reaches pull requests`)
      }
    }
  }
  return repos.map((r) => r.full_name)
}

/** Actions settings, outside collaborators and branch protection of one GitHub repo. */
async function github(api: Api, repo: GhRepo, hasWoodpecker: boolean, out: Findings) {
  const name = repo.nameWithOwner
  const base = `repos/${name}/actions/permissions`
  const put = (path: string, body: unknown) => () => api.gh(path, { method: `PUT`, body })
  const { enabled } = await api.gh(base) as { enabled: boolean }
  if (enabled) {
    if (repo.isPrivate) {
      const path = `${base}/fork-pr-workflows-private-repos`
      const want = {
        run_workflows_from_fork_pull_requests: false,
        send_write_tokens_to_workflows: false,
        send_secrets_and_variables: false,
      }
      compare(name, await api.gh(path) as Record<string, unknown>, want, put(path, want), out.drift)
    } else {
      const path = `${base}/fork-pr-contributor-approval`
      const want = { approval_policy: `all_external_contributors` }
      const have = await api.gh(path) as Record<string, unknown>
      compare(name + `: fork-pr-contributor-approval`, have, want, put(path, want), out.drift)
    }
    const path = `${base}/workflow`
    const want = { default_workflow_permissions: `read`, can_approve_pull_request_reviews: false }
    compare(name, await api.gh(path) as Record<string, unknown>, want, put(path, want), out.drift)
  }

  const outside = await api.gh(`repos/${name}/collaborators?affiliation=outside&per_page=100`) as {
    login: string
    role_name: string
  }[]
  for (const c of outside) {
    out.report.push(`${name}: outside collaborator ${c.login} has ${c.role_name}`)
  }

  if (!repo.isPrivate && (enabled || hasWoodpecker)) {
    const branch = await api.gh(`repos/${name}/branches/${repo.defaultBranch}`) as {
      protected: boolean
    }
    if (!branch.protected) {
      out.report.push(`${name}: default branch ${repo.defaultBranch} is not protected`)
    }
  }
}

/** Reads every setting once and returns the drift and the report-only findings. */
async function collect(api: Api): Promise<Findings> {
  const out: Findings = { drift: [], report: [] }
  const known = new Set(await woodpecker(api, out))
  for (const repo of await api.listRepos()) {
    await github(api, repo, known.has(repo.nameWithOwner), out)
  }
  return out
}

function render({ drift, report }: Findings): Result {
  const lines = [
    `== DRIFT (${drift.length}) ==`,
    ...drift.map((d) => d.line),
    `== REPORT only (${report.length}) ==`,
    ...report,
  ]
  const output = lines.join(`\n`)
  return drift.length
    ? { success: false, output, error: `${drift.length} drift` }
    : { success: true, output }
}

/** Read-only: prints drift and report-only findings; fails on drift. */
export async function check(api: Api): Promise<Result> {
  return render(await collect(api))
}

/** Fixes each drift, then returns the result of a fresh `check`. */
export async function apply(api: Api): Promise<Result> {
  const { drift } = await collect(api)
  const fixed = new Set<() => Promise<unknown>>()
  const changed: string[] = []
  for (const d of drift) {
    if (!fixed.has(d.fix)) {
      await d.fix()
      fixed.add(d.fix)
    }
    changed.push(`CHANGED ${d.line}`)
  }
  const after = await check(api)
  return { ...after, output: [...changed, after.output].join(`\n`) }
}

/** Turns `gh api --paginate --slurp` pages into one list, or the one object a path returns. */
export function flattenPages(pages: unknown[]): unknown {
  return pages.every(Array.isArray) ? pages.flat() : pages[0]
}

async function run(cmd: string, args: string[], stdin?: string): Promise<string> {
  const p = new Deno.Command(cmd, {
    args,
    stdin: stdin === undefined ? `null` : `piped`,
    stdout: `piped`,
    stderr: `piped`,
  }).spawn()
  if (stdin !== undefined) {
    const w = p.stdin.getWriter()
    await w.write(new TextEncoder().encode(stdin))
    await w.close()
  }
  const out = await p.output()
  if (!out.success) {
    throw new Error(`${cmd} ${args.slice(0, 3).join(` `)}: ${new TextDecoder().decode(out.stderr)}`)
  }
  const text = new TextDecoder().decode(out.stdout).trim()
  return text
}

const WOODPECKER_API = fromFileUrl(new URL(`./woodpecker-api.sh`, import.meta.url))

/** The real `gh` and Woodpecker, called through their CLIs. */
export const liveApi: Api = {
  async listRepos() {
    const list = JSON.parse(
      await run(`gh`, [
        `repo`,
        `list`,
        `spy4x`,
        `--limit`,
        `1000`,
        `--no-archived`,
        `--json`,
        `nameWithOwner,isPrivate,defaultBranchRef`,
      ]),
    ) as { nameWithOwner: string; isPrivate: boolean; defaultBranchRef: { name: string } | null }[]
    return list.filter((r) => r.defaultBranchRef).map((r) => ({
      nameWithOwner: r.nameWithOwner,
      isPrivate: r.isPrivate,
      defaultBranch: r.defaultBranchRef!.name,
    }))
  },
  async gh(path, init) {
    if (!init?.method) {
      return flattenPages(JSON.parse(await run(`gh`, [`api`, `--paginate`, `--slurp`, path])))
    }
    const text = await run(
      `gh`,
      [`api`, path, `-X`, init.method, `--input`, `-`],
      JSON.stringify(init.body),
    )
    return text ? JSON.parse(text) : null
  },
  async wp(path, init) {
    const args = [path]
    if (init?.method) {
      args.push(
        `-X`,
        init.method,
        `-H`,
        `Content-Type: application/json`,
        `-d`,
        JSON.stringify(init.body),
      )
    }
    const text = await run(WOODPECKER_API, args)
    return text ? JSON.parse(text) : null
  },
}

if (import.meta.main) {
  const command = Deno.args[0]
  const commands = { check, apply } as Record<string, (api: Api) => Promise<Result>>
  if (!commands[command]) {
    console.error(`usage: repo-protection.ts check|apply`)
    Deno.exit(2)
  }
  const result = await commands[command](liveApi).catch((e): Result => ({
    success: false,
    output: ``,
    error: String(e.message ?? e),
  }))
  if (result.output) console.log(result.output)
  if (result.error) console.error(result.error)
  Deno.exit(result.success ? 0 : 1)
}
