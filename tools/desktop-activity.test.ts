import { assertEquals } from "jsr:@std/assert@1.0.19"

const locked = `Remote=no\nType=wayland\nLockedHint=yes`
const open = `Type=x11\nLockedHint=no\nRemote=no`
const setQuota = `--user set-property --runtime app-issuemill.slice CPUQuota=`

/** Isolate both system tools so a test can never change the real user manager. */
async function check(sessions: string, quota: string, first = ``, second = ``, fail = ``) {
  const dir = await Deno.makeTempDir()
  try {
    await Deno.writeTextFile(
      `${dir}/loginctl`,
      `#!/bin/bash
[[ $DEPTH ]] && exit 99
export DEPTH=1
[[ $FAIL == "$1" ]] && exit 2
case "$1 $2" in
  "show-user $UID") echo "$SESSIONS" ;;
  "show-session 1") echo "$FIRST" ;;
  "show-session c2") echo "$SECOND" ;;
  *) exit 3 ;;
esac
`,
      { mode: 0o755 },
    )
    await Deno.writeTextFile(
      `${dir}/systemctl`,
      `#!/bin/bash
[[ $DEPTH ]] && exit 99
export DEPTH=1
[[ $FAIL == "$2" ]] && exit 4
case "$*" in
  "--user show app-issuemill.slice -p CPUQuotaPerSecUSec --value") echo "$QUOTA" ;;
  "--user set-property "*) echo "$*" ;;
  *) exit 5 ;;
esac
`,
      { mode: 0o755 },
    )
    const result = await new Deno.Command(`/bin/bash`, {
      args: [new URL(`./desktop-activity.sh`, import.meta.url).pathname],
      clearEnv: true,
      env: {
        PATH: dir,
        SESSIONS: sessions,
        QUOTA: quota,
        FIRST: first,
        SECOND: second,
        FAIL: fail,
      },
    }).output()
    return [result.code, new TextDecoder().decode(result.stdout).trim()]
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

Deno.test(`lock or logout lifts only the runtime quota`, async () => {
  assertEquals(await check(`Sessions=1`, `10s`, locked), [0, setQuota])
  assertEquals(await check(`Sessions=`, `10s`), [0, setQuota])
  for (
    const other of [open.replace(`Remote=no`, `Remote=yes`), `Type=tty\nRemote=no\nLockedHint=no`]
  ) {
    assertEquals(await check(`Sessions=1 c2`, `10s`, locked, other), [0, setQuota])
  }
})

Deno.test(`one unlocked local desktop restores headroom`, async () => {
  assertEquals(await check(`Sessions=1 c2`, `infinity`, locked, open), [0, setQuota + `1000%`])
})

Deno.test(`unchanged quota skips the write in both modes`, async () => {
  assertEquals(await check(`Sessions=1`, `10s`, open), [0, ``])
  assertEquals(await check(`Sessions=1`, `infinity`, locked), [0, ``])
})

Deno.test(`failed and ambiguous reads restore headroom and report failure`, async () => {
  for (const fail of [`show-user`, `show-session`, `show`]) {
    const [code, write] = await check(`Sessions=1`, `infinity`, locked, ``, fail)
    assertEquals([code !== 0, write], [true, setQuota + `1000%`], fail)
  }
  for (const session of [`Remote=no\nType=wayland`, `Type=x11\nLockedHint=yes`, `Type=unknown`]) {
    assertEquals(await check(`Sessions=1`, `infinity`, session), [1, setQuota + `1000%`])
  }
  assertEquals(await check(``, `infinity`), [1, setQuota + `1000%`])
  assertEquals(await check(`Sessions=1`, `?`, locked), [1, setQuota + `1000%`])
  assertEquals(await check(`Sessions=1`, `infinity`, open + `\nLockedHint=yes`), [
    1,
    setQuota + `1000%`,
  ])
})

Deno.test(`a rejected quota change fails the service`, async () => {
  assertEquals(await check(`Sessions=1`, `10s`, locked, ``, `set-property`), [4, ``])
})
