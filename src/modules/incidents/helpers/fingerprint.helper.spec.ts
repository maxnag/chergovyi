import { describe, expect, it } from 'vitest';

import { IncidentKindEnum } from '../enums/incident-kind.enum.js';
import type { IObservation } from '../interfaces/observation.interface.js';
import { fingerprint, normalizeMessage, topFrames } from './fingerprint.helper.js';

/**
 * An error line of a fictional target
 *
 * @param {Partial<IObservation>} changes
 *
 * @returns {IObservation}
 */
function observation(changes: Partial<IObservation> = {}): IObservation {
  return {
    targetName: 'shop',
    kind: IncidentKindEnum.LOG,
    service: 'api',
    context: 'OrderService',
    exceptionType: 'TypeError',
    message: 'Order 42 failed',
    seenAt: new Date('2026-01-01T00:00:00Z'),
    ...changes
  };
}

describe('normalizeMessage', () => {
  it('should replace numbers, ids, hex, quoted values and addresses', () => {
    const message = 'Job 42 of "Acme" (id 3f2b1c4d-1111-2222-3333-444455556666, hash deadbeef01) at https://a.example/x took 1.5 s';

    expect(normalizeMessage(message)).toBe('job <n> of <str> (id <uuid>, hash <hex>) at <url> took <n> s');
  });

  it('should cut the query string of a relative address', () => {
    expect(normalizeMessage('API unreachable for /api/orders?status=paid&q=abc')).toBe('api unreachable for /api/orders?[query]');
  });

  it('should replace an e-mail address', () => {
    expect(normalizeMessage('No account for olena@example.com')).toBe('no account for <email>');
  });

  it('should collapse spaces and keep at most 200 characters', () => {
    expect(normalizeMessage('  a\n\tb  ')).toBe('a b');
    expect(normalizeMessage('x'.repeat(250))).toHaveLength(200);
  });

  it('should leave plain words alone', () => {
    expect(normalizeMessage('Cannot read properties of undefined')).toBe('cannot read properties of undefined');
  });
});

describe('topFrames', () => {
  it('should keep three frames of the program without line, column and the build folder', () => {
    const stack = [
      'TypeError: boom',
      '    at OrderService.pay (file:///home/dev/shop/dist/orders/order.service.js:10:5)',
      '    at node:internal/process/task_queues:95:5',
      '    at OrderController.create (/home/dev/shop/src/orders/order.controller.ts:20:7)',
      '    at Router.handle (/home/dev/shop/dist/router.js:3:1)',
      '    at Server.emit (/home/dev/shop/dist/server.js:9:9)'
    ].join('\n');

    expect(topFrames(stack)).toEqual([
      'at OrderService.pay orders/order.service.js',
      'at OrderController.create orders/order.controller.ts',
      'at Router.handle router.js'
    ]);
  });

  it('should give no frames without a stack', () => {
    expect(topFrames(undefined)).toEqual([]);
    expect(topFrames('')).toEqual([]);
  });
});

describe('fingerprint', () => {
  it('should give 12 hex characters', () => {
    expect(fingerprint(observation())).toMatch(/^[0-9a-f]{12}$/);
  });

  it('should be the same for occurrences that differ only in variable parts', () => {
    expect(fingerprint(observation({ message: 'Order 42 failed' }))).toBe(fingerprint(observation({ message: 'Order 7 failed' })));
    expect(fingerprint(observation({ message: 'GET /api/orders?page=1' }))).toBe(
      fingerprint(observation({ message: 'GET /api/orders?page=2&q=x' }))
    );
  });

  it('should be the same when only lines of the stack move', () => {
    const stack = (line: number): string => `Error\n    at A.run (/srv/app/dist/a.js:${line}:3)`;

    expect(fingerprint(observation({ stack: stack(10) }))).toBe(fingerprint(observation({ stack: stack(99) })));
  });

  it('should differ by target, service, context, error type, route and frames', () => {
    const base = fingerprint(observation());

    expect(fingerprint(observation({ targetName: 'blog' }))).not.toBe(base);
    expect(fingerprint(observation({ service: 'web' }))).not.toBe(base);
    expect(fingerprint(observation({ context: 'CartService' }))).not.toBe(base);
    expect(fingerprint(observation({ exceptionType: 'RangeError' }))).not.toBe(base);
    expect(fingerprint(observation({ message: 'Invoice 42 failed' }))).not.toBe(base);
    expect(fingerprint(observation({ stack: 'Error\n    at B.run (/srv/app/dist/b.js:1:1)' }))).not.toBe(base);
  });

  it('should ignore the text of a problem of the whole target', () => {
    const down = (message: string): IObservation =>
      observation({ kind: IncidentKindEnum.TARGET_DOWN, service: 'target_down', context: undefined, exceptionType: undefined, message });

    expect(fingerprint(down('connect ECONNREFUSED'))).toBe(fingerprint(down('HTTP 503')));
  });
});
