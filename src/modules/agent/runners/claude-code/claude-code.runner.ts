import { join } from 'node:path';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';

import { REPOSITORY_ROOT } from '../../../../common/constants/paths.constants.js';
import { runCommand } from '../../../../common/helpers/run-command.helper.js';
import { safeEnvironment } from '../../../../common/helpers/safe-env.helper.js';
import { withoutTrailingSlash } from '../../../../common/helpers/url.helper.js';
import type { IEnv } from '../../../../config/env.schema.js';
import { AgentAbilityEnum } from '../../enums/agent-ability.enum.js';
import { AgentRunnerNameEnum } from '../../enums/agent-runner-name.enum.js';
import type { IAgentRunResult } from '../../interfaces/agent-run-result.interface.js';
import type { IAgentRunner } from '../../interfaces/agent-runner.interface.js';
import type { IAgentTask } from '../../interfaces/agent-task.interface.js';
import { type IClaudeCodeOutput, claudeCodeOutputSchema } from './claude-code-output.schema.js';
import { SignInMethodEnum } from './sign-in-method.enum.js';

/**
 * Profile of the agent: its own rules and hook, none of the owner's
 *
 * @type {string}
 */
const AGENT_HOME = join(REPOSITORY_ROOT, 'agent-home');

/**
 * MCP servers of the agent; values come from the environment through `${VAR}`
 *
 * @type {string}
 */
const AGENT_MCP_CONFIG = join(REPOSITORY_ROOT, 'config', 'mcp.agent.json');

/**
 * Tools of Claude Code each ability gives. Only `EDIT_WORKTREE` writes, and the guard hook keeps it inside the
 * editable paths of the task; none reaches another system
 *
 * @type {Readonly<Record<AgentAbilityEnum, readonly string[]>>}
 */
const ABILITY_TOOLS: Readonly<Record<AgentAbilityEnum, readonly string[]>> = {
  [AgentAbilityEnum.READ_REPOSITORY]: ['Read', 'Glob', 'Grep'],
  [AgentAbilityEnum.READ_GIT_HISTORY]: ['Bash(git log *)', 'Bash(git show *)', 'Bash(git blame *)'],
  [AgentAbilityEnum.READ_LOGS]: ['mcp__loki__*'],
  [AgentAbilityEnum.EDIT_WORKTREE]: ['Edit', 'Write']
};

/**
 * Tools that write files: taken away from every task without `EDIT_WORKTREE`
 *
 * @type {readonly string[]}
 */
const WRITING_TOOLS: readonly string[] = ['Edit', 'Write', 'MultiEdit'];

/**
 * Tools a run never gets, whatever a task or a target allows
 *
 * @type {readonly string[]}
 */
const ALWAYS_DISALLOWED_TOOLS: readonly string[] = [
  'NotebookEdit',
  'WebFetch',
  'WebSearch',
  'mcp__youtrack__*',
  'mcp__context7__*',
  'mcp__github__*'
];

/**
 * Version of JSON Schema for the answer: Claude Code refuses the default of Zod, draft 2020-12, before the run starts
 *
 * @type {string}
 */
const JSON_SCHEMA_TARGET = 'draft-07';

/**
 * Hosts of a loopback address of Loki, which the Loki MCP server in its container cannot reach
 *
 * @type {readonly string[]}
 */
const LOOPBACK_HOSTS: readonly string[] = ['127.0.0.1', 'localhost', '[::1]'];

/**
 * Variable of the watcher that carries each way to sign in, in the order of choice: the subscription first. The agent
 * gets one of them, never both: with `-p` Claude Code prefers a key of the API to the subscription, so passing both
 * would bill the API. The tokens of YouTrack and the bot and the other settings stay with the watcher
 *
 * @type {readonly (readonly [SignInMethodEnum, keyof IEnv])[]}
 */
const SIGN_IN_VARIABLES: readonly (readonly [SignInMethodEnum, keyof IEnv])[] = [
  [SignInMethodEnum.SUBSCRIPTION, 'CLAUDE_CODE_OAUTH_TOKEN'],
  [SignInMethodEnum.API_KEY, 'ANTHROPIC_API_KEY']
];

/**
 * Prefix of the names of MCP tools
 *
 * @type {string}
 */
const MCP_PREFIX = 'mcp__';

/**
 * Characters of the end of a failed run's output quoted in the problem
 *
 * @type {number}
 */
const QUOTED_OUTPUT = 300;

/**
 * Tools and settings of one run, from the task
 */
interface IClaudeCodeRun {
  /**
   * Tools that run without asking; every other call is refused
   *
   * @var {readonly string[]}
   */
  readonly allowedTools: readonly string[];

  /**
   * Tools taken away altogether
   *
   * @var {readonly string[]}
   */
  readonly disallowedTools: readonly string[];

  /**
   * JSON Schema of the answer
   *
   * @var {Readonly<Record<string, unknown>>}
   */
  readonly jsonSchema: Readonly<Record<string, unknown>>;

