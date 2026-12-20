import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { runCommand } from '../../../common/helpers/run-command.helper.js';
import type { IEnv } from '../../../config/env.schema.js';
import type { ITarget } from '../../targets/schemas/target.schema.js';
import type { IPartState } from '../interfaces/part-state.interface.js';

/**
 * Every service of a Docker Compose project that should run, one per line
 *
 * @type {readonly string[]}
 */
const COMPOSE_SERVICES: readonly string[] = ['docker', 'compose', 'config', '--services'];

/**
 * The running containers of a Docker Compose project: service, state and health, one container per line
 *
 * @type {readonly string[]}
 */
const COMPOSE_CONTAINERS: readonly string[] = ['docker', 'compose', 'ps', '--format', '{{.Service}}|{{.State}}|{{.Health}}'];

/**
 * Name of the part that stands for Docker Compose itself
 *
 * @type {string}
 */
const COMPOSE_PART = 'docker compose';

/**
 * Non-empty lines of an output
 *
 * @param {string} output
 *
 * @returns {string[]}
 */
function linesOf(output: string): string[] {
  return output
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '');
}

/**
 * Checks the parts of a target: the services of its Docker Compose project and the parts its own commands tell about
 */
@Injectable()
export class PartChecker {
  /**
   * Logger of the class
   *
   * @var {Logger}
   */
  private readonly logger = new Logger(PartChecker.name);

  /**
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(private readonly configService: ConfigService<IEnv, true>) {}

  /**
   * State of every service and every part in the settings of a target
   *
   * @param {ITarget} target
   *
   * @returns {Promise<IPartState[]>}
   */
  async check(target: ITarget): Promise<IPartState[]> {
    const [services, parts] = await Promise.all([this.checkServices(target), this.checkCommands(target)]);

    return [...services, ...parts];
  }

  /**
   * State of every service of the Docker Compose project: it works while it has a running container and none of them is
   * unhealthy. When Docker Compose itself does not answer, only that is told — nothing is known about the services
   *
   * @param {ITarget} target
   *
   * @returns {Promise<IPartState[]>}
   */
  private async checkServices(target: ITarget): Promise<IPartState[]> {
    if (!target.compose) {
      return [];
    }

    const { exclude } = target.compose;
    const [services, containers] = await Promise.all([
      this.run(COMPOSE_SERVICES, target.repositoryPath),
      this.run(COMPOSE_CONTAINERS, target.repositoryPath)
    ]);

    if (services === undefined || containers === undefined) {
      return [{ name: COMPOSE_PART, up: false }];
    }

    const found = linesOf(containers).map(line => {
      const [service, state, health] = line.split('|');

      return { service, up: state === 'running' && health !== 'unhealthy' };
    });
    const states = linesOf(services)
      .filter(name => !exclude.includes(name))
      .map(name => {
        const own = found.filter(container => container.service === name);

        return { name, up: own.length > 0 && own.every(container => container.up) };
      });

    return [{ name: COMPOSE_PART, up: true }, ...states];
  }

  /**
   * State of every part checked by a command; a command several parts share runs once
   *
   * @param {ITarget} target
   *
   * @returns {Promise<IPartState[]>}
   */
  private async checkCommands(target: ITarget): Promise<IPartState[]> {
    const outputs = new Map<string, Promise<string | undefined>>();

    return Promise.all(
      target.parts.map(async ({ name, command, pattern }) => {
        const key = JSON.stringify(command);
        const output = outputs.get(key) ?? this.run(command, target.repositoryPath);

        outputs.set(key, output);

        const text = await output;

        return { name, up: text !== undefined && new RegExp(pattern, 'm').test(text) };
      })
    );
  }

  /**
   * Output of a command; nothing when it fails
   *
   * @param {readonly string[]} command
   * @param {string} cwd
   *
   * @returns {Promise<string | undefined>}
   */
  private async run(command: readonly string[], cwd: string): Promise<string | undefined> {
    try {
      const result = await runCommand({
        argv: command,
        cwd,
        timeoutMs: this.configService.get('COMMAND_TIMEOUT_MS', { infer: true })
      });

      if (result.code === 0) {
        return result.stdout;
      }

      this.logger.warn({ message: 'Command of a part failed', command: command.join(' '), code: result.code, timed_out: result.timedOut });
    } catch (error) {
      this.logger.warn({ message: 'Command of a part failed', command: command.join(' '), error_message: (error as Error).message });
    }

    return undefined;
  }
}
