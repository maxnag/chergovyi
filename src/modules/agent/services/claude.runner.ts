import { join } from 'node:path';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { REPOSITORY_ROOT } from '../../../common/constants/paths.constants.js';
import { runCommand } from '../../../common/helpers/run-command.helper.js';
import type { IEnv } from '../../../config/env.schema.js';
import { SignInMethodEnum } from '../enums/sign-in-method.enum.js';
import type { IClaudeRunRequest, IClaudeRunResult } from '../interfaces/claude-run.interface.js';
import { claudeOutputSchema } from '../schemas/claude-output.schema.js';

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
 * Runs Claude Code headless: print mode, its own profile, only the listed tools, a turn and a budget limit, a JSON
 * Schema for the answer and a timeout of the process
 */
@Injectable()
export class ClaudeRunner {
  /**
   * Logger of the class
   *
   * @var {Logger}
   */
  private readonly logger = new Logger(ClaudeRunner.name);

  /**
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(private readonly configService: ConfigService<IEnv, true>) {}

  /**
   * The ways to sign in that are set, in the order of choice; the agent uses the first
   *
   * @returns {SignInMethodEnum[]}
   */
  findSignInMethods(): SignInMethodEnum[] {
    return SIGN_IN_VARIABLES.filter(([, name]) => this.configService.get(name, { infer: true })).map(([method]) => method);
  }

  /**
   * One run
   *
   * @param {IClaudeRunRequest} request
   *
   * @throws {Error} When `claude` is not installed
   *
   * @returns {Promise<IClaudeRunResult>}
   */
  async run(request: IClaudeRunRequest): Promise<IClaudeRunResult> {
    const startedAtMs = Date.now();
    const result = await runCommand({
      argv: ['claude', ...this.argumentsOf(request)],
      cwd: request.cwd,
      timeoutMs: this.configService.get('AGENT_TIMEOUT_MS', { infer: true }),
      env: this.environment(request)
    });
    const durationMs = Date.now() - startedAtMs;

    if (result.timedOut) {
      return { problem: 'the run passed AGENT_TIMEOUT_MS and was stopped', durationMs };
    }

    let output;

    try {
      output = claudeOutputSchema.parse(JSON.parse(result.stdout));
    } catch {
      /** The end: warnings come first, the error that stopped the run comes last */
      const quoted = (result.stderr || result.stdout).trim().slice(-QUOTED_OUTPUT);

      return { problem: `exit code ${result.code}, no JSON result: ${quoted}`, durationMs };
    }

    this.logger.log({ message: 'Agent run ended', duration_ms: durationMs, cost_usd: output.total_cost_usd, subtype: output.subtype });

    if (output.structured_output === undefined) {
      return { problem: `no structured answer (${output.subtype ?? 'unknown end'})`, costUSD: output.total_cost_usd, durationMs };
    }

    return { structuredOutput: output.structured_output, costUSD: output.total_cost_usd, durationMs };
  }

  /**
   * Command line of a run; the prompt stands first, before the options that take lists. `--setting-sources user` reads
   * only the settings of the agent's profile: the settings and hooks of the target's repository never apply to it
   *
   * @param {IClaudeRunRequest} request
   *
   * @returns {string[]}
   */
  private argumentsOf(request: IClaudeRunRequest): string[] {
    const args = [
      '-p',
      request.prompt,
      '--model',
      request.model,
      '--output-format',
      'json',
      '--json-schema',
      JSON.stringify(request.jsonSchema),
      '--max-turns',
      String(this.configService.get('AGENT_MAX_TURNS', { infer: true })),
      '--max-budget-usd',
      String(this.configService.get('AGENT_MAX_BUDGET_USD', { infer: true })),
      '--permission-mode',
      'dontAsk',
      '--setting-sources',
      'user',
      '--strict-mcp-config',
      '--mcp-config',
      AGENT_MCP_CONFIG,
      ...request.extraMCPConfigs
    ];

    if (request.allowedTools.length > 0) {
      args.push('--allowedTools', ...request.allowedTools);
    }

    if (request.disallowedTools.length > 0) {
      args.push('--disallowedTools', ...request.disallowedTools);
    }

    return args;
  }

  /**
   * Environment of a run: only the variables of the machine it needs to start, then one way to sign in, the profile
   * of the agent, the address of Loki for its MCP server, and for the guard hook the repository the agent may read and
   * the MCP tools it may call. `process.env` is read here on purpose: a child process needs `PATH` and `HOME`, which
   * the configuration does not hold
   *
   * @param {IClaudeRunRequest} request
   *
   * @returns {NodeJS.ProcessEnv}
   */
  private environment(request: IClaudeRunRequest): NodeJS.ProcessEnv {
    const environment: NodeJS.ProcessEnv = Object.fromEntries(
      MACHINE_VARIABLES.flatMap(name => (process.env[name] === undefined ? [] : [[name, process.env[name]]]))
    );
    const allowedMCP = request.allowedTools.filter(tool => tool.startsWith(MCP_PREFIX)).map(tool => tool.replace(/\*$/, ''));

    const [method] = this.findSignInMethods();
    const variable = SIGN_IN_VARIABLES.find(([candidate]) => candidate === method)?.[1];
    const value = variable ? this.configService.get(variable, { infer: true }) : undefined;

    if (variable && typeof value === 'string') {
      environment[variable] = value;
    }

    return {
      ...environment,
      CLAUDE_CONFIG_DIR: AGENT_HOME,
      CHERGOVYI_LOKI_URL: request.lokiURL,
      CHERGOVYI_REPOSITORY: request.cwd,
      CHERGOVYI_ALLOWED_MCP: allowedMCP.join(',')
    };
  }
}
