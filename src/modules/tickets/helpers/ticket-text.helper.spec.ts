import { describe, expect, it } from 'vitest';

import { incidentFixture } from '../../../../test/fixtures/incident.fixture.js';
import { triageResultFixture } from '../../../../test/fixtures/triage-result.fixture.js';
import { ticketDescription, ticketSummary } from './ticket-text.helper.js';

describe('ticketSummary', () => {
  it('should start with the name of the target', () => {
    expect(ticketSummary('shop', triageResultFixture())).toBe('[shop] Payment fails for an empty cart');
  });
});

describe('ticketDescription', () => {
  it('should hold the sections of the agent and the place first in Where', () => {
    const text = ticketDescription(incidentFixture(), triageResultFixture());

    expect(text).toContain('## What happens\n\nPaying for an empty cart throws.');
    expect(text).toContain('## Where\n\n`src/order.service.ts:10`\n\n`OrderService.pay` reads `cart.total`.');
    expect(text).toContain('## Why\n\nAn empty cart has no `total`.');
    expect(text).toContain('## How it could be fixed\n\nRefuse to pay for an empty cart.');
  });

  it('should add the facts the watcher knows itself', () => {
    const text = ticketDescription(incidentFixture(), triageResultFixture());

    expect(text).toContain('- Fingerprint: `a1b2c3d4e5f6`');
    expect(text).toContain('- Verdict: `code_bug`');
    expect(text).toContain('- Process: `api`, context: `OrderService`, error type: `TypeError`');
    expect(text).toContain('- Seen 3 times, first 2026-01-01T10:00:00.000Z, last 2026-01-01T10:05:00.000Z');
  });

  it('should quote the sample and the stack in blocks a fence of the log cannot close', () => {
    const text = ticketDescription(incidentFixture({ sample: 'broken ``` fence', stack: 'Error\n    at A ```' }), triageResultFixture());

    expect(text).toContain("## Sample\n\n```text\nbroken ''' fence\n```");
    expect(text).toContain("## Stack\n\n```text\nError\n    at A '''\n```");
  });

  it('should keep at most 15 lines of the stack', () => {
    const stack = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n');
    const text = ticketDescription(incidentFixture({ stack }), triageResultFixture());

    expect(text).toContain('line 15\n```');
    expect(text).not.toContain('line 16');
  });

  it('should leave out what is empty', () => {
    const text = ticketDescription(
      incidentFixture({ stack: undefined, context: undefined }),
      triageResultFixture({ place: undefined, description: { ...triageResultFixture().description, fixIdea: '' } })
    );

    expect(text).not.toContain('## How it could be fixed');
    expect(text).not.toContain('## Stack');
    expect(text).toContain('## Where\n\n`OrderService.pay` reads `cart.total`.');
    expect(text).toContain('context: `—`');
  });

  it('should warn when the data held text that reads as instructions', () => {
    expect(ticketDescription(incidentFixture(), triageResultFixture({ suspiciousInput: true }))).toContain('## Warning');
    expect(ticketDescription(incidentFixture(), triageResultFixture())).not.toContain('## Warning');
  });
});
