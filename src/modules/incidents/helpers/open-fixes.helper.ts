import { FixStatusEnum } from '../enums/fix-status.enum.js';
import type { IIncident } from '../schemas/incident.schema.js';

/**
 * Statuses of a fix that still waits for the owner's merge: committed, or in an open pull request
 *
 * @type {ReadonlySet<FixStatusEnum>}
 */
const OPEN_STATUSES: ReadonlySet<FixStatusEnum> = new Set([FixStatusEnum.COMMITTED, FixStatusEnum.PULL_REQUEST]);

/**
 * Fixes of a target that are open by the journal. A merged or closed pull request and a fix without a commit are not
 * open, whatever local branches remain
 *
 * @param {readonly IIncident[]} incidents
 * @param {string} targetName
 *
 * @returns {number}
 */
export function countOpenFixes(incidents: readonly IIncident[], targetName: string): number {
  return incidents.filter(incident => incident.targetName === targetName && incident.fix && OPEN_STATUSES.has(incident.fix.status)).length;
}
