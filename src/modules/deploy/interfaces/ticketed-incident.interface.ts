import type { IIncident } from '../../incidents/schemas/incident.schema.js';

/**
 * An incident with a ticket
 */
export interface ITicketedIncident extends IIncident {
  /**
   * Readable id of its ticket
   *
   * @var {string}
   */
  readonly ticketId: string;
}
