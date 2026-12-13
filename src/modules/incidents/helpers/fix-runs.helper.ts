import type { IIncident } from '../schemas/incident.schema.js';

/**
 * Runs of the fix an incident has had: none without a fix, one for a record written before runs were counted
 *
 * @param {IIncident['fix']} fix
 *
 * @returns {number}
 */
export function runsOf(fix: IIncident['fix']): number {
  return fix ? (fix.runs ?? 1) : 0;
}
