# Mini Coding Agent

A terminal coding agent that runs an LLM in a loop with controlled tools: read, search,
edit files, and execute shell commands with explicit permission. Built around the
principles of bounded context, verifiable results, and safe-by-default actions.

> **Status:** MVP (P0) implemented. V1/V2 items and live provider smoke tests are pending.

## Documentation

- [Specification](docs/spec.md) — requirements and priorities (P0/P1/P2)
- [Technical plan](docs/plan.md) — architecture, decisions, task breakdown, eval design
- [Work status](docs/status.md) — task progress, blockers, session handoff log
- [Default config](config/default.json) — model, limits, and permission defaults
- [AGENTS.md](AGENTS.md) — instructions and conventions for coding agents

## Features (MVP)

- **Agent loop** — multi-step loop with step/cost limits, repeated-action detection, cancellation
- **Model** — Anthropic Messages API adapter pointed at DeepSeek; token and USD cost tracking
- **Tools** — `read_file`, `list_dir`, `find_files`, `grep`, `write_file`, `edit_file`, `bash`
  (timeout, process-group kill, stdout/stderr capture)
- **Permissions** — `read: allow`, `write: ask`, `exec: ask`, `network: deny`
  by default; rule-based overrides; paths confined to the workspace root
- **Approval prompts** — diff/content preview before write/edit, secret redaction
- **CLI** — terminal REPL with tool activity, cost summary, Ctrl+C cancellation, `/help`, `/exit`

## Requirements

- Node.js >= 22 LTS, npm
- `DEEPSEEK_API_KEY` for live model calls (not needed for tests)

## Quick start

```sh
npm ci
npm run build
export DEEPSEEK_API_KEY="sk-..."
node dist/index.js
```

Or run from source in watch-free dev mode:

```sh
npm run dev
```

The agent works in the current directory as its workspace root. Type a request at the
`> ` prompt. Use `/help` for commands and `/exit` to quit. `Ctrl+C` cancels the current
turn; press `Ctrl+C` twice while idle to exit.

Example session:

```
> fix the failing test in src/calc.js
[model] step 1
-> read_file({"path":"src/calc.js"})
...
Permission required: Edit src/calc.js (replace unique match)
Preview:
--- a/src/calc.js
+++ b/src/calc.js
...
Allow? [y/N] y
...
[done] reason=end steps=4 tokens=.../... cost=$0.000120 session=$0.000120
```

## Demo project

[`examples/demo-project`](examples/demo-project) contains a small project with a failing
test (`add()` returns `a - b` instead of `a + b`). Run the agent against it:

```sh
npm run build
cd examples/demo-project
node ../../dist/index.js
```

Then ask: `fix the failing test`. Approve the edit and the `node --test` command; the
demo flow is also covered by `test/integration/cli.test.ts` with a fake model.

## Configuration

Default configuration lives in [`config/default.json`](config/default.json). Override order
(deep-merged, validated at startup with zod):

```
env > .mini-agent.json (project) > ~/.mini-agent/config.json (user) > config/default.json (core)
```

Partial override files are allowed. See
[`examples/mini-agent.config.json`](examples/mini-agent.config.json) for a sample project
config (copy to `.mini-agent.json`). Permission rules use:

```json
{ "match": { "tool": "bash", "commandPrefix": "npm test" }, "decision": "allow" }
```

Rules matching `tool`, `path`, or `commandPrefix` are more specific than an `actionClass`
rule; ties resolve `deny` > `ask` > `allow`.

Environment overrides:

| Variable                           | Config field                  |
| ---------------------------------- | ----------------------------- |
| `MINI_AGENT_MODEL`                 | `model.name`                  |
| `MINI_AGENT_BASE_URL`              | `model.baseUrl`               |
| `MINI_AGENT_MAX_TOKENS`            | `model.maxTokens`             |
| `MINI_AGENT_MAX_STEPS`             | `limits.maxStepsPerTurn`      |
| `MINI_AGENT_MAX_COST_PER_TURN`     | `limits.maxCostPerTurnUsd`    |
| `MINI_AGENT_MAX_COST_PER_SESSION`  | `limits.maxCostPerSessionUsd` |
| `MINI_AGENT_MAX_TOOL_OUTPUT_BYTES` | `limits.maxToolOutputBytes`   |

Secrets are never placed in config files; the API key is read from `DEEPSEEK_API_KEY`
(declared by `model.apiKeyEnv`). Model pricing in `model.pricing` is manual; update it to
match the provider portal.

Defaults include: max 25 steps/turn, $0.10/turn, $1.00/session, 12 KB tool output,
30s default / 120s max bash timeout.

## Development

```sh
npm ci
npm run build        # tsc -> dist/
npm test             # vitest, no API key required
npm run lint         # eslint
npm run format:check # prettier
npm run dev          # run CLI from source with tsx
```

Tests use `FakeModelClient` and a local mock HTTP server, so the default suite never calls
a real provider.

## Repository layout

```
config/default.json     # editable default configuration
docs/                   # spec, technical plan, work status
examples/               # sample project config and demo project
src/
  agent/                # loop, context, events, usage/cost
  model/                # provider-neutral types, fake client, Anthropic adapter
  tools/                # registry, executor, file tools, bash, diff preview
  permission/           # permission engine and rules
  workspace/            # path confinement, ignore rules, glob matching
  config/               # zod schema and layered loader
  logging/              # logger interface and secret redaction
  ui/                   # REPL, event renderer, CLI wiring
test/
  unit/ integration/
```

## License

Not yet specified.
