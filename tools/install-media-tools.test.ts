import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { exists } from "jsr:@std/fs@^1.0.0/exists"
import { fromFileUrl, join } from "jsr:@std/path@^1.0.0"

const SCRIPT = fromFileUrl(new URL(`./install-media-tools.sh`, import.meta.url))
const COMMIT = `96ec4d9823e9d0211944172da35f9f29134af990`
const MODEL_SUM = `c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d`
const MODEL = `.local/share/whisper.cpp/models/ggml-small.en.bin`
const CLI = `.local/bin/whisper-cli`

/**
 * Fake binaries first on PATH; each logs its arguments to `$FAKE_LOG/<name>`. `curl` writes
 * `good:<pinned sha256>` for a known URL (`corrupt` when FAKE_CURL_BAD is set), and `sha256sum`
 * reports the hash after `good:`, so a real checksum never has to match fake content. `git`
 * answers FAKE_COMMIT or the pinned commit; `cmake --build` writes a stub `whisper-cli`.
 */
const FAKES: Record<string, string> = {
  curl: `while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift ;; *) url=$1 ;; esac; shift; done
case "$url" in
  *ggml-small.en.bin) sum=${MODEL_SUM} ;;
  *) exit 22 ;;
esac
if [ -n "$FAKE_CURL_BAD" ]; then printf corrupt >"$out"; else printf "good:$sum" >"$out"; fi`,
  sha256sum:
    `c=$(cat "$1"); case "$c" in good:*) echo "\${c#good:}  $1" ;; *) echo "0000  $1" ;; esac`,
  git: `[ "$1" = -c ] && shift 2
case "$1" in
  clone) for d; do :; done; mkdir -p "$d" ;;
  -C) echo "\${FAKE_COMMIT:-${COMMIT}}" ;;
esac`,
  cmake:
    `if [ "$1" = --build ]; then mkdir -p "$2/bin"; printf '#!/bin/sh\\n' >"$2/bin/whisper-cli"; fi`,
}
/** Holds the fakes and every test's HOME; removed when the file finishes. */
const ROOT = await Deno.realPath(await Deno.makeTempDir({ prefix: `media-tools-test-` }))
const BIN = join(ROOT, `bin`)
await Deno.mkdir(BIN)
for (const [name, body] of Object.entries(FAKES)) {
  await Deno.writeTextFile(
    join(BIN, name),
    `#!/bin/sh\necho "$*" >>"$FAKE_LOG/${name}"\n${body}\n`,
    {
      mode: 0o755,
    },
  )
}
globalThis.addEventListener(`unload`, () => Deno.removeSync(ROOT, { recursive: true }))

interface Run {
  code: number
  out: string
  err: string
  /** Arguments each fake was called with, one line per call; empty when never called. */
  calls: (name: string) => string
}

/** Makes a fresh HOME with its own TMPDIR. */
async function newHome(): Promise<string> {
  const home = await Deno.makeTempDir({ dir: ROOT, prefix: `home-` })
  await Deno.mkdir(join(home, `tmp`))
  return home
}

/** Runs the script in `home` with a cleared environment; each run gets a fresh call log. */
async function install(home: string, env: Record<string, string> = {}): Promise<Run> {
  const log = await Deno.makeTempDir({ dir: ROOT, prefix: `log-` })
  const res = await new Deno.Command(`bash`, {
    args: [SCRIPT],
    clearEnv: true,
    env: {
      PATH: `${BIN}:/usr/bin:/bin`,
      HOME: home,
      TMPDIR: join(home, `tmp`),
      FAKE_LOG: log,
      ...env,
    },
    stdout: `piped`,
    stderr: `piped`,
  }).output()
  const dec = new TextDecoder()
  return {
    code: res.code,
    out: dec.decode(res.stdout),
    err: dec.decode(res.stderr),
    calls: (name) => {
      try {
        return Deno.readTextFileSync(join(log, name))
      } catch {
        return ``
      }
    },
  }
}

