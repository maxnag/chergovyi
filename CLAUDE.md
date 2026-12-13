# CLAUDE.md

Chergovyi (Ukrainian «черговий», on duty) is an on-call agent. A watcher (NestJS, no HTTP server) reads the error
lines of the projects it looks after from their Loki, checks their health, groups errors by fingerprint into a
journal, and has Claude Code sort each new incident headless. The agent only reads and answers by a JSON Schema; the
watcher checks the answer, opens a YouTrack ticket for a defect or an unclear case, and tells the owner through its
own Telegram bot.

## Commands

```bash
pnpm install
pnpm build                 # tsc, then the prompt files into dist/
pnpm start                 # build, then the watcher in the foreground (.env)
pnpm dev                   # build, then the watcher with node --watch
pnpm watch:start | watch:stop | watch:status   # build, then the watcher as a launchd service on a Mac (NODE_ENV=production)
pnpm telegram:chat-id      # after /start in the bot: print the chat id for TELEGRAM_CHAT_ID
pnpm lint:fix && pnpm prettier:fix
pnpm typecheck
pnpm test
```

**Checks before a PR** (`pr-ready`): `lint:fix`, `prettier:fix`, `typecheck`, `build`, `test`.

## Layout

```
src/main.ts                    application context, pino, shutdown hooks
src/config/                    Zod schema of the environment
src/modules/targets/           targets file; addresses from a URL or a command of the target
src/modules/loki/              query_range client and the cursor with its overlap
src/modules/health/            health check and the tail of the log files
src/modules/incidents/         fingerprint, masking, the journal state/incidents.json
src/modules/limits/            pause file state/PAUSE, runs per hour
src/modules/agent/             contract of a task and a runner; the runner of each task by its setting
src/modules/agent/runners/     runners: claude-code (claude -p: own profile, one way to sign in, tools, limits, schema)
src/modules/triage/            the sorting agent, its prompt and the check of its answer
src/modules/tickets/           YouTrack REST: tickets, comments, tags and fields check; ticket text, inert Markdown
src/modules/notify/            the watcher's Telegram bot, send only
src/modules/preflight/         checks before the start
src/modules/watcher/           the loop
src/cli/                       commands
agent-home/                    profile of the agent (CLAUDE_CONFIG_DIR): rules, permissions, guard hook
config/                        mcp.agent.json, targets.example.json; real targets in targets.local.json
scripts/                       launchd wrapper, copy of the prompt files
test/                          fixtures, test helpers and the spec of the guard hook
```

Specs (`*.spec.ts`) stand next to their source. External calls (`fetch`, `runCommand`, grammY) are mocked, state files
live in a temporary folder, the prompt of the sorting agent is guarded by a snapshot.

## Always

- The core runs anywhere Node.js runs: nothing of macOS outside `scripts/launchd.mjs`, every secret and machine
  setting in the environment, everything that depends on how a target runs in its settings.
- The repository is public: no target, address, tag id, chat id or path of a machine in committed files; they live in
  `config/*.local.json` and `.env`.
- An agent reads untrusted log text, so it gets no tool that writes or reaches another system: tickets, comments and
  messages are made by the watcher from its checked answer. A task names what the agent may do by meaning
  (`AgentAbilityEnum`), a runner turns it into its own tools; for Claude Code the list is in `ClaudeCodeRunner`, its
  profile (`agent-home/settings.json`) denies the rest, and the guard hook refuses writes, reads outside the repository
  of the target and MCP tools it was not granted.
- A task never names its runner, tools or schema format: it asks `AgentRunnersService.forTask()`, and the runner checks
  the answer by the task's Zod schema. Every runner passes the shared suite `test/agent-runner.contract.ts`.
- The agent gets one way to sign in (the subscription before an API key) and a short list of machine variables, never
  the tokens of YouTrack or the bot (`ClaudeCodeRunner`).
- A run of the agent keeps no memory, session or history of prompts: it starts from nothing, and what outlives it (the
  journal, a ticket, a message) is written by the watcher. For Claude Code the runner turns them off, and its profile
  turns auto memory off too.
- Texts of a target's log are masked (`sanitize`) before they reach a prompt, a ticket or a message; text a model wrote
  is also made inert (`inertMarkdown`): no images, no HTML, no working links.
- A new incident waits `GROUP_WINDOW_MS` before it is sorted; `state/PAUSE` stops every run of the agent.
