/**
 * A repository on GitHub
 */
export interface IGitHubRepository {
  /**
   * Account that owns it, a user or an organization
   *
   * @var {string}
   */
  readonly owner: string;

  /**
   * Name, without `.git`
   *
   * @var {string}
   */
  readonly repo: string;
}