/** Names left in a directory, for "nothing left behind" checks. */
async function list(dir: string): Promise<string[]> {
  return (await Array.fromAsync(Deno.readDir(dir))).map((e) => e.name).sort()
}

Deno.test(`installs whisper-cli and the model when nothing is present`, async () => {
  const home = await newHome()
  const r = await install(home)
  assertEquals(r.code, 0, r.err)
  assert((await Deno.stat(join(home, CLI))).mode! & 0o111, `whisper-cli is executable`)
  assertEquals(
    (await Deno.readTextFile(join(home, `.local/share/whisper.cpp/whisper-cli.version`))).trim(),
    COMMIT,
  )
  assertEquals(await Deno.readTextFile(join(home, MODEL)), `good:${MODEL_SUM}`)
  assertStringIncludes(r.calls(`git`), `clone --quiet --depth 1 --branch v1.9.6`)
  assertStringIncludes(r.calls(`cmake`), `-DBUILD_SHARED_LIBS=OFF`)
  assertStringIncludes(r.calls(`cmake`), `--target whisper-cli`)
  assertEquals(await list(join(home, `tmp`)), [], `the clone directory is removed`)
  assertEquals(await list(join(home, `.local/share/whisper.cpp/models`)), [`ggml-small.en.bin`])
})

Deno.test(`a full install downloads only the model and puts only whisper-cli in ~/.local/bin`, async () => {
  const home = await newHome()
  const r = await install(home)
  assertEquals(r.code, 0, r.err)
  assertEquals(r.calls(`curl`).trim().split(`\n`).length, 1, r.calls(`curl`))
  assertStringIncludes(r.calls(`curl`), `ggml-small.en.bin`)
  assertEquals(await list(join(home, `.local/bin`)), [`whisper-cli`])
})

Deno.test(`a second run downloads and builds nothing`, async () => {
  const home = await newHome()
  assertEquals((await install(home)).code, 0)
  const r = await install(home)
  assertEquals(r.code, 0, r.err)
  for (const fake of [`curl`, `git`, `cmake`]) assertEquals(r.calls(fake), ``, `${fake} was called`)
  assertEquals(r.out.match(/already in place/g)?.length, 2, r.out)
})

Deno.test(`replaces a model whose checksum does not match`, async () => {
  const home = await newHome()
  assertEquals((await install(home)).code, 0)
  await Deno.writeTextFile(join(home, MODEL), `stale`)
  const r = await install(home)
  assertEquals(r.code, 0, r.err)
  assertEquals(r.calls(`curl`).trim().split(`\n`).length, 1, r.calls(`curl`))
  assertStringIncludes(r.calls(`curl`), `ggml-small.en.bin`)
  assertEquals(await Deno.readTextFile(join(home, MODEL)), `good:${MODEL_SUM}`)
})

Deno.test(`a download with the wrong checksum fails and leaves no file at the final path`, async () => {
  const home = await newHome()
  const r = await install(home, { FAKE_CURL_BAD: `1` })
  assertEquals(r.code, 1)
  assertStringIncludes(r.err, `checksum mismatch`)
  assertEquals(await exists(join(home, MODEL)), false)
  assertEquals(await list(join(home, `.local/share/whisper.cpp/models`)), [], `no partial file`)
})

Deno.test(`fails when the cloned commit differs from the pinned one`, async () => {
  const home = await newHome()
  const r = await install(home, { FAKE_COMMIT: `deadbeef` })
  assertEquals(r.code, 1)
  assertStringIncludes(r.err, `resolved to deadbeef, expected ${COMMIT}`)
  assertEquals(r.calls(`cmake`), ``, `nothing was built`)
  assertEquals(await exists(join(home, CLI)), false)
  assertEquals(await list(join(home, `tmp`)), [], `the clone directory is removed`)
})
