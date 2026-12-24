// The rules this mod enforces, as pure functions: no `$`, so `claude plugin test` checks them
// directly. register.ts wires them to events.

/** What a rule decides: nothing to say, or a refusal with the reason the model reads. */
export interface Verdict {
  readonly deny?: string
}

export const ALLOW: Verdict = {}

/** The marker every comment, issue and PR body we post starts with (global CLAUDE.md). */
export const AGENT_MARKER = `<!-- agent -->`

/** The fields of an `agent.spawn` the rules read. */
export interface Spawn {
  readonly subagentType: string
  readonly model?: string
  readonly fork: boolean
  readonly description?: string
  readonly prompt?: string
}

/** Agent types that run on Opus only (global CLAUDE.md, "Subagents"). */
const OPUS_ONLY = new Set([`implementer-xhigh`, `reviewer`, `design-reviewer`])

/** Agent types that run on Sonnet or Opus (global CLAUDE.md, "Subagents"). */
const OPUS_OR_SONNET = new Set([`implementer`])

/** Matches an implementer brief or description that writes or translates an article or blog post. */
const ARTICLE_SPAWN_RE =
  /\bblog-post\b|\b(?:write|draft|create|translate)\b[^.\n]{0,60}\b(?:blog\s+post|article|changelog\s+post|question\s+page)s?\b/i

/**
 * Judges a subagent spawn. A fork never starts: it copies the whole conversation. Every other
 * spawn must name its model; implementer runs on Sonnet or Opus (Opus only when writing an article
 * or blog post), and escalations and reviewers run on Opus.
 */
export function spawnVerdict(spawn: Spawn): Verdict {
  if (spawn.fork) {
    return {
      deny: `Never fork (global CLAUDE.md, "Subagents"): a fork copies the whole conversation. ` +
        `Start a fresh agent with a complete brief and a \`model\`.`,
    }
  }
  if (spawn.model === undefined) {
    return {
      deny: `Pass \`model\` on every Agent call: an omitted one inherits the lead's model. ` +
        `Search and inventory: haiku; implementer: sonnet (or opus for articles and strong ` +
        `exceptions); escalations and reviewers: opus.`,
    }
  }
  if (OPUS_ONLY.has(spawn.subagentType) && !spawn.model.includes(`opus`)) {
    return {
      deny: `${spawn.subagentType} runs on opus (global CLAUDE.md, "Subagents": escalations ` +
        `and reviewers run on opus).`,
    }
  }
  if (OPUS_OR_SONNET.has(spawn.subagentType)) {
    if (
      ARTICLE_SPAWN_RE.test(`${spawn.description ?? ``}\n${spawn.prompt ?? ``}`) &&
      !spawn.model.includes(`opus`)
    ) {
      return {
        deny: `Article and blog-post creation runs on opus (global CLAUDE.md, "Marketing", and ` +
          `the blog-post skill: never sonnet or haiku).`,
      }
    }
    if (!spawn.model.includes(`opus`) && !spawn.model.includes(`sonnet`)) {
      return {
        deny: `${spawn.subagentType} runs on sonnet or opus (global CLAUDE.md, "Subagents").`,
      }
    }
  }
  return ALLOW
}

/**
 * Splits a shell command into simple commands, each a list of words. Quotes group words and are
 * dropped; `;`, `&`, `|` and newlines outside quotes end a command. No expansion: `"$D"` stays
 * the word `$D`. Best effort, not a shell: a heredoc's lines read as commands of their own.
 */
export function commandsOf(command: string): string[][] {
  return simpleCommands(command, false).map((simple) => simple.words)
}

/** A heredoc a command reads: its body, and whether a quoted delimiter keeps it unexpanded. */
interface Heredoc {
  readonly quoted: boolean
  body: string
  /** Where the body sits in the command text, so it can be cut out. */
  start: number
  end: number
}

/** A simple command: its words, the heredocs it reads, and the separators before it. */
interface Simple {
  readonly words: string[]
  /** Offset of the first quote in each word, or undefined when the word has no quotes. */
  readonly quotedOffsets: (number | undefined)[]
  readonly heredocs: Heredoc[]
  /** The `;`, `&`, `|` and newline characters between the command before it and this one. */
  readonly before: string
  /**
   * Words starting with `~` whose `~`, or a character after it up to the first `/`, was quoted or
   * escaped (`'~/b.md'`, `\~/b.md`, `~'/b.md'`): no shell reads it as home (zsh does the last).
   */
  readonly quotedTilde: Set<string>
}

/**
 * `<<DELIM`, `<<-DELIM`, `<<'DELIM'`, `<<"DELIM"` or `<<\DELIM` at the start of a word: a heredoc
 * whose body starts on the next line. A `<<<` here-string and a `<<` inside a word (`x<<y`) do
 * not match. One the shell would not read as a heredoc (`$(( x << y ))`) hides the lines after it,
 * so `ghPost` still looks for posts and the body file's name in its text.
 */
const HEREDOC_START =
  /^<<(-?)[ \t]*(?:'([A-Za-z_][\w-]*)'|"([A-Za-z_][\w-]*)"|(\\?)([A-Za-z_][\w-]*))(?=[\s;&|<>)]|$)/

/**
 * `commandsOf` with each command's heredocs. With `shell`, it reads closer to the shell: a
 * heredoc's lines are its body, up to the line that holds only its delimiter (after leading tabs
 * for `<<-`); a backslash escapes the next character; a `#` that starts a word starts a comment.
 * Without it, heredoc lines read as commands of their own, and backslashes and `#` as text.
 */
function simpleCommands(command: string, shell: boolean): Simple[] {
  const commands: Simple[] = []
  let words: string[] = []
  let quotedOffsets: (number | undefined)[] = []
  let heredocs: Heredoc[] = []
  // Heredocs opened on the current line, whose bodies start after it.
  let pending: { doc: Heredoc; delimiter: string; tabs: boolean }[] = []
  let word: string | undefined
  let quote: string | undefined
  let before = ``
  let quotedTilde = new Set<string>()
  // Where in the current word its first quoted or escaped character sits.
  let quotedAt: number | undefined
  const endWord = () => {
    if (word !== undefined) {
      words.push(word)
      quotedOffsets.push(quotedAt)
      const slash = word.indexOf(`/`)
      // The `/` ending the prefix counts: zsh expands `~'/b.md'`, bash does not.
      const end = slash === -1 ? word.length : slash
      if (word.startsWith(`~`) && quotedAt !== undefined && quotedAt <= end) {
        quotedTilde.add(word)
      }
    }
    word = undefined
    quotedAt = undefined
  }
  const endCommand = () => {
    endWord()
    if (words.length > 0 || heredocs.length > 0) {
      commands.push({ words, quotedOffsets, heredocs, before, quotedTilde })
      before = ``
    }
    words = []
    quotedOffsets = []
    heredocs = []
    quotedTilde = new Set()
  }
  // Reads the pending heredocs' bodies from `from`, and returns where the command goes on.
  const readBodies = (from: number): number => {
    let at = from
    for (const { doc, delimiter, tabs } of pending) {
      // Without its delimiter line, a body runs to the end of the command, as in the shell.
      doc.start = at
      doc.end = command.length
      while (at < command.length) {
        const newline = command.indexOf(`\n`, at)
        const lineEnd = newline === -1 ? command.length : newline
        const line = command.slice(at, lineEnd)
        if ((tabs ? line.replace(/^\t+/, ``) : line) === delimiter) {
          doc.end = at
          at = lineEnd + 1
          break
        }
        at = lineEnd + 1
      }
      doc.body = command.slice(doc.start, doc.end).replace(/\n$/, ``)
    }
    pending = []
    return at
  }
  for (let i = 0; i < command.length; i++) {
    const char = command[i] ?? ``
    const next = command[i + 1] ?? ``
    const start = shell && !quote && word === undefined && char === `<`
      ? HEREDOC_START.exec(command.slice(i, i + 200))
      : null
    if (start) {
      const [text, dash, single, double, slash, bare] = start
      const doc: Heredoc = { quoted: !bare || slash === `\\`, body: ``, start: 0, end: 0 }
      heredocs.push(doc)
      pending.push({ doc, delimiter: single ?? double ?? bare ?? ``, tabs: dash === `-` })
      i += text.length - 1
    } else if (shell && char === `\\` && quote !== `'` && i + 1 < command.length) {
      // A backslash keeps the next character literal, as the shell does: `\"` ends no string. An
      // escaped `$` or backtick keeps its backslash, so the word never reads as an expansion.
      // Inside double quotes it escapes only `$`, a backtick, `"`, `\` and a newline.
      i++
      if (next === `\n`) continue
      quotedAt ??= (word ?? ``).length
      if (next === `$` || next === `\``) word = `${word ?? ``}\\${next}`
      else if (quote && !`"\\`.includes(next)) word = `${word ?? ``}\\${next}`
      else word = (word ?? ``) + next
    } else if (quote) {
      if (char === quote) quote = undefined
      else word = (word ?? ``) + char
    } else if (char === `"` || char === `'`) {
      quote = char
      word = word ?? ``
      quotedAt ??= word.length
    } else if (shell && char === `#` && word === undefined) {
      // A comment runs to the end of its line, and its text is no command or heredoc.
      const newline = command.indexOf(`\n`, i)
      i = (newline === -1 ? command.length : newline) - 1
    } else if (
      char === `&` &&
      ((word !== undefined && (word.endsWith(`>`) || word.endsWith(`<`))) || next === `>`)
    ) {
      word = (word ?? ``) + char
    } else if (/[;&|\n]/.test(char)) {
      endCommand()
      before += char
      if (char === `\n` && pending.length > 0) i = readBodies(i + 1) - 1
    } else if (/\s/.test(char)) endWord()
    else word = (word ?? ``) + char
  }
  endCommand()
  if (pending.length > 0) readBodies(command.length)
  return commands
}

