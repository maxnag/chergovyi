import { createMock } from '@golevelup/ts-vitest';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { describeAgentRunnerContract } from '../../../../../test/agent-runner.contract.js';
import { configByKey } from '../../../../../test/helpers/config.helper.js';
import { runCommand } from '../../../../common/helpers/run-command.helper.js';
import { AgentAbilityEnum } from '../../enums/agent-ability.enum.js';
import { AgentTaskEnum } from '../../enums/agent-task.enum.js';
import type { IAgentTask } from '../../interfaces/agent-task.interface.js';
import { ClaudeCodeRunner } from './claude-code.runner.js';

vi.mock('../../../../common/helpers/run-command.helper.js', () => ({ runCommand: vi.fn() }));

/**
 * Settings every run reads
 *
 * @type {Readonly<Record<string, unknown>>}
 */
const LIMITS: Readonly<Record<string, unknown>> = {
  AGENT_TIMEOUT_MS: 999_000,
  AGENT_MAX_TURNS: 99,
  AGENT_MAX_BUDGET_USD: 9,
  COMMAND_TIMEOUT_MS: 1000,
  LOKI_MCP_HOST: 'host.docker.internal'
};

/**
 * Tools that write or reach another system
 *
 * @type {readonly string[]}
 */
const ACTING_TOOLS: readonly string[] = [
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
  'WebFetch',
  'WebSearch',
  'mcp__youtrack__*',
  'mcp__context7__*',
  'mcp__github__*'
];

/**
 * Schema of the fictional task's answer
 */
const answerSchema = z.object({ verdict: z.enum(['external', 'code_bug']) }).strict();

/**
 * A fictional task that only reads
 *
 * @type {IAgentTask<z.infer<typeof answerSchema>>}
 */
const TASK: IAgentTask<z.infer<typeof answerSchema>> = {
  task: AgentTaskEnum.TRIAGE,
  prompt: 'Sort it',
  cwd: '/srv/shop',
  limits: { maxTurns: 30, maxBudgetUSD: 0.5, timeoutMs: 600_000 },
  abilities: [AgentAbilityEnum.READ_REPOSITORY, AgentAbilityEnum.READ_GIT_HISTORY, AgentAbilityEnum.READ_LOGS],
  answerSchema,
  model: 'haiku',
  targetTools: { mcpConfigs: ['/srv/shop/.mcp.json'], allowedTools: ['mcp__shop-db__*'], disallowedTools: ['mcp__shop-db__write'] },
  logsURL: 'http://127.0.0.1:3100/'
};

/**
 * A fictional task that changes the files of its worktree
 *
 * @type {IAgentTask<z.infer<typeof answerSchema>>}
 */
const EDIT_TASK: IAgentTask<z.infer<typeof answerSchema>> = {
  task: AgentTaskEnum.FIX,
  prompt: 'Fix it',
  cwd: '/srv/worktrees/shop-fix',
  limits: { maxTurns: 60, maxBudgetUSD: 2, timeoutMs: 1_200_000 },
  editablePaths: ['src/**', '!src/migrations/**'],
  abilities: [AgentAbilityEnum.READ_REPOSITORY, AgentAbilityEnum.EDIT_WORKTREE],
  answerSchema,
  model: 'sonnet',
  targetTools: { mcpConfigs: [], allowedTools: [], disallowedTools: [] }
};

/**
 * Output of a run that answered
 *
 * @param {Readonly<Record<string, unknown>>} changes
 *
 * @returns {string}
 */
function output(changes: Readonly<Record<string, unknown>> = {}): string {
  return JSON.stringify({
    subtype: 'success',
    structured_output: { verdict: 'external' },
    total_cost_usd: 0.01,
    modelUsage: { 'claude-small-side': { costUSD: 0.001 }, 'claude-haiku-5-5': { costUSD: 0.009 } },
    ...changes
  });
}

