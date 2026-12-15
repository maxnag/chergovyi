import { compareVersions, versionOf } from '../../../common/helpers/version.helper.js';
import { FixStatusEnum } from '../enums/fix-status.enum.js';
import type { IIncident } from '../schemas/incident.schema.js';

/**
 * Whether an occurrence of the error of a fix means the fix did not help. Only a `verified` fix returns: a line of a
 * version not older than the deployed one does; a line without a version does when it came after the start phase; a
 * line of an older version never does — the overlap of the Loki cursor, or an older version the owner put back
 *
 * @param {IIncident['fix']} fix
 * @param {string | undefined} version Version of the build that wrote the line
 * @param {string} seenAt When it happened
 *
 * @returns {boolean}
 */
export function isFixReturn(fix: IIncident['fix'], version: string | undefined, seenAt: string): boolean {
  if (fix?.status !== FixStatusEnum.VERIFIED || !fix.deployedVersion) {
    return false;
  }

  if (!versionOf(version)) {
    return Boolean(fix.verifiedAt) && seenAt > (fix.verifiedAt as string);
  }

  return compareVersions(version as string, fix.deployedVersion) >= 0;
}
