#!/usr/bin/env -S deno run --allow-run --allow-read --allow-env
// Locks every `spy4x` repository down against outside contributions and reports what a
// person must decide.
//
// Commands:
//   check   Read-only. Prints DRIFT lines (a setting differs from the wanted one) and REPORT
//           lines (things only the owner may change). Exits 1 on drift or on any bad response.
//   apply   Fixes every drift it can, then runs `check`. A second run changes nothing.
//
// Wanted state:
//   Woodpecker, every `spy4x/*` repo: `require_approval` is at least `forks` (none < forks <
//   pull_requests < all_events; `apply` only raises `none` to `forks`, never lowers a stricter
//   value and never writes an unknown one) and `approval_allowed_users` is empty (nobody skips
//   approval; clearing it keeps the repo's policy).
//   GitHub, where Actions is enabled: public repos approve fork workflows of all external
//   contributors; private repos run no fork workflows and send them no secrets or write tokens;
//   the default token is read-only and cannot approve pull requests.
// Reported, never changed: trusted Woodpecker repos, Woodpecker repos outside `spy4x/`, secrets a
//   pull request can read, outside collaborators, unprotected default branches, skipped repos.
//
// Auth goes through `gh` and `woodpecker-api.sh`; no secret value is read into output and no
// subprocess stderr is printed. A response that lacks a field this tool judges is an error, never
// "no drift". Every command prints its text; failures go to stderr.

import { basename } from "jsr:@std/path@^1.0.0/basename"
import { fromFileUrl } from "jsr:@std/path@^1.0.0/from-file-url"