  /**
   * MCP configuration files: the agent's own when the task reads logs, then those of the target
   *
   * @var {readonly string[]}
   */
  readonly mcpConfigs: readonly string[];
}

/**
 * Runs a task with Claude Code headless: print mode, its own profile, only the tools of the task's abilities, the
 * turn, budget and time limits of the task, and a JSON Schema for the answer
 */
@Injectable()
export class ClaudeCodeRunner implements IAgentRunner {
  /**
   * Name the settings choose it by
   *
   * @var {AgentRunnerNameEnum}
   */
  readonly name = AgentRunnerNameEnum.CLAUDE_CODE;

  /**
   * Logger of the class
   *
   * @var {Logger}
   */
  private readonly logger = new Logger(ClaudeCodeRunner.name);

  /**
   * Whether the way to sign in was already logged: `validate()` runs before every piece of work
   *
   * @var {boolean}
   */
  private signInLogged = false;

  /**
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(private readonly configService: ConfigService<IEnv, true>) {}

  /**
   * `claude` is installed and one way to sign in is set; logs the way chosen once
   *
   * @returns {Promise<string[]>}
   */
  async validate(): Promise<string[]> {
    const problems: string[] = [];
    const signInMethods = this.findSignInMethods();

    if (signInMethods.length === 0) {
      problems.push('CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`) or ANTHROPIC_API_KEY is not set');
    } else if (!this.signInLogged) {
      this.signInLogged = true;
      this.logger.log({ message: 'Agent sign-in chosen', runner: this.name, sign_in: signInMethods[0] });

      if (signInMethods.length > 1) {
        this.logger.warn({ message: 'Both ways to sign in are set: the agent uses the subscription, ANTHROPIC_API_KEY is not used' });
      }
    }

    try {
      const result = await runCommand({
        argv: ['claude', '--version'],
        cwd: REPOSITORY_ROOT,
        timeoutMs: this.configService.get('COMMAND_TIMEOUT_MS', { infer: true })
      });

      if (result.code !== 0) {
        problems.push(`\`claude --version\` ended with code ${result.code}`);
      }
    } catch {
      problems.push('`claude` is not installed or not on PATH');
    }

    return problems;
  }

  /**
   * One run
   *
   * @param {IAgentTask<T>} task
   *
   * @throws {Error} When `claude` is not installed
   *
   * @returns {Promise<IAgentRunResult<T>>}
   */
  async run<T>(task: IAgentTask<T>): Promise<IAgentRunResult<T>> {
    const run = this.runOf(task);
    const startedAtMs = Date.now();
    const result = await runCommand({
      argv: ['claude', ...this.argumentsOf(task, run)],
      cwd: task.cwd,
      timeoutMs: task.limits.timeoutMs,
      env: this.environment(task, run),
      signal: task.signal
    });
    const durationMs = Date.now() - startedAtMs;

    if (result.aborted) {
      return { problem: 'the run was stopped: the watcher is shutting down', aborted: true, durationMs };
    }

    if (result.timedOut) {
      return { problem: `the run passed its time limit of ${task.limits.timeoutMs} ms and was stopped`, durationMs };
    }

    let output;

    try {
      output = claudeCodeOutputSchema.parse(JSON.parse(result.stdout));
    } catch {
      /** The end: warnings come first, the error that stopped the run comes last */
      const quoted = (result.stderr || result.stdout).trim().slice(-QUOTED_OUTPUT);

      return { problem: `exit code ${result.code}, no JSON result: ${quoted}`, durationMs };
    }

    const model = this.modelOf(output);
    const costUSD = output.total_cost_usd;

    this.logger.log({ message: 'Agent run ended', duration_ms: durationMs, cost_usd: costUSD, subtype: output.subtype, model });

    if (output.structured_output === undefined) {
      return { problem: `no structured answer (${output.subtype ?? 'unknown end'})`, costUSD, durationMs, model };
    }

    const parsed = task.answerSchema.safeParse(output.structured_output);

    if (!parsed.success) {
      return { problem: `the answer does not match the schema: ${z.prettifyError(parsed.error)}`, costUSD, durationMs, model };
    }

    return { answer: parsed.data, costUSD, durationMs, model };
  }

  /**
   * The ways to sign in that are set, in the order of choice; the agent uses the first
   *
   * @returns {SignInMethodEnum[]}
   */
  private findSignInMethods(): SignInMethodEnum[] {
    return SIGN_IN_VARIABLES.filter(([, name]) => this.configService.get(name, { infer: true })).map(([method]) => method);
  }

