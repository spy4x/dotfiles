import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1.0.19"
import { fromFileUrl, join } from "jsr:@std/path@^1.0.0"

const DESKTOP = fromFileUrl(new URL(`./claude-desktop-as.sh`, import.meta.url))
const inherited = {
  ANTHROPIC_API_KEY: `other`,
  ANTHROPIC_CUSTOM_HEADERS: `other`,
  CLAUDE_CONFIG_DIR: `other`,
  ANTHROPIC_AUTH_TOKEN: `other`,
  ANTHROPIC_BASE_URL: `https://other.example.com`,
  CLAUDE_CODE_OAUTH_TOKEN: `other`,
  CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR: `5`,
  CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR: `6`,
  token: `inherited`,
  CLAUDE_CODE_USE_BEDROCK: `1`,
  CLAUDE_CODE_USE_VERTEX: `1`,
  CLAUDE_CODE_USE_FOUNDRY: `1`,
}
const CLI = fromFileUrl(new URL(`./claude-as.sh`, import.meta.url))

/** A temp home with a fake binary that prints its arguments and its token, removed afterwards. */
async function withHome(body: (home: string, fake: string) => Promise<void>): Promise<void> {
  const home = await Deno.makeTempDir({ prefix: `claude-accounts-` })
  try {
    const fake = join(home, `fake-bin`)
    await Deno.writeTextFile(join(home, `claude`), `#!/bin/sh\nexit 99\n`, { mode: 0o755 })
    await Deno.writeTextFile(
      fake,
      `#!/usr/bin/env bash
if [[ -n "$ANTHROPIC_CUSTOM_HEADERS$CLAUDE_CONFIG_DIR" ]]; then exit 96; fi
if [[ -n "$ANTHROPIC_API_KEY$ANTHROPIC_AUTH_TOKEN$ANTHROPIC_BASE_URL" ]]; then exit 98; fi
if [[ -n "$CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR$CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR$token" ]]; then exit 97; fi
if [[ -n "$CLAUDE_CODE_USE_BEDROCK$CLAUDE_CODE_USE_VERTEX$CLAUDE_CODE_USE_FOUNDRY" ]]; then exit 98; fi
printf '%s\\n' "args: $*" "token: \${CLAUDE_CODE_OAUTH_TOKEN:-none}"\n`,
      { mode: 0o755 },
    )
    await body(home, fake)
  } finally {
    await Deno.remove(home, { recursive: true })
  }
}

async function run(script: string, args: string[], env: Record<string, string>, input = ``) {
  const child = new Deno.Command(script, {
    args,
    env: { PATH: `${env.HOME}:/usr/bin:/bin`, ...env },
    clearEnv: true,
    stdin: `piped`,
    stdout: `piped`,
    stderr: `piped`,
  }).spawn()
  const writer = child.stdin.getWriter()
  await writer.write(new TextEncoder().encode(input))
  await writer.close()
  const out = await child.output()
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
  return { code: out.code, stdout: decode(out.stdout), stderr: decode(out.stderr) }
}

/** The permission bits of a path, e.g. 0o600. */
async function mode(path: string): Promise<number> {
  return (await Deno.stat(path)).mode! & 0o777
}

Deno.test(`starts the desktop app on the profile's own data folder`, async () => {
  await withHome(async (home, fake) => {
    const out = await run(DESKTOP, [`work`, `claude://x`], { HOME: home, CLAUDE_DESKTOP_BIN: fake })
    assertEquals(out.code, 0, out.stderr)
    assertStringIncludes(out.stdout, `args: --user-data-dir=${home}/.config/Claude-work claude://x`)
  })
})

Deno.test(`refuses a profile name that could leave the config folder`, async () => {
  await withHome(async (home, fake) => {
    for (const script of [DESKTOP, CLI]) {
      const out = await run(script, [`../x`], {
        HOME: home,
        CLAUDE_DESKTOP_BIN: fake,
        CLAUDE_BIN: fake,
      })
      assert(out.code !== 0)
      assertEquals(out.stdout, ``)
    }
  })
})

Deno.test(`refuses a CLI profile name that reaches a token outside its folder`, async () => {
  await withHome(async (home, fake) => {
    // `x/../work` resolves to ~/.config/work/token: without the name check the CLI would run.
    await Deno.mkdir(join(home, `.config/claude-x`), { recursive: true })
    await Deno.mkdir(join(home, `.config/work`), { recursive: true })
    await Deno.writeTextFile(join(home, `.config/work/token`), `stray-token`)
    const out = await run(CLI, [`x/../work`, `auth`, `status`], { HOME: home, CLAUDE_BIN: fake })
    assert(out.code !== 0)
    assertEquals(out.stdout, ``)
    assertStringIncludes(out.stderr, `claude-as <profile> --setup`)
  })
})

