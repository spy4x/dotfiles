#!/usr/bin/env -S deno run --allow-read --allow-write --allow-env --allow-net
// Send Telegram messages from the owner's own account (the user API, not a bot).
//
// Commands:
//   login                      Sign in once per machine. The owner types the phone number,
//                              the code Telegram sends and the 2FA password in a terminal.
//   find <text>                List chats whose name or username contains <text>.
//   send <peer> [--md] < text  Send stdin as one message. <peer> is a numeric id from
//                              `find`, an @username, a phone number, or `me`.
//                              --md parses Markdown (code blocks, bold, links).
//
// The app credentials (TELEGRAM_API_ID, TELEGRAM_API_HASH) come from the account tokens,
// ~/sync/code/homelab/.env.accounts. The session lives only on this machine, in
// ~/.local/state/telegram-agent/, outside every synced folder: it opens the whole account.
// Every command prints one JSON line `{ success, output, error }`.

import { md, TelegramClient } from "jsr:@mtcute/deno@0.32.8"
import { join } from "jsr:@std/path@^1.0.0"

const HOME = Deno.env.get(`HOME`) ?? ``
const ACCOUNTS = join(HOME, `sync/code/homelab/.env.accounts`)
const STATE_DIR = join(HOME, `.local/state/telegram-agent`)

/** Telegram app credentials from my.telegram.org. */
export interface Credentials {
  apiId: number
  apiHash: string
}

/** The JSON line every command prints. */
export interface Result {
  success: boolean
  output?: unknown
  error?: string
}

/** Reads only the two Telegram lines from an env file's text. Throws when either is missing. */
export function parseCredentials(text: string): Credentials {
  const value = (key: string) => text.match(new RegExp(`^${key}=(.*)$`, `m`))?.[1]?.trim()
  const id = value(`TELEGRAM_API_ID`)
  const apiHash = value(`TELEGRAM_API_HASH`)
  if (!id || !/^\d+$/.test(id)) throw new Error(`TELEGRAM_API_ID missing in ${ACCOUNTS}`)
  if (!apiHash || !/^[0-9a-f]{32}$/.test(apiHash)) {
    throw new Error(`TELEGRAM_API_HASH missing in ${ACCOUNTS}`)
  }
  return { apiId: Number(id), apiHash }
}

/** Turns a peer argument into what mtcute resolves: a number for an id, else the text. */
export function parsePeer(arg: string): number | string {
  return /^-?\d{5,}$/.test(arg) ? Number(arg) : arg
}

async function client(): Promise<TelegramClient> {
  const { apiId, apiHash } = parseCredentials(await Deno.readTextFile(ACCOUNTS))
  await Deno.mkdir(STATE_DIR, { recursive: true, mode: 0o700 })
  await Deno.chmod(STATE_DIR, 0o700)
  return new TelegramClient({
    apiId,
    apiHash,
    storage: join(STATE_DIR, `session.sqlite`),
    logLevel: 1,
  })
}

async function signedIn(tg: TelegramClient): Promise<TelegramClient> {
  try {
    await tg.getMe()
  } catch {
    throw new Error(`not signed in on this machine: run \`telegram.ts login\` in a terminal`)
  }
  return tg
}

/**
 * Asks for one line. Never mtcute's `tg.input`: its readline keeps reading stdin and steals the
 * bytes `hidden()` needs.
 */
export function ask(question: string): Promise<string> {
  const answer = prompt(question)
  if (answer === null) return Promise.reject(new Error(`cancelled`))
  return Promise.resolve(answer.trim())
}

/** Prompts in the terminal without echoing what is typed, so a password stays off the screen. */
export async function hidden(prompt: string): Promise<string> {
  const out = (text: string) => Deno.stdout.write(new TextEncoder().encode(text))
  await out(prompt)
  Deno.stdin.setRaw(true)
  const bytes: number[] = []
  const one = new Uint8Array(1)
  try {
    while (true) {
      if (!await Deno.stdin.read(one)) throw new Error(`cancelled`)
      const c = one[0]
      if (c === 13 || c === 10) break
      if (c === 3 || c === 4) throw new Error(`cancelled`)
      if (c === 127 || c === 8) {
        // Drop a whole UTF-8 character: its continuation bytes are 10xxxxxx.
        while (bytes.length && (bytes.at(-1)! & 0xc0) === 0x80) bytes.pop()
        bytes.pop()
      } else bytes.push(c)
    }
  } finally {
    Deno.stdin.setRaw(false)
    await out(`\n`)
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

async function readStdin(): Promise<string> {
  return (await new Response(Deno.stdin.readable).text()).trimEnd()
}

async function run(args: string[]): Promise<Result> {
  const [command, ...rest] = args
  const tg = await client()
  try {
    if (command === `login`) {
      const me = await tg.start({
        phone: () => ask(`Phone number >`),
        code: () => ask(`Code from Telegram >`),
        password: () => hidden(`2FA password (hidden) > `),
      })
      return { success: true, output: { signedInAs: me.displayName } }
    }
    if (command === `find`) {
      const text = rest.join(` `).toLowerCase()
      if (!text) throw new Error(`usage: find <text>`)
      await signedIn(tg)
      const found = []
      for await (const d of tg.iterDialogs({ limit: 500 })) {
        const p = d.peer
        const hay = `${p.displayName} ${p.username ?? ``}`.toLowerCase()
        if (hay.includes(text)) found.push({ id: p.id, name: p.displayName, username: p.username })
      }
      return { success: true, output: found }
    }
    if (command === `send`) {
      const peer = rest.find((a) => !a.startsWith(`--`))
      if (!peer) throw new Error(`usage: send <peer> [--md] < message`)
      const text = await readStdin()
      if (!text) throw new Error(`empty message on stdin`)
      await signedIn(tg)
      const msg = await tg.sendText(parsePeer(peer), rest.includes(`--md`) ? md(text) : text)
      return { success: true, output: { id: msg.id, chat: msg.chat.displayName } }
    }
    throw new Error(`unknown command: use login, find or send`)
  } finally {
    await tg.destroy()
  }
}

if (import.meta.main) {
  const result = await run(Deno.args).catch((e: Error): Result => ({
    success: false,
    error: e.message,
  }))
  console.log(JSON.stringify(result))
  Deno.exit(result.success ? 0 : 1)
}