  /**
   * Tools and schema of a task in the terms of Claude Code: the tools of its abilities, then those the target opened.
   * The tools that write are taken away unless the task may edit; the agent's Loki server starts only for a task that
   * reads logs
   *
   * @param {IAgentTask<T>} task
   *
   * @returns {IClaudeCodeRun}
   */
  private runOf<T>(task: IAgentTask<T>): IClaudeCodeRun {
    const edits = task.abilities.includes(AgentAbilityEnum.EDIT_WORKTREE);
    const readsLogs = task.abilities.includes(AgentAbilityEnum.READ_LOGS);

    return {
      allowedTools: [...task.abilities.flatMap(ability => ABILITY_TOOLS[ability]), ...task.targetTools.allowedTools],
      disallowedTools: [...(edits ? [] : WRITING_TOOLS), ...ALWAYS_DISALLOWED_TOOLS, ...task.targetTools.disallowedTools],
      jsonSchema: z.toJSONSchema(task.answerSchema, { target: JSON_SCHEMA_TARGET }),
      mcpConfigs: [...(readsLogs ? [AGENT_MCP_CONFIG] : []), ...task.targetTools.mcpConfigs]
    };
  }

  /**
   * The model that answered: the one that cost the most, since Claude Code may call a small model on the side
   *
   * @param {IClaudeCodeOutput} output
   *
   * @returns {string | undefined}
   */
  private modelOf(output: IClaudeCodeOutput): string | undefined {
    const usage = Object.entries(output.modelUsage ?? {});

    usage.sort(([, a], [, b]) => (b.costUSD ?? 0) - (a.costUSD ?? 0));

    return usage[0]?.[0];
  }

  /**
   * Command line of a run; the prompt stands first, before the options that take lists. `--setting-sources user` reads
   * only the settings of the agent's profile: the settings and hooks of the target's repository never apply to it.
   * `--no-session-persistence` leaves no transcript on disk: the masked log text of a run ends with the run
   *
   * @param {IAgentTask<T>} task
   * @param {IClaudeCodeRun} run
   *
   * @returns {string[]}
   */
  private argumentsOf<T>(task: IAgentTask<T>, run: IClaudeCodeRun): string[] {
    const args = [
      '-p',
      task.prompt,
      '--model',
      task.model,
      '--output-format',
      'json',
      '--json-schema',
      JSON.stringify(run.jsonSchema),
      '--max-turns',
      String(task.limits.maxTurns),
      '--max-budget-usd',
      String(task.limits.maxBudgetUSD),
      '--permission-mode',
      'dontAsk',
      '--setting-sources',
      'user',
      '--no-session-persistence',
      '--strict-mcp-config'
    ];

    if (run.mcpConfigs.length > 0) {
      args.push('--mcp-config', ...run.mcpConfigs);
    }

    if (run.allowedTools.length > 0) {
      args.push('--allowedTools', ...run.allowedTools);
    }

    if (run.disallowedTools.length > 0) {
      args.push('--disallowedTools', ...run.disallowedTools);
    }

    return args;
  }

  /**
   * Environment of a run: only the variables of the machine it needs to start, then one way to sign in, the profile
   * of the agent, the address of Loki for its MCP server when the task reads logs, and for the guard hook the
   * repository the agent may read, the paths it may change (none when empty) and the MCP tools it may call. Auto
   * memory and prompt history are off: a run starts from nothing and leaves nothing a line of a log could plant for
   * the next one
   *
   * @param {IAgentTask<T>} task
   * @param {IClaudeCodeRun} run
   *
   * @returns {NodeJS.ProcessEnv}
   */
  private environment<T>(task: IAgentTask<T>, run: IClaudeCodeRun): NodeJS.ProcessEnv {
    const environment = safeEnvironment();
    const allowedMCP = run.allowedTools.filter(tool => tool.startsWith(MCP_PREFIX)).map(tool => tool.replace(/\*$/, ''));

    const [method] = this.findSignInMethods();
    const variable = SIGN_IN_VARIABLES.find(([candidate]) => candidate === method)?.[1];
    const value = variable ? this.configService.get(variable, { infer: true }) : undefined;

    if (variable && typeof value === 'string') {
      environment[variable] = value;
    }

    if (task.abilities.includes(AgentAbilityEnum.READ_LOGS) && task.logsURL) {
      environment.CHERGOVYI_LOKI_URL = this.lokiURLForMCP(task.logsURL);
    }

    const editable = task.abilities.includes(AgentAbilityEnum.EDIT_WORKTREE) ? (task.editablePaths ?? []) : [];

    return {
      ...environment,
      CLAUDE_CONFIG_DIR: AGENT_HOME,
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1',
      CHERGOVYI_REPOSITORY: task.cwd,
      CHERGOVYI_EDITABLE: editable.join(','),
      CHERGOVYI_ALLOWED_MCP: allowedMCP.join(',')
    };
  }

  /**
   * The Loki MCP server runs in a container: a loopback address of Loki becomes `LOKI_MCP_HOST`
   *
   * @param {string} lokiURL
   *
   * @returns {string}
   */
  private lokiURLForMCP(lokiURL: string): string {
    const url = new URL(lokiURL);

    if (LOOPBACK_HOSTS.includes(url.hostname)) {
      url.hostname = this.configService.get('LOKI_MCP_HOST', { infer: true });
    }

    return withoutTrailingSlash(url.toString());
  }
}
