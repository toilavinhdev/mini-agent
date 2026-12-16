# Mini Coding Agent

A terminal coding agent that runs an LLM in a loop with controlled tools: read, search,
edit files, and execute shell commands with explicit permission. Built around the
principles of bounded context, verifiable results, and safe-by-default actions.

> **Status:** MVP (P0) and V1 (P1) implemented. V2 items and live provider smoke tests are pending.

## Documentation

- [Specification](docs/spec.md) — requirements and priorities (P0/P1/P2)
- [Technical plan](docs/plan.md) — architecture, decisions, task breakdown, eval design
- [Work status](docs/status.md) — task progress, blockers, session handoff log
- [Default config](config/default.json) — model, limits, and permission defaults
- [AGENTS.md](AGENTS.md) — instructions and conventions for coding agents

## Features

- **Agent loop** — multi-step loop with step/cost limits, repeated-action detection, cancellation
- **Model** — Anthropic Messages API adapter pointed at DeepSeek, SSE streaming,
  retry/backoff for transient errors, token and USD cost tracking
- **Tools** — `read_file`, `list_dir`, `find_files`, `grep`, `write_file`, `edit_file`, `bash`
  (timeout, process-group kill, stdout/stderr capture), `todo_write`
- **Permissions** — `read: allow`, `write: ask`, `exec: ask`, `network: deny`
  by default; rule-based overrides; read-only plan mode; paths confined to workspace root
- **Approval prompts** — diff/content preview before write/edit, secret redaction
- **Context** — token estimation, old tool-result cleanup, conversation summarization
- **Sessions** — auto-saved JSONL sessions, open and branch from CLI
- **Snapshots** — per-turn file checkpoints with `/rollback` (shell side effects excluded)
- **Workspace awareness** — OS, git status, project instruction files (`AGENTS.md`, `CLAUDE.md`),
  detected test/build/lint commands in system prompt
- **Logging** — redacted JSONL event log for model, tool and permission activity
- **Terminal UI (default)** — full-screen ANSI TUI with header/status, scrollable viewport,
  streaming text, minimal markdown rendering (headings, lists, code blocks, tables, links,
  inline formatting), approval panel, slash-command suggestions, raw key input, Ctrl+C
  cancellation, and commands:
  `/help`, `/exit`, `/clear`, `/summarize`, `/model`, `/cost`, `/add`, `/todos`, `/plan`,
  `/rollback`, `/save`, `/sessions`, `/open`, `/branch`
- **Eval suite** — `npm run eval -- --fake|--live` with E1–E7 tasks and metrics

## Requirements

- Node.js >= 22 LTS, npm
- API key for live model calls (not needed for tests): `DEEPSEEK_API_KEY` in the shell
  environment or `model.apiKey` in user/project JSON config.

## Quick start

```sh
npm ci
npm run build
node dist/index.js
```

`node dist/index.js` starts the TUI (requires an interactive TTY). REPL has been removed;
non-interactive/CI mode is planned for V2.

Or run from source in watch-free dev mode:

```sh
npm run dev
```

Full-screen TUI (ANSI only, no extra dependencies):

```sh
node dist/index.js
# read-only plan mode from start
node dist/index.js --plan
# or from source
npm run dev
```

TUI layout: header (model, plan mode, cost, context, git, workspace), scrollable
conversation viewport, approval panel with diff preview and a bottom input line.
Keys: `Enter` submit, `Up/Down` history, `PgUp/PgDn/Home/End` scroll,
`Ctrl+C` cancel turn / press twice when idle to exit, `Ctrl+D` exit, `Ctrl+L` redraw.
Typing `/` opens slash-command suggestions: `Up/Down` select, `Tab` complete,
`Enter` run the selected command, `Esc` dismiss.

Useful REPL commands inside a session:

| Command                                            | Purpose                                            |
| -------------------------------------------------- | -------------------------------------------------- |
| `/cost`                                            | Token usage, session cost, estimated context usage |
| `/model [name]`                                    | Show or switch model name for subsequent turns     |
| `/summarize`                                       | Compact context and summarize                      |
| `/clear`                                           | Clear conversation context                         |
| `/add <path>`                                      | Add a workspace file to context                    |
| `/todos`                                           | Show current todo list                             |
| `/plan [on\|off]`                                  | Toggle read-only plan mode                         |
| `/rollback`                                        | Restore files changed in the last turn             |
| `/save`, `/sessions`, `/open <id>`, `/branch [id]` | Session management                                 |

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
| `MINI_AGENT_MAX_RETRIES`           | `model.maxRetries`            |
| `MINI_AGENT_MAX_STEPS`             | `limits.maxStepsPerTurn`      |
| `MINI_AGENT_MAX_COST_PER_TURN`     | `limits.maxCostPerTurnUsd`    |
| `MINI_AGENT_MAX_COST_PER_SESSION`  | `limits.maxCostPerSessionUsd` |
| `MINI_AGENT_MAX_TOOL_OUTPUT_BYTES` | `limits.maxToolOutputBytes`   |

API key lookup order: `DEEPSEEK_API_KEY` from the shell environment (variable name declared
by `model.apiKeyEnv`) first, then `model.apiKey` in `~/.mini-agent/config.json` or project
`.mini-agent.json`. User config lives outside the repo; project `.mini-agent.json` is
gitignored. Never place a key in `config/default.json` or commit a config file containing
one. Example user config:

```json
{ "model": { "apiKey": "sk-..." } }
```

Model pricing in `model.pricing` is manual; update it to match the provider portal.

Defaults include: max 25 steps/turn, $0.10/turn, $1.00/session, 12 KB tool output,
30s default / 120s max bash timeout, 2 retries with 500ms base / 8s max backoff.

Runtime data is stored under `~/.mini-agent/`: `sessions/<id>.jsonl` for sessions and
`logs/agent-<date>.jsonl` for redacted event logs. Session JSONL and logs never contain
API keys; secret patterns in messages/metadata are redacted before writing.

## Development

```sh
npm ci
npm run build        # tsc -> dist/
npm test             # vitest, no API key required
npm run lint         # eslint
npm run format:check # prettier
npm run dev          # run CLI from source with tsx
npm run eval -- --fake   # run eval suite with FakeModelClient (no key)
npm run eval -- --live   # run eval suite against DeepSeek (needs DEEPSEEK_API_KEY)
```

Tests use `FakeModelClient` and a local mock HTTP server, so the default suite never calls
a real provider. Eval results are written to `eval/results/` (gitignored).

## Repository layout

```
config/default.json     # editable default configuration
docs/                   # spec, technical plan, work status
eval/                   # eval runner, E1-E7 tasks, gitignored results
examples/               # sample project config and demo project
src/
  agent/                # loop, context/compaction, events, usage, session, todo, system prompt
  model/                # provider-neutral types, fake client, Anthropic adapter, retry
  tools/                # registry, executor, file tools, bash, diff preview
  permission/           # permission engine, rules, read-only plan mode
  workspace/            # path confinement, ignore rules, glob, checkpoint, project info
  config/               # zod schema and layered loader
  logging/              # logger interface, secret redaction, JSONL logger
  ui/                   # TUI (ui/tui/), command registry, CLI wiring
 test/
  unit/ integration/
```

## License

Not yet specified.
