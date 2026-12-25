# CLAUDE.md

Chergovyi (Ukrainian «черговий», on duty) is an on-call agent. A watcher (NestJS, no HTTP server) reads the error
lines of the projects it looks after from their Loki, checks their health and their parts, groups errors by fingerprint into a
journal, and has Claude Code sort each new incident headless. The agent answers by a JSON Schema; the watcher checks
the answer, opens a YouTrack ticket for a defect or an unclear case, and tells the owner through its own Telegram bot.
For a target with a `fix` block, a `code_bug` with a ticket is then fixed in a worktree of its own: a plan, a change,
the checks of the target, a commit on a branch of its own. With `fix.pullRequest` the watcher pushes the branch, opens
a pull request on GitHub and follows it until the owner merges or closes it. With a `deploy` block it deploys the
newest release tag that carries a merged fix into the folder of the project, watches its start phase, rolls it back by
health, and reopens the ticket when the error of a verified fix comes back in a version with the fix.

## Commands

```bash
pnpm install
pnpm build                 # tsc, then the prompt files into dist/
pnpm start                 # build, then the watcher in the foreground (.env)
pnpm dev                   # build, then the watcher with node --watch
pnpm watch:start | watch:stop | watch:status   # build, then the watcher as a launchd service on a Mac (NODE_ENV=production)
pnpm telegram:chat-id      # after /start in the bot: print the chat id for TELEGRAM_CHAT_ID
pnpm deploy:resume <target>   # the owner's command: deployments of a target go on after a rollback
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
src/modules/health/            health check, the parts of a target (Docker Compose, its commands), tail of the log files
src/modules/incidents/         fingerprint, masking, the journal state/incidents.json, the return of a verified fix
src/modules/limits/            pause file state/PAUSE, sorting runs per hour, fixes per day
src/modules/agent/             contract of a task and a runner; the runner of each task by its setting
src/modules/agent/runners/     runners: claude-code (claude -p: own profile, one way to sign in, tools, limits, schema)
src/modules/triage/            the sorting agent, its prompt and the check of its answer
src/modules/fix/               fixes: worktree, commit and push, commands of the target, plan and fix agents, diff
                               gate, privacy gate, documentation of libraries, the pipeline of one fix, its pull request
src/modules/deploy/            deployments: release tags, the gate of migrations and locks, git in the folder of the
                               project, stop-switch-install-start, the start phase, the rollback, state/deploys.json
src/modules/github/            GitHub REST: pull requests; owner/repo from the address of origin
src/modules/tickets/           YouTrack REST: tickets, comments, tags and fields check; ticket text, inert Markdown
src/modules/notify/            the watcher's Telegram bot, send only
src/modules/preflight/         checks before the start
src/modules/watcher/           the loop; the scheduler of fixes and the poll of pull requests, outside the passes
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
- An agent reads untrusted text, so it gets no tool that reaches another system, and writes only with
  `EDIT_WORKTREE`, only files inside its worktree that the task's `editablePaths` name: tickets, comments, messages
  and commits are made by the watcher from its checked answer. A task names what the agent may do by meaning
  (`AgentAbilityEnum`), a runner turns it into its own tools; for Claude Code the list is in `ClaudeCodeRunner`, its
  profile (`agent-home/settings.json`) denies the rest, and the guard hook refuses writes outside the paths of the
  task, reads outside the repository of the target and MCP tools it was not granted.
- A fix never changes CI, dependencies, configuration, secrets or the owner's paths (`diff-gate.helper.ts`): the
  watcher checks the changed files before the checks of the target run and again before the commit. Commands of a
  target are argv from its settings, run by the watcher with only the machine variables (`safeEnvironment`); the
  commit runs the target's hooks. Branches and worktrees of fixes are never deleted by the code, in git or on GitHub.
- The watcher pushes and opens pull requests, never the agent (`PullRequestPublisher`): only a `fix/` branch the
  journal knows, an explicit refspec over the SSH agent, the target's `pre-push` hooks on, never `--force`. The lines
  the fix adds pass the privacy gate (`privacy-gate.helper.ts`) before the push. `GITHUB_TOKEN` lives only in
  `GitHubClient`. Open fixes for `FIX_MAX_OPEN` are counted in the journal (`committed`, `pull_request`); a merge is
  read from GitHub, never from git.
- A deployment has no agent. In the folder of the project the watcher only fetches, stashes the owner's changes
  (`stash push --include-untracked`) and moves `HEAD` detached to a commit of a release tag on `origin/<baseBranch>`
  (`ProjectCopyService`): no `reset`, `clean`, `stash drop`, branch move or deletion. A release that changes
  `fix.ownerPaths`, or a lock file without `deploy.install`, waits for the owner (`deploy-gate.helper.ts`); a
  `package.json` that changes only its `version` does not count. After a rollback deployments of the target stop until
  `pnpm deploy:resume`; the watcher never resumes them itself.
- A task never names its runner, tools or schema format: it asks `AgentRunnersService.forTask()`, and the runner checks
  the answer by the task's Zod schema. Every runner passes the shared suite `test/agent-runner.contract.ts`.
- The agent gets one way to sign in (the subscription before an API key) and a short list of machine variables, never
  the tokens of YouTrack, GitHub or the bot (`ClaudeCodeRunner`).
- A run of the agent keeps no memory, session or history of prompts: it starts from nothing, and what outlives it (the
  journal, a ticket, a message) is written by the watcher. For Claude Code the runner turns them off, and its profile
  turns auto memory off too.
- Texts of a target's log are masked (`sanitize`) before they reach a prompt, a ticket or a message; text a model wrote
  is also made inert (`inertMarkdown`): no images, no HTML, no working links.
- A new incident waits `GROUP_WINDOW_MS` before it is sorted; `state/PAUSE` stops every run of the agent and every new
  deployment, while a start phase and a rollback under way go on. Before a run is taken from the limits
  `AgentReadinessService` asks the runner whether it can work; while it cannot, the work waits and spends no attempt.
  Limits of a run belong to its task: `AGENT_*` for sorting, `FIX_*` for the plan and the fix.
