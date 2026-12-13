import { join } from 'node:path';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';

import { REPOSITORY_ROOT } from '../../../../common/constants/paths.constants.js';
import { runCommand } from '../../../../common/helpers/run-command.helper.js';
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
 * Tools of Claude Code each ability gives. None writes, none reaches another system
 *
 * @type {Readonly<Record<AgentAbilityEnum, readonly string[]>>}
 */
const ABILITY_TOOLS: Readonly<Record<AgentAbilityEnum, readonly string[]>> = {
  [AgentAbilityEnum.READ_REPOSITORY]: ['Read', 'Glob', 'Grep'],
  [AgentAbilityEnum.READ_GIT_HISTORY]: ['Bash(git log *)', 'Bash(git show *)', 'Bash(git blame *)'],
  [AgentAbilityEnum.READ_LOGS]: ['mcp__loki__*']
};

/**
 * Tools a run never gets, whatever a target allows
 *
 * @type {readonly string[]}
 */
const DISALLOWED_TOOLS: readonly string[] = [
  'Edit',
  'Write',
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
 * Variables of the machine a run keeps: what Claude Code, git and Docker need to start. Nothing else of the shell
 * reaches the agent, so a token exported there stays out of its reach
 *
 * @type {readonly string[]}
 */
const MACHINE_VARIABLES: readonly string[] = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'TERM',
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_CONFIG',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS'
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
}

/**
 * Runs a task with Claude Code headless: print mode, its own profile, only the tools of the task's abilities, a turn
 * and a budget limit, a JSON Schema for the answer and a timeout of the process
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
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(private readonly configService: ConfigService<IEnv, true>) {}

  /**
   * `claude` is installed and one way to sign in is set; logs the way chosen
   *
   * @returns {Promise<string[]>}
   */
  async validate(): Promise<string[]> {
    const problems: string[] = [];
    const signInMethods = this.findSignInMethods();

    if (signInMethods.length === 0) {
      problems.push('CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`) or ANTHROPIC_API_KEY is not set');
    } else {
      this.logger.log({ message: 'Agent sign-in chosen', runner: this.name, sign_in: signInMethods[0] });
    }

    if (signInMethods.length > 1) {
      this.logger.warn({ message: 'Both ways to sign in are set: the agent uses the subscription, ANTHROPIC_API_KEY is not used' });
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
      timeoutMs: this.configService.get('AGENT_TIMEOUT_MS', { infer: true }),
      env: this.environment(task, run)
    });
    const durationMs = Date.now() - startedAtMs;

    if (result.timedOut) {
      return { problem: 'the run passed AGENT_TIMEOUT_MS and was stopped', durationMs };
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
   * Tools and schema of a task in the terms of Claude Code: the tools of its abilities, then those the target opened
   *
   * @param {IAgentTask<T>} task
   *
   * @returns {IClaudeCodeRun}
   */
  private runOf<T>(task: IAgentTask<T>): IClaudeCodeRun {
    return {
      allowedTools: [...task.abilities.flatMap(ability => ABILITY_TOOLS[ability]), ...task.targetTools.allowedTools],
      disallowedTools: [...DISALLOWED_TOOLS, ...task.targetTools.disallowedTools],
      jsonSchema: z.toJSONSchema(task.answerSchema, { target: JSON_SCHEMA_TARGET })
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
      String(this.configService.get('AGENT_MAX_TURNS', { infer: true })),
      '--max-budget-usd',
      String(this.configService.get('AGENT_MAX_BUDGET_USD', { infer: true })),
      '--permission-mode',
      'dontAsk',
      '--setting-sources',
      'user',
      '--no-session-persistence',
      '--strict-mcp-config',
      '--mcp-config',
      AGENT_MCP_CONFIG,
      ...task.targetTools.mcpConfigs
    ];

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
   * of the agent, the address of Loki for its MCP server, and for the guard hook the repository the agent may read and
   * the MCP tools it may call. Auto memory and prompt history are off: a run starts from nothing and leaves nothing a
   * line of a log could plant for the next one. `process.env` is read here on purpose: a child process needs `PATH`
   * and `HOME`, which the configuration does not hold
   *
   * @param {IAgentTask<T>} task
   * @param {IClaudeCodeRun} run
   *
   * @returns {NodeJS.ProcessEnv}
   */
  private environment<T>(task: IAgentTask<T>, run: IClaudeCodeRun): NodeJS.ProcessEnv {
    const environment: NodeJS.ProcessEnv = Object.fromEntries(
      MACHINE_VARIABLES.flatMap(name => (process.env[name] === undefined ? [] : [[name, process.env[name]]]))
    );
    const allowedMCP = run.allowedTools.filter(tool => tool.startsWith(MCP_PREFIX)).map(tool => tool.replace(/\*$/, ''));

    const [method] = this.findSignInMethods();
    const variable = SIGN_IN_VARIABLES.find(([candidate]) => candidate === method)?.[1];
    const value = variable ? this.configService.get(variable, { infer: true }) : undefined;

    if (variable && typeof value === 'string') {
      environment[variable] = value;
    }

    return {
      ...environment,
      CLAUDE_CONFIG_DIR: AGENT_HOME,
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1',
      CHERGOVYI_LOKI_URL: this.lokiURLForMCP(task.logsURL),
      CHERGOVYI_REPOSITORY: task.cwd,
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
