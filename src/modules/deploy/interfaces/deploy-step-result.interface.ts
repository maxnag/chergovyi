/**
 * Outcome of putting a version into the folder and starting it
 */
export interface IDeployStepResult {
  /**
   * Whether the version started and passed health
   *
   * @var {boolean}
   */
  readonly ok: boolean;

  /**
   * What went wrong, masked, for the ticket and the message
   *
   * @var {string | undefined}
   */
  readonly problem?: string;
}
