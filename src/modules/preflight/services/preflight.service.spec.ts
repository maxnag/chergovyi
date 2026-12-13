import { type DeepMocked, createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { targetFixture } from '../../../../test/fixtures/target.fixture.js';
import { configByKey } from '../../../../test/helpers/config.helper.js';
import { runCommand } from '../../../common/helpers/run-command.helper.js';
import { SignInMethodEnum } from '../../agent/enums/sign-in-method.enum.js';
import { ClaudeRunner } from '../../agent/services/claude.runner.js';
import { HealthChecker } from '../../health/services/health.checker.js';
import { LokiClient } from '../../loki/services/loki.client.js';
import { DiscoverService } from '../../targets/services/discover.service.js';
import { TargetsService } from '../../targets/services/targets.service.js';
import { YouTrackClient } from '../../tickets/services/you-track.client.js';
import { PreflightService } from './preflight.service.js';

vi.mock('../../../common/helpers/run-command.helper.js', () => ({ runCommand: vi.fn() }));

/**
 * Every variable the watcher needs, with fictional values
 *
 * @type {Readonly<Record<string, unknown>>}
 */
const VARIABLES: Readonly<Record<string, unknown>> = {
  YOUTRACK_URL: 'https://tracker.example',
  YOUTRACK_TOKEN: 'fake-token',
  TELEGRAM_BOT_TOKEN: 'fake-bot',
  TELEGRAM_CHAT_ID: '42',
  COMMAND_TIMEOUT_MS: 1000
};

describe('PreflightService (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: PreflightService;
  let targetsService: DeepMocked<TargetsService>;
  let youTrackClient: DeepMocked<YouTrackClient>;
  let claudeRunner: DeepMocked<ClaudeRunner>;
  let healthChecker: DeepMocked<HealthChecker>;

  /**
   * Build the service with the given variables
   *
   * @param {Readonly<Record<string, unknown>>} variables
   *
   * @returns {Promise<void>}
   */
  async function build(variables: Readonly<Record<string, unknown>>): Promise<void> {
    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey(variables));
    moduleFixture = await Test.createTestingModule({
      providers: [
        PreflightService,
        { provide: TargetsService, useValue: targetsService },
        {
          provide: DiscoverService,
          useValue: createMock<DiscoverService>({ resolve: vi.fn().mockResolvedValue('http://127.0.0.1:3100') })
        },
        { provide: LokiClient, useValue: createMock<LokiClient>({ isReady: vi.fn().mockResolvedValue(true) }) },
        { provide: HealthChecker, useValue: healthChecker },
        { provide: YouTrackClient, useValue: youTrackClient },
        { provide: ClaudeRunner, useValue: claudeRunner },
        { provide: ConfigService, useValue: configService }
      ]
    }).compile();
    subjectUnderTest = moduleFixture.get(PreflightService);
  }

  beforeEach(async () => {
    vi.mocked(runCommand).mockReset();
    vi.mocked(runCommand).mockResolvedValue({ code: 0, stdout: '2.1.0', stderr: '', timedOut: false });
    targetsService = createMock<TargetsService>();
    targetsService.findAll.mockResolvedValue([targetFixture(process.cwd())]);
    youTrackClient = createMock<YouTrackClient>();
    youTrackClient.findTagIds.mockResolvedValue(new Set(['6-1', '6-2', '6-3']));
    youTrackClient.findProject.mockResolvedValue({
      id: '0-7',
      fieldTypes: new Map([
        ['Fingerprint', 'string'],
        ['Stage', 'state[1]']
      ])
    });
    claudeRunner = createMock<ClaudeRunner>();
    claudeRunner.findSignInMethods.mockReturnValue([SignInMethodEnum.SUBSCRIPTION]);
    healthChecker = createMock<HealthChecker>();
    healthChecker.check.mockResolvedValue({ ok: true });
    await build(VARIABLES);
  });

  afterEach(async () => {
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should give the targets when everything is in place', async () => {
    expect(await subjectUnderTest.validateAll()).toHaveLength(1);
  });

  it('should let the watcher start while a target is down: it is an incident, not a stop', async () => {
    healthChecker.check.mockResolvedValue({ ok: false, problem: '/health answered 503' });

    await expect(subjectUnderTest.validateAll()).resolves.toHaveLength(1);
  });

  it('should list every missing variable and the missing sign-in', async () => {
    claudeRunner.findSignInMethods.mockReturnValue([]);
    await moduleFixture.close();
    await build({ COMMAND_TIMEOUT_MS: 1000 });

    const error = (await subjectUnderTest.validateAll().catch((caught: unknown) => caught)) as Error;

    expect(error.message).toContain('YOUTRACK_URL is not set');
    expect(error.message).toContain('YOUTRACK_TOKEN is not set');
    expect(error.message).toContain('TELEGRAM_BOT_TOKEN is not set');
    expect(error.message).toContain('TELEGRAM_CHAT_ID is not set');
    expect(error.message).toContain('CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`) or ANTHROPIC_API_KEY is not set');
  });

  it('should stop when claude is missing or fails', async () => {
    vi.mocked(runCommand).mockRejectedValueOnce(new Error('claude could not start'));
    await expect(subjectUnderTest.validateAll()).rejects.toThrow('`claude` is not installed or not on PATH');

    vi.mocked(runCommand).mockResolvedValueOnce({ code: 1, stdout: '', stderr: '', timedOut: false });
    await expect(subjectUnderTest.validateAll()).rejects.toThrow('`claude --version` ended with code 1');
  });

  it('should stop on a broken targets file', async () => {
    targetsService.findAll.mockRejectedValue(new Error('Unexpected token'));

    await expect(subjectUnderTest.validateAll()).rejects.toThrow('targets file: Unexpected token');
  });

  it('should stop when a tag is not shared with the token', async () => {
    youTrackClient.findTagIds.mockResolvedValue(new Set(['6-1', '6-2']));

    await expect(subjectUnderTest.validateAll()).rejects.toThrow(
      'shop: the YouTrack tag 6-3 (unknown) is missing or not shared with the token'
    );
  });

  it('should stop when YouTrack does not answer', async () => {
    youTrackClient.findTagIds.mockRejectedValue(new Error('YouTrack answered 401 to GET /api/tags'));

    await expect(subjectUnderTest.validateAll()).rejects.toThrow('YouTrack: YouTrack answered 401 to GET /api/tags');
  });

  it('should stop when the fingerprint field is not a string or the stage field is missing', async () => {
    youTrackClient.findProject.mockResolvedValue({ id: '0-7', fieldTypes: new Map([['Fingerprint', 'enum[1]']]) });

    const error = (await subjectUnderTest.validateAll().catch((caught: unknown) => caught)) as Error;

    expect(error.message).toContain('shop: the field Fingerprint is missing in YouTrack or not a string field');
    expect(error.message).toContain('shop: the field Stage is missing in YouTrack');
  });

  it('should stop when the repository of a target does not exist', async () => {
    targetsService.findAll.mockResolvedValue([targetFixture('/srv/no-such-repository')]);

    await expect(subjectUnderTest.validateAll()).rejects.toThrow('shop: repository /srv/no-such-repository does not exist');
  });
});
