import { IncidentKindEnum } from '../../src/modules/incidents/enums/incident-kind.enum.js';
import type { IIncident } from '../../src/modules/incidents/schemas/incident.schema.js';

/**
 * An incident of a fictional target
 *
 * @param {Partial<IIncident>} changes
 *
 * @returns {IIncident}
 */
export function incidentFixture(changes: Partial<IIncident> = {}): IIncident {
  return {
    fingerprint: 'a1b2c3d4e5f6',
    targetName: 'shop',
    kind: IncidentKindEnum.LOG,
    service: 'api',
    context: 'OrderService',
    exceptionType: 'TypeError',
    sample: 'Cannot read properties of undefined (reading "total")',
    stack: 'TypeError: boom\n    at OrderService.pay (/srv/shop/dist/order.service.js:10:5)',
    requestIds: ['3f2b1c4d-1111-2222-3333-444455556666'],
    count: 3,
    firstSeenAt: '2026-01-01T10:00:00.000Z',
    lastSeenAt: '2026-01-01T10:05:00.000Z',
    triageAttempts: 0,
    ...changes
  };
}