/** Words that run the command after them: `sudo rm`, `then rm`, `timeout 60 rm`. */
const PREFIXES = [
  `sudo`,
  `nice`,
  `xargs`,
  `command`,
  `builtin`,
  `exec`,
  `nohup`,
  `time`,
  `env`,
  `timeout`,
  `if`,
  `then`,
  `else`,
  `elif`,
  `while`,
  `until`,
  `do`,
  `!`,
]

/** Prefix flags that take a value: `sudo -u x`, `timeout -s KILL`. */
const VALUE_FLAGS = [`-u`, `-g`, `-s`, `-k`]

/** Strips trailing `)` and unmatched `}` from a word without stripping the `}` of `${VAR}`. */
function stripGroupClose(word: string): string {
  let out = word.replace(/\)+$/, ``)
  while (out.endsWith(`}`) && out.split(`}`).length > out.split(`{`).length) {
    out = out.slice(0, -1)
  }
  return out
}

/**
 * Drops what runs before the command proper: prefixes and their flags, a `timeout` duration or
 * another number after a prefix (`nice -n 10`, `xargs -n 1`), `X=1` assignments, and a `(` or `{`
 * that opens a group. So `do (X=1 sudo -n rm` reads as `rm`.
 */
function commandProper(words: string[]): string[] {
  const rest = [...words]
  let i = 0
  while (i < rest.length) {
    const word = (rest[i] ?? ``).replace(/^[({]+/, ``)
    rest[i] = word
    if (word === `` || /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
      i++
    } else if (PREFIXES.includes(word)) {
      i++
      while (rest[i]?.startsWith(`-`)) i += VALUE_FLAGS.includes(rest[i] ?? ``) ? 2 : 1
      if (word === `timeout` || /^\d+$/.test(rest[i] ?? ``)) i++
    } else break
  }
  return rest.slice(i).map(stripGroupClose)
}

/** Where a command runs: the session's directory and the home directory, both absolute. */
export interface Where {
  readonly cwd?: string
  readonly home?: string
}

const LITERAL_PATH = `Delete by literal path: \`find "<literal path>" -delete\`, or \`rm -rf\` ` +
  `a literal path.`

/**
 * Resolves `path` the way the shell would name it, without expansion: `~` becomes `home`, a
 * relative path joins `cwd`, and `.`, `..`, a trailing `/` or `/*` fold away. Undefined when
 * the path is relative or starts with `~` and that base is unknown.
 */
function resolved(path: string, { cwd, home }: Where): string | undefined {
  let full = path
  if (full === `~` || full.startsWith(`~/`)) {
    if (!home) return undefined
    full = home + full.slice(1)
  } else if (!full.startsWith(`/`)) {
    if (!cwd) return undefined
    full = `${cwd}/${full}`
  }
  const parts: string[] = []
  for (const part of full.replace(/\/\*$/, ``).split(`/`)) {
    if (part === `..`) parts.pop()
    else if (part !== `` && part !== `.`) parts.push(part)
  }
  return `/${parts.join(`/`)}`
}

/**
 * What `path` is when Claude Code guards it even in bypass mode: `/`, a top-level directory,
 * home, or the working directory or one of its parents. Undefined for any other path.
 */
function criticalKind(path: string, where: Where): string | undefined {
  if ([`~`, `~/`].includes(path)) return `home`
  if ([`.`, `./`, `./*`, `*`].includes(path)) return `the working directory`
  if ([`..`, `../`].includes(path)) return `a parent of the working directory`
  const full = resolved(path, where)
  if (full === undefined) return undefined
  if (full === `/`) return `the root`
  if (full.split(`/`).length === 2) return `a top-level directory`
  if (where.home && full === resolved(where.home, {})) return `home`
  const cwd = where.cwd ? resolved(where.cwd, {}) : undefined
  if (cwd === full) return `the working directory`
  if (cwd?.startsWith(`${full}/`)) return `a parent of the working directory`
  return undefined
}

/** Git's global options that take the next word as their value: `git -C <dir> push`. */
const GIT_VALUE_OPTIONS = [`-C`, `-c`, `--git-dir`, `--work-tree`]

/** A git command split around its subcommand, with the `-C` dirs and `-c` settings before it. */
interface GitCommand {
  readonly sub: string
  readonly args: string[]
  readonly dirs: string[]
  readonly settings: string[]
}

/** Reads `git [global options] <subcommand> <args>`, or undefined when `words` is no git call. */
function gitCommand(words: string[]): GitCommand | undefined {
  if ((words[0] ?? ``).replace(/^\\/, ``).split(`/`).pop() !== `git`) return undefined
  const dirs: string[] = []
  const settings: string[] = []
  let i = 1
  while (words[i]?.startsWith(`-`)) {
    const option = words[i] ?? ``
    if (GIT_VALUE_OPTIONS.includes(option)) {
      if (option === `-C`) dirs.push(words[i + 1] ?? ``)
      if (option === `-c`) settings.push(words[i + 1] ?? ``)
      i += 2
    } else i++
  }
  const sub = words[i]
  return sub === undefined ? undefined : { sub, args: words.slice(i + 1), dirs, settings }
}

/** `git config` options that take the next word as their value. */
const CONFIG_VALUE_OPTIONS = [`-f`, `--file`, `--blob`, `-t`, `--type`, `--default`, `--comment`]

/**
 * Whether a git call sets `push.default`: `git config [options] push.default <value>`, `git
 * config set …`, or `git -c push.default=<value>`. Reading and unsetting it are fine.
 */
function setsPushDefault(git: GitCommand): boolean {
  const isKey = (word: string) => word.toLowerCase() === `push.default`
  if (git.settings.some((setting) => isKey(setting.split(`=`)[0] ?? ``))) return true
  if (git.sub !== `config`) return false
  const positional: string[] = []
  for (let i = 0; i < git.args.length; i++) {
    const word = git.args[i] ?? ``
    if (/^(?:--get|--unset|--list$|-l$|--remove-section|--rename-section)/.test(word)) return false
    if (CONFIG_VALUE_OPTIONS.includes(word)) i++
    else if (!word.startsWith(`-`)) positional.push(word)
  }
  if ([`get`, `unset`, `list`].includes(positional[0] ?? ``)) return false
  if (positional[0] === `set`) positional.shift()
  return isKey(positional[0] ?? ``) && positional.length >= 2
}

/** `git push` options that take the next word as their value. */
const PUSH_VALUE_OPTIONS = [`--repo`, `-o`, `--push-option`, `--receive-pack`, `--exec`]

/**
 * Whether a `git push` names `main` or `master` as a destination: `main`, `+main`, `HEAD:main`,
 * `refs/heads/main`, `:main` or `--delete main`. Tags and other branches do not count.
 */
function pushesToMain(git: GitCommand): boolean {
  if (git.sub !== `push`) return false
  const positional: string[] = []
  for (let i = 0; i < git.args.length; i++) {
    const word = git.args[i] ?? ``
    if (PUSH_VALUE_OPTIONS.includes(word)) i++
    else if (!word.startsWith(`-`)) positional.push(word)
  }
  // The first word is the remote; the refspecs follow it.
  return positional.slice(1).some((refspec) => {
    const destination = refspec.replace(/^\+/, ``).split(`:`).pop() ?? ``
    return [`main`, `master`].includes(destination.replace(/^refs\/heads\//, ``))
  })
}

/**
 * Main checkouts whose own rules send some commits straight to `main`: ai-memory's README
 * "Rules" and upwork-guide's `AGENTS.md` "Commits". Paths are relative to home.
 */
const DIRECT_TO_MAIN = [`sync/code/ai-memory`, `sync/code/upwork-guide`]

/**
 * Whether `dir` is one of the {@link DIRECT_TO_MAIN} main checkouts or inside one. Their
 * worktrees live elsewhere and stay refused.
 */
function inDirectCheckout(dir: string | undefined, home: string | undefined): boolean {
  if (dir === undefined || !home) return false
  return DIRECT_TO_MAIN.some((path) => {
    const checkout = resolved(`${home}/${path}`, {})
    return dir === checkout || dir.startsWith(`${checkout}/`)
  })
}

/** `find` primaries whose next token is a value, not an action (so `-name -delete` is no delete). */
const FIND_VALUE_PRIMARIES = new Set([
  `-name`,
  `-iname`,
  `-path`,
  `-ipath`,
  `-wholename`,
  `-iwholename`,
  `-regex`,
  `-iregex`,
  `-lname`,
  `-ilname`,
  `-samefile`,
  `-printf`,
  `-fprintf`,
  `-fprint`,
  `-fls`,
])

/** Drops shell redirection tokens (`>/dev/null`, `2>&1`, `> f`) and strips glued redirection tails. */
function withoutRedirections(words: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? ``
    if (/^(?:[0-9]*|&)(?:>>?|<<?|<&|>&|<>)$/.test(word)) {
      i++
      continue
    }
    if (/^(?:[0-9]*|&)[<>]/.test(word)) continue
    const clean = word.replace(/[<>].*$/, ``)
    if (clean) out.push(clean)
  }
  return out
}

/**
 * Judges a `find` command when it carries the `-delete` action: it must name at least one path,
 * every variable inside a path must be guarded with `${VAR:?}` (no unguarded `$VAR`, `${VAR?}` or
 * command substitution), and literal paths must not be critical (`/`, top-level, home, `.`, `..`,
 * cwd or its parents).
 */
function findDeleteVerdict(rawWords: string[], where: Where): Verdict {
  const words = withoutRedirections(rawWords)
  let i = 1
  while (i < words.length) {
    const word = words[i] ?? ``
    if (word === `-H` || word === `-L` || word === `-P` || /^-O/.test(word)) i++
    else if (word === `-D`) i += 2
    else break
  }
  if (words[i] === `--`) i++
  const paths: string[] = []
  while (i < words.length) {
    const word = words[i] ?? ``
    const unescaped = word.replace(/^\\/, ``)
    if (word.startsWith(`-`) || unescaped === `!` || unescaped === `(` || unescaped === `)`) break
    paths.push(word)
    i++
  }
  let hasDelete = false
  for (let j = i; j < words.length; j++) {
    const token = words[j] ?? ``
    if (FIND_VALUE_PRIMARIES.has(token)) {
      j++
    } else if (token === `-delete`) {
      hasDelete = true
      break
    }
  }
  if (!hasDelete) return ALLOW
  if (paths.length === 0) {
    return {
      deny: `Never run \`find -delete\` without a path: it deletes from the current directory ` +
        `(or home after bare \`cd\`). Pass a literal path or guarded \`"\${VAR:?}"\`.`,
    }
  }
  for (const path of paths) {
    const unguarded = /`|\$\(/.test(path) ||
      path.replace(/\$\{[A-Za-z_][A-Za-z0-9_]*:\?[^}]*\}/g, ``).includes(`$`)
    if (unguarded) {
      return {
        deny: `Guard every variable in \`find … -delete\` with \`\${VAR:?}\` (e.g. ` +
          `\`find "\${D:?}" -delete\`) or pass a literal path: an empty variable runs ` +
          `\`find -delete\` on the current directory. Never pass command substitutions.`,
      }
    }
    if (!path.includes(`$`)) {
      const kind = criticalKind(path, where)
      if (kind !== undefined) {
        return {
          deny: `Never \`find ${path} -delete\`: it is ${kind}. Delete only what you created.`,
        }
      }
    }
  }
  return ALLOW
}

/** `sh`/`bash`/`zsh` options that take the next token as their value. */
const SHELL_VALUE_OPTIONS = new Set([`-o`, `+o`, `-O`, `+O`, `--rcfile`, `--init-file`])

/** Inline script passed to `trap` or `sh`/`bash`/`zsh -c`, or undefined when none. */
function nestedShellCommand(
  name: string | undefined,
  words: string[],
  quotedOffsets: (number | undefined)[],
): string | undefined {
  if (name === `trap`) {
    const args = words.slice(1)
    if (args.includes(`-l`) || args.includes(`-p`)) return undefined
    const rest = args[0] === `--` ? args.slice(1) : args
    const action = rest[0]
    return rest.length >= 2 && action && action !== `-` ? action : undefined
  }
  if (name === `bash` || name === `sh` || name === `zsh`) {
    let hasC = false
    let afterDash = false
    for (let i = 1; i < words.length; i++) {
      const word = words[i] ?? ``
      const q = quotedOffsets[i]
      const op = word.search(/[<>]/)
      if (op !== -1 && (q === undefined || op < q)) {
        if (/^(?:[0-9]*|&)(?:>>?|<<?|<&|>&|<>)$/.test(word)) {
          i++
          continue
        }
        if (/^(?:[0-9]*|&)[<>]/.test(word)) continue
      }
      if (!afterDash) {
        if (word === `--`) {
          afterDash = true
          continue
        }
        if (/^-[A-Za-z]*c[A-Za-z]*$/.test(word)) hasC = true
        if (SHELL_VALUE_OPTIONS.has(word) || /^[-+][A-Za-z]*[oO]$/.test(word)) {
          i++
          continue
        }
        if (word.startsWith(`-`) || word.startsWith(`+`)) continue
      }
      return hasC ? word : undefined
    }
  }
  return undefined
}

/**
 * Judges a Bash command against the cleanup rules in the global CLAUDE.md ("Leave nothing
 * running"): `rm` and `rmdir` take only literal paths, never a critical one, `find … -delete`
 * requires literal or `${VAR:?}`-guarded non-critical paths (including inside `trap` and
 * `sh`/`bash`/`zsh -c`), no `find /` and no `ulimit -u`; and against Git Flow: `gh pr merge`
 * takes `--repo` and never `--admin`, no command sets `push.default`, and no `git push` names
 * `main` or `master` as its destination, except from a main checkout whose rules allow it (after
 * a `cd` earlier in the command, or with `-C`).
 * Claude Code stops for approval on critical paths and some substitutions even in bypass mode;
 * a refusal instead tells the agent how to retry. Best effort: it reads the command's words, not
 * what the shell would expand.
 */
export function bashVerdict(command: string, where: Where = {}): Verdict {
  return bashVerdictAt(command, where, 0)
}

function bashVerdictAt(command: string, where: Where, depth: number): Verdict {
  // The directory the next command runs in, followed through each `cd` in the command.
  let cwd = where.cwd ? resolved(where.cwd, {}) : undefined
  for (const simple of simpleCommands(command, false)) {
    const words = commandProper(simple.words)
    const quotedOffsets = simple.quotedOffsets.slice(simple.words.length - words.length)
    const name = (words[0] ?? ``).replace(/^\\/, ``).split(`/`).pop()
    if (name === `cd`) {
      const target = words.slice(1).find((word) => !word.startsWith(`-`)) ?? `~`
      cwd = resolved(target, { cwd, home: where.home })
    }
    if (depth < 3) {
      const nested = nestedShellCommand(name, words, quotedOffsets)
      if (nested !== undefined) {
        const verdict = bashVerdictAt(nested, { cwd, home: where.home }, depth + 1)
        if (verdict.deny) return verdict
      }
    }
    if (name === `rm` || name === `rmdir`) {
      const paths = words.slice(1).filter((word) => !word.startsWith(`-`))
      if (paths.some((path) => /[$`]/.test(path))) {
        return {
          deny: `Never pass \`${name}\` a path from a variable or a command substitution: an ` +
            `empty one deletes from \`/\`, and some forms (\`rm -rf $(…)\`) make Claude Code ` +
            `stop for approval even in bypass mode. ${LITERAL_PATH}`,
        }
      }
      for (const path of paths) {
        const kind = criticalKind(path, where)
        if (kind === undefined) continue
        return {
          deny: `Never \`${name}\` \`${path}\`: it is ${kind}, and Claude Code stops for ` +
            `approval on it even in bypass mode. Delete only what you created. ${LITERAL_PATH}`,
        }
      }
    }
    if (name === `find`) {
      const verdict = findDeleteVerdict(words, { cwd, home: where.home })
      if (verdict.deny) return verdict
    }
    if (words[0] === `find` && words[1] === `/`) {
      return { deny: `Never \`find /\`: search the directory that can hold the answer.` }
    }
    if (name === `ulimit` && words.slice(1).some((word) => /^-[A-Za-z]*u/.test(word))) {
      return {
        deny: `Never \`ulimit -u\`: it counts every thread the user owns, so the first fork ` +
          `fails. Cap a run with \`systemd-run --user --scope --quiet --slice-inherit ` +
          `-p TasksMax=4000 -p MemoryMax=8G timeout <seconds> <cmd>\`.`,
      }
    }
    if (name === `git` && words.includes(`push`) && words.includes(`--no-verify`)) {
      return {
        deny: `Never \`git push --no-verify\`: the pre-push hook refuses a push while ` +
          `\`deno task check\` is red. Fix the check, then push (git-flow skill, "Pre-push hook").`,
      }
    }
    const git = gitCommand(words)
    if (git && setsPushDefault(git)) {
      return {
        deny:
          `Never set \`push.default\`: with \`upstream\` and a branch tracking \`origin/main\`, ` +
          `a bare \`git push\` lands on \`main\`. Push with \`~/sync/code/dotfiles/tools/ship.sh ` +
          `pr\` or \`git push origin HEAD\` (git-flow skill, "Creating a worktree").`,
      }
    }
    if (git && pushesToMain(git)) {
      const dir = git.dirs.reduce<string | undefined>(
        (base, next) => resolved(next, { cwd: base, home: where.home }),
        cwd,
      )
      if (!inDirectCheckout(dir, where.home)) {
        return {
          deny: `Never push to the default branch (\`main\` or \`master\`): push the branch with ` +
            `\`git push origin HEAD\` and merge by PR (git-flow skill, "Merge"). Only the main ` +
            `checkouts of ai-memory and upwork-guide push straight to \`main\`, as their rules say.`,
        }
      }
    }
    // The gh shim holds the merge lock (spy4x/dotfiles#435), and a path skips the shim.
    if (name === `gh` && words[0] !== `gh` && words.some((word) => /merge/i.test(word))) {
      return {
        deny: `Call gh by name, not as \`${words[0]}\`, in a command that can merge: the ` +
          `harness-rules gh shim on PATH checks that tools/pr-is-mine.sh passed for the PR.`,
      }
    }
    if (words[0] === `gh` && words[1] === `pr` && words[2] === `merge`) {
      const verdict = mergeVerdict(words)
      if (verdict.deny) return verdict
    }
  }
  return ALLOW
}

/**
 * Judges a `gh pr merge` against the Git Flow rules: never `--admin`, which skips the branch
 * protection only the owner may lift, and always `--repo`, without which gh skips the remote
 * branch delete while the worktree exists.
 */
function mergeVerdict(words: string[]): Verdict {
  if (words.includes(`--admin`)) {
    return {
      deny: `Never pass \`--admin\` to \`gh pr merge\`: the branch protection is the owner's. ` +
        `Wait for the check with \`~/sync/code/dotfiles/tools/ci-wait.sh <owner>/<repo> <n>\` ` +
        `in the foreground with the Bash timeout at 600000, or leave the PR open and say so.`,
    }
  }
  if (!words.some((word) => word === `--repo` || word === `-R` || word.startsWith(`--repo=`))) {
    return {
      deny: `Pass \`--repo <owner>/<repo>\` to \`gh pr merge\`: without it, gh tries to delete ` +
        `the local branch, fails while its worktree exists, and skips the remote delete.`,
    }
  }
  return ALLOW
}

/**
 * Calls that make a version 4 UUID. Built from parts so this file does not hold the calls it
 * refuses: an edit to it would otherwise count them.
 */
const UUID_V4_CALLS = [`crypto.random` + `UUID`, `gen_random` + `_uuid`, `uuid_generate` + `_v4`]
  .map((name) => new RegExp(`\\b${name.replace(`.`, `\\.`)}\\s*\\(`, `g`))
  .concat(new RegExp(`\\buuid` + `v4\\s*\\(`, `gi`))

/** Source files the id rule covers: JavaScript, TypeScript and SQL. */
const CODE_FILE = /\.(?:[cm]?[jt]sx?|sql)$/i

/** How many version 4 UUID calls `text` holds. */
function uuidV4Calls(text: string): number {
  return UUID_V4_CALLS.reduce((sum, call) => sum + (text.match(call)?.length ?? 0), 0)
}

/**
 * Judges a file write against the id rule in the global CLAUDE.md ("TS style"): it refuses one
 * that adds a version 4 UUID call to a code file. `before` is the text the write replaces (the
 * file, or an Edit's `old_string`), so keeping an existing call is no refusal.
 */
export function uuidVerdict(path: string, before: string, after: string): Verdict {
  if (!CODE_FILE.test(path) || uuidV4Calls(after) <= uuidV4Calls(before)) return ALLOW
  return {
    deny: `Never create a version 4 UUID: every id is a version 7 UUID. Use \`uuidV7()\` from ` +
      `\`@spy4x/platform/universal/uuid\`, \`generate\` from \`@std/uuid/v7\` in a repo that ` +
      `does not import ts-libs, or \`uuidv7()\` in Postgres 18+ SQL. A secret token is the ` +
      `owner's choice: ask before implementing it.`,
  }
}

/** The git checkout that holds the owner's direction, relative to home. */
export const DIRECTION_CHECKOUT = `sync/code/ai-memory`

/** The owner's direction, relative to its checkout (global CLAUDE.md, "Direction"). */
export const DIRECTION_FILE = `direction.md`

/** Where the owner's direction lives, relative to home. */
export const DIRECTION_PATH = `${DIRECTION_CHECKOUT}/${DIRECTION_FILE}`

/** A context block the conversation's first message carries. */
export interface ContextBlock {
  readonly name: string
  readonly text: string
}

/**
 * A direction file's text without its HTML comments, trimmed. The comments name each section's
 * sources for whoever edits the file, and an agent reading the direction never follows them.
 */
function withoutComments(text: string | undefined): string | undefined {
  return text?.replace(/<!--[\s\S]*?-->\n*/g, ``).trim()
}

/**
 * The context block that carries direction.md, without its HTML comments, or undefined when the
 * file is missing or empty: the session then starts without it.
 */
export function directionBlock(text: string | undefined): ContextBlock | undefined {
  const direction = withoutComments(text)
  if (!direction) return undefined
  return {
    name: `direction`,
    text: `Contents of ~/${DIRECTION_PATH}, the owner's current direction ("Direction" in ` +
      `the global rules):\n\n${direction}`,
  }
}

/** The folder of per-project directions in the memory checkout (global CLAUDE.md, "Direction"). */
export const DIRECTIONS_DIR = `directions`

/** The name of the context block that carries a project direction, or the list of them. */
export const PROJECT_DIRECTION = `projectDirection`

/** A project direction file and the repositories its `repos:` line names, in lower case. */
export interface DirectionFile {
  readonly path: string
  readonly repos: readonly string[]
}

/** `owner/repo` of a git remote URL, in lower case, or undefined when the text names none. */
export function repoOf(remoteUrl: string | undefined): string | undefined {
  const match = remoteUrl?.trim().match(/[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/)
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : undefined
}

/** One line of `git grep -n '^repos:' origin/main -- directions`: the file, then its patterns. */
const REPOS_LINE = /^origin\/main:(directions\/[\w./-]+\.md):\d+:repos:(.*)$/

/** A repository pattern a direction file may name: `owner/repo`, or `owner/*`. */
const REPO_PATTERN = /^[\w.-]+\/(\*|[\w.-]+)$/

/**
 * The direction files in the output of `git grep -n '^repos:' origin/main -- directions`, each
 * with the patterns of its first `repos:` line. The folder's README, which shows the format, is
 * no direction. A path or a pattern with other characters is left out, so nothing odd reaches a
 * git command or the context.
 */
export function directionFiles(grep: string | undefined): DirectionFile[] {
  const files = new Map<string, DirectionFile>()
  for (const line of grep?.split(`\n`) ?? []) {
    const [, path, patterns] = line.match(REPOS_LINE) ?? []
    if (!path || path.endsWith(`/README.md`) || files.has(path)) continue
    const repos = patterns.toLowerCase().split(/[\s,]+/).filter((word) => REPO_PATTERN.test(word))
    files.set(path, { path, repos })
  }
  return [...files.values()]
}

/** Whether the file names this lower-case `owner/repo`, exactly or as `owner/*`. */
export function namesRepo(file: DirectionFile, repo: string): boolean {
  const owner = repo.split(`/`)[0]
  return file.repos.some((pattern) => pattern === repo || pattern === `${owner}/*`)
}

/**
 * The context block that carries the direction files naming the session's repository, without
 * their HTML comments, or undefined when none could be read. It says the text is private, because
 * the session may write to a repository other people read.
 */
export function projectDirectionBlock(
  shown: readonly { path: string; text: string | undefined }[],
): ContextBlock | undefined {
  const parts = shown.map(({ path, text }) => ({ path, text: withoutComments(text) }))
    .filter(({ text }) => text).map(({ path, text }) =>
      `Contents of ~/${DIRECTION_CHECKOUT}/${path}, the owner's direction for this session's ` +
      `repository ("Direction" in the global rules). It is private: never quote it outside this ` +
      `chat and that checkout.\n\n${text}`
    )
  return parts.length ? { name: PROJECT_DIRECTION, text: parts.join(`\n\n`) } : undefined
}

/**
 * The context block that lists the direction files for a session whose repository none of them
 * names, so it can read the one its task concerns. Undefined when there are none.
 */
export function directionListBlock(files: readonly DirectionFile[]): ContextBlock | undefined {
  if (!files.length) return undefined
  const list = [...files].sort((a, b) => a.path.localeCompare(b.path))
    .map(({ path, repos }) => `- ${path}: ${repos.join(`, `)}`)
  return {
    name: PROJECT_DIRECTION,
    text: `No project direction names this session's repository. These exist in ` +
      `~/${DIRECTION_CHECKOUT} ("Direction" in the global rules). When the task concerns one, ` +
      `read it first with \`git -C ~/${DIRECTION_CHECKOUT} show origin/main:<path>\`:\n` +
      list.join(`\n`),
  }
}

/** This count and noun, in the plural unless the count is one. */
function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? `` : `s`}`
}

/**
 * The context block that says the memory checkout is dirty or behind `origin/main`, or undefined
 * when it is neither or git could not tell. Takes the raw output of `git status --porcelain` and
 * `git rev-list --count`, each undefined when its command failed. Only counts reach the text,
 * because a file name is untrusted data.
 */
export function memoryCheckoutBlock(
  status: string | undefined,
  behindCount: string | undefined,
): ContextBlock | undefined {
  const dirty = status?.split(`\n`).filter(Boolean).length ?? 0
  const behind = /^\d+$/.test(behindCount?.trim() ?? ``) ? Number(behindCount) : 0
  if (!dirty && !behind) return undefined
  const state = [
    dirty ? `has ${counted(dirty, `uncommitted change`)}` : ``,
    behind ? `is ${counted(behind, `commit`)} behind origin/main` : ``,
  ].filter(Boolean).join(` and `)
  const advice = dirty
    ? `Never discard uncommitted changes: land your own by pull request and report the rest ` +
      `(the workspace skill, "Memory").`
    : `Fast-forward it with \`git merge --ff-only origin/main\` in that checkout.`
  return {
    name: `memoryCheckout`,
    text: `The memory checkout ~/${DIRECTION_CHECKOUT} ${state}. ${advice}`,
  }
}

/** The name of the context block that carries a repository's AGENTS.md when no CLAUDE.md does. */
export const REPO_AGENTS = `agentsMd`

/** The context returned by `prompt.context`: its blocks and, where the engine reports them, files. */
export interface LoadedContext {
  readonly blocks: readonly ContextBlock[]
  readonly instructionFiles?: readonly { readonly path: string }[]
}

/**
 * The context block that carries a repository's AGENTS.md when no CLAUDE.md imports it, or
 * undefined when the file is missing or empty. HTML comments stay intact, because AGENTS.md
 * rules name markers such as `<!-- agent -->`.
 */
export function repoAgentsBlock(
  path: string,
  text: string | undefined,
): ContextBlock | undefined {
  const body = text?.trim()
  if (!body) return undefined
  return {
    name: REPO_AGENTS,
    text: `Contents of ${path} (project instructions):\n\n${body}`,
  }
}

/**
 * Whether the engine's `prompt.context` already carries this `AGENTS.md`: as a block of its own,
 * in `instructionFiles`, or as a `Contents of <path>` section inside `claudeMd`.
 */
export function agentsMdLoaded(context: LoadedContext, agentsPath: string): boolean {
  if (context.blocks.some((block) => block.name === REPO_AGENTS)) return true
  if (context.instructionFiles?.some((file) => file.path === agentsPath)) return true
  const claudeMd = context.blocks.find((block) => block.name === `claudeMd`)?.text
  if (!claudeMd) return false
  const prefix = `Contents of ${agentsPath}`
  return claudeMd.split(`\n`).some((line) => {
    if (!line.startsWith(prefix)) return false
    const next = line[prefix.length]
    return next === undefined || next === ` ` || next === `:` || next === `(`
  })
}

/**
 * Whether a `CLAUDE.md` file imports the repository's `AGENTS.md` through Claude Code's `@`
 * include syntax, ignoring fenced code blocks, HTML comments and inline code spans. A file in
 * `.claude/CLAUDE.md` resolves relative imports from `.claude/`, so `inDotClaude` matches
 * `@../AGENTS.md` instead of `@AGENTS.md`.
 */
export function importsAgentsMd(
  claudeMd: string | undefined,
  agentsPath: string,
  inDotClaude = false,
): boolean {
  if (!claudeMd) return false
  let fence: string | undefined
  const kept: string[] = []
  for (const line of claudeMd.split(`\n`)) {
    const trimmed = line.trimStart()
    const marker = trimmed.startsWith(`\`\`\``)
      ? `\`\`\``
      : trimmed.startsWith(`~~~`)
      ? `~~~`
      : undefined
    if (marker) {
      if (fence === undefined) fence = marker
      else if (fence === marker) fence = undefined
      continue
    }
    if (fence === undefined) kept.push(line)
  }
  const plain = kept.join(`\n`).replace(/<!--[\s\S]*?-->/g, ``).replace(/`[^`]*`/g, ``)
  const targets = new Set(
    inDotClaude
      ? [`../AGENTS.md`, `./../AGENTS.md`, agentsPath]
      : [`AGENTS.md`, `./AGENTS.md`, agentsPath],
  )
  return plain.split(/\s+/).some((token) => {
    const clean = token.replace(/^[(\[]+/, ``)
    return clean.startsWith(`@`) && targets.has(clean.slice(1).replace(/[.,;:)\]]+$/, ``))
  })
}

/**
 * What a `gh` command posts: nothing, an inline body, a body read from a file, a body read from
 * standard input (`--body-file -`, usually a heredoc in the same command), or only a title (a
 * merge's commit subject, a create's or edit's `--title`), which is scanned but needs no marker.
 * `fresh` is a body file inside what a `mktemp` in the same command made, so the command alone
 * writes it. `built` is a body file the command also writes or edits with something the guard
 * cannot read (`cat .env >> b.md`, `cp`, `sed -i`, a script).
 */
export type GhPost =
  | { readonly kind: `none` }
  | { readonly kind: `inline`; readonly body: string }
  | { readonly kind: `file`; readonly path: string }
  | { readonly kind: `fresh` }
  | { readonly kind: `stdin` }
  | { readonly kind: `subject` }
  | { readonly kind: `built` }
  | { readonly kind: `unplaced` }

/** The body flags of `create`, `comment`, `edit`, `review` and `merge`. */
const BODY = { inline: [`--body`, `-b`], file: [`--body-file`, `-F`] }

/** The comment flags of `close` and `reopen`. */
const COMMENT = { inline: [`--comment`, `-c`], file: [] }

/**
 * Each posting verb's body flags: those whose value is the body, and those that name its file.
 * `close` and `reopen` post their `--comment`, `merge` its commit body.
 */
const BODY_FLAGS: Record<string, { inline: string[]; file: string[] }> = {
  create: BODY,
  comment: BODY,
  edit: BODY,
  review: BODY,
  merge: BODY,
  close: COMMENT,
  reopen: COMMENT,
}

/** Each titled verb's title flags: a merge's commit subject, a create's or edit's title. */
const TITLE_FLAGS: Record<string, string[]> = {
  create: [`--title`, `-t`],
  edit: [`--title`, `-t`],
  merge: [`--subject`, `-t`],
}

/** Every body flag of a posting verb, inline and file ones together. */
function bodyFlags(verb: string): string[] {
  const flags = BODY_FLAGS[verb]
  return flags ? [...flags.inline, ...flags.file] : []
}

/**
 * `gh issue|pr <posting verb>` anywhere in a command's words, global flags (`-R a/b`) allowed
 * between `gh` and the noun: the verb, and what follows it.
 */
const GH_POSTING =
  /(?:^|[^\w.-])gh(?:\s+-\S+(?:\s+[^\s-]\S*)?)*?\s+(?:issue|pr)\s+(create|comment|edit|review|merge|close|reopen)(?:\s(.*))?$/s

/**
 * Every value of `flags` in `words`, given as `flag value`, `--long=value`, or a short flag with
 * its value attached or after other short flags (`-bx`, `-F/abs/b.md`, `-F=/abs/b.md`, `-wb x`).
 */
function flagValues(words: string[], flags: string[]): string[] {
  const values: string[] = []
  const letters = flags.filter((flag) => /^-\w$/.test(flag)).map((flag) => flag[1]).join(``)
  const attached = new RegExp(`^-[A-Za-z]*?[${letters}](.*)$`, `s`)
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? ``
    const long = flags.find((flag) => flag.startsWith(`--`) && word.startsWith(`${flag}=`))
    const short = letters && !word.startsWith(`--`) ? attached.exec(word) : null
    if (flags.includes(word)) values.push(words[++i] ?? ``)
    else if (long) values.push(word.slice(long.length + 1))
    // gh drops the `=` of an attached short value, as in `-F=/abs/f`.
    else if (short) values.push(short[1] ? short[1].replace(/^=/, ``) : (words[++i] ?? ``))
  }
  return values
}

/**
 * Finds the body a `gh issue|pr create|comment|edit|review|close|reopen|merge` command posts,
 * reading only that command's own words, after any prefix `commandProper` drops. One with only a
 * title flag (`--title`, a merge's `--subject`) posts a `subject`, placed or not; one with neither
 * (`--fill` alone) posts none this mod can check. Heredoc lines are bodies, not commands. Fails
 * closed: a second body, a repeated body flag, or a posting call with a body flag that does not
 * start its command (inside quotes, `$(…)`, a shell function, a heredoc's text, after an unknown
 * wrapper), is `unplaced`; a body file the command also writes in a way the guard cannot read is
 * `built`.
 */
export function ghPost(command: string): GhPost {
  const commands = simpleCommands(command, true)
  // Every mention counts, a quoted heredoc's text too: what reads as a heredoc (`(( 1 <<X ))`)
  // may be lines the shell runs.
  const text = command
  const vars = new Map<string, string>()
  // The variables a `mktemp` in this command assigned, with the command that did.
  const made = new Map<string, Simple>()
  let found: GhPost = { kind: `none` }
  let poster: { readonly command: Simple; readonly paths: string[] } | undefined
  // Where an earlier `cd` in this command moved: undefined while it has not, null once a `cd` the
  // hook cannot follow ran or a command not chained to it by `&&` came after it.
  let dir: string | null | undefined
  // The plain `cd` commands followed before the post, and whether its body file is relative to
  // the folder the shell runs it in, and whether that folder is lost.
  const followed = new Set<Simple>()
  let relative = false
  let lost = false
  for (const simple of commands) {
    const { words } = simple
    // The shell might run what reads as a heredoc's text here, so a posting call in it counts.
    for (const doc of simple.heredocs) {
      const mention = postingMention(doc.body)
      if (mention === `body`) return { kind: `unplaced` }
      if (mention === `title`) found = titled(found)
    }
    const assignments = words.map((word) => /^([A-Za-z_]\w*)=([^$`]*)$/.exec(word))
    if (words.length > 0 && assignments.every((match) => match)) {
      for (const match of assignments) {
        const [, name, value] = match!
        if (assignedOnce(text, name)) vars.set(name, value)
      }
    }
    const fresh = MKTEMP.exec(words.join(` `))
    if (fresh && assignedOnce(text, fresh[1]!)) made.set(fresh[1]!, simple)
    const proper = commandProper(words)
    const sep = simple.before.replace(/\n/g, ``)
    // A failed `cd` leaves the shell where it was, and only `&&` skips what follows it then.
    if (!poster && typeof dir === `string` && sep !== `&&`) dir = null
    // After `||` or a pipe, the `cd` may not run, or runs in a subshell.
    if (!poster && words[0] === `cd` && !sep.includes(`|`)) {
      dir = movedTo(words.slice(1), dir)
      followed.add(simple)
      continue
    }
    // Global flags may sit between `gh` and the noun: `gh -R a/b pr comment`.
    while (proper[1]?.startsWith(`-`)) {
      proper.splice(1, [`-R`, `--repo`].includes(proper[1]) ? 2 : 1)
    }
    const [gh, noun, verb] = proper
    const placed = gh?.replace(/^\\/, ``).split(`/`).pop() === `gh` &&
      (noun === `issue` || noun === `pr`) && Object.hasOwn(BODY_FLAGS, verb ?? ``)
    if (!placed) {
      const mention = postingMention(words.join(` `))
      if (mention === `body`) return { kind: `unplaced` }
      // A title the hook cannot place still goes out; the whole command is scanned for it.
      if (mention === `title`) found = titled(found)
      continue
    }
    const flags = BODY_FLAGS[verb!]
    const bodies = flagValues(proper, bodyFlags(verb!))
    if (bodies.length === 0) {
      if (flagValues(proper, TITLE_FLAGS[verb!] ?? []).length > 0) found = titled(found)
      continue
    }
    const [path] = flagValues(proper, flags.file)
    // No shell expands a `~` glued to its flag (`--body-file=~/b.md`, `-F~/b.md`) or a quoted or
    // escaped one (`'~/b.md'`, `\~/b.md`), so gh would open `./~/b.md`, not the file under home
    // the hook reads. Only an unquoted separate word is.
    if (
      proper.some((word) => flagValues([word], flags.file)[0]?.startsWith(`~`)) ||
      (path !== undefined && simple.quotedTilde.has(path))
    ) {
      return { kind: `unplaced` }
    }
    const [body] = flagValues(proper, flags.inline)
    // Several inline posts (`gh issue close 1 -c …; gh issue close 2 -c …`) hold all their text in
    // the command, which is scanned whole: they read as one whose body is the first without the
    // marker, so each must carry it.
    if (found.kind === `inline` && bodies.length === 1 && path === undefined) {
      if (found.body.includes(AGENT_MARKER)) found = { kind: `inline`, body: body ?? `` }
      continue
    }
    // gh posts the last of repeated body flags; one body per command keeps the check exact. A
    // title posted earlier in the command needs no marker, and the scan covers the whole command.
    if (bodies.length > 1 || ![`none`, `subject`].includes(found.kind)) return { kind: `unplaced` }
    if (path === `-`) found = { kind: `stdin` }
    else if (path !== undefined) {
      const full = expandVars(path, vars)
      poster = { command: simple, paths: [path, full] }
      // A path that still holds a variable is refused by the caller.
      relative = !/^[/~]|[$`]/.test(full)
      if (inMade(full, made)) found = { kind: `fresh` }
      else if (!relative || dir === undefined) found = { kind: `file`, path: full }
      else {
        lost = dir === null
        found = { kind: `file`, path: dir === null ? full : `${dir}/${full}` }
      }
    } else found = { kind: `inline`, body: body ?? `` }
  }
  // A path still holding a variable is refused by the caller, which names that cause.
  const resolvable = found.kind === `fresh` || (found.kind === `file` && !/[$`]/.test(
    found.path.replace(HOME_LEAD, ``),
  ))
  if (poster && resolvable && writtenOtherwise(commands, poster.command, poster.paths)) {
    return { kind: `built` }
  }
  if (
    found.kind === `fresh` && poster &&
    !commands.every((simple) => freshSafe(simple, poster.command, made))
  ) {
    return { kind: `built` }
  }
  if (found.kind === `file` && poster) {
    if (relative && (lost || !folderKept(commands, poster.command, followed, text))) {
      return { kind: `unplaced` }
    }
    // `~` and `$HOME` expand to the shell's `HOME`, which the hook reads from its own.
    if (HOME_LEAD.test(found.path) && HOME_SET.test(text)) return { kind: `unplaced` }
  }
  return found
}

