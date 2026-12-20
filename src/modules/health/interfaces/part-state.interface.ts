/**
 * State of one part of a target
 */
export interface IPartState {
  /**
   * Name of the part
   *
   * @var {string}
   */
  readonly name: string;

  /**
   * Whether the part works
   *
   * @var {boolean}
   */
  readonly up: boolean;
}
