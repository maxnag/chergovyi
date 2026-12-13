/**
 * Outcome of one run of a task
 *
 * @template T Type of the answer
 */
export interface IAgentRunResult<T> {
  /**
   * The answer, already checked by the schema of the task
   *
   * @var {T | undefined}
   */
  readonly answer?: T;

  /**
   * What went wrong, when the run gave no valid answer
   *
   * @var {string | undefined}
   */
  readonly problem?: string;

  /**
   * Whether the run was stopped by the signal of the task
   *
   * @var {boolean | undefined}
   */
  readonly aborted?: boolean;

  /**
   * Cost the runner reported, in US dollars
   *
   * @var {number | undefined}
   */
  readonly costUSD?: number;

  /**
   * Duration of the run
   *
   * @var {number}
   */
  readonly durationMs: number;

  /**
   * Full id of the model that answered, when the runner reports it: an alias moves to newer versions
   *
   * @var {string | undefined}
   */
  readonly model?: string;
}
