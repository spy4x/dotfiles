import { assertEquals, assertThrows } from "jsr:@std/assert@1.0.19"
import { parseCredentials, parsePeer } from "./telegram.ts"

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
