import { createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configByKey } from '../../../../test/helpers/config.helper.js';
import { runCommand } from '../../../common/helpers/run-command.helper.js';
import type { IClaudeRunRequest } from '../interfaces/claude-run.interface.js';
import { ClaudeRunner } from './claude.runner.js';

vi.mock('../../../common/helpers/run-command.helper.js', () => ({ runCommand: vi.fn() }));

/**
 * Settings every run reads
 *
 * @type {Readonly<Record<string, unknown>>}
 */
const LIMITS: Readonly<Record<string, unknown>> = { AGENT_TIMEOUT_MS: 600_000, AGENT_MAX_TURNS: 30, AGENT_MAX_BUDGET_USD: 0.5 };

/**
 * A run of a fictional task
 *
 * @type {IClaudeRunRequest}
 */
const REQUEST: IClaudeRunRequest = {
  prompt: 'Sort it',
  cwd: '/srv/shop',
  model: 'haiku',
  allowedTools: ['Read', 'mcp__loki__*', 'mcp__shop-db__*'],
  disallowedTools: ['Edit'],
  extraMCPConfigs: ['/srv/shop/.mcp.json'],
  jsonSchema: { type: 'object' },
  lokiURL: 'http://host.docker.internal:3100'
};

describe('ClaudeRunner (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: ClaudeRunner;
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
      providers: [ClaudeRunner, { provide: ConfigService, useValue: configService }]
    }).compile();
    subjectUnderTest = moduleFixture.get(ClaudeRunner);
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
    vi.mocked(runCommand).mockResolvedValue({
      code: 0,
      stdout: JSON.stringify({ subtype: 'success', structured_output: { verdict: 'external' }, total_cost_usd: 0.01 }),
      stderr: '',
      timedOut: false
    });
    await build({ CLAUDE_CODE_OAUTH_TOKEN: 'fake-oauth' });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  describe('run', () => {
    it('should run claude headless with its limits, MCP configs, schema and tools', async () => {
      await subjectUnderTest.run(REQUEST);

      const [request] = vi.mocked(runCommand).mock.calls[0] ?? [];

      expect(request?.argv.slice(0, 3)).toEqual(['claude', '-p', 'Sort it']);
      expect(request?.argv).toEqual(
        expect.arrayContaining(['--model', 'haiku', '--output-format', 'json', '--json-schema', '{"type":"object"}'])
      );
      expect(request?.argv).toEqual(
        expect.arrayContaining(['--max-turns', '30', '--max-budget-usd', '0.5', '--permission-mode', 'dontAsk', '--strict-mcp-config'])
      );
      expect(request?.argv.join(' ')).toContain('--setting-sources user');
      expect(request?.argv.join(' ')).toContain('--allowedTools Read mcp__loki__* mcp__shop-db__* --disallowedTools Edit');
      expect(request?.argv.join(' ')).toMatch(/--mcp-config \S+config\/mcp\.agent\.json \/srv\/shop\/\.mcp\.json/);
      expect(request).toMatchObject({ cwd: '/srv/shop', timeoutMs: 600_000 });
    });

    it('should give the structured answer and the cost', async () => {
      expect(await subjectUnderTest.run(REQUEST)).toMatchObject({ structuredOutput: { verdict: 'external' }, costUSD: 0.01 });
    });

    it('should report a run that passed the timeout', async () => {
      vi.mocked(runCommand).mockResolvedValue({ code: null, stdout: '', stderr: '', timedOut: true });

      expect((await subjectUnderTest.run(REQUEST)).problem).toBe('the run passed AGENT_TIMEOUT_MS and was stopped');
    });

    it('should report output that is not JSON', async () => {
      vi.mocked(runCommand).mockResolvedValue({ code: 1, stdout: '', stderr: 'not signed in', timedOut: false });

      expect((await subjectUnderTest.run(REQUEST)).problem).toBe('exit code 1, no JSON result: not signed in');
    });

    it('should quote the end of the output, where the error that stopped the run stands', async () => {
      vi.mocked(runCommand).mockResolvedValue({
        code: 1,
        stdout: '',
        stderr: `${'Warning: something minor. '.repeat(20)}\nError: --json-schema is not a valid JSON Schema\n`,
        timedOut: false
      });

      const { problem } = await subjectUnderTest.run(REQUEST);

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

      expect((await subjectUnderTest.run(REQUEST)).problem).toBe('no structured answer (error_max_turns)');
    });
  });

  describe('environment of a run', () => {
    it('should pass the profile, Loki, the repository and the granted MCP prefixes', async () => {
      await subjectUnderTest.run(REQUEST);

      expect(lastEnvironment()).toMatchObject({
        CHERGOVYI_LOKI_URL: 'http://host.docker.internal:3100',
        CHERGOVYI_REPOSITORY: '/srv/shop',
        CHERGOVYI_ALLOWED_MCP: 'mcp__loki__,mcp__shop-db__'
      });
      expect(lastEnvironment().CLAUDE_CONFIG_DIR).toMatch(/agent-home$/);
    });

    it('should keep only the variables of the machine from the shell', async () => {
      vi.stubEnv('PATH', '/usr/bin');
      vi.stubEnv('GITHUB_TOKEN', 'fake-github');
      vi.stubEnv('YOUTRACK_TOKEN', 'fake-youtrack');
      vi.stubEnv('TELEGRAM_BOT_TOKEN', 'fake-bot');

      await subjectUnderTest.run(REQUEST);

      expect(lastEnvironment().PATH).toBe('/usr/bin');
      expect(lastEnvironment()).not.toHaveProperty('GITHUB_TOKEN');
      expect(lastEnvironment()).not.toHaveProperty('YOUTRACK_TOKEN');
      expect(lastEnvironment()).not.toHaveProperty('TELEGRAM_BOT_TOKEN');
    });

    it('should pass only the subscription when both ways to sign in are set', async () => {
      await moduleFixture.close();
      await build({ CLAUDE_CODE_OAUTH_TOKEN: 'fake-oauth', ANTHROPIC_API_KEY: 'fake-key' });

      await subjectUnderTest.run(REQUEST);

      expect(lastEnvironment().CLAUDE_CODE_OAUTH_TOKEN).toBe('fake-oauth');
      expect(lastEnvironment()).not.toHaveProperty('ANTHROPIC_API_KEY');
    });

    it('should pass the key of the API when it is the only way to sign in', async () => {
      await moduleFixture.close();
      await build({ ANTHROPIC_API_KEY: 'fake-key' });

      await subjectUnderTest.run(REQUEST);

      expect(lastEnvironment().ANTHROPIC_API_KEY).toBe('fake-key');
      expect(lastEnvironment()).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN');
    });
  });

  describe('findSignInMethods', () => {
    it('should list the ways that are set, the subscription first', async () => {
      await moduleFixture.close();
      await build({ CLAUDE_CODE_OAUTH_TOKEN: 'fake-oauth', ANTHROPIC_API_KEY: 'fake-key' });

      expect(subjectUnderTest.findSignInMethods() as string[]).toEqual(['subscription', 'api_key']);
    });

    it('should list nothing when nothing is set', async () => {
      await moduleFixture.close();
      await build({});

      expect(subjectUnderTest.findSignInMethods()).toEqual([]);
    });
  });
});