/** A GitHub repository of the account. */
export interface GhRepo {
  nameWithOwner: string
  isPrivate: boolean
  isArchived: boolean
  /** `null` for an empty repository. */
  defaultBranch: string | null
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

/** An error whose message is safe to print: fixed text plus repo and field names. */
export class Failure extends Error {}

/** What `main` prints for a thrown value: a `Failure`'s message, nothing else. */
export function describe(e: unknown): string {
  return e instanceof Failure ? e.message : `unexpected error`
}

/** Throws a `Failure` unless `ok` holds. */
function need(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Failure(what)
}

interface Drift {
  /** One line naming the repo and the setting. */
  line: string
  /** The call that fixes it; absent when `apply` must not touch it. */
  fix?: () => Promise<unknown>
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

/** Woodpecker `require_approval` values from least to most strict. */
const POLICIES = [`none`, `forks`, `pull_requests`, `all_events`]

/** Rows Woodpecker lists per page. */
export const WP_PAGE_SIZE = 50

/** Every row of a Woodpecker list: pages until a short or empty one comes back. */
async function wpList<T>(api: Api, path: string, nullIsEmpty = false): Promise<T[]> {
  const all: T[] = []
  for (let page = 1;; page++) {
    const body = await api.wp(`${path}?page=${page}&perPage=${WP_PAGE_SIZE}`)
    // Woodpecker sends an explicit JSON `null` for an empty secret list (seen live).
    const rows = body === null && nullIsEmpty ? [] : body
    need(Array.isArray(rows), `Woodpecker ${path} did not return a list`)
    all.push(...rows)
    if (rows.length < WP_PAGE_SIZE) return all
  }
}

/** Values GitHub documents for the enumerated settings; anything else is not written over. */
const KNOWN: Record<string, string[]> = {
  approval_policy: [
    `first_time_contributors_new_to_github`,
    `first_time_contributors`,
    `all_external_contributors`,
  ],
  default_workflow_permissions: [`read`, `write`],
}

/**
 * Compares each wanted key of `have`, adding one drift per mismatch that `fix` repairs. Every
 * wanted key must be present with the wanted type and, when enumerated, a known value; otherwise
 * it throws before anything is scheduled.
 */
function compare(
  repo: string,
  have: Record<string, unknown>,
  want: Record<string, unknown>,
  fix: () => Promise<unknown>,
  out: Drift[],
) {
  need(have && typeof have === `object`, `${repo}: response is not an object`)
  for (const [key, value] of Object.entries(want)) {
    need(typeof have[key] === typeof value, `${repo}: response has no ${key}`)
    need(!KNOWN[key] || KNOWN[key].includes(have[key] as string), `${repo}: unknown ${key}`)
    if (have[key] !== value) {
      out.push({
        line: `${repo}: ${key} is ${JSON.stringify(have[key])}, want ${JSON.stringify(value)}`,
        fix,
      })
    }
  }
}

/** Checks Woodpecker repos, trusted flags and secrets (names and events only). */
async function woodpecker(api: Api, out: Findings) {
  const all = await wpList<WpRepo>(api, `repos`)
  const repos = all.filter((r) => r.full_name.startsWith(`spy4x/`))
  for (const r of all) {
    if (!repos.includes(r)) {
      out.report.push(`${r.full_name}: woodpecker repo is not under spy4x/, skipped`)
    }
  }
  for (const r of repos) {
    const label = `${r.full_name}: woodpecker`
    need(typeof r.require_approval === `string`, `${label} response has no require_approval`)
    need(
      r.approval_allowed_users === null || Array.isArray(r.approval_allowed_users),
      `${label} response has no approval_allowed_users`,
    )
    need(r.trusted && typeof r.trusted === `object`, `${label} response has no trusted`)
    const patch = (body: unknown) => () => api.wp(`repos/${r.id}`, { method: `PATCH`, body })
    const rank = POLICIES.indexOf(r.require_approval)
    if (rank < 0) {
      out.drift.push({ line: `${label} require_approval is unknown "${r.require_approval}"` })
    } else if (rank < POLICIES.indexOf(`forks`)) {
      out.drift.push({
        line: `${label} require_approval is "${r.require_approval}", want "forks"`,
        fix: patch({ require_approval: `forks` }),
      })
    }
    if (r.approval_allowed_users?.length) {
      out.drift.push({
        line: `${label} approval_allowed_users is [${r.approval_allowed_users}], want []`,
        fix: patch({ approval_allowed_users: [] }),
      })
    }
    const trusted = Object.entries(r.trusted).filter(([, on]) => on).map(([k]) => k)
    if (trusted.length) out.report.push(`${label} repo is trusted (${trusted})`)
  }

  const scopes = [
    { scope: `global`, path: `secrets` },
    ...[...new Set(repos.map((r) => r.org_id))].map((id) => ({
      scope: `org ${id}`,
      path: `orgs/${id}/secrets`,
    })),
    ...repos.map((r) => ({ scope: `${r.full_name}: repo`, path: `repos/${r.id}/secrets` })),
  ]
  for (const { scope, path } of scopes) {
    for (const s of await wpList<WpSecret>(api, path, true)) {
      need(Array.isArray(s.events), `Woodpecker ${scope} secret ${s.name} has no events`)
      if (s.events.some((e) => FORK_EVENTS.includes(e))) {
        out.report.push(`${scope} secret ${s.name} events ${s.events} reaches pull requests`)
      }
    }
  }
}

/** Actions settings, outside collaborators and branch protection of one GitHub repo. */
async function github(api: Api, repo: GhRepo & { defaultBranch: string }, out: Findings) {
  const name = repo.nameWithOwner
  const base = `repos/${name}/actions/permissions`
  const put = (path: string, body: unknown) => () => api.gh(path, { method: `PUT`, body })
  const { enabled } = await api.gh(base) as { enabled: unknown }
  need(typeof enabled === `boolean`, `${name}: actions/permissions response has no enabled`)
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

  const outside = await api.gh(`repos/${name}/collaborators?affiliation=outside&per_page=100`)
  need(Array.isArray(outside), `${name}: collaborators response is not a list`)
  for (const c of outside as { login: string; role_name: string }[]) {
    out.report.push(`${name}: outside collaborator ${c.login} has ${c.role_name}`)
  }

  const branch = await api.gh(`repos/${name}/branches/${repo.defaultBranch}`) as {
    protected: unknown
  }
  need(typeof branch.protected === `boolean`, `${name}: branch response has no protected`)
  if (!branch.protected) {
    const label = repo.isPrivate ? `${name} (private)` : name
    out.report.push(`${label}: default branch ${repo.defaultBranch} is not protected`)
  }
}

/** Reads every setting once and returns the drift and the report-only findings. */
async function collect(api: Api): Promise<Findings> {
  const out: Findings = { drift: [], report: [] }
  await woodpecker(api, out)
  const skipped: string[] = []
  for (const repo of await api.listRepos()) {
    if (repo.isArchived || !repo.defaultBranch) skipped.push(repo.nameWithOwner)
    else await github(api, { ...repo, defaultBranch: repo.defaultBranch }, out)
  }
  if (skipped.length) out.report.push(`github repos skipped (archived or empty): ${skipped}`)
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

/** Fixes each drift that has a fix, then returns the result of a fresh `check`. */
export async function apply(api: Api): Promise<Result> {
  const { drift } = await collect(api)
  const changed: string[] = []
  const written = new Set<() => Promise<unknown>>()
  for (const d of drift) {
    if (!d.fix) continue
    if (!written.has(d.fix)) await d.fix()
    written.add(d.fix)
    changed.push(`CHANGED ${d.line}`)
  }
  const after = await check(api)
  return { ...after, output: [...changed, after.output].join(`\n`) }
}

/** Turns `gh api --paginate --slurp` pages into one list, or the one object a path returns. */
export function flattenPages(pages: unknown[]): unknown {
  return pages.every(Array.isArray) ? pages.flat() : pages[0]
}

/**
 * Runs a command and returns its stdout. On failure `error` holds the command name and exit code
 * only: stderr can carry a token, so it is never kept.
 */
export async function run(cmd: string, args: string[], stdin?: string): Promise<Result> {
  const p = new Deno.Command(cmd, {
    args,
    stdin: stdin === undefined ? `null` : `piped`,
    stdout: `piped`,
    stderr: `null`,
  }).spawn()
  if (stdin !== undefined) {
    const w = p.stdin.getWriter()
    await w.write(new TextEncoder().encode(stdin))
    await w.close()
  }
  const out = await p.output()
  if (!out.success) {
    return { success: false, output: ``, error: `${basename(cmd)} exited ${out.code}` }
  }
  return { success: true, output: new TextDecoder().decode(out.stdout).trim() }
}

/** `run`, returning stdout or throwing a `Failure`. */
async function stdout(cmd: string, args: string[], stdin?: string): Promise<string> {
  const r = await run(cmd, args, stdin)
  need(r.success, r.error!)
  return r.output
}

const WOODPECKER_API = fromFileUrl(new URL(`./woodpecker-api.sh`, import.meta.url))

/** The real `gh` and Woodpecker, called through their CLIs. */
export const liveApi: Api = {
  async listRepos() {
    const limit = 1000
    const list = JSON.parse(
      await stdout(`gh`, [
        `repo`,
        `list`,
        `spy4x`,
        `--limit`,
        `${limit}`,
        `--json`,
        `nameWithOwner,isPrivate,isArchived,defaultBranchRef`,
      ]),
    ) as (Omit<GhRepo, `defaultBranch`> & { defaultBranchRef: { name: string } | null })[]
    need(list.length < limit, `gh repo list hit its ${limit} repo limit`)
    return list.map(({ defaultBranchRef, ...r }) => {
      need(
        defaultBranchRef === null ||
          (typeof defaultBranchRef?.name === `string` && defaultBranchRef.name !== ``),
        `${r.nameWithOwner}: gh response has no defaultBranchRef`,
      )
      return { ...r, defaultBranch: defaultBranchRef?.name ?? null }
    })
  },
  async gh(path, init) {
    if (!init?.method) {
      return flattenPages(JSON.parse(await stdout(`gh`, [`api`, `--paginate`, `--slurp`, path])))
    }
    const text = await stdout(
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
    const text = await stdout(WOODPECKER_API, args)
    if (text) return JSON.parse(text)
    need(init?.method, `Woodpecker ${path} returned an empty body`)
    return null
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
    error: describe(e),
  }))
  if (result.output) console.log(result.output)
  if (result.error) console.error(result.error)
  Deno.exit(result.success ? 0 : 1)
}