Deno.test(`--setup stores the token in a folder and file only you can read`, async () => {
  await withHome(async (home, fake) => {
    const out = await run(
      CLI,
      [`work`, `--setup`],
      { HOME: home, CLAUDE_BIN: fake, ...inherited },
      `tok\n`,
    )
    assertEquals(out.code, 0, out.stderr)
    assertStringIncludes(out.stdout, `args: setup-token\ntoken: none\n`)
    const dir = join(home, `.config/claude-work`)
    assertEquals(await mode(dir), 0o700)
    assertEquals(await mode(join(dir, `token`)), 0o600)
    assertEquals(await Deno.readTextFile(join(dir, `token`)), `tok`)
  })
})

Deno.test(`--setup narrows an existing wider token file to 600`, async () => {
  await withHome(async (home, fake) => {
    const token = join(home, `.config/claude-work/token`)
    await Deno.mkdir(join(home, `.config/claude-work`), { recursive: true })
    await Deno.writeTextFile(token, `old`)
    await Deno.chmod(token, 0o644)
    const out = await run(CLI, [`work`, `--setup`], { HOME: home, CLAUDE_BIN: fake }, `new\n`)
    assertEquals(out.code, 0, out.stderr)
    assertEquals(await mode(token), 0o600)
    assertEquals(await Deno.readTextFile(token), `new`)
  })
})

Deno.test(`--setup refuses an empty token and saves nothing`, async () => {
  await withHome(async (home, fake) => {
    const out = await run(CLI, [`work`, `--setup`], { HOME: home, CLAUDE_BIN: fake }, `\n`)
    assert(out.code !== 0)
    assertStringIncludes(out.stderr, `Empty token, nothing saved.`)
    const saved = await Deno.stat(join(home, `.config/claude-work/token`)).catch(() => null)
    assertEquals(saved, null)
  })
})

Deno.test(`installs a menu entry that starts the profile, with its own icon`, async () => {
  await withHome(async (home) => {
    // Stands in for ImageMagick: copies the source icon (first argument) to the target (last).
    const magick = join(home, `fake-magick`)
    await Deno.writeTextFile(magick, `#!/usr/bin/env bash\ncp "$1" "\${@: -1}"\n`, { mode: 0o755 })
    const icon = join(home, `source.png`)
    await Deno.writeTextFile(icon, `png`)
    const env = { HOME: home, MAGICK: magick, CLAUDE_DESKTOP_ICON: icon }
    const out = await run(DESKTOP, [`--install`, `work`, `Work Co`], env)
    assertEquals(out.code, 0, out.stderr)
    const entry = await Deno.readTextFile(
      join(home, `.local/share/applications/claude-desktop-work.desktop`),
    )
    assertStringIncludes(entry, `Name=Claude Work Co\n`)
    assertStringIncludes(entry, `Exec="${home}/.local/bin/claude-desktop-as" work %U\n`)
    assertStringIncludes(entry, `Icon=claude-desktop-work\n`)
    const installed = join(home, `.local/share/icons/hicolor/256x256/apps/claude-desktop-work.png`)
    assertEquals(await Deno.readTextFile(installed), `png`)
  })
})

Deno.test(`runs the CLI with the profile's stored token`, async () => {
  await withHome(async (home, fake) => {
    await Deno.mkdir(join(home, `.config/claude-work`), { recursive: true })
    await Deno.writeTextFile(join(home, `.config/claude-work/token`), `test-token`)
    const out = await run(CLI, [`work`, `auth`, `status`], {
      HOME: home,
      CLAUDE_BIN: fake,
      ...inherited,
    })
    assertEquals(out.code, 0, out.stderr)
    assertEquals(out.stdout, `args: auth status\ntoken: test-token\n`)
  })
})

Deno.test(`refuses to run the CLI on a profile that has no token yet`, async () => {
  await withHome(async (home, fake) => {
    const out = await run(CLI, [`work`], { HOME: home, CLAUDE_BIN: fake })
    assert(out.code !== 0)
    assertEquals(out.stdout, ``)
    assertStringIncludes(out.stderr, `claude-as work --setup`)
  })
})

Deno.test(`a blank profile token cannot fall back to the active login`, async () => {
  await withHome(async (home, fake) => {
    await Deno.mkdir(join(home, `.config/claude-work`), { recursive: true })
    await Deno.writeTextFile(join(home, `.config/claude-work/token`), `  \n`)
    const out = await run(CLI, [`work`], { HOME: home, CLAUDE_BIN: fake })
    assertEquals(out.code, 1)
    assertEquals(out.stdout, ``)
  })
})
