import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { IEnv } from '../../../config/env.schema.js';
import { AgentRunnerNameEnum } from '../enums/agent-runner-name.enum.js';
import { AgentTaskEnum } from '../enums/agent-task.enum.js';
import type { IAgentRunner } from '../interfaces/agent-runner.interface.js';

/**
 * Setting that names the runner of each task
 *
 * @type {Readonly<Record<AgentTaskEnum, 'TRIAGE_RUNNER' | 'PLAN_RUNNER' | 'FIX_RUNNER'>>}
 */
const RUNNER_SETTINGS: Readonly<Record<AgentTaskEnum, 'TRIAGE_RUNNER' | 'PLAN_RUNNER' | 'FIX_RUNNER'>> = {
  [AgentTaskEnum.TRIAGE]: 'TRIAGE_RUNNER',
  [AgentTaskEnum.PLAN]: 'PLAN_RUNNER',
  [AgentTaskEnum.FIX]: 'FIX_RUNNER'
};

/**
 * Chooses the runner of a task by its setting
 */
@Injectable()
export class AgentRunnersService {
  /**
   * Logger of the class
   *
   * @var {Logger}
   */
  private readonly logger = new Logger(AgentRunnersService.name);

  /**
   * @param {readonly IAgentRunner[]} runners
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(
    @Inject('AGENT_RUNNERS') private readonly runners: readonly IAgentRunner[],
    private readonly configService: ConfigService<IEnv, true>
  ) {}

  /**
   * The runner a task is set to
   *
   * @param {AgentTaskEnum} task
   *
   * @throws {Error} When no runner has that name
   *
   * @returns {IAgentRunner}
   */
  forTask(task: AgentTaskEnum): IAgentRunner {
    const name = this.runnerNameOf(task);
    const runner = this.runners.find(candidate => candidate.name === name);

    if (!runner) {
      throw new Error(`No agent runner ${name} for the task ${task}`);
    }

    return runner;
  }

  /**
   * Check every runner some task is set to, each once
   *
   * @returns {Promise<string[]>} Problems, empty when every task can run
   */
  async validateAll(): Promise<string[]> {
    const tasks = Object.values(AgentTaskEnum);
    const problems: string[] = [];

    for (const task of tasks) {
      this.logger.log({ message: 'Agent runner chosen', task, runner: this.runnerNameOf(task) });
    }

    for (const name of new Set(tasks.map(task => this.runnerNameOf(task)))) {
      const runner = this.runners.find(candidate => candidate.name === name);

      problems.push(...(runner ? await runner.validate() : [`no agent runner ${name}`]));
    }

    return problems;
  }

  /**
   * Name of the runner a task is set to
   *
   * @param {AgentTaskEnum} task
   *
   * @returns {AgentRunnerNameEnum}
   */
  private runnerNameOf(task: AgentTaskEnum): AgentRunnerNameEnum {
    return this.configService.get(RUNNER_SETTINGS[task], { infer: true });
  }
}
