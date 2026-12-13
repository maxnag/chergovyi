import { type DeepMocked, createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { configByKey } from '../../../../test/helpers/config.helper.js';
import { AGENT_RUNNERS } from '../constants/agent-runners.constants.js';
import { AgentRunnerNameEnum } from '../enums/agent-runner-name.enum.js';
import { AgentTaskEnum } from '../enums/agent-task.enum.js';
import type { IAgentRunner } from '../interfaces/agent-runner.interface.js';
import { AgentRunnersService } from './agent-runners.service.js';

describe('AgentRunnersService (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: AgentRunnersService;
  let runner: DeepMocked<IAgentRunner>;

  /**
   * Build the service with the given runners and settings
   *
   * @param {readonly IAgentRunner[]} runners
   * @param {Readonly<Record<string, unknown>>} variables
   *
   * @returns {Promise<void>}
   */
  async function build(runners: readonly IAgentRunner[], variables: Readonly<Record<string, unknown>>): Promise<void> {
    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(configByKey(variables));
    moduleFixture = await Test.createTestingModule({
      providers: [AgentRunnersService, { provide: AGENT_RUNNERS, useValue: runners }, { provide: ConfigService, useValue: configService }]
    }).compile();
    subjectUnderTest = moduleFixture.get(AgentRunnersService);
  }

  beforeEach(async () => {
    runner = createMock<IAgentRunner>({ name: AgentRunnerNameEnum.CLAUDE_CODE });
    runner.validate.mockResolvedValue([]);
    await build([runner], { TRIAGE_RUNNER: 'claude-code', PLAN_RUNNER: 'claude-code', FIX_RUNNER: 'claude-code' });
  });

  afterEach(async () => {
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  describe('forTask', () => {
    it('should give the runner the task is set to', () => {
      expect(subjectUnderTest.forTask(AgentTaskEnum.TRIAGE)).toBe(runner);
    });

    it('should refuse a task set to a runner that does not exist', async () => {
      await moduleFixture.close();
      await build([], { TRIAGE_RUNNER: 'claude-code', PLAN_RUNNER: 'claude-code', FIX_RUNNER: 'claude-code' });

      expect(() => subjectUnderTest.forTask(AgentTaskEnum.TRIAGE)).toThrow('No agent runner claude-code for the task triage');
    });
  });

  describe('validateAll', () => {
    it('should find nothing wrong when the chosen runner can work', async () => {
      expect(await subjectUnderTest.validateAll()).toEqual([]);
      expect(runner.validate).toHaveBeenCalledTimes(1);
    });

    it('should give the problems of the chosen runner', async () => {
      runner.validate.mockResolvedValue(['`claude` is not installed or not on PATH']);

      expect(await subjectUnderTest.validateAll()).toEqual(['`claude` is not installed or not on PATH']);
    });

    it('should report a chosen runner that does not exist', async () => {
      await moduleFixture.close();
      await build([], { TRIAGE_RUNNER: 'claude-code', PLAN_RUNNER: 'claude-code', FIX_RUNNER: 'claude-code' });

      expect(await subjectUnderTest.validateAll()).toEqual(['no agent runner claude-code']);
    });

    it('should not check a runner no task is set to', async () => {
      const unused = createMock<IAgentRunner>({ name: 'other' as AgentRunnerNameEnum });

      await moduleFixture.close();
      await build([runner, unused], { TRIAGE_RUNNER: 'claude-code', PLAN_RUNNER: 'claude-code', FIX_RUNNER: 'claude-code' });
      await subjectUnderTest.validateAll();

      expect(unused.validate).not.toHaveBeenCalled();
    });
  });
});
