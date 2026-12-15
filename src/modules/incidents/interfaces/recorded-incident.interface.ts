import type { IIncident } from '../schemas/incident.schema.js';

/**
 * An incident after an occurrence joined it
 */
export interface IRecordedIncident {
  /**
   * The incident as it is now
   *
   * @var {IIncident}
   */
  readonly incident: IIncident;

  /**
   * Whether the occurrence opened it
   *
   * @var {boolean}
   */
  readonly isNew: boolean;

  /**
   * Whether the incident was resolved before this occurrence
   *
   * @var {boolean}
   */
  readonly reopened: boolean;

  /**
   * Whether the occurrence is the return of the error of a verified fix: the fix became `returned`
   *
   * @var {boolean}
   */
  readonly returned: boolean;
}
