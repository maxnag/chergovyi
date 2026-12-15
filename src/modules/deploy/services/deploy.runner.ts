import { setTimeout as sleep } from 'node:timers/promises';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { runCommand } from '../../../common/helpers/run-command.helper.js';
import { safeEnvironment } from '../../../common/helpers/safe-env.helper.js';
import type { IEnv } from '../../../config/env.schema.js';
import { HealthChecker } from '../../health/services/health.checker.js';
import { sanitize } from '../../incidents/helpers/sanitize.helper.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import type { IDeployStepResult } from '../interfaces/deploy-step-result.interface.js';
import { ProjectCopyService } from './project-copy.service.js';

/**
 * 5 seconds — pause between health checks while a started version comes up
 *
 * @type {number}
 */
const HEALTH_RETRY_MS = 5_000;

/**
 * Characters of the end of a failed command's output kept for the log, the ticket and the message
 *
 * @type {number}
 */
const TAIL_LENGTH = 500;

/**
 * Puts a version into the folder of the project and starts it: stop, switch `HEAD`, install, start, then health
 * within `DEPLOY_START_TIMEOUT_MS`. The stop goes first: its command is a script of the same folder, and the install
 * must not change the dependencies under a running service. A deployment and a rollback take the same path. Commands
 * of the target are argv from its settings, run without a shell and with only the variables of the machine
 */
@Injectable()
export class DeployRunner {
  /**
   * Logger of the class
   *
   * @var {Logger}
   */
  private readonly logger = new Logger(DeployRunner.name);

  /**
   * @param {ProjectCopyService} projectCopyService
   * @param {HealthChecker} healthChecker
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(
    private readonly projectCopyService: ProjectCopyService,
    private readonly healthChecker: HealthChecker,
    private readonly configService: ConfigService<IEnv, true>
  ) {}

  /**
   * Put a version into the folder and start it
   *
   * @param {ITarget} target A target with `deploy`
   * @param {string} ref Tag or full commit id
   *
   * @returns {Promise<IDeployStepResult>}
   */
  async processVersion(target: ITarget, ref: string): Promise<IDeployStepResult> {
    const settings = target.deploy;

    if (!settings) {
      return { ok: false, problem: 'the target has no deploy settings' };
    }

    try {
      const stopped = await this.runAll(target, settings.stop);

      if (stopped) {
        return { ok: false, problem: stopped };
      }

      await this.projectCopyService.switchDetached(target, await this.projectCopyService.findCommit(target, ref));

      const started = (await this.runAll(target, settings.install)) ?? (await this.runAll(target, settings.start));

      return started ? { ok: false, problem: started } : await this.waitHealthy(target);
    } catch (error) {
      return { ok: false, problem: sanitize((error as Error).message) };
    }
  }

  /**
   * Health checks until one passes or `DEPLOY_START_TIMEOUT_MS` runs out
   *
   * @param {ITarget} target
   *
   * @returns {Promise<IDeployStepResult>}
   */
  private async waitHealthy(target: ITarget): Promise<IDeployStepResult> {
    const deadlineMs = Date.now() + this.configService.get('DEPLOY_START_TIMEOUT_MS', { infer: true });
    let problem = 'health was not checked';

    while (Date.now() < deadlineMs) {
      const result = await this.healthChecker.check(target);

      if (result.ok) {
        return { ok: true };
      }

      problem = result.problem ?? 'health check failed';
      await sleep(Math.min(HEALTH_RETRY_MS, Math.max(0, deadlineMs - Date.now())));
    }

    return { ok: false, problem: `no health within DEPLOY_START_TIMEOUT_MS: ${sanitize(problem)}` };
  }

  /**
   * Commands one after another until one fails
   *
   * @param {ITarget} target
   * @param {readonly (readonly string[])[]} commands
   *
   * @throws {Error} When a program cannot start
   *
   * @returns {Promise<string | undefined>} What failed, or nothing
   */
  private async runAll(target: ITarget, commands: readonly (readonly string[])[]): Promise<string | undefined> {
    for (const argv of commands) {
      const startedAtMs = Date.now();
      const result = await runCommand({
        argv,
        cwd: target.repositoryPath,
        timeoutMs: this.configService.get('DEPLOY_COMMAND_TIMEOUT_MS', { infer: true }),
        env: safeEnvironment()
      });

      if (result.code !== 0) {
        const tail = this.tailOf(target, `${result.stdout}\n${result.stderr}`);
        const ending = result.timedOut ? ' (stopped by DEPLOY_COMMAND_TIMEOUT_MS)' : '';

        this.logger.warn({ message: 'Deploy command failed', target: target.name, command: argv.join(' '), code: result.code, tail });

        return `${argv.join(' ')} ended with code ${result.code}${ending}`;
      }

      this.logger.debug({
        message: 'Deploy command passed',
        target: target.name,
        command: argv.join(' '),
        duration_ms: Date.now() - startedAtMs
      });
    }

    return undefined;
  }

  /**
   * The end of a command's output: paths relative to the folder, starting at a whole line, masked
   *
   * @param {ITarget} target
   * @param {string} output
   *
   * @returns {string}
   */
  private tailOf(target: ITarget, output: string): string {
    const relative = output.trim().replaceAll(`${target.repositoryPath}/`, '');

    if (relative.length <= TAIL_LENGTH) {
      return sanitize(relative);
    }

    const end = relative.slice(-TAIL_LENGTH);

    return sanitize(end.slice(end.indexOf('\n') + 1));
  }
}
