/**
 * Outcome of the commands of a target run after a fix
 */
export interface ICheckResult {
  /**
   * Whether every command ended with code 0
   *
   * @var {boolean}
   */
  readonly ok: boolean;

  /**
   * The command that failed, as one line
   *
   * @var {string | undefined}
   */
  readonly command?: string;

  /**
   * The end of its output, masked
   *
   * @var {string | undefined}
   */
  readonly tail?: string;

  /**
   * Whether the watcher stopped it while shutting down
   *
   * @var {boolean | undefined}
   */
  readonly aborted?: boolean;
}
