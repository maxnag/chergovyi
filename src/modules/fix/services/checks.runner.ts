import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { runCommand } from '../../../common/helpers/run-command.helper.js';
import { safeEnvironment } from '../../../common/helpers/safe-env.helper.js';
import type { IEnv } from '../../../config/env.schema.js';
import { sanitize } from '../../incidents/helpers/sanitize.helper.js';
import type { IFixSettings } from '../../targets/schemas/fix-settings.schema.js';
import type { ICheckResult } from '../interfaces/check-result.interface.js';

/**
 * Characters of the end of a failed command's output kept for the next attempt and the ticket
 *
 * @type {number}
 */
const TAIL_LENGTH = 3000;

/**
 * Placeholder of the test command that becomes the spec files
 *
 * @type {string}
 */
const TEST_FILES_PLACEHOLDER = '{files}';

/**
 * The end of a command's output for the next attempt, the ticket and a message: paths relative to the repository
 * instead of the folder of the worktree on this machine, starting at a whole line, masked
 *
 * @param {string} output
 * @param {string} worktree
 *
 * @returns {string}
 */
function tailOf(output: string, worktree: string): string {
  const relative = output.replaceAll(`${worktree}/`, '');

  if (relative.length <= TAIL_LENGTH) {
    return sanitize(relative);
  }

  const end = relative.slice(-TAIL_LENGTH);

  return sanitize(end.slice(end.indexOf('\n') + 1));
}

/**
 * Runs the commands of a target in the worktree of a fix: the code decides with them, never the model. Each command
 * runs without a shell, with a timeout and with only the variables of the machine: the code a model wrote never sees
 * a token of the watcher
 */
@Injectable()
export class ChecksRunner {
  /**
   * @param {ConfigService<IEnv, true>} configService
   */
  constructor(private readonly configService: ConfigService<IEnv, true>) {}

  /**
   * Prepare a new worktree: the install commands of the target one after another; the first that fails ends them
   *
   * @param {IFixSettings} settings
   * @param {string} worktree
   * @param {AbortSignal} signal
   *
   * @throws {Error} When a program cannot start
   *
   * @returns {Promise<ICheckResult>}
   */
  async install(settings: IFixSettings, worktree: string, signal: AbortSignal): Promise<ICheckResult> {
    return this.runAll(settings.install, worktree, signal);
  }

  /**
   * The checks of the target, one after another; the first that fails ends them
   *
   * @param {IFixSettings} settings
   * @param {string} worktree
   * @param {AbortSignal} signal
   *
   * @throws {Error} When a program cannot start
   *
   * @returns {Promise<ICheckResult>}
   */
  async runChecks(settings: IFixSettings, worktree: string, signal: AbortSignal): Promise<ICheckResult> {
    return this.runAll(settings.checks, worktree, signal);
  }

  /**
   * The test command of the target with the given spec files
   *
   * @param {IFixSettings} settings
   * @param {string} worktree
   * @param {readonly string[]} files
   * @param {AbortSignal} signal
   *
   * @throws {Error} When the program cannot start
   *
   * @returns {Promise<ICheckResult>}
   */
  async runTests(settings: IFixSettings, worktree: string, files: readonly string[], signal: AbortSignal): Promise<ICheckResult> {
    const argv = settings.testCommand.flatMap(argument => (argument === TEST_FILES_PLACEHOLDER ? files : [argument]));

    return this.runAll([argv], worktree, signal);
  }

  /**
   * Commands one after another until one fails
   *
   * @param {readonly (readonly string[])[]} commands
   * @param {string} worktree
   * @param {AbortSignal} signal
   *
   * @throws {Error} When a program cannot start
   *
   * @returns {Promise<ICheckResult>}
   */
  private async runAll(commands: readonly (readonly string[])[], worktree: string, signal: AbortSignal): Promise<ICheckResult> {
    for (const argv of commands) {
      const result = await runCommand({
        argv,
        cwd: worktree,
        timeoutMs: this.configService.get('FIX_CHECK_TIMEOUT_MS', { infer: true }),
        env: safeEnvironment(),
        signal
      });

      if (result.aborted) {
        return { ok: false, command: argv.join(' '), aborted: true };
      }

      if (result.code !== 0) {
        const output = `${result.stdout}\n${result.stderr}`.trim();
        const ending = result.timedOut ? '\n(stopped by FIX_CHECK_TIMEOUT_MS)' : '';

        return { ok: false, command: argv.join(' '), tail: `${tailOf(output, worktree)}${ending}` };
      }
    }

    return { ok: true };
  }
}
