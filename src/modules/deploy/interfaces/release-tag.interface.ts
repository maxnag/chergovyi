/**
 * A tag of a release on the base branch of `origin`
 */
export interface IReleaseTag {
  /**
   * Name of the tag, `v1.2.3`
   *
   * @var {string}
   */
  readonly tag: string;

  /**
   * Version of the tag, `1.2.3`
   *
   * @var {string}
   */
  readonly version: string;

  /**
   * Commit the tag points at
   *
   * @var {string}
   */
  readonly commit: string;

  /**
   * When the commit was made: a fix merged later is not in the release
   *
   * @var {string}
   */
  readonly committedAt: string;
}
