/**
 * A program to run without a shell
 */
export interface ICommandRequest {
  /**
   * Program and its arguments
   *
   * @var {readonly string[]}
   */
  readonly argv: readonly string[];

  /**
   * Working folder
   *
   * @var {string}
   */
  readonly cwd: string;

  /**
   * Milliseconds before the program is killed
   *
   * @var {number}
   */
  readonly timeoutMs: number;

  /**
   * Environment; the one of this process when missing
   *
   * @var {NodeJS.ProcessEnv}
   */
  readonly env?: NodeJS.ProcessEnv;

  /**
   * Stops the program when aborted; the result then counts as killed
   *
   * @var {AbortSignal | undefined}
   */
  readonly signal?: AbortSignal;
}

/**
 * Outcome of a program
 */
export interface ICommandResult {
  /**
   * Exit code; `null` when the program was killed
   *
   * @var {number | null}
   */
  readonly code: number | null;

  /**
   * Standard output
   *
   * @var {string}
   */
  readonly stdout: string;

  /**
   * Standard error
   *
   * @var {string}
   */
  readonly stderr: string;

  /**
   * Whether the program was killed for running past its timeout
   *
   * @var {boolean}
   */
  readonly timedOut: boolean;

  /**
   * Whether the program was stopped by the abort signal of the request
   *
   * @var {boolean | undefined}
   */
  readonly aborted?: boolean;
}