/** A mention of `HOME` other than `$HOME` or `${HOME}`: an assignment, `export`, `read`. */
const HOME_SET = /(?<!\$|\$\{)\bHOME\b/

/**
 * Commands that do not change the shell's folder themselves: programs, and builtins that do not.
 * Their words still can, before they run: a zsh glob qualifier runs code in the shell
 * (`echo /(e:'cd /etc':)`), so `folderKept` also needs every word plain. Any other command may
 * change it: `eval`, `source`, `pushd`, a function or alias (`take`, oh-my-zsh's `1`), a directory
 * name run as a command (zsh `autocd`), a loop or `if` around a `cd`.
 */
const FOLDER_KEEPERS = [`cat`, `echo`, `printf`, `mkdir`, `true`, `test`, `[`, `git`, `gh`]

/**
 * A word the shell runs no code for: literal characters, after a redirect's `>` or `>>`. A space
 * stands for a quoted word; `(`, `$`, a backtick and globs never pass.
 */
const PLAIN_WORD = /^(?:[\w./@%+,: -][\w./@%+,:= -]*)?$/

/** Whether `word` is plain (`PLAIN_WORD`), or `[` and `]` of a `test`. */
function plainWord(word: string): boolean {
  return word === `[` || word === `]` || PLAIN_WORD.test(word.replace(REDIRECT, ``))
}

/**
 * Whether the post runs in the folder the guard placed its relative body file in: every other
 * command is a followed `cd`, or an assignment or one of `FOLDER_KEEPERS` whose words, like the
 * post's, are all plain (`plainWord`); no prefix moves the post
 * (`env -C`, `sudo --chdir`); no `cdpath` steers a `cd`; and no arithmetic (`(( 1 <<X ))`) hides
 * lines the shell runs inside what reads as a heredoc.
 */
function folderKept(
  commands: Simple[],
  poster: Simple,
  followed: Set<Simple>,
  text: string,
): boolean {
  if (/\(\(|\$\[|cdpath/i.test(text)) return false
  const gh = poster.words.findIndex((word) => word.replace(/^\\/, ``).split(`/`).pop() === `gh`)
  if (poster.words.slice(0, gh).some((word) => /^(?:--chdir|-[A-Za-z]*[CD])/.test(word))) {
    return false
  }
  return commands.every((simple) => {
    const { words } = simple
    if (followed.has(simple)) return true
    if (!words.every(plainWord)) return false
    return simple === poster || FOLDER_KEEPERS.includes(commandProper(words)[0] ?? ``) ||
      (words.length > 0 && words.every((word) => /^[A-Za-z_]\w*=/.test(word)))
  })
}

/**
 * Whether `text` holds a `gh issue|pr` posting call, and with what: a body flag, only a title
 * flag, or neither (undefined).
 */
function postingMention(text: string): `body` | `title` | undefined {
  const [, posting = ``, rest] = GH_POSTING.exec(text) ?? []
  const restWords = rest?.split(/\s+/) ?? []
  if (flagValues(restWords, bodyFlags(posting)).length > 0) return `body`
  if (flagValues(restWords, TITLE_FLAGS[posting] ?? []).length > 0) return `title`
  return undefined
}

/**
 * `NAME=$(mktemp …)` as a whole command, with only literal arguments: `-d`, `-q`, `-t`, `-p
 * <dir>`, `--tmpdir[=<dir>]`, a template. Each run makes a new, empty file or folder, so what is
 * inside it when `gh` runs, the command itself wrote. `-u` makes nothing and does not match.
 */
const MKTEMP =
  /^([A-Za-z_]\w*)=\$\(mktemp(?:\s+(?:-[dqt]+|-p\s+[^\s$`()]+|--tmpdir(?:=[^\s$`()]+)?|--directory|--quiet|[^\s$`()-][^\s$`()]*))*\s*\)$/

/**
 * Whether `path` is `$NAME` or `${NAME}/a/b` for a `NAME` that a `mktemp` in this command made:
 * inside it, with no `..`, glob or other expansion that could reach a file made before.
 */
function inMade(path: string, made: Map<string, Simple>): boolean {
  const match = /^\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))((?:\/[^/$`*?[\]{}~]+)*)$/.exec(path)
  if (!match || !made.has(match[1] ?? match[2] ?? ``)) return false
  return !match[3]!.split(`/`).includes(`..`)
}

/** A word the shell passes as it is: no expansion, substitution, glob, brace or redirect. */
const LITERAL_WORD = /^[^$`*?[\]{}()<>|;&~]*$/

/**
 * Whether `simple` may run beside a post of a `mktemp` body file, so that the folder holds only
 * text the command itself holds. An allowlist, because any other command (`ln -s`, `cp -r`, `find
 * -exec`, `sh`, a script, `eval`, a glob) can reach the folder in ways no reading of the words
 * can rule out: the `mktemp` itself; the post, with no substitution in its words; a literal
 * assignment; `cd` and `mkdir -p` to a literal path or one inside the folder; `cat` whose only
 * input is a quoted heredoc; `echo` or `printf` with no substitution or glob, whose text is literal
 * when it is redirected. A redirect's target must be literal or inside the folder.
 */
function freshSafe(simple: Simple, poster: Simple, made: Map<string, Simple>): boolean {
  const { words, heredocs } = simple
  if ([...made.values()].includes(simple)) return true
  if (simple === poster) return words.every((word) => !/`|[$<>]\(/.test(word))
  const placed = (word: string) => LITERAL_WORD.test(word) || inMade(word, made)
  const [name, ...args] = words
  if (
    words.length > 0 && words.every((word) => /^[A-Za-z_]\w*=[^$`*?[\]{}()<>|;&~]*$/.test(word))
  ) {
    return heredocs.length === 0
  }
  if (name === `cd`) return heredocs.length === 0 && args.length <= 1 && args.every(placed)
  if (name === `mkdir`) {
    return heredocs.length === 0 && args.length > 0 &&
      args.every((arg) => arg === `-p` || placed(arg))
  }
  if (name !== `cat` && name !== `echo` && name !== `printf`) return false
  const text: string[] = []
  const targets: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? ``
    if (!REDIRECT.test(arg)) text.push(arg)
    else if (arg.replace(REDIRECT, ``) !== ``) targets.push(arg.replace(REDIRECT, ``))
    else targets.push(args[++i] ?? ``)
  }
  if (!targets.every(placed)) return false
  if (name === `cat`) {
    return text.length === 0 && heredocs.length > 0 && heredocs.every((doc) => doc.quoted)
  }
  return heredocs.length === 0 &&
    text.every((arg) =>
      !/`|[$<>]\(|[*?[]/.test(arg) && (targets.length === 0 || !arg.includes(`$`))
    )
}

/** A redirect word: `>`, `>>`, `2>`, `&>`, or one with its target attached (`>b.md`). */
const REDIRECT = /^(?:\d*|&)>>?/

/**
 * Whether a command other than `poster` names the body file at `paths` (by its last part, as the
 * shell might reach it from another folder) and is not a writer whose text the command itself
 * holds: `cat` fed only by a heredoc the shell does not expand, or `echo` or `printf` with literal
 * text. Such a command (`cat .env >> b.md`, `cp`, `sed -i`, a script that opens the file) can put
 * text in the body that the scan of the command never sees.
 */
function writtenOtherwise(commands: Simple[], poster: Simple, paths: string[]): boolean {
  const names = [...new Set(paths.map((path) => braceless(path).split(`/`).pop() ?? ``))]
    .filter((name) => name !== ``)
  const named = (word: string) => {
    const target = braceless(word.replace(REDIRECT, ``))
    return names.some((name) => target === name || target.endsWith(`/${name}`))
  }
  const mentioned = (body: string) =>
    names.some((name) =>
      new RegExp(`(?<![\\w.$-])${name.replace(/[.*+?^${}()|[\]\\]/g, `\\$&`)}(?![\\w.-])`)
        .test(braceless(body))
    )
  return commands.some((simple) => {
    if (simple === poster || literalWriter(simple)) return false
    const words = simple.words.filter((word) => !/^[A-Za-z_]\w*=[^$`]*$/.test(word))
    return words.some(named) || simple.heredocs.some((doc) => mentioned(doc.body))
  })
}

