/**
 * What a deployment changes in the tickets of its fixes
 */
export interface ITicketChange {
  /**
   * Value of the stage field
   *
   * @var {string}
   */
  readonly stage: string;

  /**
   * Comment on each ticket
   *
   * @var {string}
   */
  readonly comment: string;

  /**
   * Tag added to each ticket
   *
   * @var {string | undefined}
   */
  readonly tagId?: string;
}
