import { assertEquals, assertThrows } from "jsr:@std/assert@1.0.19"
import { dialogToJson, messageToJson, parseCredentials, parseLimit, parsePeer } from "./telegram.ts"

const HASH = `0123456789abcdef0123456789abcdef`

Deno.test(`reads the two Telegram lines and ignores other tokens`, () => {
  const text = `JSR_TOKEN=x\nTELEGRAM_API_ID=12345\nTELEGRAM_API_HASH=${HASH}\nNTFY_TOKEN=y\n`
  assertEquals(parseCredentials(text), { apiId: 12345, apiHash: HASH })
})

Deno.test(`rejects a missing or malformed hash`, () => {
  assertThrows(() => parseCredentials(`TELEGRAM_API_ID=12345\n`), Error, `TELEGRAM_API_HASH`)
  assertThrows(
    () => parseCredentials(`TELEGRAM_API_ID=12345\nTELEGRAM_API_HASH=nothex\n`),
    Error,
    `TELEGRAM_API_HASH`,
  )
})

Deno.test(`rejects a missing id`, () => {
  assertThrows(() => parseCredentials(`TELEGRAM_API_HASH=${HASH}\n`), Error, `TELEGRAM_API_ID`)
})

Deno.test(`treats long numbers as ids and the rest as names`, () => {
  assertEquals(parsePeer(`123456789`), 123456789)
  assertEquals(parsePeer(`-1001234567890`), -1001234567890)
  assertEquals(parsePeer(`@artyom`), `@artyom`)
  assertEquals(parsePeer(`me`), `me`)
  assertEquals(parsePeer(`+84123456789`), `+84123456789`)
})

Deno.test(`uses the default limit when none is given and clamps to the maximum`, () => {
  assertEquals(parseLimit(undefined, 30, 200), 30)
  assertEquals(parseLimit(`5`, 30, 200), 5)
  assertEquals(parseLimit(`999`, 30, 200), 200)
  assertEquals(parseLimit(`0`, 30, 200), 1)
})

Deno.test(`rejects a limit that is not a number`, () => {
  assertThrows(() => parseLimit(`many`, 30, 200), Error, `limit`)
})

const peer = { displayName: `Ann` }

Deno.test(`maps a plain message and leaves out media and replyTo`, () => {
  const m = { id: 7, date: new Date(0), isOutgoing: false, sender: peer, text: `hi`, media: null }
  assertEquals(messageToJson({ ...m, replyToMessage: null }), {
    id: 7,
    date: `1970-01-01T00:00:00.000Z`,
    out: false,
    from: `Ann`,
    text: `hi`,
  })
})

Deno.test(`maps media type and reply id when present`, () => {
  const m = {
    id: 8,
    date: new Date(0),
    isOutgoing: true,
    sender: peer,
    text: ``,
    media: { type: `photo` },
    replyToMessage: { id: 3 },
  }
  const json = messageToJson(m)
  assertEquals(json.media, `photo`)
  assertEquals(json.replyTo, 3)
  assertEquals(json.out, true)
})

Deno.test(`maps a dialog and cuts a long last message to 200 characters`, () => {
  const d = {
    peer: { id: 42, displayName: `Ann`, username: `ann` },
    unreadCount: 3,
    lastMessage: { text: `x`.repeat(500) },
  }
  const json = dialogToJson(d)
  assertEquals(json.unread, 3)
  assertEquals(json.last.length, 200)
  assertEquals(json.id, 42)
  assertEquals(dialogToJson({ ...d, lastMessage: null }).last, ``)
})