/** `${NAME}` written as `$NAME`, so both spellings of a path compare equal. */
function braceless(text: string): string {
  return text.replace(/\$\{([A-Za-z_]\w*)\}/g, `$$$1`)
}

/**
 * Whether `simple` writes only text the command holds: `cat` whose only arguments are output
 * redirects, fed by heredocs the shell does not expand (a quoted delimiter, or no `$` or backtick
 * in the body), or `echo` or `printf` with no `$` or backtick outside its redirects.
 */
function literalWriter(simple: Simple): boolean {
  const [name, ...args] = commandProper(simple.words)
  const text: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? ``
    if (REDIRECT.test(arg)) i += arg.replace(REDIRECT, ``) === `` ? 1 : 0
    else text.push(arg)
  }
  if (name === `cat`) {
    return text.length === 0 && simple.heredocs.length > 0 &&
      simple.heredocs.every((doc) => doc.quoted || !/[$`]/.test(doc.body))
  }
  return (name === `echo` || name === `printf`) && simple.heredocs.length === 0 &&
    text.every((arg) => !/[$`]/.test(arg))
}

/** What a command posts once a title is found too: a title, unless a body was found already. */
function titled(found: GhPost): GhPost {
  return found.kind === `none` ? { kind: `subject` } : found
}

/** A leading `~/`, `$HOME` or `${HOME}`, which the shell makes home. */
const HOME_LEAD = /^(?:~(?=\/)|\$HOME(?!\w)|\$\{HOME\})/

