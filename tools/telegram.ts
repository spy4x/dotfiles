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
//   read <peer> [limit]        Last messages of a chat, oldest first (default 30, max 200).
//                              Never marks them read: friends see read receipts.
//   unread [limit]             Chats with unread messages among the latest [limit] dialogs
//                              (default 50), with a 200-character preview of the last message.
//   reply <peer> <id> [--md] < text
//                              Send stdin as a reply to message <id>.
//   mark-read <peer>           Mark the chat read. Only on an explicit call.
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

/** Reads an optional limit argument: the default when absent, else clamped to 1..max. */
export function parseLimit(arg: string | undefined, fallback: number, max: number): number {
  if (arg === undefined) return fallback
  const n = Number(arg)
  if (!Number.isInteger(n)) throw new Error(`limit must be a whole number, got ${arg}`)
  return Math.min(Math.max(n, 1), max)
}

/** The parts of an mtcute `Message` that `read` prints. */
export interface MessageLike {
  id: number
  date: Date
  isOutgoing: boolean
  sender: { displayName: string }
  text: string
  media: { type: string } | null
  replyToMessage: { id: number | null } | null
}

/** One line of `read` output: `media` and `replyTo` appear only when the message has them. */
export function messageToJson(m: MessageLike) {
  return {
    id: m.id,
    date: m.date.toISOString(),
    out: m.isOutgoing,
    from: m.sender.displayName,
    text: m.text,
    ...(m.media && { media: m.media.type }),
    ...(m.replyToMessage?.id != null && { replyTo: m.replyToMessage.id }),
  }
}

/** The parts of an mtcute `Dialog` that `unread` prints. */
export interface DialogLike {
  peer: { id: number; displayName: string; username: string | null }
  unreadCount: number
  lastMessage: { text: string } | null
}

/** One line of `unread` output, with the last message cut to 200 characters. */
export function dialogToJson(d: DialogLike) {
  return {
    id: d.peer.id,
    name: d.peer.displayName,
    username: d.peer.username,
    unread: d.unreadCount,
    last: (d.lastMessage?.text ?? ``).slice(0, 200),
  }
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
    if (command === `read`) {
      const peer = rest[0]
      if (!peer) throw new Error(`usage: read <peer> [limit]`)
      const limit = parseLimit(rest[1], 30, 200)
      await signedIn(tg)
      const messages = []
      for await (const m of tg.iterHistory(parsePeer(peer), { limit })) {
        messages.push(messageToJson(m))
      }
      return { success: true, output: messages.reverse() }
    }
    if (command === `unread`) {
      const limit = parseLimit(rest[0], 50, 500)
      await signedIn(tg)
      const unread = []
      for await (const d of tg.iterDialogs({ limit })) {
        if (d.unreadCount > 0) unread.push(dialogToJson(d))
      }
      return { success: true, output: unread }
    }
    if (command === `reply`) {
      const [peer, id] = rest.filter((a) => !a.startsWith(`--`))
      if (!peer || !/^\d+$/.test(id ?? ``)) {
        throw new Error(`usage: reply <peer> <messageId> [--md] < message`)
      }
      const text = await readStdin()
      if (!text) throw new Error(`empty message on stdin`)
      await signedIn(tg)
      const msg = await tg.sendText(parsePeer(peer), rest.includes(`--md`) ? md(text) : text, {
        replyTo: Number(id),
      })
      return { success: true, output: { id: msg.id, chat: msg.chat.displayName } }
    }
    if (command === `mark-read`) {
      if (!rest[0]) throw new Error(`usage: mark-read <peer>`)
      await signedIn(tg)
      await tg.readHistory(parsePeer(rest[0]))
      return { success: true, output: { read: rest[0] } }
    }
    throw new Error(`unknown command: use login, find, read, unread, send, reply or mark-read`)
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
