/**
 * The worktree of a fix
 */
export interface IWorktree {
  /**
   * Absolute path
   *
   * @var {string}
   */
  readonly path: string;

  /**
   * Branch of the fix
   *
   * @var {string}
   */
  readonly branch: string;

  /**
   * Commit the branch starts from
   *
   * @var {string}
   */
  readonly baseCommit: string;
}