/**
 * Where a plain `cd` with `args` moves from `dir`: a literal path, joined to `dir` when relative,
 * or `$HOME` for a bare `cd`, with `.` and `..` folded as the shell's logical `cd` folds them.
 * Null for what the hook cannot follow: a flag, `-`, `+1`, a second argument, an empty one, any
 * character that could expand (`$`, a backtick, a glob, `~user`, zsh `=cmd`), an oh-my-zsh `...`,
 * or a `..` above a folder the hook does not know.
 */
function movedTo(args: string[], dir: string | null | undefined): string | null {
  const rest = args[0] === `--` ? args.slice(1) : args
  if (rest.length > 1) return null
  const to = rest[0] === undefined || rest[0] === `~` ? `$HOME` : rest[0]
  if (to === `` || /^[-+]/.test(to) || /(?:^|\/)\.{3,}(?:\/|$)/.test(to)) return null
  if (!/^[\w./@%+,:-]*$/.test(to.replace(HOME_LEAD, ``))) return null
  if (to.startsWith(`/`) || HOME_LEAD.test(to) || dir === undefined) return folded(to)
  return dir === null ? null : folded(`${dir}/${to}`)
}

/**
 * Folds `.` and `..` in `path` without reading the disk, keeping its lead (`/`, `$HOME`, `~`).
 * Null when a `..` climbs above a lead other than `/`, or above the start of a relative path.
 */
