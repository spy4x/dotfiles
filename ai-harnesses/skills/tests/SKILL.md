---
name: tests
description: "Load before you write or change a test, a test helper, a fake binary, a browser check or a check runner, or code that changes behaviour, when a check fails or is flaky, and before fixing a bug."
---

# Tests

Part of the global rules (`AGENTS.md`, "TS style"); they bind as if written there.

## Tests first

- **Write the test, see it fail, then write the code.** For each behaviour a change adds or fixes,
  write its test and run it: it must fail, and for the reason you expect. Then write the code until
  it passes, and commit the test with the code. A test written after the code tends to check what
  the code does, bugs included, and a test never seen failing may be unable to fail.
- **A reported bug's first test reproduces it**, named after the report or marked with its link,
  so the bug cannot come back unnoticed. A report the product contradicts gets that evidence in
  reply instead of a test.
- **A spike may come first.** Code written only to learn an unknown API or tune a layout is thrown
  away or kept only after its tests are written and seen failing against the code without it.
- **A refactor needs no new test.** The existing tests pass before and after it, unchanged.

## The test pyramid

Every behaviour gets a test, at the lowest layer that can show it:

- **Many unit tests**: logic and rules, fast and without I/O.
- **Fewer integration tests**: a route, a query or a service against a real database or a
  throwaway container ("Shared services" below), never a mock of the thing under test.
- **Few end-to-end tests**: one browser test per user flow, through the real UI.

Test behaviour through public interfaces, never private helpers or internal state, so a refactor
leaves the tests green. Tests are deterministic and named after the behaviour
(`t("rejects expired token")`).

**Every test must be able to catch a product fault.** Delete or refuse tests that pass no matter how
the product breaks, or fail only when cosmetic or internal details change:

- Test a shared validator, schema, or scorecard once in its own test file; never repeat its tests
  inside each feature or scenario file.
- Assert fixed expected outputs (or recorded live-product answers); never compare code against a
  pasted copy of itself or an older implementation.
- Test observable behaviour in unit tests; never pin internal source text, file layout, prompt or
  tool-description wording, CSS pixels or classes, icon names, or decorative copy. Use live
  accessibility and golden checks for layout and contrast.

## Failing checks

- **A failing test is a question about the intended behaviour.** Answer it: fix the code, or change
  the test only when the intended behaviour contradicts it, and say so in the PR body with the
  evidence (the issue, the spec, my words). Never weaken a test, loosen a threshold, or add a mask,
  skip or ignore entry to make a check pass.
- **Passed on a rerun is not fixed.** A report says which command ran and what each run returned.
  A check that goes green only on a rerun is reported as flaky with its cause unknown until the
  cause is found. Whether to file it: the `issues` skill, "Obstacles".

## Writing a check

- **A failure says what to do.** A test that guards a repository rule (a name, a size budget, a
  forbidden import) fails with one sentence naming the rule, the file and the fix, never a bare
  diff or `expected true`, so a person or an agent who hits it can fix it without reading the test.
- **Count the work, not the clock.** Prove that code skips work (reads no body, makes one query) by
  counting calls, rows or bytes, never by a time limit: a busy machine fails a time limit with no
  defect in the code.

## CI evidence

Local green is not CI evidence (`AGENTS.md`, "TS style"): it hides `$HOME`, `DENO_DIR` and cache
assumptions. Emulate CI, one check per command (a shell has one `EXIT` trap), and drop the cache
in the same command (`/tmp` is tmpfs; a Fresh app fills 150 MB+):

```bash
D=$(mktemp -d) && trap 'find "${D:?}" -delete' EXIT && CI=true DENO_DIR=$D <check command>
```

Never assert a path under `$HOME`; resolve through the tool (`import.meta.resolve`) or injected
config. A test that can silently skip when its dependency is missing will — fail loudly.

A stale `deno.lock` is fixed by running the task that needs the new dependency once with network
access and committing the result, never by deleting or hand-editing the file. `CI=true` does not
freeze the lockfile, so every Dockerfile installs with `deno install --frozen`, and CI either does
the same or fails when a run changed `deno.lock`.

## Shared services

Integration tests may share their services (Postgres, Redis, a mail server) with other runs. Give
every schema, key, object and recipient a per-run name, never truncate a shared table or empty a
shared mailbox, and clean up in a `finally`, also when the test failed: delete only what the run
created, never `FLUSHDB`, `FLUSHALL` or `DROP DATABASE` on a shared service.

