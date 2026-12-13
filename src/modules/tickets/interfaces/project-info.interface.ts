/**
 * A project as the client needs it: its id and the types of its fields by name
 */
export interface IProjectInfo {
  /**
   * Id of the project in the database of YouTrack
   *
   * @var {string}
   */
  readonly id: string;

  /**
   * Type of each custom field, `fieldType.id`, by name
   *
   * @var {ReadonlyMap<string, string>}
   */
  readonly fieldTypes: ReadonlyMap<string, string>;
}
