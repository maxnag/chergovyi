import { describe, expect, it } from 'vitest';

import type { IIncident } from '../schemas/incident.schema.js';
import { isFixReturn } from './fix-return.helper.js';

/**
 * A fix deployed in 1.4.0 whose start phase ended at noon
 *
 * @param {Partial<NonNullable<IIncident['fix']>>} changes
 *
 * @returns {IIncident['fix']}
 */
function verified(changes: Partial<NonNullable<IIncident['fix']>> = {}): IIncident['fix'] {
  return {
    status: 'verified' as never,
    attempts: 1,
    startedAt: '2026-01-01T10:00:00.000Z',
    deployedVersion: '1.4.0',
    verifiedAt: '2026-01-02T12:00:00.000Z',
    ...changes
  };
}

describe('isFixReturn', () => {
  it('should take a line of the deployed version or a newer one as a return', () => {
    expect(isFixReturn(verified(), '1.4.0', '2026-01-02T13:00:00.000Z')).toBe(true);
    expect(isFixReturn(verified(), '1.5.0', '2026-01-02T13:00:00.000Z')).toBe(true);
  });

  it('should never take a line of an older version as a return, whenever it came', () => {
    expect(isFixReturn(verified(), '1.3.9', '2026-01-03T13:00:00.000Z')).toBe(false);
  });

  it('should take a line without a version as a return only after the start phase ended', () => {
    expect(isFixReturn(verified(), undefined, '2026-01-02T12:00:00.001Z')).toBe(true);
    expect(isFixReturn(verified(), undefined, '2026-01-02T12:00:00.000Z')).toBe(false);
    expect(isFixReturn(verified(), 'dev', '2026-01-02T11:59:59.999Z')).toBe(false);
  });

  it('should leave alone a fix that is not verified', () => {
    for (const status of ['merged', 'deployed', 'returned', 'rolled_back', 'committed']) {
      expect(isFixReturn(verified({ status: status as never }), '1.4.0', '2026-01-02T13:00:00.000Z')).toBe(false);
    }

    expect(isFixReturn(undefined, '1.4.0', '2026-01-02T13:00:00.000Z')).toBe(false);
    expect(isFixReturn(verified({ deployedVersion: undefined }), '1.4.0', '2026-01-02T13:00:00.000Z')).toBe(false);
  });
});