**Test services.** Start them with the repo's own task when its `AGENTS.md` or manifest names one.
Without one, start a throwaway container for the run, so parallel runs never meet:

```bash
N=test-pg-$(date +%s%N) && trap 'docker stop "$N" >/dev/null' EXIT &&
  docker run -d --rm --name "$N" -p 127.0.0.1::5432 --pids-limit=500 --memory=8g \
    --tmpfs /var/lib/postgresql:size=4g -e POSTGRES_PASSWORD=test postgres:18 \
    -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c max_wal_size=512MB >/dev/null &&
  P=$(docker port "$N" 5432/tcp | cut -d: -f2) &&
  timeout 60 sh -c "until docker exec $N pg_isready -q -h 127.0.0.1; do sleep 1; done" &&
  DB_HOST=127.0.0.1 DB_PORT=$P DB_USER=postgres DB_PASS=test DB_NAME=postgres \
  DATABASE_URL=postgres://postgres:test@127.0.0.1:$P/postgres <test command>
```

- Repos name the connection variables differently: ringmaster reads `DB_HOST`, `DB_PORT`,
  `DB_USER`, `DB_PASS` and `DB_NAME`; others read `DATABASE_URL`. The recipe passes both. A repo
  that reads other names (grep its test helpers for `Deno.env.get`) gets those instead.

- The database lives in RAM (`--tmpfs`) and never waits for a disk, because its data dies with the
  container and one on the SSD forces thousands of disk syncs. Keep both parts of the recipe. A
  Postgres image before version 18 needs the mount at `/var/lib/postgresql/data`, or it writes to
  the SSD again. A throwaway Valkey or Redis gets `--tmpfs /data:size=256m`, and `--save ""` after
  the image name. Only a test about crash recovery or durability keeps its data on disk.
- The wait checks over TCP (`-h 127.0.0.1`): the image's first start runs a temporary server on
  the Unix socket only, then restarts, so a socket check can pass too early.
- The resource flags follow the `leave-nothing-running` skill, "Cap anything that spawns processes".
- A shell keeps one `EXIT` trap, so a test command that sets its own ("CI evidence"
  above) puts `docker stop "$N"` in that trap too.
- `--rm` removes the container and its anonymous volumes when it stops, so the trap only stops it.
  Never put `docker rm` in a trap: Claude Code refuses a command whose `rm` it cannot check, even
  in bypass mode.
- A container that reads or writes a host directory (a worktree, `~/.cache/deno`, a `/tmp`
  folder) gets `--security-opt label=disable`, never `:Z` or `:z` on that mount. This machine
  runs SELinux: `:Z` relabels the files for that one container (`:z` still rewrites their
  labels), and `node_modules/.deno` hardlinks carry the label into the shared deno cache, so
  every other container is then denied and each denial pops up on the desktop
  (`ai-memory/incidents/agent-rule-stories.md`).
- Bind to `127.0.0.1` with a random host port (`::5432`) and read it back with `docker port`;
  a fixed port clashes with another run.
- The readiness wait has its own deadline, as every wait does (`AGENTS.md`, "Leave nothing
  running"). Run the whole command in the foreground, so the trap fires.

A fake binary prepended to `PATH` never calls the real tool by name: resolve its absolute path
before changing `PATH` and pass it in an env var. Add a recursion guard too: the fake sets a depth
variable and exits non-zero when it sees one already set.

In happy-dom tests, assert the fields you need, or a plain object built from them, never
`toEqual` on an object that holds DOM nodes or a large graph: when it fails, printing its diff can
take minutes, so the test looks hung.

**Test tooling serves the product, never the reverse.** Browser tests use Playwright, which waits
for elements by itself; never a hand-written DevTools client with its own waits and scroll helpers.
Change test tooling (harness, helpers, check runners) only in two cases: to prove a behaviour change
in the same PR, or to fix a run that actually failed in CI. Refactoring or deduplicating checks, and
hardening one against a failure nobody has seen, is not work to take on. In a repo that already has
its own client, write a new browser test in Playwright, and move an existing one there when you edit
it; leave the untouched ones where they are. The same goes for accessibility checks (contrast,
roles, names): a new or edited one uses axe-core through `@axe-core/playwright`, not a hand-written
measurement, and the untouched ones stay.
