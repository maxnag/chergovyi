# Chergovyi

Chergovyi (Ukrainian «черговий», on duty) is an on-call agent for a project you run yourself. It watches the
project's logs in Loki and its health endpoint, groups the errors by fingerprint, has
[Claude Code](https://claude.com/claude-code) sort each new one, opens a YouTrack ticket for a defect in the code, and
tells you in Telegram. For a project that allows it, it also fixes a defect: a plan, a change in a worktree of its
own, the checks of the project, and a commit on a branch of its own — kept local for your review, or pushed as a pull
request on GitHub that it follows until you merge it. Once a release carries the merged fix, it can deploy that
release into the folder of the project, watch its start, roll it back when it does not come up, and reopen the ticket
when the error comes back.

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
  of the project; for pull requests also the stage value `Done`, an `origin` on GitHub reached over SSH, and a
  fine-grained GitHub token; for deployments also the stage value `Staging`, a rolled-back tag, tags of releases in
  `origin` (such as release-please makes) and a `service_version` on every log line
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
`~/Library/Logs/chergovyi/`); `pnpm watch:stop` stops it. The service keeps the `PATH` of the terminal that started it:
start it from one where `claude` runs, and start it anew when `claude` moves to another folder.

## What counts as down

Every `POLL_INTERVAL_MS` the watcher checks each project. After `HEALTH_FAILURES_TO_ALERT` failed checks in a row it
names what is down (`Down: redis`), repeats it at most once per `REPEAT_NOTICE_MS`, and tells when it is `Up again`. No
ticket, no LLM. The parts of a project come from three places, all optional:

- **`compose`**: every service of the Docker Compose project in the folder of the repository, a service added later
  too. A service is down without a running container or with an unhealthy one. `exclude` leaves out the services that
  end by themselves, such as migrations. When Docker does not answer, the message names only `docker compose`.
- **`parts`**: anything else a command can tell about. The part is up while the command ends with code 0 and its output
  matches `pattern`.
- **`checks`** in the JSON answer of the health endpoint: `{ "checks": { "redis": "down" } }`; any state but `up` is
  down. Name only what you run yourself.

```json
"compose": { "exclude": ["migrations"] },
"parts": [{ "name": "web", "command": ["my-app", "status"], "pattern": "^web: running" }]
```

A health endpoint that does not answer, or fails without naming a part, is `The target is down`. Loki has a message of
its own, so it can go into `exclude`. Nobody tells you when the watcher itself or its machine is off.

## Fixes

A `code_bug` with a ticket of a project with a `fix` block is fixed outside the loop of the watcher, one at a time:

1. A new worktree in `CHERGOVYI_WORKTREES_DIR`, on a branch `fix/<ticket>-<words>` from the latest
   `origin/<baseBranch>`; the branch tracks nothing.
2. The `install` commands of the project prepare it: dependencies, then the builds its checks need. Then the
   `checks` run on the untouched worktree: when the base fails them, the fix fails before any run of the model.
3. The plan: the agent reads the worktree and answers whether to fix, which files and which spec. The ticket gets the
   plan and the stage `Develop`.
4. The fix: the agent changes only the files the plan may change. A regression spec must fail without the change and
   pass with it; with `regressionTest: optional` a fix without a spec is taken when no spec of `testPaths` fits.
5. The `checks` of the project; a failed one goes to the next attempt with its output, up to `FIX_MAX_ATTEMPTS`.
6. A commit with the hooks of the project; the ticket gets the branch and the commit and loses the needs-owner tag.
   Without `pullRequest` the commit stays local and you get a message.
7. With `pullRequest`, the pull request (see below).

A fix that cannot pass — files of the owner, dependencies, configuration, failed checks, a refused commit — stops,
sets the stage `Review` and the needs-owner tag. A defect whose file differs from `origin` (an edit not committed or
not pushed) gets no ticket and no fix. Worktrees and branches stay until you remove them.