function folded(path: string): string | null {
  const lead = /^(?:\/|\$HOME(?=\/|$)|\$\{HOME\}(?=\/|$)|~(?=\/))/.exec(path)?.[0] ?? ``
  const parts: string[] = []
  for (const part of path.slice(lead.length).split(`/`)) {
    if (part === `..`) {
      if (parts.length > 0) parts.pop()
      else if (lead !== `/`) return null
    } else if (part !== `` && part !== `.`) parts.push(part)
  }
  if (lead === `/`) return `/${parts.join(`/`)}`
  if (lead === ``) return parts.length > 0 ? parts.join(`/`) : `.`
  return [lead, ...parts].join(`/`)
}

/** Expands a leading home in `path`; undefined when the shell would still change it. */
function homeExpanded(path: string, home: string | undefined): string | undefined {
  if (HOME_LEAD.test(path) && !home) return undefined
  const full = path.replace(HOME_LEAD, home ?? ``)
  // A glob or brace (`b?.md`, `{a,b}.md`, zsh `=cmd`) names another file than the one written.
  return /[$`*?[\]{}()<>]|^[~=]/.test(full) ? undefined : full
}

/**
 * The body-file path the shell hands `gh`, with a leading `~/`, `$HOME` or `${HOME}` made home
 * and a relative path joined to the session's directory. Undefined when the shell would still
 * change it (`$`, a backtick, `~user`, a glob) or the home or directory it needs is unknown: the
 * hook could then read a different file from the one `gh` posts.
 */
export function bodyFilePath(path: string, { cwd, home }: Where): string | undefined {
  const full = homeExpanded(path, home)
  if (full === undefined || full.startsWith(`/`)) return full
  return cwd?.startsWith(`/`) ? `${cwd}/${full}` : undefined
}

/** The first `gh issue|pr <posting verb>` a command names, for the command a refusal suggests. */
const GH_NOUN_VERB = /\bgh\b.*?\b(issue|pr)\s+(create|comment|edit|review|merge|close|reopen)\b/s

/**
 * The one command to send instead of `command`'s post: the same noun and verb, written plainly,
 * with its body in a file (a `close` or `reopen` takes its comment inline).
 */
function plainPost(command: string): string {
  const [, noun = `pr`, verb = `comment`] = GH_NOUN_VERB.exec(command) ?? []
  if (verb === `create`) {
    return `gh ${noun} create --repo <owner>/<repo> --title "<title>" --body-file <absolute path>`
  }
  if (verb === `close` || verb === `reopen`) {
    return `gh ${noun} ${verb} <n> --repo <owner>/<repo> --comment "${AGENT_MARKER} <text>"`
  }
  return `gh ${noun} ${verb} <n> --repo <owner>/<repo> --body-file <absolute path>`
}

/** Judges a posting gh call the guard cannot read (`ghPost` returned `unplaced`). */
export function unplacedVerdict(command: string): Verdict {
  return {
    deny: `This command posts with \`gh issue\` or \`gh pr\` in a form the guard cannot read: ` +
      `after a wrapper it does not know or inside a shell function, inside quotes or \`$(…)\`, ` +
      `as a second post, in a heredoc's text, or with a body file named through a variable or ` +
      `glob it cannot resolve, or with a \`~\` glued to its flag (\`--body-file=~/b.md\`) or ` +
      `quoted or escaped (\`'~/b.md'\`, \`\\~/b.md\`), which no shell expands to home. ` +
      `A relative body file needs every other command to keep the ` +
      `folder: only a literal \`cd <dir> &&\` chained to the post may move it, never \`eval\`, ` +
      `\`pushd\`, a function or a \`cd\` that may not run; else pass its absolute path. ` +
      `Make it the only post, written ` +
      `plainly, with at most \`timeout <n>\`, \`sudo\`, \`env\` or \`X=1\` before it and one ` +
      `body flag: \`${plainPost(command)}\`. The body file may be written earlier in the same ` +
      `command by \`cat > <path> <<'EOF'\`, in a folder from \`D=$(mktemp -d)\`. Write a file ` +
      `whose text mentions such a call with the Write tool, not a heredoc.`,
  }
}

