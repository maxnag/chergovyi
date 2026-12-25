import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { IEnv } from '../../../config/env.schema.js';
import type { AgentRunnerNameEnum } from '../../agent/enums/agent-runner-name.enum.js';
import type { AgentTaskEnum } from '../../agent/enums/agent-task.enum.js';
import { AgentRunnersService } from '../../agent/services/agent-runners.service.js';
import { sanitize } from '../../incidents/helpers/sanitize.helper.js';
import { TelegramNotifier } from '../../notify/services/telegram.notifier.js';

/**
 * Asks the runner of a task whether it can work before a run is taken from the limits: while it cannot, the work waits
 * and spends neither attempts nor runs. The owner is told when the runner stays broken and when it works again
 */
@Injectable()
export class AgentReadinessService {
  /**
   * Logger of the class
   *
   * @var {Logger}
   */
  private readonly logger = new Logger(AgentReadinessService.name);

  /**
   * Failed checks in a row, by task: tasks of one runner are checked apart and do not hasten the notice
   *
   * @var {Map<AgentTaskEnum, number>}
   */
  private readonly failures = new Map<AgentTaskEnum, number>();

  /**
   * When the owner was last told a runner cannot work, in milliseconds since the epoch
   *
   * @var {Map<AgentRunnerNameEnum, number>}
   */
  private readonly noticedAtMs = new Map<AgentRunnerNameEnum, number>();

  /**
   * @param {AgentRunnersService} agentRunnersService
   * @param {TelegramNotifier} telegramNotifier
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(
    private readonly agentRunnersService: AgentRunnersService,
    private readonly telegramNotifier: TelegramNotifier,
    private readonly configService: ConfigService<IEnv, true>
  ) {}

  /**
   * Whether the agent can run a task now
   *
   * @param {AgentTaskEnum} task
   * @param {string} targetName Target whose work waits, named in the message
   *
   * @throws {Error} When no runner has the name set for the task
   *
   * @returns {Promise<boolean>}
   */
  async isReady(task: AgentTaskEnum, targetName: string): Promise<boolean> {
    const runner = this.agentRunnersService.forTask(task);
    const problems = await runner.validate();
    const failures = this.failures.get(task) ?? 0;

    if (problems.length > 0) {
      this.failures.set(task, failures + 1);

      if (failures + 1 >= this.configService.get('HEALTH_FAILURES_TO_ALERT', { infer: true })) {
        await this.noticeBroken(runner.name, targetName, problems.join('; '));
      }

      return false;
    }

    if (failures > 0) {
      this.failures.delete(task);
      this.logger.log({ message: 'Agent can run again', task, runner: runner.name, failures });
    }

    if (this.noticedAtMs.delete(runner.name)) {
      await this.telegramNotifier.send(targetName, `The agent can run again (${runner.name}), waiting work goes on`);
    }

    return true;
  }

  /**
   * Tell the owner a runner cannot work, at most once per `REPEAT_NOTICE_MS`
   *
   * @param {AgentRunnerNameEnum} name
   * @param {string} targetName
   * @param {string} problem
   *
   * @returns {Promise<void>}
   */
  private async noticeBroken(name: AgentRunnerNameEnum, targetName: string, problem: string): Promise<void> {
    const nowMs = Date.now();
    const lastAtMs = this.noticedAtMs.get(name);

    if (lastAtMs !== undefined && nowMs - lastAtMs < this.configService.get('REPEAT_NOTICE_MS', { infer: true })) {
      return;
    }

    this.noticedAtMs.set(name, nowMs);
    this.logger.warn({ message: 'Agent cannot run, its work waits', target: targetName, runner: name, problem });
    await this.telegramNotifier.send(targetName, `The agent cannot run (${name}), its work waits: ${sanitize(problem)}`);
  }
}
