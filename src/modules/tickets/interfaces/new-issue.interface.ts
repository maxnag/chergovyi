/**
 * A ticket the watcher opens
 */
export interface INewIssue {
  /**
   * Short name of the project, `PROJECT`
   *
   * @var {string}
   */
  readonly project: string;

  /**
   * Title
   *
   * @var {string}
   */
  readonly summary: string;

  /**
   * Markdown
   *
   * @var {string}
   */
  readonly description: string;

  /**
   * Values of custom fields by name; each is a string or the name of a value of the field
   *
   * @var {Readonly<Record<string, string>>}
   */
  readonly fields: Readonly<Record<string, string>>;

  /**
   * Ids of the tags
   *
   * @var {readonly string[]}
   */
  readonly tagIds: readonly string[];
}
