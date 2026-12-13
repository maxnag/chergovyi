/**
 * Outcome of one health check of a target
 */
export interface IHealthResult {
  /**
   * Whether the target answered with a success status
   *
   * @var {boolean}
   */
  readonly ok: boolean;

  /**
   * What went wrong, for a person
   *
   * @var {string | undefined}
   */
  readonly problem?: string;
}
