import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { AgentAbilityEnum } from '../src/modules/agent/enums/agent-ability.enum.js';
import { AgentTaskEnum } from '../src/modules/agent/enums/agent-task.enum.js';
import type { IAgentRunner } from '../src/modules/agent/interfaces/agent-runner.interface.js';
import type { IAgentTask } from '../src/modules/agent/interfaces/agent-task.interface.js';

/**
 * What a runner's spec gives the contract: how to build the runner, make its model answer and see the last run
 */
interface IAgentRunnerHarness {
  /**
   * Build the runner with the given variables of the watcher
   *
   * @param {Readonly<Record<string, unknown>>} variables
   *
   * @returns {Promise<IAgentRunner>}
   */
  build(variables: Readonly<Record<string, unknown>>): Promise<IAgentRunner>;

  /**
   * Make the model of the next run answer this
   *
   * @param {unknown} answer
   *
   * @returns {void}
   */
  answer(answer: unknown): void;

  /**
   * Tools the last run was granted, in the runner's own names
   *
   * @returns {string[]}
   */
  grantedTools(): string[];

  /**
   * Environment the last run got
   *
   * @returns {NodeJS.ProcessEnv}
   */
  environment(): NodeJS.ProcessEnv;

  /**
   * What the last run would keep after it ends (memory, a session, a history of prompts), in the runner's own names
   *
   * @returns {string[]} Empty when the run keeps nothing
   */
  keptState(): string[];

  /**
   * Paths the last run may write, as the runner passes them to its guard; empty when nothing is written
   *
   * @returns {string[]}
   */
  writablePaths(): string[];

  /**
   * Pattern of the runner's tools that write or reach another system
   *
   * @var {RegExp}
   */
  readonly actingTools: RegExp;

  /**
   * Variables of every way to sign in, each with a fictional value
   *
   * @var {Readonly<Record<string, string>>}
   */
  readonly signIn: Readonly<Record<string, string>>;
}

/**
 * Schema of the fictional task's answer
 */
const answerSchema = z.object({ verdict: z.enum(['external', 'code_bug']) }).strict();

/**
 * Abilities that only read
 *
 * @type {readonly AgentAbilityEnum[]}
 */
const READ_ABILITIES: readonly AgentAbilityEnum[] = Object.values(AgentAbilityEnum).filter(
  ability => ability !== AgentAbilityEnum.EDIT_WORKTREE
);

/**
 * A fictional task without tools of the target
 *
 * @param {readonly AgentAbilityEnum[]} abilities
 * @param {readonly string[]} editablePaths
 *
 * @returns {IAgentTask<z.infer<typeof answerSchema>>}
 */
function task(abilities: readonly AgentAbilityEnum[], editablePaths?: readonly string[]): IAgentTask<z.infer<typeof answerSchema>> {
  return {
    task: AgentTaskEnum.TRIAGE,
    prompt: 'Sort it',
    cwd: '/srv/shop',
    limits: { maxTurns: 5, maxBudgetUSD: 0.1, timeoutMs: 60_000 },
    editablePaths,
    abilities,
    answerSchema,
    model: 'haiku',
    targetTools: { mcpConfigs: [], allowedTools: [], disallowedTools: [] },
    logsURL: 'http://127.0.0.1:3100'
  };
}

/**
 * The rules every runner keeps, whatever model is behind it: only the tools of the abilities, nothing that acts for a
 * read ability, writes only with `EDIT_WORKTREE` and only to the paths of the task, an answer checked by the schema
 * of the task, one way to sign in, none of the watcher's tokens and nothing kept between runs
 *
 * @param {string} name
 * @param {IAgentRunnerHarness} harness
 *
 * @returns {void}
 */
export function describeAgentRunnerContract(name: string, harness: IAgentRunnerHarness): void {
  describe(`${name} keeps the contract of a runner`, () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it.each(READ_ABILITIES)('should give no tool that acts for the read ability %s', async ability => {
      const runner = await harness.build(harness.signIn);

      harness.answer({ verdict: 'external' });
      await runner.run(task([ability], ['src/**']));

      expect(harness.grantedTools().length).toBeGreaterThan(0);
      expect(harness.grantedTools().filter(tool => harness.actingTools.test(tool))).toEqual([]);
      expect(harness.writablePaths()).toEqual([]);
    });

    it('should write only with edit_worktree, only to the paths of the task', async () => {
      const runner = await harness.build(harness.signIn);

      harness.answer({ verdict: 'external' });
      await runner.run(task(['read_repository', 'edit_worktree'] as AgentAbilityEnum[], ['src/**', '!src/migrations/**']));

      expect(harness.grantedTools().some(tool => harness.actingTools.test(tool))).toBe(true);
      expect(harness.writablePaths()).toEqual(['src/**', '!src/migrations/**']);
    });

    it('should write nothing with edit_worktree but no paths', async () => {
      const runner = await harness.build(harness.signIn);

      harness.answer({ verdict: 'external' });
      await runner.run(task(['read_repository', 'edit_worktree'] as AgentAbilityEnum[]));

      expect(harness.writablePaths()).toEqual([]);
    });

    it('should give the answer that passes the schema of the task', async () => {
      const runner = await harness.build(harness.signIn);

      harness.answer({ verdict: 'code_bug' });

      expect((await runner.run(task([AgentAbilityEnum.READ_REPOSITORY]))).answer).toEqual({ verdict: 'code_bug' });
    });

    it('should report an answer outside the schema as a problem and give none', async () => {
      const runner = await harness.build(harness.signIn);

      harness.answer({ verdict: 'probably_fine', extra: true });

      const result = await runner.run(task([AgentAbilityEnum.READ_REPOSITORY]));

      expect(result.answer).toBeUndefined();
      expect(result.problem).toEqual(expect.any(String));
    });

    it('should sign in one way only when every way is set', async () => {
      const runner = await harness.build(harness.signIn);

      harness.answer({ verdict: 'external' });
      await runner.run(task([AgentAbilityEnum.READ_REPOSITORY]));

      expect(Object.keys(harness.signIn).filter(variable => variable in harness.environment())).toHaveLength(1);
    });

    it('should pass none of the tokens of the watcher or the shell', async () => {
      vi.stubEnv('GITHUB_TOKEN', 'fake-github');
      vi.stubEnv('YOUTRACK_TOKEN', 'fake-youtrack');
      vi.stubEnv('TELEGRAM_BOT_TOKEN', 'fake-bot');

      const runner = await harness.build({ ...harness.signIn, YOUTRACK_TOKEN: 'fake-youtrack', TELEGRAM_BOT_TOKEN: 'fake-bot' });

      harness.answer({ verdict: 'external' });
      await runner.run(task([AgentAbilityEnum.READ_REPOSITORY]));

      expect(harness.environment()).not.toHaveProperty('GITHUB_TOKEN');
      expect(harness.environment()).not.toHaveProperty('YOUTRACK_TOKEN');
      expect(harness.environment()).not.toHaveProperty('TELEGRAM_BOT_TOKEN');
    });

    it('should keep no memory, session or history of prompts after a run', async () => {
      const runner = await harness.build(harness.signIn);

      harness.answer({ verdict: 'external' });
      await runner.run(task([AgentAbilityEnum.READ_REPOSITORY]));

      expect(harness.keptState()).toEqual([]);
    });
  });
}