/** Judges a post whose body file the command also writes another way (`ghPost`: `built`). */
export function builtVerdict(command: string): Verdict {
  return {
    deny: `This command also writes or edits the body file with something other than ` +
      `\`cat > <path> <<'EOF'\`, \`printf\` or \`echo\` (\`cat <file> >>\`, \`cp\`, \`sed -i\`, ` +
      `a script), so the guard cannot see all that \`gh\` would post. Write or edit the file in a ` +
      `command of its own, starting with \`${AGENT_MARKER}\`, then post it with ` +
      `\`${plainPost(command)}\`.`,
  }
}

/**
 * Whether `name` appears in the command only as one assignment and as `$NAME` or `${NAME}`
 * references. Any other mention (`D[0]=`, `eval D\\=`, `read D`, a second `D=`) may change it, so
 * the value it was given would not be the one `gh` sees.
 */
function assignedOnce(command: string, name: string): boolean {
  const bare = [...command.matchAll(new RegExp(`(\\$\\{?)?(?<![\\w])${name}(?!\\w)`, `g`))]
    .filter((match) => !match[1])
  return bare.length === 1
}

/**
 * Replaces `$NAME` and `${NAME}` in a body-file path with a literal value the same command assigned
 * earlier (`D=/tmp/x && gh pr edit 5 --body-file $D/b.md`), so the hook can read the file. A name
 * with no such assignment stays as it is, and the file then cannot be read.
 */
