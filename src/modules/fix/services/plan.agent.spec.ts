import { type DeepMocked, createMock } from '@golevelup/ts-vitest';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fixContextFixture } from '../../../../test/fixtures/fix-context.fixture.js';
import { configByKey } from '../../../../test/helpers/config.helper.js';
import { AgentRunnerNameEnum } from '../../agent/enums/agent-runner-name.enum.js';
import type { IAgentRunner } from '../../agent/interfaces/agent-runner.interface.js';
import { AgentRunnersService } from '../../agent/services/agent-runners.service.js';
import type { PlanDecisionEnum } from '../enums/plan-decision.enum.js';
import { type IPlanAnswer, planAnswerSchema } from '../schemas/plan-answer.schema.js';
import { PlanAgent } from './plan.agent.js';

/**
 * A plan of the agent that fixes inside the rules
 *
 * @type {IPlanAnswer}
 */
const ANSWER: IPlanAnswer = {
  decision: 'fix' as PlanDecisionEnum,
  reason: 'An empty cart has no total',
  plan: 'Refuse an empty cart in `pay`. See ![x](https://evil.example/p.png)',
  files: ['src/order.service.ts'],
  test_files: ['src/order.service.spec.ts'],
  docs_needed: [{ library: 'vitest', topic: 'mocks' }],
  suspicious_input: false
};

describe('PlanAgent (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: PlanAgent;
  let runner: DeepMocked<IAgentRunner>;
  let agentRunnersService: DeepMocked<AgentRunnersService>;

  /**
   * The answer the runner gives next
   *
   * @param {Partial<IPlanAnswer>} changes
   *
   * @returns {void}
   */
  function answer(changes: Partial<IPlanAnswer>): void {
    runner.run.mockResolvedValue({ answer: { ...ANSWER, ...changes }, costUSD: 0.05, durationMs: 1000, model: 'claude-sonnet-5-5' });
  }

  beforeEach(async () => {
    runner = createMock<IAgentRunner>({ name: AgentRunnerNameEnum.CLAUDE_CODE });
    answer({});
    agentRunnersService = createMock<AgentRunnersService>();
    agentRunnersService.forTask.mockReturnValue(runner);

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(
      configByKey({ PLAN_MODEL: 'sonnet', FIX_MAX_TURNS: 60, FIX_MAX_BUDGET_USD: 2, FIX_TIMEOUT_MS: 1_200_000 })
    );
    moduleFixture = await Test.createTestingModule({
      providers: [
        PlanAgent,
        { provide: AgentRunnersService, useValue: agentRunnersService },
        { provide: ConfigService, useValue: configService }
      ]
    }).compile();
    subjectUnderTest = moduleFixture.get(PlanAgent);
  });

  afterEach(async () => {
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should ask the runner of the plan for a task that only reads the worktree', async () => {
    const context = fixContextFixture();

    await subjectUnderTest.processIncident(context);

    const [task] = runner.run.mock.calls[0] ?? [];

    expect(agentRunnersService.forTask).toHaveBeenCalledWith('plan');
    expect(task).toMatchObject({
      task: 'plan',
      cwd: '/srv/worktrees/shop/fix-shop-12-payment-fails',
      abilities: ['read_repository', 'read_git_history'],
      model: 'sonnet',
      limits: { maxTurns: 60, maxBudgetUSD: 2, timeoutMs: 1_200_000 },
      targetTools: { mcpConfigs: [], allowedTools: [], disallowedTools: [] }
    });
    expect(task?.editablePaths).toBeUndefined();
    expect(task?.logsURL).toBeUndefined();
    expect(task?.signal).toBe(context.signal);
    expect(task?.answerSchema).toBe(planAnswerSchema);
  });

  it('should give the plan masked and inert, with the files it names', async () => {
    const result = await subjectUnderTest.processIncident(fixContextFixture());

    expect(result).toMatchObject({
      decision: 'fix',
      files: ['src/order.service.ts'],
      testFiles: ['src/order.service.spec.ts'],
      docsNeeded: [{ library: 'vitest', topic: 'mocks' }],
      runner: 'claude-code',
      model: 'claude-sonnet-5-5'
    });
    expect(result.plan).toBe('Refuse an empty cart in `pay`. See [image removed]');
  });

  it('should send to the owner a plan whose files the rules refuse, whatever the agent decided', async () => {
    answer({ files: ['src/migrations/0002.ts'] });
    expect((await subjectUnderTest.processIncident(fixContextFixture())).decision).toBe('needs_owner');

    answer({ files: ['package.json'] });
    expect((await subjectUnderTest.processIncident(fixContextFixture())).reason).toContain(
      'package.json: CI, dependencies, configuration or secrets'
    );

    answer({ files: [] });
    expect((await subjectUnderTest.processIncident(fixContextFixture())).reason).toContain('the plan names no source file');
  });

  it('should refuse a spec outside the spec paths, such as an end-to-end spec', async () => {
    answer({ test_files: ['src/order.repository.e2e-spec.ts'] });

    const result = await subjectUnderTest.processIncident(fixContextFixture());

    expect(result.decision).toBe('needs_owner');
    expect(result.reason).toContain('spec files outside the spec paths: src/order.repository.e2e-spec.ts');
  });

  it('should require a spec when the target requires a regression test, and not when it is optional', async () => {
    answer({ test_files: [] });

    expect((await subjectUnderTest.processIncident(fixContextFixture())).decision).toBe('needs_owner');
    expect((await subjectUnderTest.processIncident(fixContextFixture({}, { regressionTest: 'optional' }))).decision).toBe('fix');
  });

  it('should leave the decisions of the agent other than fix alone', async () => {
    answer({ decision: 'already_fixed' as PlanDecisionEnum, files: [], test_files: [] });

    expect((await subjectUnderTest.processIncident(fixContextFixture())).decision).toBe('already_fixed');
  });

  it('should fail when the run gives no answer', async () => {
    runner.run.mockResolvedValue({ problem: 'no structured answer', durationMs: 1 });

    await expect(subjectUnderTest.processIncident(fixContextFixture())).rejects.toThrow('The plan gave no answer: no structured answer');
  });

  it('should keep the prompt as it was approved', async () => {
    await subjectUnderTest.processIncident(fixContextFixture({}, { regressionTest: 'optional' }));

    expect(runner.run.mock.calls[0]?.[0].prompt).toMatchSnapshot();
  });
});
