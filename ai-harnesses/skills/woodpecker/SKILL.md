---
name: woodpecker
description: "Load before you write or change a Woodpecker CI pipeline or a CI step that builds or publishes an image."
---

# Woodpecker pipelines

Part of the global rules (`AGENTS.md`, "Git Flow"); they bind as if written there.

A repository stays untrusted. Never add `volumes`, `privileged` or a Docker socket mount to a step,
and never mark a repository trusted to make one work: that gives every pull request that edits the
pipeline root on the agent host, which holds other projects and their keys. An image is built by
kaniko with `--no-push` and no secret, because the Dockerfile's `RUN` lines run in that container.
Only separate steps that run no repository code hold the registry login (crane to push, curl to
check that a repository is private), and only on the events that publish. Pin every pipeline image
by version and digest. A step that checks a tag is on `main` catches mistakes; it is not a security
boundary. Woodpecker substitutes `${VAR}` in the whole file before it parses the YAML, so write a
variable the shell should expand as `$${VAR}`.

Every Woodpecker workflow sets the `lane` label alongside any existing labels (such as
`size: small`):

```yaml
labels:
  lane: "${CI_COMMIT_SOURCE_BRANCH:0:4}"
```

Pull requests from `now/<slug>` branches evaluate `lane` to `now/` and route to reserved
`!lane=now/` agents, which take exact-match priority over wildcard general agents. Other
pull-request branches match `lane=*` general agents. `push`, `tag` and `cron` events leave
`CI_COMMIT_SOURCE_BRANCH` empty, which Woodpecker ignores on general agents while keeping those jobs
off `!lane=now/` agents. Ensure every general agent advertises `lane=*` before adding this label to
a repository, or non-`now/` jobs wait forever.