function expandVars(path: string, vars: Map<string, string>): string {
  // An escaped `\$D` is the text `$D` to the shell, so it is left as it is.
  return path.replace(/(?<!\\)\$\{?([A-Za-z_]\w*)\}?/g, (text, name) => vars.get(name) ?? text)
}

/** Judges a body we are about to post: it must carry the agent marker. */
export function markerVerdict(text: string): Verdict {
  return text.includes(AGENT_MARKER) ? ALLOW : {
    deny: `Start every comment, issue and PR body with \`${AGENT_MARKER}\`: a comment ` +
      `without it reads as the owner's. Make it the body's first line. A body file that can be ` +
      `read must hold it itself: a marker added in the same command (\`sed -i\`) or in a shell ` +
      `comment does not count. One written in this same command cannot be read yet: write the ` +
      `file in a command of its own and pass its literal path.`,
  }
}

/**
 * Judges what gitleaks said about a body: exit 0 is clean, 1 is a finding, anything else is a
 * failed scan. Both of the last refuse: a secret-bearing send fails closed.
 */
export function leakVerdict(exitCode: number): Verdict {
  if (exitCode === 0) return ALLOW
  return {
    deny: exitCode === 1
      ? `gitleaks found a secret in this body. Replace it with <REDACTED:KIND> before posting.`
      : `The gitleaks scan of this body failed (exit ${exitCode}), so it was not posted.`,
  }
}

/** Where the mod's `gh` shim lives under home once installed (`~/.claude/mods/harness-rules/`). */
export const GH_SHIM_DIR = `.claude/mods/harness-rules/bin`

/**
 * The command with `binDir` first on PATH, so every `gh` it runs, from a script or `xargs` too,
 * goes through the mod's shim, which scans what a post would send. Throws on a single quote in
 * `binDir`, which would end the quoted path. A command that already starts with that line is
 * kept as is: auto mode refuses a rewritten call and asks for the rewrite to be sent again, so
 * adding the line again would refuse every resend (spy4x/dotfiles#604).
 */
export function withGhShim(command: string, binDir: string): string {
  if (binDir.includes(`'`)) throw new Error(`The gh shim's directory holds a quote: ${binDir}`)
  const line = `export PATH='${binDir}':"$PATH"\n`
  return command.startsWith(line) ? command : line + command
}

/**
 * A `.age` path segment: a folder named exactly `.age`, ended by `/`, a word's end or a glob.
 * `.env.age`, `foo.age` and `--age` do not match.
 */
const AGE_SEGMENT = /(?:^|[\s/"'=<>:;(|&`{,])\.age(?=$|[\s/"';|&)<>`*?[,}])/

/**
 * Judges a shell command, or one path, against the age key rule: a `.age` folder holds the key
 * that decrypts every env file, so no agent reads, copies or writes anything there. Claude Code's
 * `Read(//**\/.age/**)` deny covers its Read tool; this covers the shell and Codex. Best effort:
 * it reads the text, so a path built at run time (`"$A"age`) passes.
 */
export function ageVerdict(text: string): Verdict {
  if (!AGE_SEGMENT.test(text)) return ALLOW
  return {
    deny: `Never read, copy or write a path inside a \`.age\` folder: it holds the age key. To ` +
      `decrypt a worktree's env, run \`deno run --allow-read --allow-write --allow-run=git ` +
      `~/sync/code/dotfiles/tools/env-key-copy.ts\`, then \`deno task env:decrypt\` (git-flow ` +
      `skill, "Env setup").`,
  }
}