A fix runs again, up to `FIX_MAX_RUNS_PER_INCIDENT` runs per error, on a new branch: at once after the watcher stopped
in the middle of it, after `already_fixed` or `failed` once the error is seen again, and when the error of a deployed
fix comes back (see Deployments). A fix that waits for you or is committed never runs again by itself.

The author and the committer of a commit of a fix are `FIX_COMMIT_NAME <FIX_COMMIT_EMAIL>`, without a signature, so
`git log` shows the fixes of the watcher apart from yours; without `FIX_COMMIT_EMAIL` git takes the author of the
machine. The model is a `Co-Authored-By` trailer.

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
  "conventionFiles": [],
  "pullRequest": { "draft": false }
}
```

Every command is a program and its arguments, without a shell, run by the watcher, never by the model. The project's
`CLAUDE.md`, `.claude/rules/*.md` and the `conventionFiles` go into the prompts of the plan and the fix; the watcher
does not start when a convention file cannot be read. At most `FIX_RUNS_PER_DAY` fixes a day and `FIX_MAX_OPEN` open
fixes per project, counted in the journal: committed, or in an open pull request. Local branches you keep do not
count.

### Pull requests

`pullRequest` inside `fix` pushes every committed fix and opens its pull request, a fix committed before it was set
too. `GITHUB_TOKEN` in `.env` is a fine-grained token for the repository of the project with Pull requests read and
write and Metadata read; it opens and reads pull requests and is never given to git.

1. The lines the fix adds to `origin/<baseBranch>` are checked for what masking would hide: an e-mail address, a
   phone, a token, a query string, credentials in an address. A finding sends the fix to you, naming the file and the
   line; nothing is pushed.
2. `git push origin fix/<…>:fix/<…>` over the SSH agent of the machine, with the `pre-push` hooks of the project,
   never `--force`.
3. The pull request: the subject of the commit as its title; the summary of the model made inert, the files, a link to
   the ticket and the model as its description. Not a draft unless `draft` is set: CI of a project often skips drafts.
4. The ticket gets the pull request and the stage `Review`; you get a message.

A failed push or request is tried again every `PULL_REQUEST_POLL_MS`; the third failure sends the fix to you. The same
poll reads the open pull requests: merged — the ticket goes to `Done`, or with a `deploy` block stays in `Review` and
waits for its release; closed without a merge — the fix ended, you decide. Without a `deploy` block you deploy a
merged fix yourself.

The code of the model runs in the CI of the project once the pull request opens, so a project with `pullRequest`
keeps its CI on pull requests without secrets. Turn on «Automatically delete head branches» in the repository to keep
GitHub clean; the watcher deletes nothing, on GitHub or in git.

### Deployments

A `deploy` block deploys the releases that carry merged fixes into the folder of the project (`repositoryPath`), where
the service runs. It needs `pullRequest`: only what you merged reaches production.

```json
"deploy": {
  "stop": [["./scripts/service.sh", "stop"]],
  "install": [["pnpm", "install", "--frozen-lockfile"]],
  "start": [["./scripts/service.sh", "start"]],
  "tagPattern": "^v\\d+\\.\\d+\\.\\d+$"
}
```

1. A merged fix waits for a tag of `tagPattern` on `origin/<baseBranch>` whose commit is not older than the merge: with
   release-please, the tag of the release pull request you merged after it. The newest such tag is deployed, with
   everything it carries, your commits too. A release that carries no fix of the watcher is yours to deploy.
2. Between the version in the folder and the release, a change of `ownerPaths` (migrations), or of a lock file while
   `install` is empty, stops the deployment: the fixes wait for you with the reason, which names the release and the
   version in the folder. A `package.json` whose only change is its `version` does not count: a release tool raises
   it in every package of every release. The watcher checks the gate again on every pass and tells you only a new
   reason; once a release passes (your change of the settings, a newer release), the fixes lose `needs-owner` and
   the deployment goes on.
3. Changes in the folder, changed and untracked files, go into `git stash` as `chergovyi: before v<version> (<branch or
   commit>)`; ignored files (`.env`, data) stay. The branch the folder stood on stays as it is.
4. `stop`, then `git switch --detach` to the tag, `install`, `start`. The release must pass health within
   `DEPLOY_START_TIMEOUT_MS`. Its tickets go to `Staging`; you get «started on v<new> (was v<old>)» and the stash, if
   there was one.
5. The start phase lasts `DEPLOY_START_WATCH_MS` from the first passed health. Health failing
   `HEALTH_FAILURES_TO_ALERT` times in a row, or a start without health, rolls the release back by the same path to the
   version before it, or to the newest older tag when the folder stood on no release. Its tickets go to `Develop` with
   the rolled-back tag and the reason, and deployments of the project stop until `pnpm deploy:resume <target>`: the
   bad release is still in `origin`. When the rollback does not help either, you get a loud message.
6. The phase passed: the tickets go to `Done`. From then on, without an end, a line of the fixed error in a
   `service_version` not older than the release opens its ticket again in `Develop`, and the fix runs again. There is no
   rollback for it, and none for a new error of the new version: it is sorted as usual. A line of an older version is
   not a return.

When you deploy a newer version yourself in the start phase, the rollback switches off and the watcher keeps checking
the fixes. While a deployment or a rollback restarts the project, the watcher reports no `target_down`.
`touch state/PAUSE` stops new deployments; a start phase and a rollback under way go on. Stop the watcher
(`pnpm watch:stop`) while you work in the folder of the project.

## Safety

The agent reads log text that users and other sites wrote, so any log line may be a prompt injection. The design
keeps it from acting on one:

- Sorting and the plan only read: the code of the project, its git history and, for sorting, Loki. Only the fix
  writes, and only files of its worktree that the settings of the project allow. Every agent answers by a JSON
  Schema; the watcher checks the answer and makes the ticket, the message, the commit and the pull request itself. No
  agent has `git push`, nor a tool of YouTrack, GitHub, the web, Context7 or any other system: the documentation of
  libraries for a fix is fetched by the watcher, for dependencies of the project only.
- Three walls: the list of tools the watcher passes, the permissions of the agent's own Claude Code profile
  (`agent-home/`), and a hook that refuses writes outside the paths of the task (never `.git`, `.claude`, `.github` or
  secrets), reads outside the repository of the project, files of secrets, shell commands other than
  `git log`/`show`/`blame`, and MCP tools it was not granted. A fourth for fixes: the watcher checks the changed files
  before the checks of the project run and again before the commit.
- The commands of the project (install, checks, tests) and git get only the variables of the machine, never a token
  of the watcher; the push goes over the SSH agent, the GitHub token stays in the client of the watcher.
- The agent gets one way to sign in (a subscription before an API key) and no other secret of the watcher.
- Log texts are masked (e-mail addresses, query strings, tokens, phone numbers) before they reach the agent, a ticket
  or a message; text the agent wrote is also made inert: no images, no HTML, no working links.
- A deployment is code of the watcher, without an agent. It puts only a tag of a release from `origin` into the folder
  of the project, runs the commands of its settings like the checks, and keeps your work: a stash, never `reset` or
  `clean`, and no branch is moved or deleted.
- At most `AGENT_RUNS_PER_HOUR` sorting runs an hour and `FIX_RUNS_PER_DAY` fixes a day, each run with its own turn,
  budget and time limit. `touch state/PAUSE` stops every run; errors are still recorded.
- While the agent cannot start (no `claude` on `PATH`, no way to sign in), sorting and fixes wait and spend neither
  attempts nor runs. After `HEALTH_FAILURES_TO_ALERT` failed checks in a row the watcher tells you, at most once per
  `REPEAT_NOTICE_MS`, and tells again when the agent can run. At the start of the watcher the same problem stops it.

## License

MIT
