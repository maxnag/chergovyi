import { type DeepMocked, createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configByKey } from '../../../../test/helpers/config.helper.js';
import { AgentRunnerNameEnum } from '../../agent/enums/agent-runner-name.enum.js';
import { AgentTaskEnum } from '../../agent/enums/agent-task.enum.js';
import type { IAgentRunner } from '../../agent/interfaces/agent-runner.interface.js';
import { AgentRunnersService } from '../../agent/services/agent-runners.service.js';
import { TelegramNotifier } from '../../notify/services/telegram.notifier.js';
import { AgentReadinessService } from './agent-readiness.service.js';

/**
 * Message about a runner that has no program
 *
 * @type {string}
 */
const BROKEN = 'The agent cannot run (claude-code), its work waits: no program';

/**
 * Message about a runner that works again
 *
 * @type {string}
 */
const RECOVERED = 'The agent can run again (claude-code), waiting work goes on';

describe('AgentReadinessService (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: AgentReadinessService;
  let runner: DeepMocked<IAgentRunner>;
  let agentRunnersService: DeepMocked<AgentRunnersService>;
  let telegramNotifier: DeepMocked<TelegramNotifier>;

  /**
   * Texts sent to Telegram
   *
   * @returns {string[]}
   */
  function messages(): string[] {
    return telegramNotifier.send.mock.calls.map(([, text]) => text);
  }

  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date('2026-01-01T10:00:00.000Z') });

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey({ HEALTH_FAILURES_TO_ALERT: 2, REPEAT_NOTICE_MS: 60_000 }));
    runner = createMock<IAgentRunner>({ name: AgentRunnerNameEnum.CLAUDE_CODE });
    runner.validate.mockResolvedValue([]);
    agentRunnersService = createMock<AgentRunnersService>();
    agentRunnersService.forTask.mockReturnValue(runner);
    telegramNotifier = createMock<TelegramNotifier>();
    telegramNotifier.send.mockResolvedValue(undefined);
    moduleFixture = await Test.createTestingModule({
      providers: [
        AgentReadinessService,
        { provide: AgentRunnersService, useValue: agentRunnersService },
        { provide: TelegramNotifier, useValue: telegramNotifier },
        { provide: ConfigService, useValue: configService }
      ]
    }).compile();
    subjectUnderTest = moduleFixture.get(AgentReadinessService);
  });

  afterEach(async () => {
    await moduleFixture.close();
    vi.useRealTimers();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should be ready in silence while the runner of the task can work', async () => {
    expect(await subjectUnderTest.isReady(AgentTaskEnum.TRIAGE, 'shop')).toBe(true);
    expect(agentRunnersService.forTask).toHaveBeenCalledWith('triage');
    expect(messages()).toEqual([]);
  });

  it('should not be ready from the first failed check, and tell the owner only at HEALTH_FAILURES_TO_ALERT in a row', async () => {
    runner.validate.mockResolvedValue(['no program']);

    expect(await subjectUnderTest.isReady(AgentTaskEnum.TRIAGE, 'shop')).toBe(false);
    expect(messages()).toEqual([]);

    expect(await subjectUnderTest.isReady(AgentTaskEnum.TRIAGE, 'shop')).toBe(false);
    expect(telegramNotifier.send.mock.calls).toEqual([['shop', BROKEN]]);
  });

  it('should count failures anew after a check that passed, and send nothing about a single failure', async () => {
    runner.validate.mockResolvedValueOnce(['no program']).mockResolvedValueOnce([]).mockResolvedValueOnce(['no program']);

    await subjectUnderTest.isReady(AgentTaskEnum.TRIAGE, 'shop');
    await subjectUnderTest.isReady(AgentTaskEnum.TRIAGE, 'shop');
    await subjectUnderTest.isReady(AgentTaskEnum.TRIAGE, 'shop');

    expect(messages()).toEqual([]);
  });

  it('should count the failures of each task apart, and tell about their common runner once', async () => {
    runner.validate.mockResolvedValue(['no program']);

    await subjectUnderTest.isReady(AgentTaskEnum.TRIAGE, 'shop');
    await subjectUnderTest.isReady(AgentTaskEnum.PLAN, 'shop');
    expect(messages()).toEqual([]);

    await subjectUnderTest.isReady(AgentTaskEnum.TRIAGE, 'shop');
    await subjectUnderTest.isReady(AgentTaskEnum.PLAN, 'shop');
    expect(messages()).toEqual([BROKEN]);
  });

  it('should repeat the message once REPEAT_NOTICE_MS has passed, not before', async () => {
    runner.validate.mockResolvedValue(['no program']);
    await subjectUnderTest.isReady(AgentTaskEnum.TRIAGE, 'shop');
    await subjectUnderTest.isReady(AgentTaskEnum.TRIAGE, 'shop');

    vi.advanceTimersByTime(59_999);
    await subjectUnderTest.isReady(AgentTaskEnum.TRIAGE, 'shop');
    expect(messages()).toEqual([BROKEN]);

    vi.advanceTimersByTime(1);
    await subjectUnderTest.isReady(AgentTaskEnum.TRIAGE, 'shop');
    expect(messages()).toEqual([BROKEN, BROKEN]);
  });

  it('should tell once that the runner works again', async () => {
    runner.validate.mockResolvedValueOnce(['no program']).mockResolvedValueOnce(['no program']);
    await subjectUnderTest.isReady(AgentTaskEnum.TRIAGE, 'shop');
    await subjectUnderTest.isReady(AgentTaskEnum.TRIAGE, 'shop');

    expect(await subjectUnderTest.isReady(AgentTaskEnum.TRIAGE, 'shop')).toBe(true);
    expect(await subjectUnderTest.isReady(AgentTaskEnum.TRIAGE, 'shop')).toBe(true);
    expect(messages()).toEqual([BROKEN, RECOVERED]);
  });

  it('should mask the problem in the message', async () => {
    runner.validate.mockResolvedValue(['no access for olena@example.com']);
    await subjectUnderTest.isReady(AgentTaskEnum.TRIAGE, 'shop');
    await subjectUnderTest.isReady(AgentTaskEnum.TRIAGE, 'shop');

    expect(messages()).toHaveLength(1);
    expect(messages()[0]).not.toContain('olena@example.com');
  });
});
