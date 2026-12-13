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
import type { IPlanResult } from '../interfaces/plan-result.interface.js';
import { fixAnswerSchema } from '../schemas/fix-answer.schema.js';
import { FixAgent } from './fix.agent.js';

/**
 * A checked plan of the fictional fix
 *
 * @type {IPlanResult}
 */
const PLAN: IPlanResult = {
  decision: 'fix' as PlanDecisionEnum,
  reason: 'An empty cart has no total',
  plan: 'Refuse an empty cart in `pay`, test it in the spec.',
  files: ['src/order.service.ts'],
  testFiles: ['src/order.service.spec.ts'],
  docsNeeded: [],
  suspiciousInput: false,
  runner: AgentRunnerNameEnum.CLAUDE_CODE
};

describe('FixAgent (unit)', () => {
  let moduleFixture: TestingModule;
  let subjectUnderTest: FixAgent;
  let runner: DeepMocked<IAgentRunner>;
  let agentRunnersService: DeepMocked<AgentRunnersService>;

  beforeEach(async () => {
    runner = createMock<IAgentRunner>({ name: AgentRunnerNameEnum.CLAUDE_CODE });
    runner.run.mockResolvedValue({
      answer: {
        commit_subject: 'fix(order):   refuse an empty cart',
        commit_body: ['Check the cart before paying', 'Old token=fake-value removed'],
        summary: 'Refused. See https://example.invalid',
        suspicious_input: false
      },
      costUSD: 0.06,
      durationMs: 1000,
      model: 'claude-sonnet-5-5'
    });
    agentRunnersService = createMock<AgentRunnersService>();
    agentRunnersService.forTask.mockReturnValue(runner);

    const configService = createMock<ConfigService>();

    configService.get.mockImplementation(
      configByKey({ FIX_MODEL: 'sonnet', FIX_MAX_TURNS: 60, FIX_MAX_BUDGET_USD: 2, FIX_TIMEOUT_MS: 1_200_000 })
    );
    moduleFixture = await Test.createTestingModule({
      providers: [
        FixAgent,
        { provide: AgentRunnersService, useValue: agentRunnersService },
        { provide: ConfigService, useValue: configService }
      ]
    }).compile();
    subjectUnderTest = moduleFixture.get(FixAgent);
  });

  afterEach(async () => {
    await moduleFixture.close();
  });

  it('should be defined', () => {
    expect(subjectUnderTest).toBeDefined();
  });

  it('should ask the runner of the fix to edit only the editable paths, minus the owner and the forbidden ones', async () => {
    await subjectUnderTest.processPlan(fixContextFixture(), PLAN, '', undefined);

    const [task] = runner.run.mock.calls[0] ?? [];

    expect(agentRunnersService.forTask).toHaveBeenCalledWith('fix');
    expect(task).toMatchObject({
      task: 'fix',
      cwd: '/srv/worktrees/shop/fix-shop-12-payment-fails',
      abilities: ['read_repository', 'edit_worktree'],
      model: 'sonnet',
      limits: { maxTurns: 60, maxBudgetUSD: 2, timeoutMs: 1_200_000 }
    });
    expect(task?.editablePaths?.slice(0, 2)).toEqual(['src/**', '!src/migrations/**']);
    expect(task?.editablePaths).toEqual(expect.arrayContaining(['!**/package.json', '!.github/**', '!**/.env*']));
    expect(task?.answerSchema).toBe(fixAnswerSchema);
  });

  it('should give the commit text masked and in lines, the summary inert', async () => {
    const result = await subjectUnderTest.processPlan(fixContextFixture(), PLAN, '', undefined);

    expect(result).toMatchObject({
      commitSubject: 'fix(order): refuse an empty cart',
      commitBody: ['- Check the cart before paying', '- Old token=[secret] removed'],
      summary: 'Refused. See https[:]//example.invalid',
      aborted: false,
      suspiciousInput: false,
      model: 'claude-sonnet-5-5'
    });
  });

  it('should report a run without an answer and a stopped run', async () => {
    runner.run.mockResolvedValue({ problem: 'the run was stopped: the watcher is shutting down', aborted: true, durationMs: 1 });

    expect(await subjectUnderTest.processPlan(fixContextFixture(), PLAN, '', undefined)).toMatchObject({
      problem: 'the run was stopped: the watcher is shutting down',
      aborted: true,
      commitBody: []
    });
  });

  it('should put the failure of the previous attempt and the documentation into the prompt, fenced', async () => {
    await subjectUnderTest.processPlan(fixContextFixture(), PLAN, '# Library vitest\n\nUse vi.fn', 'tool lint\n```\nsrc/a.ts error');

    const prompt = runner.run.mock.calls[0]?.[0].prompt ?? '';

    expect(prompt).toContain("```text\ntool lint\n'''\nsrc/a.ts error\n```");
    expect(prompt).toContain('# Library vitest\n\nUse vi.fn');
  });

  it('should keep the prompt as it was approved', async () => {
    await subjectUnderTest.processPlan(fixContextFixture(), PLAN, '', undefined);

    expect(runner.run.mock.calls[0]?.[0].prompt).toMatchSnapshot();
  });
});