describe('ClaudeCodeRunner (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: ClaudeCodeRunner;
  let configService: ReturnType<typeof createMock<ConfigService>>;

  /**
   * Build the runner with the given variables of the watcher
   *
   * @param {Readonly<Record<string, unknown>>} variables
   *
   * @returns {Promise<void>}
   */
  async function build(variables: Readonly<Record<string, unknown>>): Promise<void> {
    configService = createMock<ConfigService>();
    configService.get.mockImplementation(configByKey({ ...LIMITS, ...variables }));
    moduleFixture = await Test.createTestingModule({
      providers: [ClaudeCodeRunner, { provide: ConfigService, useValue: configService }]
    }).compile();
    subjectUnderTest = moduleFixture.get(ClaudeCodeRunner);
  }

  /**
   * The command line the last run got, joined
   *
   * @returns {string}
   */
  function lastCommandLine(): string {
    return vi.mocked(runCommand).mock.calls.at(-1)?.[0].argv.join(' ') ?? '';
  }

  /**
   * The values of an option of the last run that takes a list, up to the next option
   *
   * @param {string} option
   *
   * @returns {string[]}
   */
  function listOption(option: string): string[] {
    const argv = vi.mocked(runCommand).mock.calls.at(-1)?.[0].argv ?? [];
    const rest = argv.slice(argv.indexOf(option) + 1);
    const end = rest.findIndex(value => value.startsWith('--'));

    return end === -1 ? rest : rest.slice(0, end);
  }

  /**
   * The environment the last run got
   *
   * @returns {NodeJS.ProcessEnv}
   */
  function lastEnvironment(): NodeJS.ProcessEnv {
    return vi.mocked(runCommand).mock.calls.at(-1)?.[0].env ?? {};
  }

  beforeEach(async () => {
    vi.mocked(runCommand).mockReset();
    vi.mocked(runCommand).mockResolvedValue({ code: 0, stdout: output(), stderr: '', timedOut: false });
    await build({ CLAUDE_CODE_OAUTH_TOKEN: 'fake-oauth' });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
    expect(subjectUnderTest.name).toBe('claude-code');
  });

  describe('run', () => {
    it('should run claude headless with the limits of the task, its MCP configs and model', async () => {
      await subjectUnderTest.run(TASK);

      const [request] = vi.mocked(runCommand).mock.calls[0] ?? [];

      expect(request?.argv.slice(0, 3)).toEqual(['claude', '-p', 'Sort it']);
      expect(request?.argv).toEqual(expect.arrayContaining(['--model', 'haiku', '--output-format', 'json']));
      expect(request?.argv).toEqual(
        expect.arrayContaining(['--max-turns', '30', '--max-budget-usd', '0.5', '--permission-mode', 'dontAsk', '--strict-mcp-config'])
      );
      expect(lastCommandLine()).toContain('--setting-sources user');
      expect(request?.argv).toContain('--no-session-persistence');
      expect(lastCommandLine()).toMatch(/--mcp-config \S+config\/mcp\.agent\.json \/srv\/shop\/\.mcp\.json/);
      expect(request).toMatchObject({ cwd: '/srv/shop', timeoutMs: 600_000 });
    });

    it('should take the limits from the task, not from the settings of sorting', async () => {
      await subjectUnderTest.run(EDIT_TASK);

      const [request] = vi.mocked(runCommand).mock.calls[0] ?? [];

      expect(request?.argv).toEqual(expect.arrayContaining(['--max-turns', '60', '--max-budget-usd', '2']));
      expect(request?.timeoutMs).toBe(1_200_000);
    });

    it('should give a task that edits Edit and Write and take no writing tool away', async () => {
      await subjectUnderTest.run(EDIT_TASK);

      expect(listOption('--allowedTools')).toEqual(['Read', 'Glob', 'Grep', 'Edit', 'Write']);
      expect(listOption('--disallowedTools')).not.toEqual(expect.arrayContaining(['Edit']));
      expect(listOption('--disallowedTools')).not.toEqual(expect.arrayContaining(['Write']));
      expect(listOption('--disallowedTools')).toEqual(expect.arrayContaining(['NotebookEdit', 'WebFetch', 'mcp__context7__*']));
    });

    it('should start no MCP server for a task that does not read logs', async () => {
      await subjectUnderTest.run(EDIT_TASK);

      expect(lastCommandLine()).not.toContain('--mcp-config');
      expect(lastCommandLine()).toContain('--strict-mcp-config');
    });

    it('should pass the abort signal of the task and report a stopped run', async () => {
      const controller = new AbortController();

      vi.mocked(runCommand).mockResolvedValue({ code: null, stdout: '', stderr: '', timedOut: false, aborted: true });

      const result = await subjectUnderTest.run({ ...EDIT_TASK, signal: controller.signal });

      expect(vi.mocked(runCommand).mock.calls[0]?.[0].signal).toBe(controller.signal);
      expect(result).toMatchObject({ aborted: true, problem: 'the run was stopped: the watcher is shutting down' });
      expect(result.answer).toBeUndefined();
    });

    it('should turn the read abilities into read tools, then add the tools of the target', async () => {
      await subjectUnderTest.run(TASK);

      expect(listOption('--allowedTools')).toEqual([
        'Read',
        'Glob',
        'Grep',
        'Bash(git log *)',
        'Bash(git show *)',
        'Bash(git blame *)',
        'mcp__loki__*',
        'mcp__shop-db__*'
      ]);
    });

    it('should add the denials of the target to its own', async () => {
      await subjectUnderTest.run(TASK);

      expect(listOption('--disallowedTools')).toEqual(expect.arrayContaining([...ACTING_TOOLS, 'mcp__shop-db__write']));
    });

    it('should describe the answer in JSON Schema draft 07, which Claude Code accepts', async () => {
      await subjectUnderTest.run(TASK);

      const [schema] = listOption('--json-schema');
      const parsed = JSON.parse(schema ?? '{}') as Record<string, unknown>;

      expect(parsed.$schema).toBe('http://json-schema.org/draft-07/schema#');
      expect(parsed.required).toEqual(['verdict']);
    });

    it('should give the checked answer, the cost and the model that answered', async () => {
      expect(await subjectUnderTest.run(TASK)).toMatchObject({
        answer: { verdict: 'external' },
        costUSD: 0.01,
        model: 'claude-haiku-5-5'
      });
    });

    it('should report an answer outside the schema as a problem, not give it', async () => {
      vi.mocked(runCommand).mockResolvedValue({
        code: 0,
        stdout: output({ structured_output: { verdict: 'probably_fine' } }),
        stderr: '',
        timedOut: false
      });

      const result = await subjectUnderTest.run(TASK);

      expect(result.answer).toBeUndefined();
      expect(result.problem).toMatch(/^the answer does not match the schema: .*verdict/s);
      expect(result.model).toBe('claude-haiku-5-5');
    });

    it('should leave the model out when Claude Code does not report it', async () => {
      vi.mocked(runCommand).mockResolvedValue({ code: 0, stdout: output({ modelUsage: undefined }), stderr: '', timedOut: false });

      expect((await subjectUnderTest.run(TASK)).model).toBeUndefined();
    });

    it('should report a run that passed the timeout', async () => {
      vi.mocked(runCommand).mockResolvedValue({ code: null, stdout: '', stderr: '', timedOut: true });

      expect((await subjectUnderTest.run(TASK)).problem).toBe('the run passed its time limit of 600000 ms and was stopped');
    });

    it('should report output that is not JSON', async () => {
      vi.mocked(runCommand).mockResolvedValue({ code: 1, stdout: '', stderr: 'not signed in', timedOut: false });

      expect((await subjectUnderTest.run(TASK)).problem).toBe('exit code 1, no JSON result: not signed in');
    });

    it('should quote the end of the output, where the error that stopped the run stands', async () => {
      vi.mocked(runCommand).mockResolvedValue({
        code: 1,
        stdout: '',
        stderr: `${'Warning: something minor. '.repeat(20)}\nError: --json-schema is not a valid JSON Schema\n`,
        timedOut: false
      });

      const { problem } = await subjectUnderTest.run(TASK);

      expect(problem).toMatch(/Error: --json-schema is not a valid JSON Schema$/);
      expect(problem?.length).toBeLessThanOrEqual('exit code 1, no JSON result: '.length + 300);
    });

    it('should report a run without a structured answer', async () => {
      vi.mocked(runCommand).mockResolvedValue({
        code: 0,
        stdout: JSON.stringify({ subtype: 'error_max_turns' }),
        stderr: '',
        timedOut: false
      });

      expect((await subjectUnderTest.run(TASK)).problem).toBe('no structured answer (error_max_turns)');
    });
  });

  describe('environment of a run', () => {
    it('should pass the profile, the repository and the granted MCP prefixes', async () => {
      await subjectUnderTest.run(TASK);

      expect(lastEnvironment()).toMatchObject({
        CHERGOVYI_REPOSITORY: '/srv/shop',
        CHERGOVYI_ALLOWED_MCP: 'mcp__loki__,mcp__shop-db__'
      });
      expect(lastEnvironment().CLAUDE_CONFIG_DIR).toMatch(/agent-home$/);
    });

    it('should pass the paths a task that edits may write, and none to a task that reads', async () => {
      await subjectUnderTest.run(EDIT_TASK);
      expect(lastEnvironment()).toMatchObject({
        CHERGOVYI_REPOSITORY: '/srv/worktrees/shop-fix',
        CHERGOVYI_EDITABLE: 'src/**,!src/migrations/**'
      });

      await subjectUnderTest.run({ ...TASK, editablePaths: ['src/**'] });
      expect(lastEnvironment().CHERGOVYI_EDITABLE).toBe('');
    });

    it('should give the address of Loki only to a task that reads logs', async () => {
      await subjectUnderTest.run({ ...EDIT_TASK, logsURL: 'http://127.0.0.1:3100' });

      expect(lastEnvironment()).not.toHaveProperty('CHERGOVYI_LOKI_URL');
      expect(lastEnvironment().CHERGOVYI_ALLOWED_MCP).toBe('');
    });

    it('should turn off auto memory and the history of prompts', async () => {
      await subjectUnderTest.run(TASK);

      expect(lastEnvironment()).toMatchObject({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1' });
    });

    it('should point the Loki server in a container at the host', async () => {
      await subjectUnderTest.run(TASK);

      expect(lastEnvironment().CHERGOVYI_LOKI_URL).toBe('http://host.docker.internal:3100');
    });

    it('should keep an address of Loki that is not loopback', async () => {
      await subjectUnderTest.run({ ...TASK, logsURL: 'https://loki.example/' });

      expect(lastEnvironment().CHERGOVYI_LOKI_URL).toBe('https://loki.example');
    });

    it('should keep only the variables of the machine from the shell', async () => {
      vi.stubEnv('PATH', '/usr/bin');
      vi.stubEnv('GITHUB_TOKEN', 'fake-github');
      vi.stubEnv('YOUTRACK_TOKEN', 'fake-youtrack');
      vi.stubEnv('TELEGRAM_BOT_TOKEN', 'fake-bot');

      await subjectUnderTest.run(TASK);

      expect(lastEnvironment().PATH).toBe('/usr/bin');
      expect(lastEnvironment()).not.toHaveProperty('GITHUB_TOKEN');
      expect(lastEnvironment()).not.toHaveProperty('YOUTRACK_TOKEN');
      expect(lastEnvironment()).not.toHaveProperty('TELEGRAM_BOT_TOKEN');
    });

    it('should pass only the subscription when both ways to sign in are set', async () => {
      await moduleFixture.close();
      await build({ CLAUDE_CODE_OAUTH_TOKEN: 'fake-oauth', ANTHROPIC_API_KEY: 'fake-key' });

      await subjectUnderTest.run(TASK);

      expect(lastEnvironment().CLAUDE_CODE_OAUTH_TOKEN).toBe('fake-oauth');
      expect(lastEnvironment()).not.toHaveProperty('ANTHROPIC_API_KEY');
    });

    it('should pass the key of the API when it is the only way to sign in', async () => {
      await moduleFixture.close();
      await build({ ANTHROPIC_API_KEY: 'fake-key' });

      await subjectUnderTest.run(TASK);

      expect(lastEnvironment().ANTHROPIC_API_KEY).toBe('fake-key');
      expect(lastEnvironment()).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN');
    });
  });

  describe('validate', () => {
    it('should find nothing wrong when claude runs and a way to sign in is set', async () => {
      expect(await subjectUnderTest.validate()).toEqual([]);
      expect(vi.mocked(runCommand).mock.calls[0]?.[0]).toMatchObject({ argv: ['claude', '--version'], timeoutMs: 1000 });
    });

    it('should log the way to sign in once, however often it is asked', async () => {
      const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

      await subjectUnderTest.validate();
      await subjectUnderTest.validate();

      expect(log.mock.calls.filter(([entry]) => (entry as { message: string }).message === 'Agent sign-in chosen')).toHaveLength(1);
      log.mockRestore();
    });

    it('should report a missing way to sign in', async () => {
      await moduleFixture.close();
      await build({});

      expect(await subjectUnderTest.validate()).toEqual([
        'CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`) or ANTHROPIC_API_KEY is not set'
      ]);
    });

    it('should report claude that is missing or fails', async () => {
      vi.mocked(runCommand).mockRejectedValueOnce(new Error('claude could not start'));
      expect(await subjectUnderTest.validate()).toEqual(['`claude` is not installed or not on PATH']);

      vi.mocked(runCommand).mockResolvedValueOnce({ code: 1, stdout: '', stderr: '', timedOut: false });
      expect(await subjectUnderTest.validate()).toEqual(['`claude --version` ended with code 1']);
    });
  });
});

describeAgentRunnerContract('ClaudeCodeRunner', {
  async build(variables) {
    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ ...LIMITS, ...variables }));

    const moduleFixture = await Test.createTestingModule({
      providers: [ClaudeCodeRunner, { provide: ConfigService, useValue: configService }]
    }).compile();

    return moduleFixture.get(ClaudeCodeRunner);
  },
  answer(answer) {
    vi.mocked(runCommand).mockReset();
    vi.mocked(runCommand).mockResolvedValue({ code: 0, stdout: output({ structured_output: answer }), stderr: '', timedOut: false });
  },
  grantedTools() {
    const argv = vi.mocked(runCommand).mock.calls.at(-1)?.[0].argv ?? [];
    const rest = argv.slice(argv.indexOf('--allowedTools') + 1);

    return rest.slice(
      0,
      rest.findIndex(value => value.startsWith('--'))
    );
  },
  environment() {
    return vi.mocked(runCommand).mock.calls.at(-1)?.[0].env ?? {};
  },
  writablePaths() {
    return (vi.mocked(runCommand).mock.calls.at(-1)?.[0].env?.CHERGOVYI_EDITABLE ?? '').split(',').filter(Boolean);
  },
  keptState() {
    const request = vi.mocked(runCommand).mock.calls.at(-1)?.[0];
    const kept: string[] = [];

    if (!request?.argv.includes('--no-session-persistence')) {
      kept.push('session');
    }

    if (request?.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY !== '1') {
      kept.push('auto memory');
    }

    if (request?.env?.CLAUDE_CODE_SKIP_PROMPT_HISTORY !== '1') {
      kept.push('prompt history');
    }

    return kept;
  },
  actingTools: /^(Edit|Write|MultiEdit|NotebookEdit|WebFetch|WebSearch|Bash(?!\(git (log|show|blame) )|mcp__(?!loki__))/,
  signIn: { CLAUDE_CODE_OAUTH_TOKEN: 'fake-oauth', ANTHROPIC_API_KEY: 'fake-key' }
});
