# Chergovyi

Chergovyi (Ukrainian «черговий», on duty) is an on-call agent for a project you run yourself. It watches the
project's logs in Loki and its health endpoint, groups the errors by fingerprint, has
[Claude Code](https://claude.com/claude-code) sort each new one, opens a YouTrack ticket for a defect in the code, and
tells you in Telegram.

What it decides for each new error:

| Verdict | Meaning | Ticket |
|---|---|---|
| `code_bug` | a defect in the code of the project | yes |
| `unknown` | the evidence does not decide | yes |
| `external` | a site, an API, the network or the machine | no |
| `expected` | normal behaviour logged as an error | no |

Repeats of a known error add to its count and, at most once an hour, a comment on its ticket — without the LLM.

## Requirements

- Node.js 24, pnpm
- [Claude Code](https://claude.com/claude-code) on `PATH`, and a Claude subscription or an API key
- The project sends its logs to Loki with `service_name` and `severity_text` (OTLP does it by default)
- Docker, for the Loki MCP server the agent uses
- A YouTrack project with a string field `Fingerprint`, a stage field (`Stage` by default) and three tags: autofix,
  code bug, unknown
- A Telegram bot of its own (@BotFather)

## Setup

```bash
pnpm install
cp .env.example .env
cp config/targets.example.json config/targets.local.json
```

1. In `.env`, the required keys: `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`; or `ANTHROPIC_API_KEY`),
   `YOUTRACK_URL` and a permanent `YOUTRACK_TOKEN`, `TELEGRAM_BOT_TOKEN`. Write `/start` to the bot, run
   `pnpm telegram:chat-id` and put the id into `TELEGRAM_CHAT_ID`. The other keys have defaults.
2. In `config/targets.local.json`, for each project: its repository, how to find its Loki and its health endpoint (a
   URL, or a command of the project that prints `host:port`), its log files, the YouTrack project and the tag ids.
3. `pnpm start`. The checks before the start list everything that is missing.

Each task of the agent has its runner and model in `.env`: `TRIAGE_RUNNER` (`claude-code`, the only runner)
and `TRIAGE_MODEL` (an alias such as `haiku` follows the newest version, a full model id pins one). The journal keeps
which runner and which model version sorted each incident.

On a Mac, `pnpm watch:start` runs it as a launchd service (always with `NODE_ENV=production`, logs in
`~/Library/Logs/chergovyi/`); `pnpm watch:stop` stops it.

## Safety

The agent reads log text that users and other sites wrote, so any log line may be a prompt injection. The design
keeps it from acting on one:

- The agent only reads: the code of the project, its git history and Loki. It answers by a JSON Schema; the watcher
  checks the answer and makes the ticket and the message itself. The agent has no tool of YouTrack, the web or any
  other system.
- Three walls: the list of tools the watcher passes, the permissions of the agent's own Claude Code profile
  (`agent-home/`), and a hook that refuses writes, reads outside the repository of the project, files of secrets,
  shell commands other than `git log`/`show`/`blame`, and MCP tools it was not granted.
- The agent gets one way to sign in (a subscription before an API key) and no other secret of the watcher.
- Log texts are masked (e-mail addresses, query strings, tokens, phone numbers) before they reach the agent, a ticket
  or a message; text the agent wrote is also made inert: no images, no HTML, no working links.
- At most `AGENT_RUNS_PER_HOUR` runs an hour, with a turn, budget and time limit for each. `touch state/PAUSE` stops
  every run; errors are still recorded.

## License

MIT
