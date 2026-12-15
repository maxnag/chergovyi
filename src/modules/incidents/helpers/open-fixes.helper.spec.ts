import { describe, expect, it } from 'vitest';

import { incidentFixture } from '../../../../test/fixtures/incident.fixture.js';
import type { IIncident } from '../schemas/incident.schema.js';
import { countOpenFixes } from './open-fixes.helper.js';

/**
 * An incident of a target with a fix in a status
 *
 * @param {string} status
 * @param {string} targetName
 *
 * @returns {IIncident}
 */
function withFix(status: string, targetName = 'shop'): IIncident {
  return incidentFixture({ targetName, fix: { status: status as never, attempts: 1, startedAt: '2026-01-01T10:00:00.000Z' } });
}

describe('countOpenFixes', () => {
  it('should count the committed fixes and the fixes in an open pull request of the target', () => {
    expect(countOpenFixes([withFix('committed'), withFix('pull_request'), withFix('committed')], 'shop')).toBe(3);
  });

  it('should not count merged, closed or unfinished fixes, nor an incident without a fix', () => {
    const incidents = ['merged', 'closed', 'planned', 'needs_owner', 'already_fixed', 'failed', 'interrupted'].map(status =>
      withFix(status)
    );

    expect(countOpenFixes([...incidents, incidentFixture()], 'shop')).toBe(0);
  });

  it('should not count the fixes of another target', () => {
    expect(countOpenFixes([withFix('committed', 'blog'), withFix('pull_request')], 'shop')).toBe(1);
  });
});
