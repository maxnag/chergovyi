/**
 * A pull request as the watcher needs it
 */
export interface IPullRequest {
  /**
   * Number in its repository
   *
   * @var {number}
   */
  readonly number: number;

  /**
   * Address of its page
   *
   * @var {string}
   */
  readonly url: string;

  /**
   * Whether it is still open
   *
   * @var {boolean}
   */
  readonly isOpen: boolean;

  /**
   * When it was merged; nothing while it is not
   *
   * @var {string | undefined}
   */
  readonly mergedAt?: string;
}

/**
 * A pull request to open
 */
export interface INewPullRequest {
  /**
   * Title, one line
   *
   * @var {string}
   */
  readonly title: string;

  /**
   * Branch with the changes, in the same repository
   *
   * @var {string}
   */
  readonly head: string;

  /**
   * Branch to merge into
   *
   * @var {string}
   */
  readonly base: string;

  /**
   * Description, Markdown
   *
   * @var {string}
   */
  readonly body: string;

  /**
   * Whether it opens as a draft
   *
   * @var {boolean}
   */
  readonly draft: boolean;
}
