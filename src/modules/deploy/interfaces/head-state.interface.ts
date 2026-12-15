/**
 * Where `HEAD` of the folder of the project stands
 */
export interface IHeadState {
  /**
   * Commit of `HEAD`
   *
   * @var {string}
   */
  readonly commit: string;

  /**
   * Branch `HEAD` stands on; none when it is detached
   *
   * @var {string | undefined}
   */
  readonly branch?: string;
}
