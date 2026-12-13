import { execFile } from 'node:child_process';

import type { ICommandRequest, ICommandResult } from '../interfaces/command.interface.js';

/**
 * Largest output kept from a program — 16 MiB
 *
 * @type {number}
 */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/**
 * Run a program without a shell and wait for it; a failed or killed program resolves too, with its code
 *
 * @param {ICommandRequest} request
 *
 * @throws {Error} When the program cannot be started at all (not installed)
 *
 * @returns {Promise<ICommandResult>}
 */
export async function runCommand(request: ICommandRequest): Promise<ICommandResult> {
  const [program, ...args] = request.argv;

  if (!program) {
    throw new Error('A command needs a program');
  }

  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      program,
      args,
      {
        cwd: request.cwd,
        env: request.env ?? process.env,
        timeout: request.timeoutMs,
        maxBuffer: MAX_OUTPUT_BYTES,
        encoding: 'utf8',
        signal: request.signal
      },
      (error, stdout, stderr) => {
        const aborted = Boolean(request.signal?.aborted);

        if (error && typeof error.code === 'string' && !aborted) {
          rejectPromise(new Error(`${program} could not start: ${error.message}`, { cause: error }));

          return;
        }

        let code: number | null = 0;

        if (error) {
          code = typeof error.code === 'number' ? error.code : null;
        }

        resolvePromise({
          code,
          stdout,
          stderr,
          timedOut: Boolean(error?.killed) && !aborted,
          aborted
        });
      }
    );
  });
}
