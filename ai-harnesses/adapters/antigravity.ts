// Google Antigravity (App and the `agy` CLI): `AGENTS.md`, `skills/<name>/SKILL.md` and
// `agents/<name>.md` in `~/.gemini/config`. No settings or MCP servers yet.

import { type Adapter, markdown, modelFor, type RenderedFile } from "./shared.ts"
import { targets } from "../source.ts"

export const antigravity: Adapter = {
  name: `antigravity`,
  render(source, config) {
    const files: RenderedFile[] = [{ path: `AGENTS.md`, content: source.rules }]

    // Antigravity has no switch for an explicit-only skill, so a user-invoked one renders the same.
    for (const { meta, body, files: extra } of source.skills) {
      if (!targets(meta, `antigravity`)) continue
      const dir = `skills/${meta.name}`
      const frontmatter = {
        name: meta.name,
        description: meta.description,
        ...meta.harness?.antigravity,
      }
      files.push({ path: `${dir}/SKILL.md`, content: markdown(frontmatter, body) })
      for (const file of extra) files.push({ ...file, path: `${dir}/${file.path}` })
    }

    // No effort or temperature key exists, and a misspelled tool name can hang the agent, so
    // `tools` renders only from `harness.antigravity`.
    for (const { meta, body } of source.agents) {
      if (!targets(meta, `antigravity`)) continue
      const primary = meta.mode === `primary`
      const frontmatter = {
        name: meta.name,
        description: meta.description,
        model: modelFor(config, meta.tier),
        mainAgent: primary,
        subagent: !primary,
        ...meta.harness?.antigravity,
      }
      files.push({ path: `agents/${meta.name}.md`, content: markdown(frontmatter, body) })
    }
    return files
  },
}
