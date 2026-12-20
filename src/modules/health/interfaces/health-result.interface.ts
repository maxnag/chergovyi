import type { IPartState } from './part-state.interface.js';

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

  /**
   * Parts the endpoint told about; missing when it did not answer or names none
   *
   * @var {readonly IPartState[]}
   */
  readonly parts?: readonly IPartState[];
}
