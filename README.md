# Mini Coding Agent

A terminal coding agent that runs an LLM in a loop with controlled tools: read, search,
edit files, and execute shell commands with explicit permission. Built around the
principles of bounded context, verifiable results, and safe-by-default actions.

> **Status:** planning. No runtime code yet — the specification, technical plan, and
> default configuration are in place; implementation starts at Milestone 0.

## Documentation

- [Specification](docs/spec.md) — requirements and priorities (P0/P1/P2)
- [Technical plan](docs/plan.md) — roadmap, architecture, tech decisions, eval suite, resolved questions
- [Work status](docs/status.md) — current task state, blockers, session handoff log
- [Default config](config/default.json) — model, limits, and permission defaults
- [AGENTS.md](AGENTS.md) — instructions and conventions for coding agents working in this repo

## Goals

| Milestone    | Goal                                                                                                                  |
| ------------ | --------------------------------------------------------------------------------------------------------------------- |
| **MVP (P0)** | Find a bug, fix it, run a verification command, with permission prompts                                               |
| **V1 (P1)**  | Work in long sessions on real projects: streaming, retries, context compaction, sessions, planning, rollback, logging |
| **V2 (P2)**  | Extend without touching the core: provider swap, background tools, web tools, skills, hooks, MCP, subagents           |

## Planned MVP scope

- **Agent loop** — multi-step loop with step/cost limits, loop detection, and cancellation
- **Model** — multi-turn conversation with token and cost accounting
- **Tool framework** — validated inputs, truncated outputs, typed results
- **Tools** — `read_file`, `list_dir`, `find_files`, `grep`, `write_file`, `edit_file`, `bash`
- **Permissions** — `read: allow`, `write: ask`, `exec: ask`, `network: deny`; paths confined to the workspace
- **CLI** — terminal REPL with colored status, tool activity, and Ctrl+C cancellation

## Tech stack (decided)

- **Language / runtime:** TypeScript (strict) on Node.js >= 22 LTS
- **Model provider:** DeepSeek via the Anthropic-compatible API (`https://api.deepseek.com/anthropic`, model `deepseek-chat`)
- **Config:** JSON validated with zod; `config/default.json` in core, overridden by user and project files
- **Secrets:** environment variables only (`DEEPSEEK_API_KEY`); never stored in config or logs
- **Planned dependencies:** `zod` at runtime; `typescript`, `tsx`, `vitest`, `eslint`, `prettier` for development

## Repository layout

```
config/
  default.json      # editable default configuration (model, limits, permissions)
docs/
  spec.md           # what to build and priorities
  plan.md           # how to build it: architecture, decisions, tasks, acceptance criteria
```

Planned source layout (see [docs/plan.md](docs/plan.md)):

```
src/
  agent/ model/ tools/ permission/ workspace/ config/ ui/ logging/
test/
  unit/ integration/
eval/
  tasks/ results/
```

## Configuration

Default configuration lives in [`config/default.json`](config/default.json). Override order
(deep-merged, validated at startup):

```
env > .mini-agent.json (project) > ~/.mini-agent/config.json (user) > config/default.json (core)
```

Secrets are never placed in config files; the API key is read from `DEEPSEEK_API_KEY`
(the variable name is declared by `model.apiKeyEnv`). Model pricing in
`model.pricing` is manual and should be kept in sync with the provider portal.

## Getting started

Nothing to run yet. Once Milestone 0 lands, development will use:

```sh
npm install
npm test
npm run build
```

API keys are not required for the default test suite; tests use a fake model client.

## License

Not yet specified.
