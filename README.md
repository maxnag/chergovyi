# Chergovyi

Chergovyi (Ukrainian «черговий», on duty) is an on-call agent for a project you run yourself. It watches the
project's logs in Loki and its health endpoint, groups the errors by fingerprint, has
[Claude Code](https://claude.com/claude-code) sort each new one, opens a YouTrack ticket for a defect in the code, and
tells you in Telegram. For a project that allows it, it also fixes a defect: a plan, a change in a worktree of its
own, the checks of the project, and a commit on a local branch that waits for your review.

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
  code bug, unknown. For fixes also the stage values `Develop` and `Review`, a needs-owner tag and a remote `origin`
  of the project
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
   URL, or a command of the project that prints `host:port`), its log files, the YouTrack project and the tag ids;
   a `fix` block turns fixes on (see below).
3. `pnpm start`. The checks before the start list everything that is missing.

Each task of the agent has its runner and model in `.env`: `TRIAGE_*` sorts, `PLAN_*` plans a fix, `FIX_*` makes it.
The runner is `claude-code`, the only one; the model is an alias such as `haiku` or `sonnet`, which follows the newest
version, or a full model id, which pins one. The journal keeps which runner and which model version sorted and fixed
each incident.

On a Mac, `pnpm watch:start` runs it as a launchd service (always with `NODE_ENV=production`, logs in
`~/Library/Logs/chergovyi/`); `pnpm watch:stop` stops it.

## Fixes

A `code_bug` with a ticket of a project with a `fix` block is fixed outside the loop of the watcher, one at a time:

1. A new worktree in `CHERGOVYI_WORKTREES_DIR`, on a branch `fix/<ticket>-<words>` from the latest
   `origin/<baseBranch>`; the branch tracks nothing and is never pushed.
2. The `install` commands of the project prepare it: dependencies, then the builds its checks need. Then the
   `checks` run on the untouched worktree: when the base fails them, the fix fails before any run of the model.
3. The plan: the agent reads the worktree and answers whether to fix, which files and which spec. The ticket gets the
   plan and the stage `Develop`.
4. The fix: the agent changes only the files the plan may change. A regression spec must fail without the change and
   pass with it; with `regressionTest: optional` a fix without a spec is taken when no spec of `testPaths` fits.
5. The `checks` of the project; a failed one goes to the next attempt with its output, up to `FIX_MAX_ATTEMPTS`.
6. A commit with the hooks of the project; the ticket gets the branch and the commit and loses the needs-owner tag,
   you get a message.

A fix that cannot pass — files of the owner, dependencies, configuration, failed checks, a refused commit — stops,
sets the stage `Review` and the needs-owner tag. A defect whose file differs from `origin` (an edit not committed or
not pushed) gets no ticket and no fix. Worktrees and branches stay until you remove them.

A fix runs again, up to `FIX_MAX_RUNS_PER_INCIDENT` runs per error, on a new branch: at once after the watcher stopped
in the middle of it, and after `already_fixed` or `failed` once the error is seen again. A fix that waits for you or is
committed never runs again by itself.

```json
"fix": {
  "baseBranch": "main",
  "editablePaths": ["src/**"],
  "ownerPaths": ["src/migrations/**"],
  "install": [["pnpm", "install", "--frozen-lockfile"]],
  "checks": [["pnpm", "lint"], ["pnpm", "typecheck"], ["pnpm", "test"]],
  "testPaths": ["**/*.spec.ts"],
  "regressionTest": "required",
  "testCommand": ["pnpm", "vitest", "run", "{files}"],
  "conventionFiles": []
}
```

Every command is a program and its arguments, without a shell, run by the watcher, never by the model. The project's
`CLAUDE.md`, `.claude/rules/*.md` and the `conventionFiles` go into the prompts of the plan and the fix; the watcher
does not start when a convention file cannot be read. At most
`FIX_RUNS_PER_DAY` fixes a day and `FIX_MAX_OPEN` branches of fixes not merged yet per project.

## Safety

The agent reads log text that users and other sites wrote, so any log line may be a prompt injection. The design
keeps it from acting on one:

- Sorting and the plan only read: the code of the project, its git history and, for sorting, Loki. Only the fix
  writes, and only files of its worktree that the settings of the project allow. Every agent answers by a JSON
  Schema; the watcher checks the answer and makes the ticket, the message and the commit itself. No agent has a tool
  of YouTrack, the web, Context7 or any other system: the documentation of libraries for a fix is fetched by the
  watcher, for dependencies of the project only.
- Three walls: the list of tools the watcher passes, the permissions of the agent's own Claude Code profile
  (`agent-home/`), and a hook that refuses writes outside the paths of the task (never `.git`, `.claude`, `.github` or
  secrets), reads outside the repository of the project, files of secrets, shell commands other than
  `git log`/`show`/`blame`, and MCP tools it was not granted. A fourth for fixes: the watcher checks the changed files
  before the checks of the project run and again before the commit.
- The commands of the project (install, checks, tests) get only the variables of the machine, never a token of the
  watcher.
- The agent gets one way to sign in (a subscription before an API key) and no other secret of the watcher.
- Log texts are masked (e-mail addresses, query strings, tokens, phone numbers) before they reach the agent, a ticket
  or a message; text the agent wrote is also made inert: no images, no HTML, no working links.
- At most `AGENT_RUNS_PER_HOUR` sorting runs an hour and `FIX_RUNS_PER_DAY` fixes a day, each run with its own turn,
  budget and time limit. `touch state/PAUSE` stops every run; errors are still recorded.

## License

MIT
